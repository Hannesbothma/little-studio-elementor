<?php
if (!defined('ABSPATH')) {
    exit();
}

trait LSE_Streaming_Import
{
    // The owner and capture identify this import even after another import becomes "last".
    public static function stream_prepare($input)
    {
        $capture = $input['capture_id'] ?? '';
        if (
            !is_string($capture) ||
            !preg_match('/^[a-f0-9]{32}$/D', $capture) ||
            ($input['converter_version'] ?? '') !== LSE_CONVERTER_VERSION ||
            !empty($input['target_job'])
        ) {
            throw new RuntimeException(
                'Invalid capture or converter identity for this website import.',
            );
        }
        $fingerprint = hash(
            'sha256',
            'lse-stream:' . get_current_user_id() . ':' . $capture,
        );
        $id = substr($fingerprint, 0, 32);
        $lease = self::background_lease($id);
        try {
            $lock = self::lock($id);
            try {
                if (!get_option(self::key($id))) {
                    if (get_transient(self::key($id) . '_capture_closed')) {
                        throw new RuntimeException(
                            'This capture was cancelled or replaced. Start from the current website scan.',
                        );
                    }
                    $input['fingerprint'] = $fingerprint;
                    self::begin($input, $id);
                }
                $job = self::load($id);
                if (($job['stream']['capture_id'] ?? '') !== $capture) {
                    throw new RuntimeException(
                        'This job does not match the capture.',
                    );
                }
                if (
                    $job['state'] !== 'importing' ||
                    $job['stream']['sealed'] ||
                    $job['stream']['cancelled']
                ) {
                    return self::status(['job' => $id]);
                }
                if (!get_option(self::background_key($id))) {
                    update_option(
                        self::background_key($id),
                        [
                            'phase' => 'waiting',
                            'sealed' => false,
                            'keys' => [],
                            'position' => 0,
                            'attempts' => 0,
                            'error' => null,
                            'events' => [],
                            'wait_ms' => 0,
                        ],
                        false,
                    );
                }
                self::append_inventory($job, $input);
                LSE_Spool::schedule(
                    'lse_import_prune',
                    [$job['owner'], $id],
                    WEEK_IN_SECONDS,
                );
            } finally {
                self::unlock($lock);
            }
        } finally {
            LSE_Locks::release($lease);
        }
        return self::status(['job' => $id]);
    }

    // Checkpoint before inserting a streamed draft. Its immutable GUID is written in the
    // post row, so a retry can recover a stop between insertion and either metadata write.
    private static function reserve_draft(&$job, $page)
    {
        $fields = [
            'post_type' => 'page',
            'post_status' => 'draft',
            'post_title' => self::text($page['title'] ?? 'Untitled page'),
            'post_name' => sanitize_title($page['slug'] ?? $page['title']),
            'post_author' => $job['owner'],
            'comment_status' => 'closed',
            'page_template' => $job['layout'],
        ];
        $post = 0;
        if (isset($job['stream'])) {
            $fields['guid'] =
                'urn:ls-elementor:' .
                $job['id'] .
                ':' .
                hash('sha256', $page['key']);
            if (($job['stream']['reserving']['key'] ?? null) === $page['key']) {
                global $wpdb;
                $post = (int) $wpdb->get_var(
                    $wpdb->prepare(
                        "SELECT ID FROM {$wpdb->posts} WHERE guid = %s AND post_author = %d AND post_type = 'page' LIMIT 1",
                        $fields['guid'],
                        $job['owner'],
                    ),
                );
            } else {
                $job['stream']['reserving'] = $page;
                self::store($job);
            }
        }
        if (!$post) {
            $post = wp_insert_post(wp_slash($fields), true);
            if (is_wp_error($post)) {
                throw new RuntimeException($post->get_error_message());
            }
        } elseif (
            get_post_field('post_status', $post) !== 'draft' ||
            get_post_field('post_content', $post) !== '' ||
            get_post_meta($post, '_elementor_data', true)
        ) {
            throw new RuntimeException(
                'The partially reserved draft was edited. Its content has been preserved.',
            );
        }
        update_post_meta($post, '_lse_job', $job['id']);
        update_post_meta($post, '_lse_source_key', $page['key']);
        $entry = [
            'key' => $page['key'],
            'title' => html_entity_decode(
                get_the_title($post),
                ENT_QUOTES,
                'UTF-8',
            ),
            'id' => $post,
            'source_url' => self::clean_url($page['url'] ?? ''),
            'source_slug' => (string) ($page['slug'] ?? ''),
            'source_aliases' => $page['url_aliases'],
            'parent_key' => $page['parent_key'] ?? '',
            'done' => false,
            'initial_stamp' => self::stamp($post),
            'url' => add_query_arg('page_id', $post, home_url('/')),
            'edit_url' => admin_url(
                'post.php?post=' . $post . '&action=elementor',
            ),
        ];
        if (isset($job['stream']) && $entry['parent_key']) {
            $entry['parent_pending'] = true;
        }
        $job['pages'][] = $entry;
        self::map_page($job['map'], $entry);
        unset($job['stream']['reserving']);
        self::store($job);
    }

    public static function stream_append($input)
    {
        $id = $input['job'] ?? '';
        $lease = self::background_lease($id);
        try {
            $lock = self::lock($id);
            try {
                $job = self::load($id);
                if (
                    !isset($job['stream']) ||
                    $job['state'] !== 'importing' ||
                    $job['stream']['sealed'] ||
                    $job['stream']['cancelled']
                ) {
                    throw new RuntimeException(
                        'This import no longer accepts additional pages.',
                    );
                }
                self::append_inventory($job, $input);
            } finally {
                self::unlock($lock);
            }
        } finally {
            LSE_Locks::release($lease);
        }
        if (!empty($input['compact'])) {
            return [
                'id' => $id,
                'state' => $job['state'],
                'accepted' => count($input['pages'] ?? []),
            ];
        }
        return self::status(['job' => $id]);
    }

    private static function append_inventory(&$job, $input)
    {
        if (
            !is_array($input['pages'] ?? []) ||
            !is_int($input['inventory_revision'] ?? 0) ||
            ($input['inventory_revision'] ?? 0) < 0
        ) {
            throw new RuntimeException('Invalid streaming inventory.');
        }
        if (isset($job['stream']['reserving'])) {
            self::reserve_draft($job, $job['stream']['reserving']);
        }
        $revision = $input['inventory_revision'] ?? 0;
        $current = $revision >= ($job['stream']['revision'] ?? 0);
        $site = $current ? $input['site'] ?? $job['site'] : $job['site'];
        $inventory = [];
        foreach ($job['pages'] as $page) {
            $inventory[$page['key']] = [
                'key' => $page['key'],
                'title' => $page['title'],
                'slug' => $page['source_slug'],
                'url' => $page['source_url'],
                'url_aliases' => $page['source_aliases'],
                'parent_key' => $page['parent_key'],
            ];
        }
        $incoming = [];
        foreach ($input['pages'] ?? [] as $page) {
            $key = is_array($page) ? self::text($page['key'] ?? '', 100) : '';
            if (!$key || $key !== $page['key'] || isset($incoming[$key])) {
                throw new RuntimeException(
                    'Streamed page keys must be unique plain text.',
                );
            }
            $incoming[$key] = true;
            if (isset($inventory[$key])) {
                if (
                    self::clean_url($page['url'] ?? '') !==
                    $inventory[$key]['url']
                ) {
                    throw new RuntimeException(
                        'A streamed page key was already reserved for a different URL.',
                    );
                }
                $inventory[$key]['url_aliases'] = array_values(
                    array_unique(
                        array_merge(
                            $inventory[$key]['url_aliases'],
                            self::source_aliases($page),
                        ),
                    ),
                );
                if ($current && isset($page['parent_key'])) {
                    $inventory[$key]['parent_key'] = $page['parent_key'];
                }
            } else {
                $inventory[$key] = $page;
            }
        }
        $pages = self::validated_inventory(array_values($inventory), $site);
        $capture =
            $current && array_key_exists('capture', $input)
                ? self::capture_report($input['capture'])
                : $job['capture'];
        $ids = array_column($job['pages'], 'id', 'key');
        foreach ($pages as $page) {
            if (!isset($ids[$page['key']])) {
                self::reserve_draft($job, $page);
            }
        }
        $ids = array_column($job['pages'], 'id', 'key');
        foreach ($job['pages'] as &$saved) {
            $page = $inventory[$saved['key']];
            $saved['source_aliases'] = self::source_aliases($page);
            self::map_page($job['map'], $saved);
            $parent = $page['parent_key'] ?? '';
            $parent_id = $ids[$parent] ?? 0;
            if (
                ($saved['parent_key'] !== $parent ||
                    !empty($saved['parent_pending'])) &&
                ((int) wp_get_post_parent_id($saved['id'])) !== (int) $parent_id
            ) {
                $stamp_key = $saved['done'] ? 'stamp' : 'initial_stamp';
                if (
                    !hash_equals($saved[$stamp_key], self::stamp($saved['id']))
                ) {
                    throw new RuntimeException(
                        'The draft hierarchy changed during import. Its edits were preserved.',
                    );
                }
                $updated = wp_update_post(
                    ['ID' => $saved['id'], 'post_parent' => $parent_id],
                    true,
                );
                if (is_wp_error($updated)) {
                    throw new RuntimeException($updated->get_error_message());
                }
                $saved[$stamp_key] = self::stamp($saved['id']);
            }
            $saved['parent_key'] = $parent;
            unset($saved['parent_pending']);
        }
        unset($saved);
        $job['stream']['revision'] = max(
            $revision,
            $job['stream']['revision'] ?? 0,
        );
        $job['site'] = $site;
        $job['capture'] = $capture;
        if (
            $current &&
            isset($job['timing']) &&
            is_array($input['timing'] ?? null)
        ) {
            $timing = LSE_Import_Timing::start($input);
            $job['timing']['capture'] =
                $timing['capture'] + $job['timing']['capture'];
            if (isset($timing['packaging_ms'])) {
                $job['timing']['packaging_ms'] = max(
                    $timing['packaging_ms'],
                    $job['timing']['packaging_ms'] ?? 0,
                );
            }
        }
        LSE_Import_Timing::merge_browser(
            $job,
            $input['browser_timing'] ?? null,
        );
        self::store($job);
    }

    public static function stream_seal($input)
    {
        $id = $input['job'] ?? '';
        $lease = self::background_lease($id);
        try {
            $lock = self::lock($id);
            try {
                $job = self::load($id);
                $queue = get_option(self::background_key($id));
                if (
                    !isset($job['stream'], $queue['sealed']) ||
                    $job['stream']['cancelled'] ||
                    !in_array(
                        $job['state'],
                        ['importing', 'finishing', 'ready'],
                        true,
                    )
                ) {
                    throw new RuntimeException('This import cannot be sealed.');
                }
                if (!$queue['sealed']) {
                    foreach ($job['pages'] as $page) {
                        if (
                            !$page['done'] &&
                            empty($page['skipped']) &&
                            !in_array($page['key'], $queue['keys'], true)
                        ) {
                            throw new RuntimeException(
                                'Some pages are still being prepared.',
                            );
                        }
                    }
                    $queue['sealed'] = true;
                }
                self::wake_stream($job, $queue);
                $job['stream']['sealed'] = true;
                LSE_Import_Timing::merge_browser(
                    $job,
                    $input['browser_timing'] ?? null,
                );
                self::store($job);
            } finally {
                self::unlock($lock);
            }
            return self::background_status(['job' => $id]);
        } finally {
            LSE_Locks::release($lease);
        }
    }

    private static function wake_stream($job, &$queue)
    {
        if ($queue['phase'] === 'waiting') {
            $queue['phase'] = 'queued';
            $queue['wait_started_ms'] = LSE_Import_Timing::now();
        }
        update_option(self::background_key($job['id']), $queue, false);
        if (in_array($queue['phase'], ['queued', 'running'], true)) {
            LSE_Spool::schedule('lse_import_work', [$job['owner'], $job['id']]);
        }
    }

    public static function cancel_open_capture($capture)
    {
        $id = substr(
            hash(
                'sha256',
                'lse-stream:' . get_current_user_id() . ':' . $capture,
            ),
            0,
            32,
        );
        self::cancel_stream($id, $capture);
    }

    public static function stream_cancel($input)
    {
        return self::cancel_stream($input['job'] ?? '');
    }

    private static function cancel_stream($id, $open_capture = null)
    {
        $lease = self::background_lease($id);
        try {
            $lock = self::lock($id);
            try {
                if ($open_capture !== null) {
                    // Serialize closing the capture and allocating its first draft.
                    // The marker outlives both browser recovery and the delivery spool.
                    set_transient(
                        self::key($id) . '_capture_closed',
                        true,
                        WEEK_IN_SECONDS,
                    );
                    if (!get_option(self::key($id))) {
                        return ['cancelled' => false];
                    }
                }
                $job = self::load($id);
                if (
                    $open_capture !== null &&
                    (($job['stream']['capture_id'] ?? '') !== $open_capture ||
                        !empty($job['stream']['sealed']) ||
                        !empty($job['stream']['cancelled']) ||
                        $job['state'] !== 'importing')
                ) {
                    return ['cancelled' => false];
                }
                if (
                    !isset($job['stream']) ||
                    !in_array(
                        $job['state'],
                        ['importing', 'finishing', 'interrupted'],
                        true,
                    )
                ) {
                    throw new RuntimeException(
                        'This import cannot be cancelled.',
                    );
                }
                $job['stream']['cancelled'] = true;
                $job['state'] = 'interrupted';
                self::store($job);
                $queue = get_option(self::background_key($id), []);
                $queue['phase'] = 'cancelled';
                update_option(self::background_key($id), $queue, false);
                wp_clear_scheduled_hook('lse_import_work', [
                    $job['owner'],
                    $id,
                ]);
                wp_clear_scheduled_hook('lse_import_prune', [
                    $job['owner'],
                    $id,
                ]);
                LSE_Spool::remove('import-' . $id);
            } finally {
                self::unlock($lock);
            }
            return self::background_status(['job' => $id]);
        } finally {
            LSE_Locks::release($lease);
        }
    }
}
