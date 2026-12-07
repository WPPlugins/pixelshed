<?php
/**
 * Remove Pixelshed options on uninstall.
 *
 * @package Pixelshed
 */

namespace Pixelshed;

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

require_once __DIR__ . '/includes/class-cleanup.php';

/**
 * Complete cleanup or leave the plugin available for a retry.
 */
function pixelshed_uninstall(): void {
	if ( Cleanup::uninstall() ) {
		return;
	}
	$message = __( 'Pixelshed cleanup is incomplete. Click Delete again to continue. If cleanup keeps stopping, check the pixelshed_cleanup_failures option and see Multisite cleanup in the readme.', 'pixelshed' );
	if ( wp_doing_ajax() ) {
		wp_send_json_error( array( 'errorMessage' => $message ) );
	}
	wp_die( esc_html( $message ), '', array( 'back_link' => true, 'response' => 409 ) );
}

pixelshed_uninstall();
