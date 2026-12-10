<?php
if (!defined('ABSPATH')) {
    exit();
}

trait LSE_Stream_Links
{
    private static function stream_source_link($value, $base)
    {
        if (!is_string($value) || $value === '' || $value[0] === '#') {
            return '';
        }
        $url = LSE_Capture::url($value, $base);
        $origin = static fn($url) => strtolower(
            (string) wp_parse_url($url, PHP_URL_SCHEME) .
                '://' .
                (string) wp_parse_url($url, PHP_URL_HOST),
        ) .
            (wp_parse_url($url, PHP_URL_PORT)
                ? ':' . wp_parse_url($url, PHP_URL_PORT)
                : '');
        return $url && $origin($url) === $origin($base) ? $url : '';
    }

    public static function stream_targets($job)
    {
        $done = array_values(
            array_filter(
                $job['pages'],
                static fn($page) => $page['done'] && empty($page['skipped']),
            ),
        );
        $available = [];
        foreach (array_chunk(array_column($done, 'id'), 200) as $ids) {
            $found = get_posts([
                'post_type' => 'page',
                'post__in' => $ids,
                'post_status' => ['draft', 'publish'],
                'fields' => 'ids',
                'numberposts' => -1,
                'orderby' => 'none',
            ]);
            $available += array_fill_keys($found, true);
        }
        return self::stream_url_index($job['pages'], $available);
    }

    private static function stream_url_index($pages, $available = null)
    {
        $targets = [];
        foreach ($pages as $page) {
            $include =
                $available === null
                    ? $page['done'] && empty($page['skipped'])
                    : isset($available[$page['id']]);
            foreach (
                array_merge(
                    [$page['source_url']],
                    $page['source_aliases'] ?? [],
                )
                as $source
            ) {
                $url = LSE_Capture::url($source);
                if ($url) {
                    $targets[$url] = $include ? $page['url'] : false;
                }
            }
        }
        return $targets;
    }

    // The sealed inventory is immutable. The status of each referenced target is
    // still checked in the current request, so trashing a page takes effect immediately.
    private static function final_stream_index($job)
    {
        $key = 'lse_stream_index_' . $job['id'];
        $index = get_transient($key);
        if (!is_array($index)) {
            $index = self::stream_url_index($job['pages']);
            set_transient($key, $index, HOUR_IN_SECONDS);
        }
        return $index;
    }

    private static function eligible_stream_destination(
        $destination,
        $job_id,
        $public,
    ) {
        wp_parse_str(
            (string) wp_parse_url($destination, PHP_URL_QUERY),
            $query,
        );
        $target = (int) ($query['page_id'] ?? 0);
        if (
            !$target ||
            get_post_type($target) !== 'page' ||
            get_post_meta($target, '_lse_job', true) !== $job_id
        ) {
            return false;
        }
        $status = get_post_status($target);
        return $status === 'publish' ||
            (!$public &&
                $status === 'draft' &&
                current_user_can('edit_post', $target));
    }

    // A source query may carry tracking or interface state. WordPress routing
    // arguments would instead select a different destination post or endpoint.
    public static function stream_destination($source, $value, $targets)
    {
        [$path, $query] = array_pad(explode('?', $source, 2), 2, '');
        $target = $targets[$source] ?? ($targets[$path] ?? false);
        if (!$target) {
            return false;
        }
        $reserved = array_fill_keys(
            array_merge($GLOBALS['wp']->public_query_vars, ['page_id']),
            true,
        );
        foreach (explode('&', $query) as $part) {
            $key = urldecode(explode('=', $part, 2)[0]);
            $key = explode('[', $key, 2)[0];
            if ($part !== '' && !isset($reserved[$key])) {
                $target .= (str_contains($target, '?') ? '&' : '?') . $part;
            }
        }
        return $target . (strstr($value, '#') ?: '');
    }

    // Walk confirmed navigation controls and individual anchor href attributes.
    // JSON objects stay objects; repeater item IDs survive editor reordering.
    private static function walk_stream_links($nodes, $menus, $visit)
    {
        foreach ($nodes as $node) {
            if (!is_object($node) || empty($node->id)) {
                continue;
            }
            $walk = static function (&$value, $path, $field = '') use (
                &$walk,
                $visit,
                $node,
                $menus,
            ) {
                if (is_array($value) || is_object($value)) {
                    foreach ($value as $key => &$child) {
                        $segment =
                            is_int($key) &&
                            is_object($child) &&
                            isset($child->_id)
                                ? ['item' => $child->_id]
                                : $key;
                        $walk($child, [...$path, $segment], (string) $key);
                    }
                    unset($child);
                    return;
                }
                $position = static fn($suffix) => wp_json_encode([
                    $node->id,
                    $node->widgetType ?? '',
                    $path,
                    $suffix,
                ]);
                if (
                    $field === 'menu' &&
                    count($path) === 1 &&
                    isset($menus[$node->id]) &&
                    is_scalar($value)
                ) {
                    $value = $visit($position('menu'), 'menu', $value);
                    return;
                }
                if (!is_string($value) || $value === '') {
                    return;
                }
                $parent = $path[count($path) - 2] ?? '';
                if (
                    $field === 'href' ||
                    ($field === 'url' &&
                        is_string($parent) &&
                        preg_match(
                            '/(?:link|url|href|redirect|website)/i',
                            $parent,
                        ))
                ) {
                    $value = $visit($position('url'), 'url', $value);
                    return;
                }
                if (
                    stripos($value, 'href') === false ||
                    !preg_match('/<(?:a|area)\b/i', $value)
                ) {
                    return;
                }
                $tags = new WP_HTML_Tag_Processor($value);
                $index = 0;
                while ($tags->next_tag()) {
                    if (!in_array($tags->get_tag(), ['A', 'AREA'], true)) {
                        continue;
                    }
                    $key = $position(['href', $index++]);
                    $href = $tags->get_attribute('href');
                    if (is_string($href)) {
                        $replacement = $visit($key, 'url', $href);
                        if ($href !== $replacement) {
                            $tags->set_attribute('href', $replacement);
                        }
                    }
                }
                $value = $tags->get_updated_html();
            };
            if (isset($node->settings)) {
                $walk($node->settings, []);
            }
            if (!empty($node->elements) && is_array($node->elements)) {
                self::walk_stream_links($node->elements, $menus, $visit);
            }
        }
    }

    private static function record_stream_links($id, $page, $input)
    {
        $menus = [];
        $find_menus = static function ($nodes) use (&$find_menus, &$menus) {
            foreach ($nodes as $node) {
                if (
                    ($node['widgetType'] ?? '') === 'nav-menu' &&
                    ($node['settings']['lse_imported_menu'] ?? '') === 'yes'
                ) {
                    $menus[$node['id']] = true;
                }
                $find_menus($node['elements'] ?? []);
            }
        };
        $find_menus($input);
        $records = [];
        $tree = json_decode(get_post_meta($id, '_elementor_data', true));
        self::walk_stream_links(
            is_array($tree) ? $tree : [],
            $menus,
            static function ($key, $kind, $value) use (&$records, $page) {
                if (
                    $kind === 'menu' ||
                    self::stream_source_link($value, $page['source_url'])
                ) {
                    $records[$key] = hash('sha256', wp_json_encode($value));
                }
                return $value;
            },
        );
        update_post_meta(
            $id,
            '_lse_stream_links',
            wp_slash(['fields' => $records, 'menus' => $menus]),
        );
        return count($records);
    }

    private static function finish_stream_links(&$job, $index, $review)
    {
        $page = &$job['pages'][$index];
        clean_post_cache($page['id']);
        if (
            !empty($review['expected_stamp']) &&
            hash_equals($review['expected_stamp'], self::stamp($page['id']))
        ) {
            $page['stamp'] = $review['expected_stamp'];
        }
        foreach ($review['notes'] ?? [] as $note) {
            $job['reports'][$page['key']]['warnings'][] = $note;
        }
        $page['links_reviewed'] = true;
        $job['reports'][$page['key']]['stream_links'] = $review['counts'] ?? [];
        self::store($job);
        delete_post_meta($page['id'], '_lse_stream_link_commit');
    }

    private static function reconcile_stream_page(&$job)
    {
        if (empty($job['stream']['final_menu_ready'])) {
            LSE_Navigation::ensure($job, static function ($state) {
                self::store($state);
            });
            $job['stream']['final_menu_ready'] = true;
            self::store($job);
        }
        foreach ($job['pages'] as $index => $page) {
            if (!$page['done'] || !empty($page['links_reviewed'])) {
                continue;
            }
            $id = $page['id'];
            if (($page['stream_link_count'] ?? null) === 0) {
                $job['pages'][$index]['links_reviewed'] = true;
                continue;
            }
            $owned = get_post_meta($id, '_lse_stream_links', true);
            $fields = $owned['fields'] ?? [];
            if (!$fields) {
                self::finish_stream_links($job, $index, [
                    'notes' => [
                        'The saved navigation field fingerprints were unavailable. The draft was preserved.',
                    ],
                ]);
                return true;
            }
            $raw = get_post_meta($id, '_elementor_data', true);
            $journal = get_post_meta($id, '_lse_stream_link_commit', true);
            if (
                is_string($raw) &&
                isset($journal['after']) &&
                hash_equals($journal['after'], hash('sha256', $raw))
            ) {
                self::invalidate_stream_render($id);
                self::finish_stream_links($job, $index, $journal);
                return true;
            }
            if (
                !current_user_can('edit_post', $id) ||
                get_post_meta($id, '_lse_job', true) !== $job['id'] ||
                !in_array(get_post_status($id), ['draft', 'publish'], true)
            ) {
                self::finish_stream_links($job, $index, [
                    'counts' => ['protected' => count($fields)],
                    'notes' => [
                        'Left ' .
                        count($fields) .
                        ' imported navigation field(s) unchanged because the page is no longer an editable import page.',
                    ],
                ]);
                return true;
            }
            $tree = is_string($raw) ? json_decode($raw) : null;
            if (!is_array($tree)) {
                self::finish_stream_links($job, $index, [
                    'counts' => ['protected' => count($fields)],
                    'notes' => [
                        'The saved Elementor data changed. Its navigation fields were preserved.',
                    ],
                ]);
                return true;
            }
            $targets = self::final_stream_index($job);
            $checked_targets = [];
            $public = get_post_status($id) === 'publish';
            $counts = ['updated' => 0, 'edited' => 0, 'unresolved' => 0];
            $examples = [];
            $changes = [];
            self::walk_stream_links(
                $tree,
                $owned['menus'] ?? [],
                static function ($key, $kind, $value) use (
                    &$fields,
                    &$counts,
                    &$examples,
                    &$changes,
                    $targets,
                    &$checked_targets,
                    $public,
                    $page,
                    $job,
                ) {
                    if (!isset($fields[$key])) {
                        return $value;
                    }
                    $hash = $fields[$key];
                    unset($fields[$key]);
                    if (
                        !hash_equals(
                            $hash,
                            hash('sha256', wp_json_encode($value)),
                        )
                    ) {
                        ++$counts['edited'];
                        return $value;
                    }
                    if ($kind === 'menu') {
                        $next = empty($job['menu'])
                            ? false
                            : (is_int($value)
                                ? $job['menu']
                                : (string) $job['menu']);
                    } else {
                        $source = self::stream_source_link(
                            $value,
                            $page['source_url'],
                        );
                        $next = $source
                            ? self::stream_destination(
                                $source,
                                $value,
                                $targets,
                            )
                            : false;
                    }
                    if ($kind !== 'menu' && $next !== false) {
                        $path = explode('?', $source, 2)[0];
                        $base = $targets[$source] ?? ($targets[$path] ?? false);
                        $checked_targets[
                            $base
                        ] ??= self::eligible_stream_destination(
                            $base,
                            $job['id'],
                            $public,
                        );
                        if (!$checked_targets[$base]) {
                            $next = false;
                        }
                    }
                    if ($next === false) {
                        ++$counts['unresolved'];
                        if (count($examples) < 5) {
                            $examples[] =
                                $kind === 'menu'
                                    ? 'menu'
                                    : LSE_Import_Error::clip($value, 240);
                        }
                        return $value;
                    }
                    if ($next !== $value) {
                        ++$counts['updated'];
                        $changes[$key] = [$hash, $next, $value];
                    }
                    return $next;
                },
            );
            $counts['edited'] += count($fields);
            $notes = [];
            if ($counts['edited']) {
                $notes[] =
                    'Preserved ' .
                    $counts['edited'] .
                    ' navigation field(s) changed or removed after the draft was saved.';
            }
            if ($counts['unresolved']) {
                $notes[] =
                    'Kept the source destination for ' .
                    $counts['unresolved'] .
                    ' navigation field(s) pointing to a skipped or unconfirmed page. ' .
                    implode(', ', $examples);
            }
            $review = ['counts' => $counts, 'notes' => $notes];
            if ($counts['updated']) {
                if (self::editor_is_active($id)) {
                    self::defer_stream_links(
                        $job,
                        $index,
                        $owned['menus'] ?? [],
                        $changes,
                        $review,
                    );
                    return true;
                }
                $replacement = wp_json_encode(
                    $tree,
                    JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE,
                );
                if (!is_string($replacement)) {
                    throw new RuntimeException(
                        'Could not encode the reconciled Elementor links.',
                    );
                }
                $clean = hash_equals($page['stamp'], self::stamp($id));
                $review['expected_stamp'] = $clean
                    ? self::stamp($id, $replacement)
                    : '';
                $review['after'] = hash('sha256', $replacement);
                update_post_meta(
                    $id,
                    '_lse_stream_link_commit',
                    wp_slash($review),
                );
                $changed = self::write_stream_links($id, $raw, $replacement);
                if ($changed === false) {
                    throw new RuntimeException(
                        'WordPress could not update the saved Elementor links.',
                    );
                }
                if (!$changed) {
                    $tries = ($job['pages'][$index]['link_conflicts'] ?? 0) + 1;
                    $job['pages'][$index]['link_conflicts'] = $tries;
                    if ($tries < 3) {
                        self::store($job);
                        return true;
                    }
                    self::defer_stream_links(
                        $job,
                        $index,
                        $owned['menus'] ?? [],
                        $changes,
                        $review,
                    );
                    return true;
                } else {
                    self::invalidate_stream_render($id);
                }
            }
            self::finish_stream_links($job, $index, $review);
            return true;
        }
        return false;
    }

    // The editor may have loaded the first draft before other pages existed.
    // Apply only the still-owned fields when Elementor renders or saves that draft.
    // A later worker writes the same mappings into native data after the editor yields.
    private static function defer_stream_links(
        &$job,
        $index,
        $menus,
        $changes,
        $review,
    ) {
        $page = $job['pages'][$index];
        $id = $page['id'];
        $pending = [
            'job' => $job['id'],
            'owner' => $job['owner'],
            'menus' => $menus,
            'fields' => $changes,
        ];
        update_post_meta($id, '_lse_pending_stream_links', wp_slash($pending));
        if (
            get_post_meta($id, '_lse_pending_stream_links', true) !== $pending
        ) {
            throw new RuntimeException(
                'WordPress could not save the confirmed draft link destinations.',
            );
        }
        self::schedule_stream_links($id, $pending);
        self::invalidate_stream_render($id);
        $review['counts']['pending_native'] = count($changes);
        unset($review['expected_stamp']);
        self::finish_stream_links($job, $index, $review);
    }

    private static function schedule_stream_links($id, $pending, $delay = null)
    {
        // Account for WordPress's lock that persists after the user closes a tab.
        $delay ??= max(1, self::editor_lock_seconds($id));
        LSE_Spool::schedule(
            'lse_materialize_stream_links',
            [$pending['owner'], $pending['job'], $id],
            $delay,
        );
    }

    private static function apply_pending_links(
        $tree,
        $pending,
        &$unavailable = 0,
        $public = false,
        &$untouched = 0,
    ) {
        $eligible = [];
        $untouched = count($pending['fields']);
        self::walk_stream_links($tree, $pending['menus'], static function (
            $key,
            $kind,
            $value,
        ) use ($pending, &$eligible, &$unavailable, $public, &$untouched) {
            $change = $pending['fields'][$key] ?? null;
            if (
                !$change ||
                ($value !== $change[1] &&
                    !hash_equals(
                        $change[0],
                        hash('sha256', wp_json_encode($value)),
                    ))
            ) {
                return $value;
            }
            --$untouched;
            $destination = $change[1];
            if (!array_key_exists($destination, $eligible)) {
                if ($kind === 'menu') {
                    $eligible[$destination] = (bool) wp_get_nav_menu_object(
                        $destination,
                    );
                } else {
                    $eligible[$destination] = self::eligible_stream_destination(
                        $destination,
                        $pending['job'],
                        $public,
                    );
                }
            }
            if (!$eligible[$destination]) {
                ++$unavailable;
                return $change[2] ?? $value;
            }
            return $destination;
        });
        return $tree;
    }

    public static function projected_stream_elements($elements, $document)
    {
        $id = is_object($document) ? $document->get_main_id() : (int) $document;
        $pending = get_post_meta($id, '_lse_pending_stream_links', true);
        if (
            !$pending ||
            !is_array($elements) ||
            !in_array(get_post_status($id), ['draft', 'publish'], true) ||
            get_post_meta($id, '_lse_job', true) !== $pending['job']
        ) {
            return $elements;
        }
        // A concurrent WordPress cron write can lose a scheduled event. Repairing
        // the wake-up on a later visit leaves the document write to the worker.
        $args = [$pending['owner'], $pending['job'], $id];
        if (!wp_next_scheduled('lse_materialize_stream_links', $args)) {
            wp_schedule_single_event(
                time() + max(1, self::editor_lock_seconds($id)),
                'lse_materialize_stream_links',
                $args,
            );
        }
        $tree = json_decode(wp_json_encode($elements));
        if (!is_array($tree)) {
            return $elements;
        }
        $unavailable = 0;
        return json_decode(
            wp_json_encode(
                self::apply_pending_links(
                    $tree,
                    $pending,
                    $unavailable,
                    get_post_status($id) === 'publish',
                ),
            ),
            true,
        ) ?? $elements;
    }

    // Elementor 3.x builds the editor configuration before filtering additions.
    // Use the editor's actual document so newer autosaves keep their own edits.
    public static function legacy_stream_editor_config($config, $id)
    {
        if (!get_post_meta($id, '_lse_pending_stream_links', true)) {
            return $config;
        }
        $documents = \Elementor\Plugin::$instance->documents;
        $document = $documents->get_current();
        if (!$document || (int) $document->get_main_id() !== (int) $id) {
            $document = $documents->get_doc_or_auto_save($id);
        }
        if (!$document) {
            return $config;
        }
        $elements = $document->get_elements_data();
        $projected = self::projected_stream_elements($elements, $document);
        if ($elements !== $projected) {
            $config['elements'] = array_replace_recursive(
                $document->get_elements_raw_data($projected, true),
                $config['elements'] ?? [],
            );
        }
        return $config;
    }

    public static function stream_status_changed($next, $previous, $post)
    {
        if ($next === $previous || $post->post_type !== 'page') {
            return;
        }
        if (get_post_meta($post->ID, '_lse_pending_stream_links', true)) {
            self::invalidate_stream_render($post->ID);
        }
    }

    // Admin polling also advances one unlocked page on hosts without a running WP-Cron.
    private static function navigation_progress($job)
    {
        $pending = 0;
        $candidate = 0;
        foreach ($job['pages'] as $page) {
            $count =
                $job['reports'][$page['key']]['stream_links'][
                    'pending_native'
                ] ?? 0;
            $pending += $count;
            if ($count && !$candidate && !self::editor_is_active($page['id'])) {
                $candidate = $page['id'];
            }
        }
        if ($pending && $candidate && $job['state'] === 'ready') {
            self::materialize_stream_links(
                $job['owner'],
                $job['id'],
                $candidate,
            );
            $latest = self::load($job['id']);
            $pending = array_sum(
                array_map(
                    static fn($report) => $report['stream_links'][
                        'pending_native'
                    ] ?? 0,
                    $latest['reports'] ?? [],
                ),
            );
        }
        return ['pending' => $pending];
    }

    public static function project_stream_save($data, $document)
    {
        if (isset($data['elements'])) {
            $data['elements'] = self::projected_stream_elements(
                $data['elements'],
                $document,
            );
        }
        return $data;
    }

    public static function materialize_stream_links($owner, $job_id, $id)
    {
        LSE_Spool::as_owner($owner, static function () use ($job_id, $id) {
            $pending = get_post_meta($id, '_lse_pending_stream_links', true);
            if ($pending && $pending['job'] !== $job_id) {
                return;
            }
            try {
                $lease = self::lock($job_id);
            } catch (RuntimeException $e) {
                if ($pending) {
                    self::schedule_stream_links($id, $pending, 10);
                }
                return;
            }
            try {
                if (!get_option(self::key($job_id))) {
                    delete_post_meta($id, '_lse_pending_stream_links');
                    return;
                }
                $job = self::load($job_id);
                $index = array_search(
                    $id,
                    array_column($job['pages'], 'id'),
                    true,
                );
                if (
                    $index === false ||
                    !in_array($job['state'], ['finishing', 'ready'], true)
                ) {
                    delete_post_meta($id, '_lse_pending_stream_links');
                    return;
                }
                $report = &$job['reports'][$job['pages'][$index]['key']];
                if (empty($report['stream_links']['pending_native'])) {
                    // Recovery after PHP stopped between the report checkpoint and cleanup.
                    delete_post_meta($id, '_lse_pending_stream_links');
                    return;
                }
                $raw = get_post_meta($id, '_elementor_data', true);
                $tree = is_string($raw) ? json_decode($raw) : null;
                if (
                    !$pending ||
                    get_post_meta($id, '_lse_job', true) !== $job_id ||
                    !in_array(
                        get_post_status($id),
                        ['draft', 'publish'],
                        true,
                    ) ||
                    !current_user_can('edit_post', $id) ||
                    !is_array($tree)
                ) {
                    $protected = $report['stream_links']['pending_native'];
                    $report['stream_links']['pending_native'] = 0;
                    $report['stream_links']['updated'] -= $protected;
                    $report['stream_links']['protected'] = $protected;
                    if (isset($job['timing'])) {
                        $job['timing'][
                            'navigation_completed_ms'
                        ] = LSE_Import_Timing::now();
                    }
                    $report['warnings'][] =
                        'The saved page, navigation checkpoint or permission to update it is unavailable. Its navigation fields were left as stored.';
                    self::store($job);
                    delete_post_meta($id, '_lse_pending_stream_links');
                    return;
                }
                if (self::editor_is_active($id)) {
                    self::schedule_stream_links($id, $pending);
                    return;
                }
                // Leave a retry before the database write in case the host stops PHP.
                self::schedule_stream_links($id, $pending, 30);
                $original = wp_json_encode($tree);
                $unavailable = 0;
                $untouched = 0;
                $tree = self::apply_pending_links(
                    $tree,
                    $pending,
                    $unavailable,
                    get_post_status($id) === 'publish',
                    $untouched,
                );
                if ($original !== wp_json_encode($tree)) {
                    $replacement = wp_json_encode(
                        $tree,
                        JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE,
                    );
                    $clean = hash_equals(
                        $job['pages'][$index]['stamp'],
                        self::stamp($id, $raw),
                    );
                    if (!is_string($replacement)) {
                        return;
                    }
                    $pending['expected_stamp'] = $clean
                        ? self::stamp($id, $replacement)
                        : '';
                    update_post_meta(
                        $id,
                        '_lse_pending_stream_links',
                        wp_slash($pending),
                    );
                    if (!self::write_stream_links($id, $raw, $replacement)) {
                        return;
                    }
                }
                if (
                    !empty($pending['expected_stamp']) &&
                    hash_equals($pending['expected_stamp'], self::stamp($id))
                ) {
                    $job['pages'][$index]['stamp'] = $pending['expected_stamp'];
                }
                self::invalidate_stream_render($id);
                $report['stream_links']['pending_native'] = 0;
                if (isset($job['timing'])) {
                    $job['timing'][
                        'navigation_completed_ms'
                    ] = LSE_Import_Timing::now();
                }
                if ($untouched) {
                    $report['stream_links']['updated'] -= $untouched;
                    $report['stream_links']['edited'] += $untouched;
                    $report['warnings'][] =
                        $untouched .
                        ' navigation field(s) were edited or removed before the final save. Those edits were preserved.';
                }
                if ($unavailable) {
                    $report['stream_links']['updated'] -= $unavailable;
                    $report['stream_links']['unresolved'] += $unavailable;
                    $report['warnings'][] =
                        $unavailable .
                        ' confirmed navigation field(s) kept their source destinations because the target became unavailable.';
                }
                self::store($job);
                delete_post_meta($id, '_lse_pending_stream_links');
                wp_clear_scheduled_hook('lse_materialize_stream_links', [
                    $pending['owner'],
                    $job_id,
                    $id,
                ]);
            } finally {
                self::unlock($lease);
            }
        });
    }

    private static function write_stream_links($id, $raw, $replacement)
    {
        wp_cache_delete($id, 'post_meta');
        global $wpdb;
        $changed = self::editor_is_active($id)
            ? 0
            : $wpdb->query(
                $wpdb->prepare(
                    "UPDATE {$wpdb->postmeta} SET meta_value = %s WHERE post_id = %d AND meta_key = '_elementor_data' AND HEX(meta_value) = HEX(%s)",
                    $replacement,
                    $id,
                    $raw,
                ),
            );
        wp_cache_delete($id, 'post_meta');
        return $changed;
    }

    private static function invalidate_stream_render($id)
    {
        delete_post_meta($id, '_elementor_element_cache');
        self::invalidate_css($id);
    }
}
