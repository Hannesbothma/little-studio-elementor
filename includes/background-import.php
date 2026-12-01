<?php
if (!defined('ABSPATH')) {
    exit();
}

trait LSE_Background_Import
{
    private static function background_key($id)
    {
        self::key($id);
        return '_lse_background_import_' . $id;
    }

    private static function background_lease($id)
    {
        return LSE_Locks::acquire(self::background_key($id) . '_lock');
    }

    public static function stage_page($input)
    {
        $id = $input['job'] ?? '';
        $lease = self::background_lease($id);
        try {
            $job = self::load($id);
            $key = $input['key'] ?? '';
            $index = array_search(
                $key,
                array_column($job['pages'], 'key'),
                true,
            );
            if ($index === false) {
                throw new RuntimeException('Unknown website page.');
            }
            $queue = get_option(self::background_key($id));
            if (isset($job['stream'])) {
                if (
                    !is_array($queue) ||
                    !empty($job['stream']['cancelled']) ||
                    !in_array(
                        $job['state'],
                        ['importing', 'finishing', 'ready'],
                        true,
                    )
                ) {
                    throw new RuntimeException(
                        'This streaming import cannot accept a page.',
                    );
                }
                $page = $job['pages'][$index];
                if (
                    !$page['done'] &&
                    empty($page['skipped']) &&
                    !in_array($key, $queue['keys'], true)
                ) {
                    if ($queue['sealed'] || $job['stream']['sealed']) {
                        throw new RuntimeException(
                            'This streaming import is sealed.',
                        );
                    }
                    LSE_Spool::write('import-' . $id, $key, $input);
                    $queue['keys'][] = $key;
                }
                if (
                    in_array($key, $queue['keys'], true) &&
                    ($queue['position'] < count($queue['keys']) ||
                        $queue['sealed'])
                ) {
                    self::wake_stream($job, $queue);
                }
                return ['staged' => true, 'key' => $key, 'stream' => true];
            }
            if ($job['state'] !== 'importing' || is_array($queue)) {
                throw new RuntimeException(
                    'This import is no longer accepting prepared pages.',
                );
            }
            $page = $job['pages'][$index];
            if (!$page['done'] && empty($page['skipped'])) {
                LSE_Spool::write('import-' . $id, $key, $input);
            }
            LSE_Spool::schedule(
                'lse_import_prune',
                [$job['owner'], $id],
                WEEK_IN_SECONDS,
            );
            return ['staged' => true, 'key' => $key];
        } finally {
            LSE_Locks::release($lease);
        }
    }

    public static function background_start($input)
    {
        $id = $input['job'] ?? '';
        $lease = self::background_lease($id);
        try {
            $job = self::load($id);
            $queue = get_option(self::background_key($id));
            if (is_array($queue)) {
                return self::background_status($input);
            }
            $pending = array_filter(
                $job['pages'],
                static fn($page) => !$page['done'] && empty($page['skipped']),
            );
            $keys = array_values(array_column($pending, 'key'));
            $home = array_search($job['site']['home_key'] ?? '', $keys, true);
            if ($home > 0) {
                array_unshift($keys, ...array_splice($keys, $home, 1));
            }
            foreach ($keys as $key) {
                if (!LSE_Spool::has('import-' . $id, $key)) {
                    throw new RuntimeException(
                        'Some pages are still being prepared.',
                    );
                }
            }
            if (!in_array($job['state'], ['importing', 'finishing'], true)) {
                throw new RuntimeException('This import cannot be queued.');
            }
            if (isset($input['browser_timing'])) {
                $lock = self::lock($id);
                try {
                    $job = self::load($id);
                    if (
                        LSE_Import_Timing::merge_browser(
                            $job,
                            $input['browser_timing'],
                        )
                    ) {
                        self::store($job);
                    }
                } finally {
                    self::unlock($lock);
                }
            }
            $queue = [
                'phase' => 'queued',
                'wait_started_ms' => LSE_Import_Timing::now(),
                'wait_ms' => 0,
                'keys' => $keys,
                'position' => 0,
                'attempts' => 0,
                'error' => null,
                'events' => [],
            ];
            update_option(self::background_key($id), $queue, false);
            try {
                LSE_Spool::schedule('lse_import_work', [$job['owner'], $id]);
            } catch (Throwable $error) {
                delete_option(self::background_key($id));
                throw $error;
            }
            return self::background_status($input);
        } finally {
            LSE_Locks::release($lease);
        }
    }

    public static function recover_worker($owner, $id)
    {
        $queue = get_option(self::background_key($id));
        if (in_array($queue['phase'] ?? '', ['queued', 'running'], true)) {
            wp_schedule_single_event(time(), 'lse_import_work', [$owner, $id]);
        }
    }

    public static function background_status($input)
    {
        $job = self::load($input['job'] ?? '');
        $queue = get_option(self::background_key($job['id']));
        if (!is_array($queue)) {
            return ['phase' => ''];
        }
        $timing = isset($queue['wait_ms'])
            ? ['wait_ms' => $queue['wait_ms']]
            : [];
        $stream = isset($queue['sealed']) ? ['sealed' => $queue['sealed']] : [];
        return $stream +
            $timing + [
                'phase' => $queue['phase'],
                'position' => $queue['position'],
                'total' => count($queue['keys']),
                'error' => $queue['error'],
                'events' => $queue['events'] ?? [],
            ];
    }

    public static function background_decide($input)
    {
        $id = $input['job'] ?? '';
        $lease = self::background_lease($id);
        try {
            $job = self::load($id);
            $queue = get_option(self::background_key($id));
            if (!is_array($queue) || $queue['phase'] !== 'paused') {
                throw new RuntimeException(
                    'This background import is no longer paused.',
                );
            }
            $key = $queue['keys'][$queue['position']] ?? '';
            $decision = $input['decision'] ?? '';
            if ($decision === 'skip' && $key) {
                $issue = $queue['error']['error'] ?? [];
                if (
                    ($issue['skip']['kind'] ?? '') === 'css' &&
                    !empty($issue['skip']['id'])
                ) {
                    $page = LSE_Spool::read('import-' . $id, $key);
                    if (!is_array($page)) {
                        throw new RuntimeException(
                            'The saved page preparation is missing.',
                        );
                    }
                    $page['skip_css'][] = $issue['skip']['id'];
                    LSE_Spool::write('import-' . $id, $key, $page);
                } else {
                    self::skip_page([
                        'job' => $id,
                        'key' => $key,
                        'reason' => $queue['error']['message'],
                    ]);
                    ++$queue['position'];
                }
            } elseif ($decision !== 'retry') {
                throw new RuntimeException('Choose Retry to continue.');
            }
            self::background_event(
                $queue,
                $decision === 'skip'
                    ? 'Skipped the reported item.'
                    : 'Retried the background import.',
                $key,
            );
            $queue['attempts'] = 0;
            $queue['error'] = null;
            $queue['phase'] = 'queued';
            $queue['wait_started_ms'] = LSE_Import_Timing::now();
            LSE_Spool::schedule('lse_import_work', [$job['owner'], $id]);
            update_option(self::background_key($id), $queue, false);
            return self::background_status($input);
        } finally {
            LSE_Locks::release($lease);
        }
    }

    private static function background_event(&$queue, $message, $key)
    {
        $queue['events'][] =
            gmdate('c') .
            '  ' .
            ($key ? $key . ' · ' : '') .
            sanitize_text_field(LSE_Import_Error::clip($message, 1500));
        $queue['events'] = array_slice($queue['events'], -50);
    }

    public static function background_work($owner, $id)
    {
        LSE_Spool::as_owner($owner, static function () use ($owner, $id) {
            $until = microtime(true) + self::batch_seconds() / 2;
            $limit = wp_convert_hr_to_bytes(ini_get('memory_limit'));
            $start_memory = memory_get_usage(true);
            for ($step = 0; $step < 3; ++$step) {
                if (
                    !self::background_step(
                        $owner,
                        $id,
                        $step < 2,
                        $until,
                        $limit,
                        $start_memory,
                    )
                ) {
                    return;
                }
            }
        });
    }

    private static function background_step(
        $owner,
        $id,
        $more,
        $until,
        $limit,
        $start_memory,
    ) {
        $args = [$owner, $id];
        try {
            $lease = self::background_lease($id);
        } catch (RuntimeException $error) {
            LSE_Spool::schedule('lse_import_work', $args, 180);
            return;
        }
        try {
            // A different process may cancel or stage work between checkpoints.
            wp_cache_delete(self::background_key($id), 'options');
            wp_cache_delete(self::key($id), 'options');
            $queue = get_option(self::background_key($id));
            if (
                !is_array($queue) ||
                !in_array($queue['phase'], ['queued', 'running'], true)
            ) {
                return;
            }
            $job = self::load($id);
            if (
                in_array(
                    $job['state'],
                    ['removed', 'partly-removed', 'undone'],
                    true,
                )
            ) {
                self::background_remove($owner, $id);
                return;
            }
            $key = $queue['keys'][$queue['position']] ?? '';
            if (!empty($job['stream']['cancelled'])) {
                return;
            }
            if (!$key && isset($queue['sealed']) && !$queue['sealed']) {
                $queue['phase'] = 'waiting';
                unset($queue['wait_started_ms']);
                update_option(self::background_key($id), $queue, false);
                wp_clear_scheduled_hook('lse_import_work', $args);
                return;
            }
            $first_draft =
                $key &&
                !array_filter(
                    $job['pages'],
                    static fn($page) => $page['done'] &&
                        empty($page['skipped']),
                );
            try {
                if (isset($queue['wait_started_ms'])) {
                    $queue['wait_ms'] =
                        ($queue['wait_ms'] ?? 0) +
                        max(
                            0,
                            LSE_Import_Timing::now() -
                                $queue['wait_started_ms'],
                        );
                    unset($queue['wait_started_ms']);
                }
                if (++$queue['attempts'] > 3) {
                    throw new RuntimeException(
                        'The host stopped processing this step repeatedly.',
                    );
                }
                $queue['phase'] = 'running';
                update_option(self::background_key($id), $queue, false);
                // Leave a retry if PHP stops before saving the result.
                LSE_Spool::schedule('lse_import_work', $args, 180);
                if ($key) {
                    $page = LSE_Spool::read('import-' . $id, $key);
                    if (!is_array($page)) {
                        throw new RuntimeException(
                            'The prepared page is no longer available.',
                        );
                    }
                    self::page($page + ['compact' => true]);
                    ++$queue['position'];
                } else {
                    $result = self::finish([
                        'job' => $id,
                        'compact' => true,
                        'worker' => true,
                    ]);
                    if ($result['state'] === 'ready') {
                        $queue['phase'] = 'ready';
                    }
                }
                $queue['attempts'] = 0;
            } catch (Throwable $error) {
                $queue['phase'] = 'paused';
                self::background_event($queue, $error->getMessage(), $key);
                $queue['error'] = LSE_Import_Error::response(
                    $error,
                    $key ? 'background_page' : 'background_finish',
                    ['key' => $key],
                );
            }
            if (
                $queue['phase'] === 'running' &&
                isset($queue['sealed']) &&
                !$queue['sealed'] &&
                $queue['position'] >= count($queue['keys'])
            ) {
                $queue['phase'] = 'waiting';
            }
            if ($queue['phase'] === 'running') {
                $queue['wait_started_ms'] = LSE_Import_Timing::now();
            }
            update_option(self::background_key($id), $queue, false);
            // Keep the watchdog across inline checkpoints. The lease is released
            // before the next read so staging, cancellation and editor requests can progress.
            if (
                $queue['phase'] === 'running' &&
                !$first_draft &&
                $more &&
                microtime(true) < $until &&
                ($limit <= 0 ||
                    memory_get_usage(true) +
                        max(
                            16 * MB_IN_BYTES,
                            memory_get_usage(true) - $start_memory,
                        ) <
                        $limit)
            ) {
                return true;
            }
            wp_clear_scheduled_hook('lse_import_work', $args);
            if ($queue['phase'] === 'ready') {
                LSE_Spool::remove('import-' . $id);
            } elseif ($queue['phase'] === 'running') {
                LSE_Spool::schedule('lse_import_work', $args);
            }
        } finally {
            LSE_Locks::release($lease);
        }
    }

    public static function background_prune($owner, $id)
    {
        $lease = self::background_lease($id);
        try {
            if (!get_option(self::background_key($id))) {
                LSE_Spool::remove('import-' . $id);
            }
        } finally {
            LSE_Locks::release($lease);
        }
    }

    private static function background_remove($owner, $id)
    {
        wp_clear_scheduled_hook('lse_import_work', [$owner, $id]);
        wp_clear_scheduled_hook('lse_import_prune', [$owner, $id]);
        delete_option(self::background_key($id));
        LSE_Spool::remove('import-' . $id);
    }
}
