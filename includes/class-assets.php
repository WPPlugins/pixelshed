<?php
/**
 * Admin-only scripts and configuration.
 *
 * @package Pixelshed
 */

namespace Pixelshed;

defined( 'ABSPATH' ) || exit;

/**
 * Register and enqueue assets on supported admin screens.
 */
final class Assets {
	private const ADMIN   = 'pixelshed-admin';
	private const EDITOR  = 'pixelshed-editor';
	private const OPTIONS = 'pixelshed-settings';
	private const UPLOAD_REVISION = VERSION . '-8';

	/**
	 * Register the stylesheet and shared codec scripts.
	 */
	private static function register_common(): void {
		wp_register_style( 'pixelshed', plugins_url( 'assets/admin.css', FILE ), array(), self::UPLOAD_REVISION );
		wp_register_script( 'pixelshed-core', plugins_url( 'assets/pixelshed-core.js', FILE ), array(), self::UPLOAD_REVISION, true );
		wp_register_script( 'pixelshed-codec', plugins_url( 'assets/pixelshed-codec.js', FILE ), array( 'pixelshed-core' ), self::UPLOAD_REVISION, true );
	}

	/**
	 * Attach the bundled JavaScript catalogs for a registered script.
	 *
	 * @param string $handle WordPress script handle.
	 */
	private static function translations( string $handle ): void {
		wp_set_script_translations( $handle, 'pixelshed', plugin_dir_path( FILE ) . 'languages' );
	}

	/**
	 * Load upload assets and the local preview on the appropriate admin screens.
	 *
	 * @param string $hook Current admin hook suffix.
	 */
	public static function admin_enqueue( string $hook ): void {
		if ( 'settings_page_pixelshed' === $hook && current_user_can( 'manage_options' ) ) {
			self::register_common();
			wp_enqueue_style( 'pixelshed' );
			wp_enqueue_script( self::OPTIONS, plugins_url( 'assets/pixelshed-settings.js', FILE ), array( 'pixelshed-codec', 'wp-i18n' ), self::UPLOAD_REVISION, true );
			self::translations( self::OPTIONS );
			wp_add_inline_script( self::OPTIONS, 'window.pixelshed_preview_worker_url = ' . wp_json_encode( self::worker_url(), JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT ) . ';', 'before' );
			return;
		}
		if ( in_array( $hook, array( 'upload.php', 'media-new.php', 'media-upload.php', 'post.php', 'post-new.php' ), true ) || wp_script_is( 'wp-plupload', 'enqueued' ) ) {
			self::enqueue_upload();
		}
	}

	/**
	 * Return the versioned URL of the shared browser worker.
	 */
	private static function worker_url(): string {
		return add_query_arg( 'ver', self::UPLOAD_REVISION, plugins_url( 'assets/pixelshed-worker.js', FILE ) );
	}

	/**
	 * Add the block editor adapter to eligible editor screens.
	 */
	public static function editor_enqueue(): void {
		if ( ! is_admin() || ! self::enqueue_upload() ) {
			return;
		}
		wp_enqueue_script( self::EDITOR, plugins_url( 'assets/pixelshed-editor.js', FILE ), array( self::ADMIN, 'wp-data', 'wp-block-editor' ), self::UPLOAD_REVISION, true );
		wp_add_inline_script( self::ADMIN, 'if (window.pixelshed_config) { window.pixelshed_config.editor = true; }', 'before' );
	}

	/**
	 * Attach the shared upload adapter and its configuration.
	 *
	 * @return bool Whether the adapter is enqueued.
	 */
	private static function enqueue_upload(): bool {
		if ( wp_script_is( self::ADMIN, 'enqueued' ) ) {
			return true;
		}
		$settings = Settings::get();
		/**
		 * Filters the compression settings applied to the current upload screen.
		 *
		 * @param array           $settings Sanitized saved settings.
		 * @param \WP_Screen|null $screen   Current admin screen, if available.
		 */
		$upload_settings = apply_filters( 'pixelshed_upload_settings', $settings, get_current_screen() );
		if ( is_array( $upload_settings ) ) {
			$settings = Settings::sanitize( array_replace( $settings, $upload_settings ) );
		}
		if ( ! Settings::can_optimize( $settings ) ) {
			return false;
		}
		self::register_common();
		wp_enqueue_style( 'pixelshed' );
		wp_enqueue_script( self::ADMIN, plugins_url( 'assets/pixelshed-admin.js', FILE ), array( 'pixelshed-codec', 'plupload', 'wp-i18n' ), self::UPLOAD_REVISION, true );
		self::translations( self::ADMIN );

		// Install the adapter before core constructs its Plupload instances.
		$scripts = wp_scripts();
		foreach ( array( 'wp-plupload', 'plupload-handlers' ) as $handle ) {
			if ( isset( $scripts->registered[ $handle ] ) ) {
				$scripts->registered[ $handle ]->deps[] = self::ADMIN;
			}
		}

		$config = array(
			'maxWidth'   => $settings['max_width'],
			'maxHeight'  => $settings['max_height'],
			'quality'    => $settings['quality'],
			'minKb'      => $settings['min_kb'],
			'webp'       => $settings['webp'] && Settings::server_can_convert(),
			'pngWebp'    => $settings['png_webp'],
			'keepHdr'    => $settings['keep_hdr'],
			'workerUrl'  => self::worker_url(),
			'uploadUrl'  => admin_url( 'async-upload.php' ),
			'savingsUrl' => rest_url( ltrim( Savings::ROUTE, '/' ) ),
			'nonce'      => wp_create_nonce( 'wp_rest' ),
		);
		$json   = wp_json_encode( $config, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT );
		if ( false !== $json ) {
			wp_add_inline_script( self::ADMIN, 'window.pixelshed_config = ' . $json . ';', 'before' );
		}
		return true;
	}
}
