<?php
if (!defined('ABSPATH')) {
    exit();
}

final class LSE_Import_Timing
{
    public static function now()
    {
        return (int) round(microtime(true) * 1000);
    }

    // Only numeric measurements enter the job. Timings never participate in its identity.
    private static function counters($input, $keys)
    {
        $out = [];
        foreach ($keys as $key) {
            $value = $input[$key] ?? null;
            if (is_int($value) && $value >= 0 && $value < 9007199254740991) {
                $out[$key] = $value;
            }
        }
        return $out;
    }

    public static function start($input)
    {
        $now = self::now();
        $info = is_array($input['timing'] ?? null) ? $input['timing'] : [];
        $capture = self::counters($info['capture'] ?? [], [
            'started_ms',
            'finished_ms',
            'active_ms',
            'fetch_ms',
            'bytes',
            'resources',
            'retries',
        ]);
        $durations = self::counters($info, [
            'elapsed_before_prepare_ms',
            'packaging_ms',
            'conversion_ms',
            'selection_ms',
        ]);
        // File imports use elapsed browser time, avoiding client/server clock skew.
        $start = $now - ($durations['elapsed_before_prepare_ms'] ?? 0);
        if (isset($capture['started_ms']) && $capture['started_ms'] <= $now) {
            $start = $capture['started_ms'];
        }
        unset($durations['elapsed_before_prepare_ms']);
        return $durations + [
            'started_ms' => max(0, $start),
            'capture' => $capture,
            'reused_files' => 0,
            'reused_bytes' => 0,
            'save_ms' => 0,
            'browser_sessions' => [],
        ];
    }

    // A later checkpoint may be replayed before an older staged page. Both are safe.
    public static function merge_browser(&$job, $snapshot)
    {
        if (
            !isset($job['timing']) ||
            !is_array($snapshot) ||
            !is_string($snapshot['id'] ?? null) ||
            !preg_match('/^[a-f0-9-]{36}$/D', $snapshot['id'])
        ) {
            return false;
        }
        $sessions = &$job['timing']['browser_sessions'];
        $id = $snapshot['id'];
        if (!isset($sessions[$id]) && count($sessions) >= 64) {
            return false;
        }
        $previous = $sessions[$id] ?? [];
        $next = $previous;
        foreach (
            self::counters($snapshot, [
                'conversion_ms',
                'lookup_ms',
                'upload_ms',
                'stage_ms',
                'request_ms',
                'submitted_media_bytes',
                'submitted_payload_bytes',
                'requests',
                'retries',
            ])
            as $field => $value
        ) {
            $next[$field] = max($previous[$field] ?? 0, $value);
        }
        if ($next === $previous) {
            return false;
        }
        $sessions[$id] = $next;
        return true;
    }

    public static function summary($timing, $media, $queue, $pending_links = 0)
    {
        foreach ($timing['browser_sessions'] as $session) {
            foreach ($session as $field => $value) {
                $timing[$field] = ($timing[$field] ?? 0) + $value;
            }
        }
        unset($timing['browser_sessions']);
        if (isset($queue['wait_ms'])) {
            $timing['worker_wait_ms'] = $queue['wait_ms'];
        }
        $timing['resize_ms'] = $media['resize_ms'] ?? 0;
        if (
            isset($timing['finalized_ms']) &&
            empty($media['pending']) &&
            !$pending_links
        ) {
            $timing['report_ready_ms'] = max(
                $timing['finalized_ms'],
                $media['last_completed_ms'] ?? 0,
                $timing['navigation_completed_ms'] ?? 0,
            );
        }
        return $timing;
    }
}
