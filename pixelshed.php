<?php
/**
 * Plugin Name: Pixelshed – Image Optimizer & Compressor (WebP, JPEG, PNG)
 * Description: Resize and compress JPEG, PNG and WebP in your browser before uploading images to WordPress.
 * Version: 0.9.3
 * Requires at least: 6.4
 * Requires PHP: 7.4
 * Author: Zydeno
 * Author URI: https://zydeno.com/
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html
 * Text Domain: pixelshed
 * Domain Path: /languages
 *
 * @package Pixelshed
 */

namespace Pixelshed;

defined( 'ABSPATH' ) || exit;

const VERSION = '0.9.3';
const FILE    = __FILE__;

require_once __DIR__ . '/includes/class-settings.php';
require_once __DIR__ . '/includes/class-savings.php';
require_once __DIR__ . '/includes/class-assets.php';

if ( defined( 'WP_CLI' ) && WP_CLI ) {
	require_once __DIR__ . '/includes/class-cleanup.php';
	\WP_CLI::add_command( 'pixelshed cleanup', array( Cleanup::class, 'cli' ) );
}
add_action( 'admin_init', array( Settings::class, 'register' ) );
add_action( 'admin_menu', array( Settings::class, 'add_page' ) );
add_action( 'rest_api_init', array( Savings::class, 'register_route' ) );
add_action( 'admin_enqueue_scripts', array( Assets::class, 'admin_enqueue' ) );
add_action( 'enqueue_block_editor_assets', array( Assets::class, 'editor_enqueue' ) );
