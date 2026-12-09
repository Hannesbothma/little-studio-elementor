<?php
// Run inside a disposable WordPress installation with an authenticated test administrator.
if (
    PHP_SAPI !== 'cli' ||
    !defined('ABSPATH') ||
    !current_user_can('manage_options')
) {
    throw new RuntimeException(
        'Requires WordPress CLI with a test administrator.',
    );
}

$check = static function ($condition, $reason) {
    if (!$condition) {
        throw new RuntimeException($reason);
    }
};
$token = bin2hex(random_bytes(12));
$inventory = [
    'converter_version' => LSE_CONVERTER_VERSION,
    'fingerprint' => hash('sha256', $token),
    'site_id' => $token,
    'title' => 'Storage integrity ' . $token,
    'pages' => [
        [
            'key' => 'home',
            'title' => 'Storage integrity',
            'slug' => $token,
            'url' => 'https://storage.example/',
        ],
    ],
    'site' => ['home_key' => 'home', 'navigation' => []],
];
$job = LSE_Importer::start($inventory);
$id = $job['pages'][0]['id'];
$key = '_lse_job_' . $job['id'];
$payload = [
    'job' => $job['id'],
    'key' => 'home',
    'elements' => [
        [
            'id' => 'fcab0001',
            'elType' => 'widget',
            'widgetType' => 'heading',
            'settings' => ['title' => 'Storage integrity'],
            'elements' => [],
        ],
    ],
    'css' => '.storage-check{color:red}',
    'source' => ['html' => '<h1>Integrity</h1>', 'css' => '', 'js' => ''],
    'compact' => true,
];
$reject = static function ($field, $action) use ($id, $check) {
    $hit = false;
    $filter = static function ($prior, $post, $key) use ($id, $field, &$hit) {
        if (!$hit && $post === $id && $key === $field) {
            $hit = true;
            return true; // A third-party hook claims success without storing the value.
        }
        return $prior;
    };
    add_filter('update_post_metadata', $filter, 10, 3);
    try {
        $action();
        throw new RuntimeException(
            'An unpersisted write to ' . $field . ' was accepted.',
        );
    } catch (LSE_Import_Error $error) {
        $check(
            $hit && ($error->details['field'] ?? '') === $field,
            $error->getMessage(),
        );
    } finally {
        remove_filter('update_post_metadata', $filter, 10);
    }
};
$save = static fn() => LSE_Importer::page($payload);
$reject('_lse_save_before', $save);
$reject('_lse_css', $save);
$check(
    !get_option($key)['pages'][0]['done'],
    'Silently rejected CSS was marked done.',
);
$check(
    !metadata_exists('post', $id, '_elementor_data'),
    'Failed save retained a partial Elementor page.',
);
$save();
LSE_Importer::finish(['job' => $job['id']]);
$status = LSE_Importer::status(['job' => $job['id']]);
$refresh = $inventory;
$refresh['fingerprint'] = hash('sha256', $token . '-refresh');
$refresh['operation_id'] = $token;
$refresh['target_job'] = $job['id'];
$refresh['expected_stamps'] = ['home' => $status['pages'][0]['current_stamp']];
$refresh['overwrite'] = true;
LSE_Importer::prepare($refresh);
$updated = $payload;
$updated['css'] = '.storage-check{color:blue}';
$updated['elements'][0]['settings']['title'] = 'Refreshed heading';
$reject('_lse_refresh_backup', static fn() => LSE_Importer::page($updated));
LSE_Importer::page($updated);
LSE_Importer::finish(['job' => $job['id']]);
$status = LSE_Importer::status(['job' => $job['id']]);
$restore = static fn() => LSE_Importer::restore_refresh([
    'job' => $job['id'],
    'key' => 'home',
    'expected_stamp' => $status['pages'][0]['current_stamp'],
    'consent' => true,
]);
$reject('_lse_css', $restore);
$check(
    metadata_exists('post', $id, '_lse_refresh_backup'),
    'Failed restore discarded the backup.',
);
$check(
    get_post_meta($id, '_lse_css', true) === $updated['css'],
    'Failed restore left partially restored content.',
);
$restore();
$check(
    get_post_meta($id, '_lse_css', true) === $payload['css'],
    'Retry failed to restore CSS.',
);
$check(
    !metadata_exists('post', $id, '_lse_refresh_backup'),
    'Completed restore retained its backup.',
);

$method = new ReflectionMethod(
    LSE_Importer::class,
    'attachment_used_elsewhere',
);
if (PHP_VERSION_ID < 80100) {
    $method->setAccessible(true);
}
$attachment = wp_insert_attachment([
    'post_title' => $token,
    'post_mime_type' => 'image/png',
]);
global $wpdb;
$suppressed = $wpdb->suppress_errors();
$break_query = static function ($sql) {
    return str_starts_with($sql, 'SELECT EXISTS(')
        ? 'SELECT * FROM missing_lse_storage_test_table'
        : $sql;
};
add_filter('query', $break_query);
try {
    $check(
        $method->invoke(null, $attachment, $job['id'], [$id]) === null,
        'Lookup failure was classified as a confirmed file reference.',
    );
} finally {
    remove_filter('query', $break_query);
    $wpdb->suppress_errors($suppressed);
}
$check(
    $method->invoke(null, $attachment, $job['id'], [$id]) === false,
    'Unreferenced file was retained.',
);
update_post_meta($id, '_thumbnail_id', $attachment);
$check(
    $method->invoke(null, $attachment, $job['id'], []) === true,
    'A referenced file was classified as unused.',
);
wp_delete_attachment($attachment, true);
$status = LSE_Importer::status(['job' => $job['id']]);
LSE_Importer::remove_import([
    'job' => $job['id'],
    'consent' => true,
    'permanent' => true,
    'expected_stamps' => ['home' => $status['pages'][0]['current_stamp']],
]);
echo "PASS rejected checkpoint, CSS, backup, restore retry, failed lookup and shared attachment.\n";
