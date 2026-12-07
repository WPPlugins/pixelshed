/* Render the local before/after preview with the current form values. */
(function (browser, document, wp) {
	'use strict';

	const codec = browser.pixelshed_codec;
	const workerUrl = browser.pixelshed_preview_worker_url;
	delete browser.pixelshed_codec;
	delete browser.pixelshed_preview_worker_url;
	const preview = document.getElementById('px-preview');
	if (!codec || !preview || !wp || !wp.i18n) {
		return;
	}

	const { __, sprintf } = wp.i18n;
	const byId = id => document.getElementById('px-' + id);
	const form = byId('compression');
	const quality = byId('quality');
	const qualityValue = byId('quality-value');
	const roleMode = byId('roles');
	const roles = byId('role-list');
	const webp = byId('webp');
	const webpStatus = byId('webp-status');
	const pngOption = byId('png-option');
	const button = byId('choose');
	const picker = byId('preview-file');
	const status = byId('preview-status');
	const compare = byId('preview-compare');
	const shots = [byId('original'), byId('result')];
	const supported = codec.canCompress() && typeof browser.URL.createObjectURL === 'function';
	let worker;
	try {
		const url = workerUrl && new browser.URL(workerUrl, browser.location.href);
		worker = url && url.origin === browser.location.origin && url.href;
	} catch (error) {
		// The HTML canvas fallback still works without the worker.
	}
	const process = codec.createProcessor(worker);
	const locale = document.documentElement.lang.replace(/_/g, '-');
	const numbers = numberFormat({ maximumFractionDigits: 1 });
	const percents = numberFormat({ style: 'percent', maximumFractionDigits: 1 });
	const reasons = {
		small: __('Below the minimum file size.', 'pixelshed'),
		type: __('Pixelshed could not identify a supported image format.', 'pixelshed'),
		animation: __('Animated images are kept as is.', 'pixelshed'),
		pngDepth: __('16-bit PNG is kept to preserve its color depth.', 'pixelshed'),
		jpegExtra: __('Your JPEG preservation setting kept the original file.', 'pixelshed'),
		jpegEncoding: __('This JPEG uses an encoding Pixelshed cannot compress.', 'pixelshed'),
		jpegMetadata: __('This JPEG has more metadata than the compression limit allows.', 'pixelshed'),
		jpegScans: __('Progressive JPEGs with more than 32 scans are kept as is.', 'pixelshed'),
		jpegStructure: __('Could not safely locate the end of the main JPEG picture.', 'pixelshed'),
		pngColor: __('PNG files with advanced color information are kept as is.', 'pixelshed'),
		pngMetadata: __('PNG files with compressed or large metadata are kept as is.', 'pixelshed'),
		pixelLimit: __('Image dimensions exceed the compression limit.', 'pixelshed'),
		fileLimit: __('Files over 24 MB are kept as is.', 'pixelshed'),
		memoryLimit: __('Image exceeds the compression memory limit.', 'pixelshed'),
		larger: __('Compression did not make the file smaller.', 'pixelshed'),
		timeout: __('Compression timed out.', 'pixelshed'),
		failed: __('Compression was unavailable for this file.', 'pixelshed')
	};
	const urls = new Map();
	let sequence = 0;
	let pending = false;
	let running = false;
	let controller;

	function numberFormat(options) {
		try {
			return new Intl.NumberFormat(locale || undefined, options);
		} catch (error) {
			return new Intl.NumberFormat(undefined, options);
		}
	}

	function formatSize(bytes) {
		if (bytes >= 1048576) {
			/* translators: %s: File size in megabytes. */
			return sprintf(__('%s MB', 'pixelshed'), numbers.format(bytes / 1048576));
		}
		if (bytes >= 1024) {
			/* translators: %s: File size in kilobytes. */
			return sprintf(__('%s KB', 'pixelshed'), numbers.format(bytes / 1024));
		}
		/* translators: %s: File size in bytes. */
		return sprintf(__('%s B', 'pixelshed'), numbers.format(bytes));
	}

	function resetShots() {
		compare.hidden = true;
		for (const shot of shots) {
			const image = shot.querySelector('img');
			if (image) {
				image.remove();
			}
			shot.querySelector('figcaption b').textContent = '';
		}
		urls.forEach(url => browser.URL.revokeObjectURL(url));
		urls.clear();
	}

	async function showShot(shot, blob, bytes, size, version) {
		if (!urls.has(blob)) {
			urls.set(blob, browser.URL.createObjectURL(blob));
		}
		const image = document.createElement('img');
		image.alt = '';
		image.decoding = 'async';
		const loaded = new Promise((resolve, reject) => {
			image.onload = resolve;
			image.onerror = reject;
		});
		image.src = urls.get(blob);
		await loaded;
		if (version !== sequence) {
			return;
		}
		shot.querySelector('.px-img').appendChild(image);
		shot.querySelector('figcaption b').textContent = formatSize(bytes) + ' · ' +
			numbers.format(size.width) + '×' + numbers.format(size.height);
	}

	function formNumber(id, fallback) {
		const input = byId(id);
		return input && input.validity.valid ? Number(input.value) : fallback;
	}

	async function renderNext() {
		if (running) {
			return;
		}
		running = true;
		try {
			while (pending) {
				pending = false;
				const version = sequence;
				const file = picker.files[0];
				if (!file) {
					continue;
				}
				let result;
				try {
					const side = formNumber('max_side', 2560);
					controller = typeof AbortController === 'function' ? new AbortController() : null;
					result = await process(file, {
						preview: true,
						maxWidth: formNumber('max_width', side),
						maxHeight: formNumber('max_height', side),
						minKb: formNumber('min_kb', 100),
						quality: Number(quality.value),
						webp: !webp.disabled && webp.checked,
						pngWebp: byId('png_webp').checked,
						keepHdr: byId('keep_hdr').checked
					}, controller && controller.signal);
					if (version !== sequence) {
						continue;
					}
					if (result.beforePreview) {
						await Promise.all([
							showShot(shots[0], result.beforePreview, file.size, result.before, version),
							showShot(shots[1], result.afterPreview || result.beforePreview, result.outputBytes || file.size,
								result.after || result.before, version)
						]);
						if (version !== sequence) {
							continue;
						}
						compare.hidden = false;
					}
					if (result.outputBytes) {
						/* translators: %s: Percentage of the file size saved. */
						status.textContent = sprintf(__('Saved %s.', 'pixelshed'), percents.format((file.size - result.outputBytes) / file.size));
					} else {
						status.textContent = reasons[result.reason] || reasons.failed;
					}
				} catch (error) {
					if (version === sequence) {
						resetShots();
						status.textContent = reasons.failed;
					}
				} finally {
					controller = null;
				}
			}
		} finally {
			running = false;
		}
	}

	function schedule() {
		if (!picker.files.length) {
			return;
		}
		sequence++;
		if (controller) {
			controller.abort();
		}
		resetShots();
		status.textContent = __('Compressing…', 'pixelshed');
		pending = true;
		renderNext();
	}

	function updateControls() {
		roles.hidden = roleMode.value !== '0';
		pngOption.hidden = !webp.checked;
		qualityValue.value = numbers.format(Number(quality.value));
	}
	quality.addEventListener('input', updateControls);
	form.addEventListener('change', event => {
		updateControls();
		if (supported && ['px-quality', 'px-max_side', 'px-max_width', 'px-max_height', 'px-min_kb', 'px-webp', 'px-png_webp', 'px-keep_hdr'].includes(event.target.id)) {
			schedule();
		}
	});
	updateControls();

	if (webpStatus.dataset.serverSupport === '1') {
		codec.probeWebp().then(available => {
			webpStatus.textContent = available ?
				__('WebP conversion is available in this browser.', 'pixelshed') :
				__('This browser cannot encode WebP. Conversion is unavailable here.', 'pixelshed');
			if (available) {
				form.querySelectorAll('[data-pixelshed-webp]').forEach(control => {
					control.closest('.px-toggle').querySelector('input[type=hidden]').value = '0';
					control.disabled = false;
				});
				if (supported && webp.checked) {
					schedule();
				}
			}
		});
	}

	if (supported) {
		button.addEventListener('click', () => picker.click());
		picker.addEventListener('change', schedule);
		browser.addEventListener('pagehide', () => {
			sequence++;
			pending = false;
			if (controller) {
				controller.abort();
			}
			resetShots();
		});
		browser.addEventListener('pageshow', event => {
			if (event.persisted) {
				schedule();
			}
		});
		status.textContent = __('Choose a JPEG, PNG or WebP to compare.', 'pixelshed');
		button.hidden = false;
		byId('preview-help').hidden = false;
	} else {
		status.hidden = true;
		byId('preview-unsupported').hidden = false;
	}
}(window, document, window.wp));
