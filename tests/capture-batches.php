<?php
// In-memory WordPress state for fetch-validation.mjs. The capture, prefetch
// and journal implementations run unchanged, including partial batch replay.
const HOUR_IN_SECONDS = 3600;
const MB_IN_BYTES = 1048576;

class LSE_Importer
{
    public static function batch_seconds()
    {
        return 30;
    }
}
class LSE_Locks
{
    public static function acquire($key, $ttl)
    {
        return $key;
    }
    public static function release($key) {}
}
function get_current_user_id()
{
    return 1;
}
function get_user_meta(...$args)
{
    return null;
}
function update_user_meta(...$args) {}
function get_transient($key)
{
    return $GLOBALS['store'][$key] ?? false;
}
function set_transient($key, $value, $ttl)
{
    $GLOBALS['store'][$key] = $value;
}
function wp_http_validate_url($url)
{
    return parse_url($url, PHP_URL_HOST) === '93.184.216.34';
}
function wp_tempnam($base)
{
    return tempnam('/tmp', $base);
}
function wp_json_encode($value)
{
    return json_encode($value, JSON_THROW_ON_ERROR);
}
function wp_schedule_single_event(...$args) {}
function is_wp_error($response)
{
    return $response instanceof WP_Error;
}
function wp_remote_retrieve_response_code($response)
{
    return $response['response']['code'];
}
function wp_remote_retrieve_body($response)
{
    return $response['body'];
}
function wp_remote_retrieve_header($response, $name)
{
    return $response['headers'][$name] ?? '';
}
function wp_strip_all_tags($text)
{
    return strip_tags($text);
}

foreach ([33, 34, 35] as $total) {
    $calls = [];
    $bytes = 0;
    $source = 'https://93.184.216.34/batches/';
    $GLOBALS['capture_fixture'] = static function ($url) use (
        $total,
        $source,
        &$calls,
        &$bytes,
    ) {
        $calls[$url] = ($calls[$url] ?? 0) + 1;
        $status = 200;
        $type = 'image/png';
        $body = "image\0\xFF";
        $headers = [];
        if ($url === $source) {
            $type = 'text/html';
            $body = '<main>';
            for ($n = 1; $n < $total; ++$n) {
                $body .= '<img src="file-' . $n . '.png">';
            }
            $body .= '</main>';
        } elseif (
            $total === 35 &&
            $url === $source . 'file-33.png' &&
            $calls[$url] === 1
        ) {
            $status = 503;
            $body = 'try again';
        } elseif ($total === 35 && $url === $source . 'file-34.png') {
            $status = 302;
            $headers['location'] = $source . 'destination.png';
            $body = 'redirecting';
        }
        $bytes += strlen($body);
        return [
            'response' => ['code' => $status],
            'headers' => $headers + ['content-type' => $type],
            'body' => $body,
        ];
    };
    $job = LSE_Capture::capture_start(['url' => $source]);
    $input = ['capture' => $job['capture'], 'seq' => 0];
    $first = LSE_Capture::capture_batch($input);
    check(
        $first['seq'] === 32 && count($first['records']) === 32,
        'Unexpected first batch size',
    );
    check(count($calls) === 32, 'Fetched past the 32-item batch boundary');
    $first_calls = $calls;
    check(
        LSE_Capture::capture_batch($input) === $first,
        'Lost first reply did not replay',
    );
    check(
        $calls === $first_calls,
        'Replaying a lost batch made origin requests',
    );
    $input['seq'] = $first['seq'];
    $last = LSE_Capture::capture_batch($input);
    check(
        $last['done'] && count($last['records']) + 32 === $total,
        'Lost captured resources',
    );
    $timing = $last['timing'];
    check(
        $timing['resources'] === $total && $timing['bytes'] === $bytes,
        'Body bytes or delivered records counted incorrectly',
    );
    check(
        $timing['started_ms'] <= $timing['finished_ms'],
        'Invalid capture interval',
    );
    check(
        $timing['active_ms'] >= $timing['fetch_ms'] && $timing['fetch_ms'] >= 0,
        'Invalid fetch/active timing',
    );
    check(
        $timing['retries'] === ($total === 35 ? 1 : 0),
        'Incorrect retry total',
    );
    foreach ($calls as $url => $count) {
        $expected = $total === 35 && $url === $source . 'file-33.png' ? 2 : 1;
        check($count === $expected, 'Unexpected requests for ' . $url);
    }
    $final_calls = $calls;
    check(
        LSE_Capture::capture_batch($input) === $last,
        'Lost final reply changed records or timing',
    );
    check(
        $calls === $final_calls,
        'Replaying the final batch made origin requests',
    );
}

// A direct step replay can occur if PHP stops before journaling the result.
// Retrying an unacknowledged 503 must schedule only one retry.
$attempts = 0;
$GLOBALS['capture_fixture'] = static function ($url) use (&$attempts) {
    $success = ++$attempts > 2;
    return [
        'response' => ['code' => $success ? 200 : 503],
        'headers' => ['content-type' => 'text/html'],
        'body' => $success ? '<main>OK</main>' : 'Unavailable',
    ];
};
$id = LSE_Capture::capture_start(['url' => $source])['capture'];
$input = ['capture' => $id, 'seq' => 0];
$pending = LSE_Capture::capture_step($input);
check(
    $pending['remaining'] === 1 &&
        LSE_Capture::capture_step($input) === $pending,
    'Unacknowledged failure queued duplicate retries',
);
$retry = LSE_Capture::capture_step(['capture' => $id, 'seq' => 1]);
check(
    $retry['remaining'] === 0 && $retry['record']['kind'] === 'page',
    'Retry failed to deliver the starting page',
);
$done = LSE_Capture::capture_step(['capture' => $id, 'seq' => 2]);
check(
    $done['timing']['resources'] === 1 && $done['timing']['retries'] === 1,
    'Step replay inflated metrics',
);
check(
    $done['timing']['bytes'] === strlen('Unavailable<main>OK</main>'),
    'Step replay inflated byte total',
);
check(
    LSE_Capture::capture_step(['capture' => $id, 'seq' => 2]) === $done,
    'Final timing changed on repeat acknowledgement',
);

// Existing jobs can finish normally after upgrading without inventing a start time.
$id = LSE_Capture::capture_start(['url' => $source])['capture'];
unset($GLOBALS['store']['lse_capture_1_' . $id]['timing']);
$legacy = LSE_Capture::capture_batch(['capture' => $id, 'seq' => 0]);
check(
    $legacy['done'] && !isset($legacy['timing']),
    'Legacy capture gained incomplete metrics',
);
