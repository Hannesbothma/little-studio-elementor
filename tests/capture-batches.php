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

// A lost response always replays the append journal. Only a complete, verified
// positive acknowledgement can use its compact metadata.
$acknowledged = new ReflectionMethod(LSE_Capture::class, 'acknowledged_checkpoint');
if (PHP_VERSION_ID < 80100) {
    $acknowledged->setAccessible(true);
}
$journal_source = 'https://93.184.216.34/journal/';
foreach (['legacy', 'missing-proof', 'extra-fragment', 'truncated', 'altered-tail'] as $failure) {
    $requests = [];
    $GLOBALS['capture_fixture'] = static function ($url) use ($journal_source, &$requests) {
        $requests[] = $url;
        $home = $url === $journal_source;
        $body = $home ? '<main>' . implode('', array_map(
            static fn($i) => '<img src="asset-' . $i . '.png">', range(1, 34)
        )) . '</main>' : "asset\0" . $url;
        return ['response' => ['code' => 200], 'headers' => ['content-type' => $home ? 'text/html' : 'image/png'], 'body' => $body];
    };
    $id = LSE_Capture::capture_start(['url' => $journal_source])['capture'];
    $input = ['capture' => $id, 'seq' => 0];
    $first = LSE_Capture::capture_batch($input);
    $key = 'lse_capture_1_' . $id . '_batch';
    $cache = get_transient($key);
    $file = $cache['file'];
    check($acknowledged->invoke(null, $cache, 32), 'A healthy journal was not accepted.');
    check(!$acknowledged->invoke(null, $cache, 0), 'A lost response cannot skip replay.');
    $lines = file($file);
    $last_line = array_pop($lines);
    if ($failure === 'legacy') {
        set_transient($key, ['file' => $file], HOUR_IN_SECONDS);
    } elseif ($failure === 'missing-proof') {
        unset($cache['proof']);
        set_transient($key, $cache, HOUR_IN_SECONDS);
    } elseif ($failure === 'extra-fragment') {
        file_put_contents($file, '{"record":', FILE_APPEND);
    } elseif ($failure === 'truncated') {
        file_put_contents($file, implode('', $lines) . substr($last_line, 0, -8));
    } else {
        // A metadata/length match alone must not authorize a modified tail.
        file_put_contents($file, implode('', $lines) . str_replace(' queued.', ' queued!', $last_line));
    }
    check(!$acknowledged->invoke(null, get_transient($key), 32), 'Skipped journal validation after ' . $failure);
    if ($failure === 'truncated') {
        try {
            LSE_Capture::capture_batch(['capture' => $id, 'seq' => 32]);
            throw new RuntimeException('Accepted a missing resource after truncation.');
        } catch (RuntimeException $error) {
            check(str_contains($error->getMessage(), 'sequence changed'), $error->getMessage());
        }
    }
    $count = count($requests);
    $replayed = LSE_Capture::capture_batch($input);
    $prefix = $failure === 'truncated' ? 31 : 32;
    check($replayed['seq'] === $prefix && $replayed['records'] === array_slice($first['records'], 0, $prefix), 'Incorrect replay of ' . $failure);
    check(count($requests) === $count, 'Replaying a durable record issued another request.');
    $last = LSE_Capture::capture_batch(['capture' => $id, 'seq' => $prefix]);
    $all = array_merge($replayed['records'], $last['records']);
    check($last['done'] && $last['seq'] === 35 && $last['timing']['resources'] === 35, 'Lost sequence or counters after ' . $failure);
    check(count($all) === 35 && array_slice($all, 0, 32) === $first['records'], 'Changed resource bytes after ' . $failure);
    check(count($requests) === ($failure === 'truncated' ? 36 : 35), 'Unexpected requests while recovering ' . $failure);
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

// A later page cannot delay the seed, even when it appears before style/image links in HTML.
$calls = [];
$GLOBALS['capture_fixture'] = static function ($url) use ($source, &$calls) {
    $calls[] = $url;
    [$type, $body] = match ($url) {
        $source => ['text/html', '<html><head><link rel="stylesheet" href="site.css"></head><body><a href="later/">Later</a><img src="room.png"></body></html>'],
        $source . 'later/' => ['text/html', '<main><h1>Later page</h1></main>'],
        $source . 'site.css' => ['text/css', '@import url(nested.css);'],
        $source . 'nested.css' => ['text/css', '@font-face {font-family:Test;src:url(test.woff2)}'],
        default => ['application/octet-stream', 'fixture'],
    };
    return ['response' => ['code' => 200], 'headers' => ['content-type' => $type], 'body' => $body];
};
$id = LSE_Capture::capture_start(['url' => $source, 'early_page' => true])['capture'];
$seq = 0;
do {
    $from = $seq;
    $step = LSE_Capture::capture_batch(['capture' => $id, 'seq' => $from]);
    $seq = $step['seq'];
    check(!$step['done'], 'The seed checkpoint must precede the last page.');
} while (empty($step['seed_ready']));
check(in_array($source . 'test.woff2', $calls, true), 'The seed is missing a transitive font.');
check(!in_array($source . 'later/', $calls, true), 'The capture fetched a later page before the seed was ready.');
$requests = count($calls);
check($step == LSE_Capture::capture_batch(['capture' => $id, 'seq' => $from]), 'Lost early-page acknowledgement changed the seed checkpoint.');
check(count($calls) === $requests, 'Replaying the seed checkpoint issued another GET.');
do {
    $step = LSE_Capture::capture_batch(['capture' => $id, 'seq' => $seq]);
    $seq = $step['seq'];
} while (!$step['done']);
check(count(array_keys($calls, $source . 'later/', true)) === 1, 'The remaining page was not captured exactly once.');
