<?php
/**
 * Site-wide aggregate savings.
 *
 * @package Pixelshed
 */

namespace Pixelshed;

defined( 'ABSPATH' ) || exit;

/**
 * Register and persist the site-wide savings counter.
 */
final class Savings {
	const OPTION = 'pixelshed_savings';
	const ROUTE  = '/pixelshed/v1/savings';
	private const MAX_INPUT = 24 * 1024 * 1024;
	private const MAX_RATIO = 100;
	private const MAX_AGE   = 600;
	private const WINDOW    = 60;
	private const USER_MAX  = array( 30, 128 * 1024 * 1024 );
	private const SITE_MAX  = array( 120, 512 * 1024 * 1024 );

	/**
	 * Register the authenticated aggregate write route.
	 */
	public static function register_route(): void {
		$delta = array(
			'required'          => true,
			'type'              => 'integer',
			'minimum'           => 1,
			'maximum'           => self::MAX_INPUT,
			'validate_callback' => array( self::class, 'validate_integer' ),
		);
		register_rest_route(
			'pixelshed/v1',
			'/savings',
			array(
				'methods'             => \WP_REST_Server::CREATABLE,
				'permission_callback' => array( self::class, 'permission' ),
				'callback'            => array( self::class, 'record' ),
				'args'                => array(
					'attachmentId'  => array_merge( $delta, array( 'maximum' => min( PHP_INT_MAX, 9007199254740991 ) ) ),
					'originalBytes' => $delta,
				),
			)
		);
	}

	/**
	 * Accept JSON integers only, within the argument's declared bounds.
	 *
	 * @param mixed            $value Request argument.
	 * @param \WP_REST_Request $request REST request.
	 * @param string           $param Argument name.
	 */
	public static function validate_integer( $value, \WP_REST_Request $request, string $param ): bool {
		$range = $request->get_attributes()['args'][ $param ];
		return is_int( $value ) && $value >= $range['minimum'] && $value <= $range['maximum'];
	}

	/**
	 * Require a REST nonce issued to a user who can upload media.
	 *
	 * @param \WP_REST_Request $request REST request.
	 * @return true|\WP_Error
	 */
	public static function permission( \WP_REST_Request $request ) {
		if ( ! current_user_can( 'upload_files' ) || ! wp_verify_nonce( $request->get_header( 'X-WP-Nonce' ), 'wp_rest' ) || ! Settings::can_optimize( Settings::get() ) ) {
			return new \WP_Error( 'pixelshed_savings_forbidden', __( 'You cannot record upload savings. Reload the page and try again.', 'pixelshed' ), array( 'status' => 403 ) );
		}
		return true;
	}

	/**
	 * Read the current saved totals for display.
	 *
	 * @return array File count, saved bytes and the subset with known original sizes.
	 */
	public static function totals(): array {
		return self::normalize( get_option( self::OPTION, array() ) );
	}

	/**
	 * Restore the expected shape when no option has been saved yet.
	 *
	 * @param mixed $value Stored WordPress option.
	 * @return array Site-wide aggregate totals.
	 */
	private static function normalize( $value ): array {
		$value = is_array( $value ) ? $value : array();
		$total = array(
			'files'          => 0,
			'bytes'          => 0,
			'measured_saved' => 0,
			'measured_input' => 0,
		);
		foreach ( $total as $key => $unused ) {
			if ( isset( $value[ $key ] ) && is_int( $value[ $key ] ) && $value[ $key ] >= 0 ) {
				$total[ $key ] = $value[ $key ];
			}
		}
		if ( $total['measured_saved'] > $total['bytes'] || $total['measured_saved'] >= $total['measured_input'] ) {
			$total['measured_saved'] = 0;
			$total['measured_input'] = 0;
		}
		return $total;
	}

	/**
	 * Return the combined byte reduction for uploads with recorded original sizes.
	 *
	 * @param array $totals Normalized site totals.
	 * @return float|null Percentage, or null until there is a measured upload.
	 */
	public static function reduction( array $totals ): ?float {
		if ( $totals['measured_saved'] < 1 || $totals['measured_saved'] >= $totals['measured_input'] ) {
			return null;
		}
		return 100 * ( $totals['measured_saved'] / $totals['measured_input'] );
	}

	/**
	 * Record a recent local upload once. Only the original byte count is client-reported.
	 *
	 * @param \WP_REST_Request $request Validated request.
	 * @return \WP_REST_Response|\WP_Error
	 */
	public static function record( \WP_REST_Request $request ) {
		global $wpdb;

		$id    = $request['attachmentId'];
		$input = $request['originalBytes'];
		$now   = time();
		$user  = get_current_user_id();
		if ( ! is_int( $id ) || $id < 1 || ! is_int( $input ) || $input < 1 || $input > self::MAX_INPUT ) {
			return self::invalid_upload();
		}
		$post = get_post( $id );
		if ( ! $post || 'attachment' !== $post->post_type || (int) $post->post_author !== $user ||
			! in_array( $post->post_mime_type, array( 'image/jpeg', 'image/png', 'image/webp' ), true ) || ! current_user_can( 'edit_post', $id ) ) {
			return self::invalid_upload();
		}
		$created = strtotime( $post->post_date_gmt . ' UTC' );
		if ( false === $created || $created > $now || $created <= $now - self::MAX_AGE ) {
			return self::invalid_upload();
		}
		$path = wp_get_original_image_path( $id, true );
		$base = wp_get_upload_dir()['basedir'];
		if ( ! $path || ! $base || wp_is_stream( $path ) || wp_is_stream( $base ) ) {
			return self::invalid_upload();
		}
		// Windows UNC and device paths can trigger external resolution before the directory check.
		if ( '\\' === DIRECTORY_SEPARATOR && ( self::has_unc_prefix( $path ) || self::has_unc_prefix( $base ) ) ) {
			return self::invalid_upload();
		}
		clearstatcache( true );
		$path = realpath( $path );
		$base = realpath( $base );
		if ( false === $path || false === $base || ! self::under_uploads( $path, $base ) ) {
			return self::invalid_upload();
		}
		// The file may disappear after realpath. Use one metadata read and reject symlinks.
		// phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
		$stat = @lstat( $path );
		if ( false === $stat || 0100000 !== ( $stat['mode'] & 0170000 ) ) {
			return self::invalid_upload();
		}
		$modified = $stat['mtime'];
		$uploaded = $stat['size'];
		if ( $modified > $now || $modified <= $now - self::MAX_AGE ||
			! is_int( $uploaded ) || $uploaded < 1 || $uploaded >= $input ||
			$uploaded <= intdiv( $input - 1, self::MAX_RATIO ) ) {
			return self::invalid_upload();
		}
		$bytes  = $input - $uploaded;

		for ( $attempt = 0; $attempt < 4; ++$attempt ) {
			$now = time();
			if ( min( $created, $modified ) <= $now - self::MAX_AGE ) {
				return self::invalid_upload();
			}
			$window = intdiv( $now, self::WINDOW );
			// Compare-and-swap needs the exact stored value, independently of the object cache.
			// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
			$row = $wpdb->get_row( $wpdb->prepare( "SELECT option_value, autoload FROM {$wpdb->options} WHERE option_name = %s", self::OPTION ) );
			if ( null === $row && $wpdb->last_error ) {
				break;
			}
			$previous = $row->option_value ?? null;
			$stored   = maybe_unserialize( $previous );
			$stored   = is_array( $stored ) ? $stored : array();
			$seen     = isset( $stored['seen'] ) && is_array( $stored['seen'] ) ? $stored['seen'] : array();
			$seen     = array_filter( $seen, static function ( $expires ) use ( $now ) {
				return $expires > $now;
			} );
			if ( isset( $seen[ $id ] ) ) {
				return new \WP_REST_Response( null, 204 );
			}
			// A damaged option must not stop accounting: unreadable rate data starts a new window.
			$rate = $stored['rate'] ?? null;
			if ( ! is_array( $rate ) || ! isset( $rate['window'], $rate['site'], $rate['users'] ) || ! is_int( $rate['window'] ) || $rate['window'] < $window || $rate['window'] > $window + 1 ||
				! self::is_usage( $rate['site'] ) || ! is_array( $rate['users'] ) ) {
				$rate = array(
					'window' => $window,
					'site'   => array( 0, 0 ),
					'users'  => array(),
				);
			}
			$usage = isset( $rate['users'][ $user ] ) && self::is_usage( $rate['users'][ $user ] ) ? $rate['users'][ $user ] : array( 0, 0 );
			if ( ! self::within_limit( $usage, self::USER_MAX, $input ) || ! self::within_limit( $rate['site'], self::SITE_MAX, $input ) ) {
				return new \WP_Error( 'pixelshed_savings_limited', __( 'Upload savings reached the recording limit. Try again in a minute.', 'pixelshed' ), array( 'status' => 429 ) );
			}
			$totals           = self::normalize( $stored );
			$totals['files'] += min( PHP_INT_MAX - $totals['files'], 1 );
			$totals['bytes'] += min( PHP_INT_MAX - $totals['bytes'], $bytes );
			if ( $input <= PHP_INT_MAX - $totals['measured_input'] ) {
				$totals['measured_input'] += $input;
				$totals['measured_saved'] += $bytes;
			}
			$seen[ $id ]             = $modified + self::MAX_AGE;
			$totals['seen']          = $seen;
			$rate['users'][ $user ]  = array( $usage[0] + 1, $usage[1] + $input );
			$rate['site']            = array( $rate['site'][0] + 1, $rate['site'][1] + $input );
			$totals['rate']          = $rate;
			$next                    = maybe_serialize( $totals );
			if ( null === $previous ) {
				// The unique option name arbitrates first writes, including on SQLite.
				$suppressed = $wpdb->suppress_errors( true );
				// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
				$inserted = $wpdb->query( $wpdb->prepare( "INSERT INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'no')", self::OPTION, $next ) );
				$wpdb->suppress_errors( $suppressed );
				if ( 1 === $inserted ) {
					wp_cache_delete( 'notoptions', 'options' );
					return new \WP_REST_Response( null, 204 );
				}
				continue;
			}
			// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
			$changed = $wpdb->query( $wpdb->prepare( "UPDATE {$wpdb->options} SET option_value = %s, autoload = 'no' WHERE option_name = %s AND option_value = %s AND autoload = %s", $next, self::OPTION, $previous, $row->autoload ) );
			if ( 1 === $changed ) {
				if ( 'no' !== $row->autoload ) {
					wp_cache_delete( 'alloptions', 'options' );
				}
				wp_cache_delete( self::OPTION, 'options' );
				return new \WP_REST_Response( null, 204 );
			}
			if ( false === $changed ) {
				break;
			}
		}
		return new \WP_Error( 'pixelshed_savings_unavailable', __( 'Upload savings could not be recorded.', 'pixelshed' ), array( 'status' => 503 ) );
	}

	/** Check for a Windows network or device namespace prefix. */
	private static function has_unc_prefix( string $path ): bool {
		return 0 === strpos( str_replace( '\\', '/', $path ), '//' );
	}

	/** Compare canonical paths on a directory boundary. */
	private static function under_uploads( string $path, string $base ): bool {
		if ( '\\' === DIRECTORY_SEPARATOR ) {
			$path = str_replace( '\\', '/', $path );
			$base = str_replace( '\\', '/', $base );
		}
		return 0 === strpos( $path, rtrim( $base, '/' ) . '/' );
	}

	/**
	 * Check the stored shape of a count and byte pair.
	 *
	 * @param mixed $usage Stored value.
	 */
	private static function is_usage( $usage ): bool {
		return is_array( $usage ) && isset( $usage[0], $usage[1] ) && is_int( $usage[0] ) && is_int( $usage[1] );
	}

	/** Return whether both the count and input size fit this window. */
	private static function within_limit( array $usage, array $limit, int $input ): bool {
		return $usage[0] < $limit[0] && $input <= $limit[1] - $usage[1];
	}

	/** Reject an upload that cannot be used for accounting. */
	private static function invalid_upload(): \WP_Error {
		return new \WP_Error( 'pixelshed_savings_invalid', __( 'Savings require a recent image upload and a plausible original file size.', 'pixelshed' ), array( 'status' => 400 ) );
	}
}
