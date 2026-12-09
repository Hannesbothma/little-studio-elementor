<?php
if (!defined('ABSPATH')) {
    exit();
}

/** Administrator-only public website capture, checkpointed between small requests. */
final class LSE_Capture
{
    use LSE_Background_Capture;

    public static function url($value, $base = '')
    {
        if (!is_string($value) || strlen($value) > 2048) {
            return '';
        }
        $value = html_entity_decode(
            trim($value),
            ENT_QUOTES | ENT_HTML5,
            'UTF-8',
        );
        if (
            $value === '' ||
            $value[0] === '#' ||
            preg_match('~^(?:data|javascript|mailto|tel|file):~i', $value)
        ) {
            return '';
        }
        $value = preg_replace('/#.*$/s', '', $value);
        $p = wp_parse_url($value);
        if ($base && $p && !isset($p['scheme'])) {
            $parent = wp_parse_url($base);
            if (
                !$parent ||
                empty($parent['scheme']) ||
                empty($parent['host'])
            ) {
                return '';
            }
            $p['scheme'] = $parent['scheme'];
            if (!isset($p['host'])) {
                $p['host'] = $parent['host'];
                $p['port'] = $parent['port'] ?? null;
                $parent_path = $parent['path'] ?? '/';
                $reference_path = $p['path'] ?? '';
                if ($reference_path === '') {
                    $p['path'] = $parent_path;
                    $p['query'] ??= $parent['query'] ?? null;
                } elseif ($reference_path[0] !== '/') {
                    // Leave every parent-directory segment intact for the path stack below.
                    $directory = substr(
                        $parent_path,
                        0,
                        strrpos($parent_path, '/') + 1,
                    );
                    $p['path'] = $directory . $reference_path;
                }
            }
        }
        if (
            !$p ||
            !in_array(
                strtolower($p['scheme'] ?? ''),
                ['http', 'https'],
                true,
            ) ||
            empty($p['host']) ||
            isset($p['user']) ||
            isset($p['pass']) ||
            !in_array((int) ($p['port'] ?? 443), [80, 443], true)
        ) {
            return '';
        }
        $scheme = strtolower($p['scheme']);
        $port = (int) ($p['port'] ?? ($scheme === 'https' ? 443 : 80));
        $segments = explode('/', $p['path'] ?? '/');
        $normalized = [];
        foreach ($segments as $index => $segment) {
            $dot = strtolower(str_replace('%2e', '.', strtolower($segment)));
            if ($dot === '.' || $dot === '..') {
                if ($dot === '..' && count($normalized) > 1) {
                    array_pop($normalized);
                }
                if ($index === count($segments) - 1) {
                    $normalized[] = '';
                }
            } else {
                $normalized[] = $segment;
            }
        }
        $path = '/' . ltrim(implode('/', $normalized), '/');
        $path = preg_replace_callback(
            '/[^\x21-\x7e]|[<>"{}|\\\\^`]/u',
            static fn($m) => rawurlencode($m[0]),
            $path,
        );
        return $scheme .
            '://' .
            strtolower($p['host']) .
            ($port === ($scheme === 'https' ? 443 : 80) ? '' : ':' . $port) .
            $path .
            (isset($p['query']) ? '?' . $p['query'] : '');
    }
    private static function safe($url)
    {
        $host = wp_parse_url($url, PHP_URL_HOST);
        $ip = $host ? gethostbyname($host) : '';
        if (
            !$host ||
            !filter_var(
                $ip,
                FILTER_VALIDATE_IP,
                FILTER_FLAG_IPV4 |
                    FILTER_FLAG_NO_PRIV_RANGE |
                    FILTER_FLAG_NO_RES_RANGE,
            ) ||
            !wp_http_validate_url($url)
        ) {
            throw new RuntimeException(
                'Capture requires a public HTTP or HTTPS address on port 80 or 443.',
            );
        }
    }
    private static function origin($url)
    {
        $p = wp_parse_url($url);
        return strtolower(
            ($p['scheme'] ?? '') .
                '://' .
                ($p['host'] ?? '') .
                ':' .
                ($p['port'] ?? (($p['scheme'] ?? '') === 'https' ? 443 : 80)),
        );
    }
    private static function key($id)
    {
        return 'lse_capture_' . get_current_user_id() . '_' . $id;
    }
    private static function load($input)
    {
        $id = $input['capture'] ?? '';
        if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id)) {
            throw new RuntimeException('Invalid capture session.');
        }
        $job = get_transient(self::key($id));
        if (!is_array($job)) {
            throw new RuntimeException(
                'Capture expired. Start again from the website link.',
            );
        }
        return [$id, $job];
    }
    public static function capture_start($input)
    {
        $started_ms = (int) round(microtime(true) * 1000);
        if (!class_exists('DOMDocument')) {
            throw new RuntimeException(
                'Website capture needs the PHP DOM extension. Use the Desktop capture option on this host.',
            );
        }
        $url = self::url($input['url'] ?? '');
        self::safe($url);
        $id = bin2hex(random_bytes(16));
        $job = [
            'source' => $url,
            'origin' => self::origin($url),
            'queue' => [['url' => $url, 'kind' => 'page', 'depth' => 0]],
            'seen' => [$url => true],
            'pages' => 1,
            'maxPages' => isset($input['pages'])
                ? max(1, (int) $input['pages'])
                : 0,
            'depth' => isset($input['depth'])
                ? max(0, (int) $input['depth'])
                : null,
            'seq' => 0,
            'bytes' => 0,
            'timing' => [
                'started_ms' => $started_ms,
                'active_ms' => 0,
                'fetch_ms' => 0,
                'bytes' => 0,
                'resources' => 0,
                'retries' => 0,
            ],
            'warnings' => [],
            'truncated' => false,
        ];
        // A direct import can use the first page while later links are still being crawled.
        if (!empty($input['early_page'])) {
            $job['later_pages'] = [];
        }
        // One live capture per administrator. A replacement closes any unsealed import and preserves its saved drafts.
        $owner = get_current_user_id();
        $lease = LSE_Locks::acquire('_lse_capture_start_' . $owner, 180);
        try {
            $previous = get_user_meta($owner, '_lse_capture', true);
            if (
                is_string($previous) &&
                preg_match('/^[a-f0-9]{32}$/D', $previous)
            ) {
                self::capture_cancel(['capture' => $previous]);
            }
            set_transient(self::key($id), $job, HOUR_IN_SECONDS);
            update_user_meta($owner, '_lse_capture', $id);
            $background = !empty($input['background']);
            if ($background) {
                self::start_delivery($id, $url, !empty($input['early_page']));
                LSE_Spool::kick();
            }
        } finally {
            LSE_Locks::release($lease);
        }
        return [
            'capture' => $id,
            'source' => $url,
            'seq' => 0,
            'background' => $background,
        ];
    }
    private static function enqueue(
        &$job,
        $value,
        $base,
        $kind,
        $depth,
        $role = '',
    ) {
        $url = self::url($value, $base);
        if (!$url || isset($job['seen'][$url])) {
            return;
        }
        if (
            $kind === 'asset' &&
            preg_match(
                '~(?:/(?:wp-includes/js/(?:jquery|dist)/|wp-content/plugins/elementor(?:-pro)?/).*\.js|/jquery(?:-[0-9.]+)?(?:\.min)?\.js)(?:\?|$)~i',
                $url,
            )
        ) {
            return;
        }
        if ($kind === 'page') {
            if (self::origin($url) !== $job['origin']) {
                return;
            }
            if (
                ($job['depth'] !== null && $depth > $job['depth']) ||
                ($job['maxPages'] && $job['pages'] >= $job['maxPages'])
            ) {
                $job['truncated'] = true;
                return;
            }
            if (
                preg_match(
                    '~\.(?:zip|pdf|xml|json|docx?|xlsx?|jpe?g|png|gif|webp|svg|mp[34]|webm)(?:\?|$)~i',
                    $url,
                )
            ) {
                return;
            }
            ++$job['pages'];
        }
        $job['seen'][$url] = true;
        $queue =
            $kind === 'page' && isset($job['later_pages'])
                ? 'later_pages'
                : 'queue';
        $job[$queue][] = [
            'url' => $url,
            'kind' => $kind,
            'depth' => $depth,
            'role' => $role,
            'discovery_base' => $base,
            'attempt' => 0,
        ];
    }
    private static function css(&$job, $css, $base)
    {
        // Consume quoted strings/comments as tokens. Parentheses inside quoted URLs are data.
        $pattern = '~ /\*[\s\S]*?\*/ (*SKIP)(*F)
          | @import\s* (?: url\(\s* (?: "((?:\\\\[\s\S]|[^"\\\\])*)" | \'((?:\\\\[\s\S]|[^\'\\\\])*)\' | ((?:\\\\[\s\S]|[^)"\'])*) )\s*\) | "((?:\\\\[\s\S]|[^"\\\\])*)" | \'((?:\\\\[\s\S]|[^\'\\\\])*)\' )
          | \burl\(\s* (?: "((?:\\\\[\s\S]|[^"\\\\])*)" | \'((?:\\\\[\s\S]|[^\'\\\\])*)\' | ((?:\\\\[\s\S]|[^)"\'])*) )\s*\)
          | "(?:\\\\[\s\S]|[^"\\\\])*" (*SKIP)(*F) | \'(?:\\\\[\s\S]|[^\'\\\\])*\' (*SKIP)(*F) ~ix';
        preg_match_all($pattern, $css, $matches, PREG_SET_ORDER);
        foreach ($matches as $match) {
            $value = '';
            foreach (array_slice($match, 1) as $part) {
                if ($part !== '') {
                    $value = $part;
                    break;
                }
            }
            $value = preg_replace_callback(
                '/\\\\([0-9a-f]{1,6}\s?|[\s\S])/i',
                static function ($m) {
                    if (ctype_xdigit(trim($m[1]))) {
                        return html_entity_decode(
                            '&#' . hexdec(trim($m[1])) . ';',
                            ENT_NOQUOTES,
                            'UTF-8',
                        );
                    }
                    return preg_match('/[\r\n\f]/', $m[1]) ? '' : $m[1];
                },
                trim($value),
            );
            self::enqueue(
                $job,
                $value,
                $base,
                'asset',
                0,
                str_starts_with(strtolower($match[0]), '@import')
                    ? 'stylesheet'
                    : '',
            );
        }
    }
    private const MAINTENANCE_MESSAGE = 'The source website is under maintenance. Try scanning again when its homepage is available.';

    private static function maintenance_heading($heading)
    {
        return preg_match(
            "/(?:briefly unavailable for scheduled maintenance|\\b(?:is|we are|we['’]re) (?:currently )?(?:under maintenance|down for maintenance)\\b|^(?:(?:site|website) (?:under )?)?(?:maintenance(?: mode| in progress)?|scheduled maintenance)(?:\\s*[|—–-].*)?$)/iu",
            trim((string) $heading),
        ) === 1;
    }

    private static function discover(&$job, $body, $type, $url, $item)
    {
        if ($type === 'text/css') {
            self::css($job, $body, $url);
            return;
        }
        if ($type !== 'text/html' || $item['kind'] !== 'page') {
            return;
        }
        $dom = new DOMDocument();
        $old = libxml_use_internal_errors(true);
        try {
            $dom->loadHTML(
                '<?xml encoding="UTF-8">' . $body,
                LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING,
            );
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($old);
        }
        foreach (['title', 'h1'] as $tag) {
            $heading = $dom->getElementsByTagName($tag)->item(0);
            if ($heading && self::maintenance_heading($heading->textContent)) {
                throw new RuntimeException(self::MAINTENANCE_MESSAGE);
            }
        }
        $base = $url;
        $bases = $dom->getElementsByTagName('base');
        if ($bases->length) {
            $base =
                self::url($bases->item(0)->getAttribute('href'), $url) ?: $url;
        }
        // Queue files before linked pages so a page limit never starves its styles or images.
        foreach ($dom->getElementsByTagName('*') as $el) {
            $tag = strtolower($el->tagName);
            if ($tag === 'style') {
                self::css($job, $el->textContent, $base);
            }
            foreach (
                [
                    'data-thumbnail',
                    'data-bg',
                    'data-background',
                    'data-lazy-background-image',
                ]
                as $attr
            ) {
                self::enqueue(
                    $job,
                    $el->getAttribute($attr),
                    $base,
                    'asset',
                    0,
                );
            }
            if ($el->hasAttribute('data-settings')) {
                $settings = json_decode(
                    $el->getAttribute('data-settings'),
                    true,
                );
                foreach (
                    is_array($settings) ? $settings : []
                    as $name => $value
                ) {
                    if (
                        preg_match(
                            '/^background(?:_overlay)?_slideshow_gallery$/D',
                            $name,
                        ) &&
                        is_array($value)
                    ) {
                        foreach ($value as $slide) {
                            self::enqueue(
                                $job,
                                $slide['url'] ?? '',
                                $base,
                                'asset',
                                0,
                            );
                        }
                    }
                    if (
                        preg_match(
                            '/^background(?:_overlay)?_image(?:_tablet|_mobile)?$/D',
                            $name,
                        ) &&
                        is_array($value)
                    ) {
                        self::enqueue(
                            $job,
                            $value['url'] ?? '',
                            $base,
                            'asset',
                            0,
                        );
                    }
                }
            }
            if ($el->hasAttribute('style')) {
                self::css($job, $el->getAttribute('style'), $base);
            }
            foreach ($el->attributes as $attribute) {
                if (
                    str_starts_with($attribute->name, 'data-') &&
                    preg_match(
                        '~\.(?:avif|webp|png|jpe?g|gif|svg|ico|mp4|webm|mp3|ogg|woff2?|ttf|otf)(?:[?#]|$)~i',
                        $attribute->value,
                    ) &&
                    !preg_match('/[\s<>"\x27]/', $attribute->value)
                ) {
                    self::enqueue($job, $attribute->value, $base, 'asset', 0);
                }
            }
            if (
                in_array(
                    $tag,
                    [
                        'img',
                        'script',
                        'source',
                        'video',
                        'audio',
                        'input',
                        'track',
                    ],
                    true,
                )
            ) {
                foreach (
                    [
                        'src',
                        'poster',
                        'data-src',
                        'data-lazy-src',
                        'data-original',
                        'data-original-src',
                        'data-ll-src',
                    ]
                    as $attr
                ) {
                    self::enqueue(
                        $job,
                        $el->getAttribute($attr),
                        $base,
                        'asset',
                        0,
                    );
                }
                foreach (
                    [
                        'srcset',
                        'data-srcset',
                        'data-lazy-srcset',
                        'data-original-srcset',
                    ]
                    as $attr
                ) {
                    foreach (
                        explode(',', $el->getAttribute($attr))
                        as $candidate
                    ) {
                        self::enqueue(
                            $job,
                            preg_split('/\s+/', trim($candidate))[0],
                            $base,
                            'asset',
                            0,
                        );
                    }
                }
            }
            if (in_array($tag, ['use', 'image'], true)) {
                foreach (['href', 'xlink:href'] as $attr) {
                    self::enqueue(
                        $job,
                        $el->getAttribute($attr),
                        $base,
                        'asset',
                        0,
                    );
                }
            }
            if (
                $tag === 'link' &&
                preg_match(
                    '/(?:^|\s)(?:stylesheet|icon|preload)(?:\s|$)/i',
                    $el->getAttribute('rel'),
                )
            ) {
                self::enqueue(
                    $job,
                    $el->getAttribute('href'),
                    $base,
                    'asset',
                    0,
                    str_contains($el->getAttribute('rel'), 'stylesheet')
                        ? 'stylesheet'
                        : '',
                );
            }
        }
        foreach ($dom->getElementsByTagName('a') as $a) {
            $href = $a->getAttribute('href');
            $document = preg_match('~\.pdf(?:[?#]|$)~i', $href);
            self::enqueue(
                $job,
                $href,
                $base,
                $document ? 'asset' : 'page',
                $document ? 0 : $item['depth'] + 1,
            );
        }
    }
    public static function capture_step($input, $started = null, $fetch_ms = 0)
    {
        $started ??= microtime(true);
        [$id, $job] = self::load($input);
        $lock = LSE_Locks::acquire(self::key($id) . '_lock', 90);
        try {
            // Re-read after acquiring the lock. Only an acknowledged response advances the queue.
            [, $job] = self::load($input);
            $seq = $input['seq'] ?? -1;
            if (
                !is_int($seq) ||
                ($seq !== $job['seq'] && $seq !== $job['seq'] + 1)
            ) {
                throw new RuntimeException(
                    'Capture sequence changed. Start the capture again.',
                );
            }
            if ($seq === $job['seq'] + 1) {
                if (!isset($job['pending'])) {
                    throw new RuntimeException(
                        'No capture response is awaiting acknowledgement.',
                    );
                }
                unset($job['queue'][array_key_first($job['queue'])]);
                $job['bytes'] += $job['pending'];
                if (isset($job['pending_retry'])) {
                    $job['queue'][] = $job['pending_retry'];
                }
                foreach ($job['pending_timing'] ?? [] as $key => $value) {
                    $job['timing'][$key] += $value;
                }
                unset(
                    $job['pending'],
                    $job['pending_retry'],
                    $job['pending_timing'],
                );
                $job['seq'] = $seq;
            }
            if (!$job['queue'] && isset($job['later_pages'])) {
                $job['queue'] = $job['later_pages'];
                unset($job['later_pages']);
            }
            if (!$job['queue']) {
                if (
                    isset($job['timing']) &&
                    !isset($job['timing']['finished_ms'])
                ) {
                    $finished = microtime(true);
                    $job['timing']['finished_ms'] = (int) round(
                        $finished * 1000,
                    );
                    $job['timing']['active_ms'] = (int) round(
                        $job['timing']['active_ms'] +
                            max(0, $finished - $started) * 1000,
                    );
                    $job['timing']['fetch_ms'] = (int) round(
                        $job['timing']['fetch_ms'] + $fetch_ms,
                    );
                }
                set_transient(self::key($id), $job, HOUR_IN_SECONDS);
                $result = [
                    'done' => true,
                    'seq' => $job['seq'],
                    'warnings' => $job['warnings'],
                    'truncated' => $job['truncated'],
                    'failed_resources' => array_values(
                        $job['failed_resources'] ?? [],
                    ),
                ];
                if (isset($job['timing'])) {
                    $result['timing'] = $job['timing'];
                }
                return $result;
            }
            $item = reset($job['queue']);
            $url = $item['url'];
            $record = null;
            $size = 0;
            $response_bytes = 0;
            $is_retry = !empty($item['attempt']);
            unset($job['pending_retry']);
            $transient_failure = false;
            $code = 0;
            try {
                for ($redirect = 0; $redirect <= 3; ++$redirect) {
                    self::safe($url);
                    if (
                        $item['kind'] === 'page' &&
                        $job['seq'] > 0 &&
                        self::origin($url) !== $job['origin']
                    ) {
                        // Keep the public navigation destination without crawling the external site.
                        $record = [
                            'url' => $url,
                            'requested' => $item['url'],
                            'kind' => 'redirect',
                            'type' => '',
                            'data' => '',
                        ];
                        $job['warnings'][$item['url']] =
                            'External redirect kept as a link: ' .
                            $item['url'] .
                            ' → ' .
                            $url;
                        break;
                    }
                    $fetch_started = microtime(true);
                    $response = LSE_Fetch::get($url);
                    $fetch_ms +=
                        max(0, microtime(true) - $fetch_started) * 1000;
                    if (is_wp_error($response)) {
                        $transient_failure = true;
                        throw new RuntimeException(
                            $response->get_error_message(),
                        );
                    }
                    $code = wp_remote_retrieve_response_code($response);
                    $body = wp_remote_retrieve_body($response);
                    $response_bytes += strlen($body);
                    if (!in_array($code, [301, 302, 303, 307, 308], true)) {
                        break;
                    }
                    $url = self::url(
                        wp_remote_retrieve_header($response, 'location'),
                        $url,
                    );
                    if (!$url || $redirect === 3) {
                        throw new RuntimeException(
                            'Unsupported or excessive redirects.',
                        );
                    }
                }
                if (!$record) {
                    if (
                        $code === 503 &&
                        $item['kind'] === 'page' &&
                        self::maintenance_heading(
                            wp_strip_all_tags(
                                wp_remote_retrieve_body($response),
                            ),
                        )
                    ) {
                        throw new RuntimeException(self::MAINTENANCE_MESSAGE);
                    }
                    if ($code < 200 || $code >= 300) {
                        $transient_failure = in_array(
                            $code,
                            [408, 425, 429, 500, 502, 503, 504],
                            true,
                        );
                        throw new RuntimeException('HTTP ' . $code);
                    }
                    $size = strlen($body);
                    $header = wp_remote_retrieve_header(
                        $response,
                        'content-type',
                    );
                    $type = strtolower(trim(explode(';', $header)[0]));
                    if ($type === 'application/xhtml+xml') {
                        $type = 'text/html';
                    }
                    if (!$type) {
                        $type =
                            $item['kind'] === 'page'
                                ? 'text/html'
                                : (wp_check_filetype(
                                    wp_parse_url($url, PHP_URL_PATH),
                                )['type'] ?:
                                'application/octet-stream');
                    }
                    if ($item['kind'] === 'page' && $type !== 'text/html') {
                        throw new RuntimeException(
                            'The linked address did not return an HTML page.',
                        );
                    }
                    if ($item['kind'] === 'page' && $job['seq'] === 0) {
                        $job['origin'] = self::origin($url);
                    }
                    preg_match(
                        '/charset\s*=\s*["\']?([\w-]+)/i',
                        $header,
                        $charset,
                    );
                    if (
                        $type === 'text/plain' ||
                        $type === 'application/octet-stream'
                    ) {
                        $signature = substr($body, 0, 4);
                        $type =
                            [
                                'wOFF' => 'font/woff',
                                'wOF2' => 'font/woff2',
                                'OTTO' => 'font/otf',
                                "\x00\x01\x00\x00" => 'font/ttf',
                            ][$signature] ?? $type;
                    }
                    $text =
                        str_starts_with($type, 'text/') ||
                        str_contains($type, 'javascript');
                    $utf8 =
                        $text && function_exists('mb_convert_encoding')
                            ? mb_convert_encoding(
                                $body,
                                'UTF-8',
                                $charset[1] ?? 'UTF-8',
                            )
                            : $body;
                    $job['seen'][$url] = true;
                    if ($text) {
                        self::discover($job, $utf8, $type, $url, $item);
                    }
                    $record = [
                        'url' => $url,
                        'requested' => $item['url'],
                        'kind' => $item['kind'],
                        'type' => $type,
                        'data' => base64_encode($text ? $utf8 : $body),
                    ];
                }
            } catch (Throwable $e) {
                $attempt = (int) ($item['attempt'] ?? 0);
                if ($transient_failure && $attempt < 2) {
                    $item['attempt'] = $attempt + 1;
                    $job['pending_retry'] = $item;
                    // Bounded backoff; the retry itself still revalidates every public URL/redirect.
                    usleep(100000 * 2 ** $attempt);
                } else {
                    if (
                        $item['url'] === $job['source'] &&
                        $item['kind'] === 'page'
                    ) {
                        throw new RuntimeException(
                            'The starting page could not be captured: ' .
                                $e->getMessage(),
                        );
                    }
                    $job['warnings'][$item['url']] =
                        'Could not package ' .
                        $item['url'] .
                        ': ' .
                        $e->getMessage();
                    $job['failed_resources'][$item['url']] = [
                        'url' => $item['url'],
                        'kind' => $item['kind'],
                        'role' => $item['role'] ?? '',
                        'discovery_base' => $item['discovery_base'] ?? '',
                        'attempts' => $attempt + 1,
                        'error' => $e->getMessage(),
                        'status' => $code,
                    ];
                }
                $size = 0;
            }
            $job['pending'] = $size;
            // A lost reply repeats this sequence. Only the next acknowledgement
            // commits its counters and optional retry to the job.
            if (isset($job['timing'])) {
                $job['pending_timing'] = [
                    'active_ms' => max(0, microtime(true) - $started) * 1000,
                    'fetch_ms' => $fetch_ms,
                    'bytes' => $response_bytes,
                    'resources' => $record !== null ? 1 : 0,
                    'retries' => $is_retry ? 1 : 0,
                ];
            }
            set_transient(self::key($id), $job, HOUR_IN_SECONDS);
            $remaining =
                count($job['queue']) -
                1 +
                (isset($job['pending_retry']) ? 1 : 0);
            $seed = [];
            if ($remaining === 0 && !empty($job['later_pages'])) {
                $seed = [
                    'seed_ready' => true,
                    'warnings' => $job['warnings'],
                    'truncated' => $job['truncated'],
                    'failed_resources' => array_values(
                        $job['failed_resources'] ?? [],
                    ),
                    'timing' => ['started_ms' => $job['timing']['started_ms']],
                ];
            }
            $remaining += count($job['later_pages'] ?? []);
            return $seed + [
                'done' => false,
                'seq' => $job['seq'] + 1,
                'record' => $record,
                'remaining' => $remaining,
                'message' =>
                    'Captured ' .
                    ($job['seq'] + 1) .
                    ' resources; ' .
                    $remaining .
                    ' queued.',
            ];
        } finally {
            LSE_Locks::release($lock);
        }
    }
    private static function batch_key($id)
    {
        return self::key($id) . '_batch';
    }
    private static function remove_batch($id)
    {
        $batch = get_transient(self::batch_key($id));
        if (
            is_array($batch) &&
            !empty($batch['file']) &&
            str_starts_with(basename($batch['file']), 'lse-capture-')
        ) {
            wp_delete_file($batch['file']);
        }
        delete_transient(self::batch_key($id));
    }
    public static function cleanup_batch($user, $id, $file)
    {
        if (
            !is_string($file) ||
            !str_starts_with(basename($file), 'lse-capture-')
        ) {
            return;
        }
        $active = get_transient(
            'lse_capture_' . (int) $user . '_' . $id . '_batch',
        );
        if (is_array($active) && ($active['file'] ?? '') === $file) {
            wp_schedule_single_event(
                time() + HOUR_IN_SECONDS,
                'lse_capture_cleanup',
                [$user, $id, $file],
            );
        } else {
            wp_delete_file($file);
        }
    }
    private static function read_checkpoint($file)
    {
        if (!is_file($file)) {
            return null;
        }
        $stream = fopen($file, 'rb');
        if (!$stream) {
            return null;
        }
        try {
            $line = fgets($stream);
            $result = is_string($line) ? json_decode($line, true) : null;
            if (!is_array($result)) {
                return null;
            }
            while (($line = fgets($stream)) !== false) {
                // A process killed during an append leaves the preceding complete record replayable.
                if (!str_ends_with($line, "\n")) {
                    break;
                }
                $step = json_decode($line, true);
                if (!is_array($step)) {
                    return null;
                }
                if (!empty($step['record'])) {
                    $result['records'][] = $step['record'];
                }
                $result['message'] =
                    $step['message'] ?? 'Website capture complete.';
                foreach (
                    [
                        'seq',
                        'done',
                        'message',
                        'warnings',
                        'truncated',
                        'failed_resources',
                        'timing',
                        'seed_ready',
                    ]
                    as $field
                ) {
                    if (array_key_exists($field, $step)) {
                        $result[$field] = $step[$field];
                    }
                }
            }
            return $result;
        } finally {
            fclose($stream);
        }
    }
    // Only a positive acknowledgement can bypass the JSONL replay. Bind its
    // sequence to the durable length and final bytes, checking the file itself.
    private static function acknowledged_checkpoint($cache, $seq)
    {
        if (
            ($cache['through'] ?? null) !== $seq ||
            !is_int($cache['from'] ?? null) ||
            $cache['from'] >= $seq ||
            !is_int($cache['size'] ?? null) ||
            !is_int($cache['tail_size'] ?? null) ||
            $cache['tail_size'] < 1 ||
            $cache['tail_size'] > 128 ||
            $cache['size'] < $cache['tail_size'] ||
            !is_string($cache['proof'] ?? null)
        ) {
            return false;
        }
        $stream = is_file($cache['file']) ? fopen($cache['file'], 'rb') : false;
        if (!$stream) {
            return false;
        }
        try {
            if (
                (fstat($stream)['size'] ?? null) !== $cache['size'] ||
                fseek($stream, -$cache['tail_size'], SEEK_END) !== 0
            ) {
                return false;
            }
            $tail = fread($stream, $cache['tail_size']);
            return is_string($tail) &&
                strlen($tail) === $cache['tail_size'] &&
                hash_equals(
                    $cache['proof'],
                    self::checkpoint_proof(
                        $cache['from'],
                        $seq,
                        $cache['size'],
                        $tail,
                    ),
                );
        } finally {
            fclose($stream);
        }
    }
    private static function checkpoint_proof($from, $through, $size, $tail)
    {
        return hash(
            'sha256',
            $from . ':' . $through . ':' . $size . ':' . $tail,
        );
    }
    private static function stage_foreground_media($id, $result, $enabled)
    {
        if (!$enabled) {
            return $result;
        }
        $records = [];
        foreach ($result['records'] as $index => $record) {
            if (isset($record['data']) && preg_match('~^(?:image/|font/|audio/|video/|application/(?:font|octet-stream))~i', $record['type'] ?? '')) {
                $records[$index] = ['type' => $record['type'], 'data' => $record['data']];
            }
        }
        if ($records) {
            try {
                LSE_Spool::schedule('lse_scan_prune', [get_current_user_id(), $id], DAY_IN_SECONDS);
                LSE_Spool::write('scan-' . $id, 'media-' . $result['from'], $records);
                $result['staged_media'] = true;
            } catch (RuntimeException $error) {
                // Local staging is optional. The browser still has the complete capture.
            }
        }
        return $result;
    }

    public static function capture_batch($input, $remaining_seconds = null)
    {
        $step_started = microtime(true);
        [$id] = self::load($input);
        $seq = $input['seq'] ?? -1;
        if (!is_int($seq) || $seq < 0) {
            throw new RuntimeException('Invalid capture sequence.');
        }
        $lock = LSE_Locks::acquire(self::batch_key($id) . '_lock', 90);
        try {
            $cache = get_transient(self::batch_key($id));
            $result = null;
            if (is_array($cache)) {
                if (!self::acknowledged_checkpoint($cache, $seq)) {
                    $previous = self::read_checkpoint($cache['file']);
                    if (!is_array($previous)) {
                        throw new RuntimeException(
                            'The temporary capture cache is unavailable. Restart the capture.',
                        );
                    }
                    if (
                        $seq === $previous['from'] &&
                        ($previous['seq'] > $seq || $previous['done'])
                    ) {
                        return self::stage_foreground_media($id, $previous, !empty($input['stage_media']));
                    }
                    if ($seq !== $previous['seq']) {
                        throw new RuntimeException(
                            'Capture sequence changed. Start the capture again.',
                        );
                    }
                }
                $file = $cache['file'];
            } else {
                require_once ABSPATH . 'wp-admin/includes/file.php';
                $file = wp_tempnam('lse-capture-' . $id);
                if (!$file) {
                    throw new RuntimeException(
                        'The host could not create a private capture cache. Use Desktop capture.',
                    );
                }
                chmod($file, 0600);
                wp_schedule_single_event(
                    time() + HOUR_IN_SECONDS,
                    'lse_capture_cleanup',
                    [get_current_user_id(), $id, $file],
                );
            }
            $result = [
                'from' => $seq,
                'seq' => $seq,
                'records' => [],
                'done' => false,
                'message' => 'Capturing website…',
            ];
            // Persist an empty checkpoint before fetching. Every delivered resource has a replay copy
            // before the next one is acknowledged, including if PHP stops between resources.
            $header = wp_json_encode($result) . "\n";
            $size = strlen($header);
            if (file_put_contents($file, $header, LOCK_EX) !== $size) {
                throw new RuntimeException(
                    'The capture cache could not be written.',
                );
            }
            set_transient(
                self::batch_key($id),
                ['file' => $file],
                HOUR_IN_SECONDS,
            );
            $started = microtime(true);
            $bytes = 0;
            $budget = $remaining_seconds ?? LSE_Importer::batch_seconds();
            $waveRemaining = 0;
            for ($i = 0; $i < 32; ++$i) {
                $fetch_ms = 0;
                if ($waveRemaining <= 0) {
                    [, $fresh] = self::load(['capture' => $id]);
                    $acknowledging =
                        isset($fresh['pending']) &&
                        $result['seq'] === $fresh['seq'] + 1;
                    $width = min(32 - $i, LSE_Fetch::concurrency());
                    $queue = array_slice(
                        $fresh['queue'],
                        $acknowledging ? 1 : 0,
                        $width,
                    );
                    if (
                        $acknowledging &&
                        isset($fresh['pending_retry']) &&
                        count($queue) < $width
                    ) {
                        $queue[] = $fresh['pending_retry'];
                    }
                    $waveRemaining = max(1, count($queue));
                    $fetch_started = microtime(true);
                    LSE_Fetch::prime(
                        array_column($queue, 'url'),
                        static function ($url) {
                            self::safe($url);
                        },
                    );
                    $fetch_ms = max(0, microtime(true) - $fetch_started) * 1000;
                }
                $step = self::capture_step(
                    [
                        'capture' => $id,
                        'seq' => $result['seq'],
                    ],
                    $step_started,
                    $fetch_ms,
                );
                $step_started = microtime(true);
                --$waveRemaining;
                $result['seq'] = $step['seq'];
                $result['done'] = $step['done'];
                if (!empty($step['record'])) {
                    $result['records'][] = $step['record'];
                    $bytes += strlen($step['record']['data']);
                }
                $result['message'] =
                    $step['message'] ?? 'Website capture complete.';
                if ($step['done'] || !empty($step['seed_ready'])) {
                    if (!empty($step['seed_ready'])) {
                        $result['seed_ready'] = true;
                    }
                    $result['warnings'] = $step['warnings'];
                    $result['truncated'] = $step['truncated'] ?? false;
                    $result['failed_resources'] =
                        $step['failed_resources'] ?? [];
                    if (isset($step['timing'])) {
                        $result['timing'] = $step['timing'];
                    }
                }
                $line = wp_json_encode($step) . "\n";
                $written = file_put_contents(
                    $file,
                    $line,
                    FILE_APPEND | LOCK_EX,
                );
                if ($written !== strlen($line)) {
                    throw new RuntimeException(
                        'The capture checkpoint could not be saved. Restart the capture.',
                    );
                }
                $size += $written;
                $tail = substr($line, -128);
                unset($line);
                if (
                    $step['done'] ||
                    !empty($step['seed_ready']) ||
                    ($waveRemaining <= 0 &&
                        ($bytes >= 4 * MB_IN_BYTES ||
                            microtime(true) - $started >= $budget))
                ) {
                    break;
                }
            }
            set_transient(
                self::batch_key($id),
                [
                    'file' => $file,
                    'from' => $seq,
                    'through' => $result['seq'],
                    'size' => $size,
                    'tail_size' => strlen($tail),
                    'proof' => self::checkpoint_proof(
                        $seq,
                        $result['seq'],
                        $size,
                        $tail,
                    ),
                ],
                HOUR_IN_SECONDS,
            );
            return self::stage_foreground_media($id, $result, !empty($input['stage_media']));
        } finally {
            LSE_Locks::release($lock);
        }
    }
    public static function capture_cancel($input)
    {
        $id = $input['capture'] ?? '';
        if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/D', $id)) {
            throw new RuntimeException('Invalid capture session.');
        }
        LSE_Importer::cancel_open_capture($id);
        set_transient(self::key($id) . '_cancelled', true, HOUR_IN_SECONDS);
        try {
            $lease = self::delivery_lease($id);
        } catch (RuntimeException $error) {
            // The active background worker clears its spool after the in-flight batch.
            return ['cancelled' => true];
        }
        try {
            self::clear_capture($id);
            return ['cancelled' => true];
        } finally {
            LSE_Locks::release($lease);
        }
    }

    private static function clear_capture($id)
    {
        self::clear_delivery($id);
        self::remove_batch($id);
        delete_transient(self::key($id));
        delete_transient(self::key($id) . '_cancelled');
    }
}

add_action('lse_capture_cleanup', ['LSE_Capture', 'cleanup_batch'], 10, 3);
