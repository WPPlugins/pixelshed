<?php
/**
 * Option cleanup for uninstall and resumable WP-CLI runs.
 *
 * @package Pixelshed
 */

namespace Pixelshed;

defined( 'ABSPATH' ) || exit;

/** Remove only Pixelshed options. */
final class Cleanup {
	private const OPTIONS = array( 'pixelshed_settings', 'pixelshed_savings' );
	private const FAILURES = 'pixelshed_cleanup_failures';
	private const PAGE_SIZE = 10;
	private const PAGES_PER_REQUEST = 10;
	private const REQUEST_SECONDS = 4;

	/** Remove a bounded set of options and allow WordPress to delete the files only when complete. */
	public static function uninstall(): bool {
		global $wpdb;

		$deadline = microtime( true ) + self::REQUEST_SECONDS;
		$previous = null;
		try {
			$previous = $wpdb->suppress_errors( true );
			// The site IDs span the installation. Resume from the same option on every network.
			$network = is_multisite() ? get_main_network_id() : null;
			$saved   = self::read_checkpoint( $network );
			$after   = is_array( $saved ) && isset( $saved['after'] ) && is_int( $saved['after'] ) ? max( 0, $saved['after'] ) : 0;
			if ( ! self::checkpoint( $network, $after, 'running' ) ) {
				return false;
			}
			if ( null === $network ) {
				try {
					self::current_site();
				} catch ( \Throwable $error ) {
					self::checkpoint( $network, 0, 'site_cleanup_failed', get_current_blog_id() );
					return false;
				}
				return self::clear_checkpoint( $network );
			}
			for ( $page = 0; $page < self::PAGES_PER_REQUEST && microtime( true ) < $deadline; ++$page ) {
				try {
					$ids = self::site_ids( $after, self::PAGE_SIZE );
				} catch ( \Throwable $error ) {
					self::checkpoint( $network, $after, 'site_listing_failed' );
					return false;
				}
				foreach ( $ids as $site_id ) {
					if ( microtime( true ) >= $deadline ) {
						self::checkpoint( $network, $after, 'paused' );
						return false;
					}
					try {
						self::clean_site( $site_id );
					} catch ( \Throwable $error ) {
						self::checkpoint( $network, $after, 'site_cleanup_failed', $site_id );
						return false;
					}
					$after = $site_id;
				}
				if ( count( $ids ) < self::PAGE_SIZE ) {
					return self::clear_checkpoint( $network );
				}
				if ( ! self::checkpoint( $network, $after, 'running' ) ) {
					return false;
				}
			}
			self::checkpoint( $network, $after, 'paused' );
		} catch ( \Throwable $error ) {
			// Keep the last durable checkpoint. The next delete request can replay the page.
		} finally {
			if ( null !== $previous ) {
				try {
					$wpdb->suppress_errors( $previous );
				} catch ( \Throwable $error ) {
					// Keep the deletion decision even if a database drop-in throws.
				}
			}
		}
		return false;
	}

	/** Read from the same option on every retry. A failed read must never authorize cleanup. */
	private static function read_checkpoint( ?int $network ) {
		global $wpdb;
		$value = null === $network ? get_option( self::FAILURES, null ) : get_network_option( $network, self::FAILURES, null );
		if ( $wpdb->last_error ) {
			throw new \RuntimeException( 'Could not read the Pixelshed cleanup checkpoint.' );
		}
		return $value;
	}

	/** Persist and verify the cursor before processing another page. */
	private static function checkpoint( ?int $network, int $after, string $status, ?int $site_id = null ): bool {
		$value = array( 'after' => $after, 'status' => $status, 'site_id' => $site_id );
		if ( null === $network ) {
			update_option( self::FAILURES, $value, false );
		} else {
			update_network_option( $network, self::FAILURES, $value );
		}
		return self::read_checkpoint( $network ) === $value;
	}

	/** Verify that cleanup left no checkpoint. */
	private static function clear_checkpoint( ?int $network ): bool {
		if ( null === $network ) {
			delete_option( self::FAILURES );
		} else {
			delete_network_option( $network, self::FAILURES );
		}
		return null === self::read_checkpoint( $network );
	}

	/**
	 * Remove one batch and report the last completed site ID.
	 *
	 * ## OPTIONS
	 *
	 * [--after=<id>]
	 * : Continue after this site ID.
	 *
	 * [--limit=<count>]
	 * : Clean up to this many sites (1 to 100, default 100).
	 *
	 * @param array $args Positional arguments.
	 * @param array $options Named arguments.
	 */
	public static function cli( array $args, array $options ): void {
		$after = filter_var( $options['after'] ?? '0', FILTER_VALIDATE_INT, array( 'options' => array( 'min_range' => 0 ) ) );
		$limit = filter_var( $options['limit'] ?? '100', FILTER_VALIDATE_INT, array( 'options' => array( 'min_range' => 1, 'max_range' => 100 ) ) );
		if ( false === $after || false === $limit ) {
			\WP_CLI::error( 'Use a nonnegative site ID for --after and a --limit from 1 to 100.' );
			return;
		}
		try {
			if ( ! is_multisite() ) {
				self::current_site();
				\WP_CLI::success( 'Cleanup complete.' );
				return;
			}
			$ids = self::batch( $after, $limit );
		} catch ( \Throwable $error ) {
			\WP_CLI::error( $error->getMessage() );
			return;
		}
		\WP_CLI::success( count( $ids ) < $limit ? 'Cleanup complete.' : 'Continue with --after=' . end( $ids ) );
	}

	/**
	 * Clean a bounded page in site ID order, so retrying the same cursor is safe.
	 *
	 * @param int $after Last completed site ID.
	 * @param int $limit Maximum sites in this batch.
	 * @return int[] Site IDs cleaned in this batch.
	 */
	public static function batch( int $after, int $limit ): array {
		$ids = self::site_ids( $after, $limit );
		foreach ( $ids as $site_id ) {
			self::clean_site( $site_id );
		}
		return $ids;
	}

	/** Get a page of site IDs independently of the cleanup for each site. */
	private static function site_ids( int $after, int $limit ): array {
		global $wpdb;

		// A site ID cursor stays valid when earlier sites are deleted between runs.
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		$ids = $wpdb->get_col( $wpdb->prepare( "SELECT blog_id FROM {$wpdb->blogs} WHERE blog_id > %d ORDER BY blog_id ASC LIMIT %d", $after, $limit ) );
		if ( $wpdb->last_error || ! is_array( $ids ) ) {
			throw new \RuntimeException( 'Could not list sites. Retry the last cleanup batch.' );
		}
		return array_map( 'intval', $ids );
	}

	/** Always restore the context, including when a switch_blog hook throws. */
	private static function clean_site( int $site_id ): void {
		$depth = count( $GLOBALS['_wp_switched_stack'] ?? array() );
		try {
			switch_to_blog( $site_id );
			self::current_site();
		} finally {
			$failure = null;
			while ( count( $GLOBALS['_wp_switched_stack'] ?? array() ) > $depth ) {
				try {
					restore_current_blog();
				} catch ( \Throwable $error ) {
					$failure = $error;
				}
			}
			if ( null !== $failure ) {
				throw $failure;
			}
		}
	}

	/** Remove the options for the active site, including already clean sites. */
	private static function current_site(): void {
		global $wpdb;

		$failed = false;
		foreach ( self::OPTIONS as $option ) {
			if ( delete_option( $option ) ) {
				continue;
			}
			if ( $wpdb->last_error ) {
				$failed = true;
				continue;
			}
			// A cached default cannot distinguish a missing row from a failed read.
			// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
			$id = $wpdb->get_var( $wpdb->prepare( "SELECT option_id FROM {$wpdb->options} WHERE option_name = %s", $option ) );
			$failed = $failed || null !== $id || (bool) $wpdb->last_error;
		}
		if ( $failed ) {
			throw new \RuntimeException( 'Could not delete Pixelshed options. Retry the last cleanup batch.' );
		}
	}
}
