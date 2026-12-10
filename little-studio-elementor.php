<?php
/**
 * Plugin Name: Little Studio to Elementor
 * Description: Capture website links or import JSON/HTML into Elementor, then manage, refresh and edit imported pages.
 * Version: 0.12.38
 * Plugin URI: https://github.com/Hannesbothma/little-studio-elementor
 * Update URI: https://github.com/Hannesbothma/little-studio-elementor
 * Requires at least: 6.8
 * Requires PHP: 8.0
 * Author: Little Studio
 * License: GPL-3.0-or-later
 * Text Domain: little-studio-elementor
 */
if ( ! defined( 'ABSPATH' ) ) { exit; }
define( 'LSE_VERSION', '0.12.38' );
define( 'LSE_FILE', __FILE__ );
// Keep this identity stable while the converted Elementor output stays compatible.
define( 'LSE_CONVERTER_VERSION', 'capture-v23-0.12.22' );
require_once __DIR__ . '/includes/errors.php';
require_once __DIR__ . '/includes/css.php';
require_once __DIR__ . '/includes/locks.php';
require_once __DIR__ . '/includes/timing.php';
require_once __DIR__ . '/includes/page-save.php';
require_once __DIR__ . '/includes/management.php';
require_once __DIR__ . '/includes/media.php';
require_once __DIR__ . '/includes/navigation.php';
require_once __DIR__ . '/includes/native-elementor.php';
require_once __DIR__ . '/includes/spool.php';
require_once __DIR__ . '/includes/background-import.php';
require_once __DIR__ . '/includes/streaming-import.php';
require_once __DIR__ . '/includes/stream-links.php';
require_once __DIR__ . '/includes/theme-parts.php';
require_once __DIR__ . '/includes/importer.php';
require_once __DIR__ . '/includes/fetch.php';
require_once __DIR__ . '/includes/background-capture.php';
require_once __DIR__ . '/includes/capture.php';
require_once __DIR__ . '/includes/seo.php';
require_once __DIR__ . '/includes/scrolling.php';
require_once __DIR__ . '/includes/appearance.php';
require_once __DIR__ . '/includes/styles.php';
require_once __DIR__ . '/includes/structure.php';
require_once __DIR__ . '/includes/renderer.php';
require_once __DIR__ . '/includes/plugin.php';
require_once __DIR__ . '/includes/updates.php';
LSE_Media::init();
LSE_SEO::init();
LSE_Scrolling::init();
LSE_Appearance::init();
LSE_Updates::init();
LSE_Plugin::init();
add_action('wp_loaded', ['LSE_Spool', 'recover_workers']);
add_filter('elementor/document/load/data', ['LSE_Importer', 'projected_stream_elements'], 5, 2);
// Elementor 3.x frontend versions predate the document/load/data renderer hook.
add_action('elementor/init', static function () {
    if (version_compare(ELEMENTOR_VERSION, '4.0', '<')) {
        add_filter('elementor/frontend/builder_content_data', ['LSE_Importer', 'projected_stream_elements'], 5, 2);
        add_filter('elementor/document/config', ['LSE_Importer', 'legacy_stream_editor_config'], 5, 2);
    }
});
add_filter('elementor/document/save/data', ['LSE_Importer', 'project_stream_save'], 5, 2);
add_action('transition_post_status', ['LSE_Importer', 'stream_status_changed'], 10, 3);
add_action('lse_materialize_stream_links', ['LSE_Importer', 'materialize_stream_links'], 10, 3);
add_action('lse_import_work', ['LSE_Importer', 'background_work'], 10, 2);
add_action('lse_file_cleanup', ['LSE_Importer', 'file_cleanup_work'], 10, 2);
add_action('lse_import_prune', ['LSE_Importer', 'background_prune'], 10, 2);
add_action('lse_scan_work', ['LSE_Capture', 'capture_work'], 10, 2);
add_action('lse_scan_prune', ['LSE_Capture', 'capture_prune'], 10, 2);
