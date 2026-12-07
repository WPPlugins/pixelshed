<?php
/**
 * Settings and role eligibility.
 *
 * @package Pixelshed
 */

namespace Pixelshed;

defined( 'ABSPATH' ) || exit;

/**
 * Define, render and validate the Pixelshed settings.
 */
final class Settings {
	const OPTION = 'pixelshed_settings';
	const GROUP  = 'pixelshed';
	const PAGE   = 'pixelshed';

	/**
	 * Default settings for a new site.
	 *
	 * @return array
	 */
	public static function defaults(): array {
		return array(
			'enabled'    => true,
			'max_width'  => 2560,
			'max_height' => 2560,
			'quality'    => 82,
			'min_kb'     => 100,
			'webp'       => false,
			'png_webp'   => false,
			'keep_hdr'   => false,
			'all_roles'  => true,
			'roles'      => array(),
		);
	}

	/**
	 * Clean form input and stored values, including options from older versions.
	 *
	 * @param mixed $value Settings input.
	 * @return array
	 */
	public static function sanitize( $value ): array {
		$defaults = self::defaults();
		$value    = is_array( $value ) ? $value : array();
		$result   = $defaults;

		foreach ( array( 'enabled', 'webp', 'png_webp', 'keep_hdr', 'all_roles' ) as $key ) {
			$flag = $value[ $key ] ?? $defaults[ $key ];
			if ( in_array( $flag, array( true, 1, '1' ), true ) ) {
				$result[ $key ] = true;
			} elseif ( in_array( $flag, array( false, 0, '0', '' ), true ) ) {
				$result[ $key ] = false;
			}
		}

		foreach ( array(
			'max_width'  => 65535,
			'max_height' => 65535,
			'quality'    => 100,
			'min_kb'     => 1048576,
		) as $key => $maximum ) {
			$number = $value[ $key ] ?? null;
			if ( is_int( $number ) || ( is_string( $number ) && preg_match( '/\A-?[0-9]+\z/', $number ) ) ) {
				$result[ $key ] = max( 'quality' === $key ? 1 : 0, min( $maximum, (int) $number ) );
			}
		}
		$side = $value['max_side'] ?? null;
		if ( is_int( $side ) || ( is_string( $side ) && preg_match( '/\A-?[0-9]+\z/', $side ) ) ) {
			$result['max_width']  = max( 0, min( 65535, (int) $side ) );
			$result['max_height'] = $result['max_width'];
		}

		$roles = $value['roles'] ?? array();
		if ( is_array( $roles ) ) {
			$known = wp_roles()->get_names();
			foreach ( $roles as $role ) {
				if ( is_string( $role ) && isset( $known[ $role ] ) && ! in_array( $role, $result['roles'], true ) ) {
					$result['roles'][] = $role;
				}
			}
		}
		return $result;
	}

	/**
	 * Read and normalize the current site settings.
	 *
	 * @return array Sanitized settings.
	 */
	public static function get(): array {
		return self::sanitize( get_option( self::OPTION, self::defaults() ) );
	}

	/**
	 * Decide whether to load the upload interface for this user.
	 *
	 * @param array $settings Saved settings.
	 * @return bool
	 */
	public static function can_optimize( array $settings ): bool {
		if ( ! current_user_can( 'upload_files' ) ) {
			return false;
		}
		$user    = wp_get_current_user();
		$enabled = $settings['enabled'] && ( $settings['all_roles'] || array_intersect( $settings['roles'], $user->roles ) );

		/**
		 * Filters whether Pixelshed is enabled for an uploader.
		 *
		 * @param bool     $enabled  Whether Pixelshed is enabled.
		 * @param \WP_User $user     Current user with upload_files.
		 * @param array    $settings Sanitized settings.
		 */
		return (bool) apply_filters( 'pixelshed_enabled_for_user', $enabled, $user, $settings );
	}

	/**
	 * Check the current user's WebP upload access and the site image editor.
	 *
	 * @return bool Whether WordPress can accept and edit WebP.
	 */
	public static function server_can_convert(): bool {
		return in_array( 'image/webp', get_allowed_mime_types(), true ) &&
			wp_image_editor_supports( array( 'mime_type' => 'image/webp' ) );
	}

	/**
	 * Place Pixelshed in the WordPress Settings menu.
	 */
	public static function add_page(): void {
		add_options_page(
			esc_html__( 'Pixelshed', 'pixelshed' ),
			esc_html__( 'Pixelshed', 'pixelshed' ),
			'manage_options',
			self::PAGE,
			array( self::class, 'render' )
		);
	}

	/**
	 * Register the option with the Settings API.
	 */
	public static function register(): void {
		register_setting(
			self::GROUP,
			self::OPTION,
			array(
				'type'              => 'array',
				'default'           => self::defaults(),
				'sanitize_callback' => array( self::class, 'sanitize' ),
			)
		);
	}

	/**
	 * Render an integer setting with a visible, associated label.
	 *
	 * @param string $key Option name.
	 * @param int    $value Saved integer.
	 * @param int    $max Upper bound.
	 * @param string $label Accessible label.
	 */
	private static function number( string $key, int $value, int $max, string $label ): void {
		?>
		<input type="number" step="1" min="0" max="<?php echo esc_attr( (string) $max ); ?>" required
			id="<?php echo esc_attr( 'px-' . $key ); ?>" aria-label="<?php echo esc_attr( $label ); ?>"
			name="<?php echo esc_attr( self::OPTION . '[' . $key . ']' ); ?>" value="<?php echo esc_attr( (string) $value ); ?>">
		<?php
	}

	/**
	 * Render a switch with a form value for its unchecked state.
	 *
	 * @param string $key Option name.
	 * @param bool   $value Saved value.
	 * @param string $label Visible label.
	 * @param bool   $webp Whether the switch needs the WebP probe.
	 * @param string $description_id ID of associated help text.
	 */
	private static function toggle( string $key, bool $value, string $label, bool $webp = false, string $description_id = '' ): void {
		$name           = self::OPTION . '[' . $key . ']';
		$description_id = $webp ? 'px-webp-status' : $description_id;
		?>
		<div class="px-toggle">
			<input type="hidden" name="<?php echo esc_attr( $name ); ?>" value="<?php echo esc_attr( $webp && $value ? '1' : '0' ); ?>">
			<label><input type="checkbox" id="<?php echo esc_attr( 'px-' . $key ); ?>" name="<?php echo esc_attr( $name ); ?>" value="1"
				<?php checked( $value ); ?>
				<?php if ( $webp ) : ?>
					disabled data-pixelshed-webp
				<?php endif; ?>
				<?php if ( $description_id ) : ?>
					aria-describedby="<?php echo esc_attr( $description_id ); ?>"
				<?php endif; ?>>
				<?php echo esc_html( $label ); ?></label>
		</div>
		<?php
	}

	/**
	 * Render the site-wide savings panel.
	 */
	private static function stats(): void {
		$totals    = Savings::totals();
		$reduction = Savings::reduction( $totals );
		?>
		<section class="px-panel" aria-label="<?php esc_attr_e( 'Total savings', 'pixelshed' ); ?>">
			<?php if ( $totals['files'] ) : ?>
				<div class="px-stat">
					<div><div class="px-big"><?php echo esc_html( number_format_i18n( $totals['files'] ) ); ?></div>
						<div class="px-sub"><?php esc_html_e( 'Images compressed', 'pixelshed' ); ?></div></div>
					<div><div class="px-big"><?php echo esc_html( size_format( $totals['bytes'], 1 ) ); ?></div>
						<div class="px-sub"><?php esc_html_e( 'Saved before upload', 'pixelshed' ); ?></div></div>
					<div>
						<?php if ( null === $reduction ) : ?>
							<div class="px-big" aria-hidden="true">&mdash;</div>
							<div class="px-sub"><?php esc_html_e( 'Average unavailable for earlier uploads', 'pixelshed' ); ?></div>
						<?php else : ?>
							<div class="px-big">
								<?php
								/* translators: %s: Percentage reduction in size. */
								printf( esc_html__( '−%s%%', 'pixelshed' ), esc_html( number_format_i18n( $reduction, 1 ) ) );
								?>
							</div>
							<div class="px-sub"><?php esc_html_e( 'Average size reduction', 'pixelshed' ); ?></div>
							<div class="px-help"><?php esc_html_e( 'Original sizes are reported by the uploader.', 'pixelshed' ); ?></div>
						<?php endif; ?>
					</div>
				</div>
			<?php else : ?>
				<div class="px-empty">
					<svg width="40" height="40" aria-hidden="true" focusable="false"><use href="#pixelshed-icon-shrink"/></svg>
					<h2><?php esc_html_e( 'No images compressed yet', 'pixelshed' ); ?></h2>
					<p><?php esc_html_e( 'Upload an image to the Media Library to see your savings here.', 'pixelshed' ); ?></p>
				</div>
			<?php endif; ?>
			<div class="px-save"><svg width="18" height="18" aria-hidden="true" focusable="false"><use href="#pixelshed-icon-check"/></svg>
				<span><?php esc_html_e( 'Compression runs in your browser. Uploads go straight to your WordPress site.', 'pixelshed' ); ?></span></div>
		</section>
		<?php
	}

	/**
	 * Render the form for compression options.
	 *
	 * @param array $settings Current options.
	 */
	private static function compression( array $settings ): void {
		$server_support = self::server_can_convert();
		?>
		<form action="options.php" method="post" class="px-panel" id="px-compression" aria-labelledby="px-compression-title">
			<?php settings_fields( self::GROUP ); ?>
			<header>
				<h2 id="px-compression-title"><?php esc_html_e( 'Compression', 'pixelshed' ); ?></h2>
				<p><?php esc_html_e( 'Applied to supported upload controls in WordPress.', 'pixelshed' ); ?></p>
			</header>
			<div class="px-row">
				<label for="px-enabled"><?php esc_html_e( 'Compress on upload', 'pixelshed' ); ?></label>
				<?php self::toggle( 'enabled', $settings['enabled'], __( 'Turn on', 'pixelshed' ) ); ?>
			</div>
			<div class="px-row">
				<div><label for="px-quality"><?php esc_html_e( 'Quality', 'pixelshed' ); ?></label>
					<div class="px-help" id="px-quality-help"><?php esc_html_e( 'For JPEG and WebP. Higher values retain more detail.', 'pixelshed' ); ?></div></div>
				<div class="px-range">
					<input type="range" id="px-quality" name="pixelshed_settings[quality]"
						min="<?php echo esc_attr( (string) min( 40, $settings['quality'] ) ); ?>" max="100"
						value="<?php echo esc_attr( (string) $settings['quality'] ); ?>" aria-describedby="px-quality-help">
					<output for="px-quality" id="px-quality-value" aria-hidden="true"><?php echo esc_html( number_format_i18n( $settings['quality'] ) ); ?></output>
				</div>
			</div>
			<div class="px-row">
				<div><b><?php esc_html_e( 'Maximum size', 'pixelshed' ); ?></b>
					<div class="px-help"><?php esc_html_e( 'Larger images are scaled down. Use 0 for no limit.', 'pixelshed' ); ?></div></div>
				<div class="px-field">
					<?php if ( $settings['max_width'] === $settings['max_height'] ) : ?>
						<?php self::number( 'max_side', $settings['max_width'], 65535, __( 'Maximum width and height in pixels', 'pixelshed' ) ); ?>
						<span class="px-help"><?php esc_html_e( 'px, longest side', 'pixelshed' ); ?></span>
					<?php else : ?>
						<div><?php self::number( 'max_width', $settings['max_width'], 65535, __( 'Maximum width', 'pixelshed' ) ); ?>
							<span class="px-help"><?php esc_html_e( 'px, width', 'pixelshed' ); ?></span></div>
						<div><?php self::number( 'max_height', $settings['max_height'], 65535, __( 'Maximum height', 'pixelshed' ) ); ?>
							<span class="px-help"><?php esc_html_e( 'px, height', 'pixelshed' ); ?></span></div>
					<?php endif; ?>
				</div>
			</div>
			<div class="px-row">
				<label for="px-min_kb"><?php esc_html_e( 'Skip small files', 'pixelshed' ); ?></label>
				<div class="px-field">
					<?php self::number( 'min_kb', $settings['min_kb'], 1048576, __( 'Skip files smaller than, KB', 'pixelshed' ) ); ?>
					<span class="px-help"><?php esc_html_e( 'KB', 'pixelshed' ); ?></span>
				</div>
			</div>
			<div class="px-row">
				<div><b>JPEG</b>
					<div class="px-help" id="px-keep-hdr-help"><?php esc_html_e( 'When this is off (the default), compression keeps the main picture and removes HDR gain maps, extra pictures, motion photo videos and phone maker data stored after the picture.', 'pixelshed' ); ?></div></div>
				<?php self::toggle( 'keep_hdr', $settings['keep_hdr'], __( 'Keep HDR, multi-picture and motion photos untouched', 'pixelshed' ), false, 'px-keep-hdr-help' ); ?>
			</div>
			<div class="px-row">
				<div><b><?php esc_html_e( 'WebP', 'pixelshed' ); ?></b>
					<div class="px-help"><?php esc_html_e( 'Convert JPEG images and optionally PNG images without transparency. Your site, browser and upload field must support WebP.', 'pixelshed' ); ?></div></div>
				<div>
					<?php self::toggle( 'webp', $settings['webp'], __( 'Convert images to WebP', 'pixelshed' ), true ); ?>
					<div id="px-png-option"<?php echo $settings['webp'] ? '' : ' hidden'; ?>>
						<?php self::toggle( 'png_webp', $settings['png_webp'], __( 'Include PNG images without transparency', 'pixelshed' ), true ); ?>
					</div>
					<div class="px-help px-webp-status" id="px-webp-status" role="status" data-server-support="<?php echo esc_attr( $server_support ? '1' : '0' ); ?>">
						<?php
						if ( $server_support ) {
							esc_html_e( 'Checking WebP support in this browser…', 'pixelshed' );
						} else {
							esc_html_e( 'This WordPress site does not support WebP conversion for your account.', 'pixelshed' );
						}
						?>
					</div>
				</div>
			</div>
			<div class="px-row">
				<label for="px-roles"><?php esc_html_e( 'Who', 'pixelshed' ); ?></label>
				<div class="px-field">
					<select id="px-roles" name="pixelshed_settings[all_roles]">
						<option value="1" <?php selected( $settings['all_roles'] ); ?>><?php esc_html_e( 'Everyone who can upload', 'pixelshed' ); ?></option>
						<option value="0" <?php selected( ! $settings['all_roles'] ); ?>><?php esc_html_e( 'Selected roles', 'pixelshed' ); ?></option>
					</select>
					<fieldset class="px-roles" id="px-role-list" aria-describedby="px-role-help">
						<legend class="px-sr"><?php esc_html_e( 'Upload roles', 'pixelshed' ); ?></legend>
						<div class="px-help" id="px-role-help"><?php esc_html_e( 'Selected roles still need permission to upload files. An empty selection turns compression off for everyone in this mode.', 'pixelshed' ); ?></div>
						<ul>
							<?php foreach ( wp_roles()->get_names() as $slug => $name ) : ?>
								<li><label><input type="checkbox" name="pixelshed_settings[roles][]" value="<?php echo esc_attr( $slug ); ?>"
									<?php checked( in_array( $slug, $settings['roles'], true ) ); ?>>
									<?php echo esc_html( translate_user_role( $name ) ); ?></label></li>
							<?php endforeach; ?>
						</ul>
					</fieldset>
				</div>
			</div>
			<div class="px-row px-actions"><button class="px-btn" type="submit"><?php esc_html_e( 'Save changes', 'pixelshed' ); ?></button></div>
		</form>
		<?php
	}

	/**
	 * Render the local before/after preview.
	 */
	private static function preview(): void {
		?>
		<section class="px-panel" aria-labelledby="px-preview-title" id="px-preview">
			<header class="px-preview-header">
				<div><h2 id="px-preview-title"><?php esc_html_e( 'Try it', 'pixelshed' ); ?></h2>
					<p id="px-preview-help" hidden><?php esc_html_e( 'Pick a photo to see the result with your settings. It stays in this browser tab.', 'pixelshed' ); ?></p></div>
				<button class="px-btn px-secondary" id="px-choose" type="button" hidden><?php esc_html_e( 'Choose image', 'pixelshed' ); ?></button>
				<input type="file" id="px-preview-file" accept="image/jpeg,image/png,image/webp" hidden>
			</header>
			<div class="px-note px-err" id="px-preview-unsupported" role="alert" hidden>
				<svg width="18" height="18" aria-hidden="true" focusable="false"><use href="#pixelshed-icon-alert"/></svg>
				<span><b><?php esc_html_e( 'This browser cannot compress images.', 'pixelshed' ); ?></b>
					<?php esc_html_e( 'Uploads still work normally. Try a current version of Chrome, Edge, Firefox or Safari.', 'pixelshed' ); ?></span>
			</div>
			<div class="px-compare" id="px-preview-compare" hidden>
				<figure class="px-shot" id="px-original">
					<div class="px-img"></div>
					<figcaption><span><?php esc_html_e( 'Original', 'pixelshed' ); ?></span><b></b></figcaption>
				</figure>
				<figure class="px-shot" id="px-result">
					<div class="px-img"></div>
					<figcaption><span><?php esc_html_e( 'Pixelshed', 'pixelshed' ); ?></span><b></b></figcaption>
				</figure>
			</div>
			<div class="px-preview-feedback">
				<div>
					<span id="px-preview-status" role="status" aria-live="polite" aria-atomic="true"><?php esc_html_e( 'Image preview is unavailable until JavaScript is running.', 'pixelshed' ); ?></span>
					<span><?php esc_html_e( 'Compression removes EXIF metadata and original color profiles.', 'pixelshed' ); ?></span>
				</div>
			</div>
		</section>
		<?php
	}

	/**
	 * Render the settings screen for site administrators.
	 */
	public static function render(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		?>
		<div class="wrap pixelshed-app px-settings">
			<svg class="px-symbols" width="0" height="0" aria-hidden="true" focusable="false"><defs>
				<symbol id="pixelshed-icon-shrink" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="m3.5 16 4.5-4.5 3.5 3.5 3-3 6 5.5M16 9.2v.1"/></g></symbol>
				<symbol id="pixelshed-icon-check" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 3 3 5-6"/></g></symbol>
				<symbol id="pixelshed-icon-alert" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 21.5 20h-19z"/><path d="M12 10v4.5M12 17.2v.1"/></g></symbol>
			</defs></svg>
			<h1><svg width="26" height="26" aria-hidden="true" focusable="false"><use href="#pixelshed-icon-shrink"/></svg> <?php esc_html_e( 'Pixelshed', 'pixelshed' ); ?></h1>
			<?php settings_errors(); ?>
			<?php self::stats(); ?>
			<?php self::compression( self::get() ); ?>
			<?php self::preview(); ?>
		</div>
		<?php
	}
}

