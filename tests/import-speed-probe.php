<?php
// Test-only mu-plugin for a disposable, single-user benchmark site.
if (!defined('ABSPATH')) {
    exit;
}
add_action('wp_ajax_lse_speed_progress', static function () {
    check_ajax_referer('lse_import', 'nonce');
    if (!current_user_can('manage_options')) {
        wp_send_json_error('No benchmark access', 403);
    }
    $input = json_decode(wp_unslash($_POST['payload'] ?? '{}'), true);
    $id = $input['job'] ?? '';
    if (!preg_match('/^[a-f0-9]{32}$/D', $id)) {
        wp_send_json_error('Invalid job ID', 400);
    }
    $job = get_option('_lse_job_' . $id, []);
    if ((int) ($job['owner'] ?? 0) !== get_current_user_id()) {
        wp_send_json_error('Unknown benchmark job', 404);
    }
    $saved = array_values(array_filter($job['pages'], static fn($page) => !empty($page['done'])));
    $queue = LSE_Importer::background_status(['job' => $id]);
    if (($queue['phase'] ?? '') === 'paused') {
        wp_send_json_error(['saved' => count($saved), 'pages' => count($job['pages']), 'failure' => $queue['error']]);
    }
    $first = $saved[0] ?? null;
    wp_send_json_success([
        'state' => $job['state'],
        'saved' => count($saved),
        'pages' => count($job['pages']),
        'first' => $first ? ['id' => $first['id'], 'edit_url' => $first['edit_url']] : null,
    ]);
});

// Optional HTTP replay. Real capture discovery and batching still execute; only
// the public fetch response is frozen. URLs outside the captured set return 404.
add_filter('pre_http_request', static function ($existing, $args, $url) {
    if ($existing !== false || !str_starts_with($args['user-agent'] ?? '', 'LittleStudioCapture/')) {
        return $existing;
    }
    $directory = '/tmp/lse-speed-http';
    if (!is_file($directory . '/index.json')) {
        return $existing;
    }
    static $records;
    $records ??= json_decode(file_get_contents($directory . '/index.json'), true);
    $item = $records[$url] ?? null;
    if (!empty($item['location'])) {
        $response = [302, ['location' => $item['location']], ''];
    } elseif ($item) {
        $response = [200, ['content-type' => $item['type']], file_get_contents($directory . '/' . $item['file'])];
    } else {
        $response = [404, ['content-type' => 'text/html'], 'Missing frozen fixture response'];
    }
    return ['headers' => $response[1], 'body' => $response[2], 'response' => ['code' => $response[0], 'message' => ''], 'cookies' => []];
}, 5, 3);
