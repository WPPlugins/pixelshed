=== Pixelshed – Image Optimizer & Compressor (WebP, JPEG, PNG) ===
Contributors: zydeno
Tags: image optimizer, compress images, webp, image compression, optimize images
Requires at least: 6.4
Tested up to: 7.1
Requires PHP: 7.4
Stable tag: 0.9.5
License: GPL-2.0-or-later
License URI: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html

Image optimizer for site owners and editors to compress and resize JPEG, PNG and WebP in the browser before upload. No credits or outside servers.

== Description ==

Pixelshed helps site owners and editors compress and resize large JPEG, PNG and WebP photos from phones and cameras in their browser before uploading to WordPress. Each processed upload shows the original and resulting size. Site-wide savings totals are estimates. The browser reports the original size, and the server checks the stored file size. Reports with an original size over 100 times the stored size are excluded from the totals.

Set a maximum image size, JPEG and WebP quality, and a minimum file size. Lower quality may make images smaller and reduce visible detail. Smaller dimensions remove image pixels. WordPress may apply its own image processing after the upload.

Pixelshed applies EXIF orientation to the image before encoding. A compressed file loses its EXIF metadata and original color profile. Use **Upload as is, without compression (this time only)** to send the original file and metadata to WordPress when you need them.

By default, when Pixelshed compresses a JPEG, it keeps the main picture and removes HDR gain maps, extra pictures, motion photo videos and phone maker data stored after the picture. Turn on **Keep HDR, multi-picture and motion photos untouched** to preserve the entire original file when Pixelshed detects those features or any appended data.

Turn on **Convert images to WebP** to convert eligible JPEG files. To convert opaque PNG files too, turn on **Include PNG images without transparency**. Conversion is available when your site accepts and can edit WebP, your browser can encode it, and the upload field accepts it. Transparent PNGs stay PNG and usually do not get smaller, so the original is kept. Pixelshed uses a replacement only when it is strictly smaller than the original.

Use **Try it** in Settings to compare a local JPEG, PNG or WebP with the current compression settings. The preview stays in your browser tab and has no effect on your Media Library or savings totals.

Learn more at https://zydeno.com/apps/pixelshed-image-optimizer/ · Privacy https://zydeno.com/pixelshed/wordpress/privacy.html · Terms https://zydeno.com/pixelshed/wordpress/terms.html · Support support@zydeno.com

== Installation ==

1. Copy the `pixelshed` folder into `wp-content/plugins`.
2. Activate Pixelshed on the Plugins screen.
3. Open **Settings → Pixelshed** to review compression and upload roles.

== Frequently Asked Questions ==

= Why did my file stay the same size? =

* Pixelshed compresses standard (baseline and progressive) JPEGs, PNGs and WebP images.
* Animated PNGs and WebP images stay unchanged to keep every frame.
* Turn on **Keep HDR, multi-picture and motion photos untouched** to preserve the HDR look, extra pictures, motion photo videos and any data stored after the main JPEG picture.
* 16-bit PNGs stay unchanged to keep their full color detail.
* PNGs with transparency (for example photos cut out on a transparent background) usually do not get smaller: browsers can only save them as lossless PNG, so Pixelshed keeps the original. Opaque PNGs can be converted to WebP when that option is on.
* GIF, SVG and HEIC are outside the formats Pixelshed compresses and are sent to WordPress unchanged.
* Small files below your minimum size are skipped.
* If compression cannot make a smaller file, Pixelshed keeps the original.
* If the classic upload queue makes no progress for 20 seconds, Pixelshed sends the original file and continues with the next one. Each file can wait up to 45 seconds for Pixelshed once it is next to upload.
* When your browser can resize JPEGs as it opens them, Pixelshed can shrink photos up to 52 megapixels and 16,384 pixels per side. Otherwise, the limits are 24 megapixels for standard JPEGs and 12 megapixels for progressive JPEGs. Files over 24 MB or beyond the browser's compression memory budget stay unchanged.
* Files with unusual image data or files the browser cannot decode are also sent unchanged.

= Which browsers are supported? =

Tested in current desktop versions of Chrome, Edge and Firefox. Safari and mobile browsers have not been tested. If your browser cannot run the compression, the original file is uploaded normally.

= Is HEIC supported? =

The browsers tested with Pixelshed cannot decode HEIC for compression. Pixelshed sends HEIC files to WordPress unchanged. WordPress may convert them on the server if its image library supports HEIC.

= What does it work with? =

Pixelshed requires WordPress 6.4 and PHP 7.4. Its adapters target the core Plupload uploader, the block editor's media upload setting and the editor's block file pickers. The browser needs image bitmap and canvas encoding support. Where worker-based processing is unavailable, supported browsers process one image at a time on the page. Custom upload controls may use their own upload path.

= Where do my files and statistics go? =

Your file goes only to your WordPress site through its regular upload flow. Pixelshed has no external image service, analytics, credits or subscriptions. Its savings endpoint receives an attachment ID and a browser-reported original size from the uploader, then measures the local file in the site's uploads directory. The estimate stores recent attachment IDs for deduplication and WordPress user IDs with per-minute usage for rate limiting. Expired attachment IDs and old usage windows are pruned on a later successful write and may stay in storage on an idle site until uninstall. Block editor selections of several files show local results. An unavailable counter leaves uploaded media intact.

= Multisite cleanup =

Deactivate Pixelshed across the installation and click **Delete** in WordPress. Uninstall removes settings and savings in bounded requests and leaves uploaded media intact. If WordPress reports that cleanup is incomplete, keep the plugin inactive and click **Delete** again to resume. WordPress removes the plugin files after cleanup succeeds.

If cleanup keeps stopping, check the database and read the `pixelshed_cleanup_failures` option for the status, last completed site ID (`after`) and, for a site failure, the site to retry (`site_id`). Use `wp option get pixelshed_cleanup_failures --format=json` for a single site. On multisite, run `wp site option get pixelshed_cleanup_failures --format=json --url=<main-site-url-of-the-primary-network>`. A request interrupted by PHP can leave status `running`. The next request safely replays any part of the last unconfirmed page. For large networks, WP-CLI also offers `wp pixelshed cleanup --limit=100` while the plugin command is loaded. Supply each reported `--after=<id>` to continue, then use **Delete** in WordPress.

== Screenshots ==

1. Settings screen with the Try it preview.
2. Upload feedback showing the size saved for each file.
3. Compression result for a real photo in the Media Library.

== Changelog ==

= 0.9.5 =

* Keep recording savings when the stored counter data is damaged.

= 0.9.4 =

* Limit the original size accepted for site-wide savings reports relative to the stored image and clarify how totals are estimated.

= 0.9.3 =
* Translation files are no longer bundled; translations come from translate.wordpress.org.

= 0.9.2 =
* Added Zydeno author details, kept the one-time upload option in the uploader, and reserved a preview slot for every upload row.
* The savings counter skips Windows UNC and device-namespace paths.

= 0.9.1 =
* Upload queue watchdog: a file that does not finish in time is uploaded as the original and the rest continue.

= 0.9.0 =
* First free version with browser-side compression, optional WebP conversion, upload feedback and site-wide savings.
* Compresses the main picture of HDR, multi-picture and motion photo JPEGs by default and removes data appended after it, including Samsung phone data. A setting preserves the original file.

== Upgrade Notice ==

= 0.9.5 =
Savings counter is more robust.

= 0.9.4 =
Applies a plausibility limit to new site-wide savings reports.

= 0.9.3 =
Packaging only: translations are delivered by translate.wordpress.org.

= 0.9.2 =
Improves the upload controls and feedback. The savings counter skips Windows UNC and device-namespace paths.

= 0.9.0 =
JPEG compression keeps the main picture and removes HDR gain maps, extra pictures, motion photo videos and phone maker data stored after the picture. Turn on Keep HDR, multi-picture and motion photos untouched to preserve them.
