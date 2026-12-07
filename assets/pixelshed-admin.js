/* Browser compression queue, upload feedback, and WordPress Plupload adapter. */
(function (browser, document, wp) {
	'use strict';

	const config = browser.pixelshed_config;
	const codec = browser.pixelshed_codec;
	delete browser.pixelshed_config;
	delete browser.pixelshed_codec;
	if (!config || !codec || !wp || !wp.i18n) {
		return;
	}

	const { __, sprintf } = wp.i18n;
	const { core } = codec;
	const panels = new WeakMap();
	const options = new WeakMap();
	const mountedOptions = new Set();
	const mediaFrames = new WeakMap();
	const modalUploader = '.media-modal .media-frame-content > .uploader-inline';
	const uploaderSelector = modalUploader + ', #plupload-upload-ui';
	const locale = document.documentElement.lang.replace(/_/g, '-');
	const unitNumber = numberFormat({ maximumFractionDigits: 1 });
	const percentNumber = numberFormat({ style: 'percent', maximumFractionDigits: 1 });
	const reasons = {
		bypass: __('Upload as is was selected.', 'pixelshed'),
		small: __('Below the minimum file size.', 'pixelshed'),
		type: __('Pixelshed could not identify a supported image format.', 'pixelshed'),
		gif: __('GIF images are kept as is.', 'pixelshed'),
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
		batchLimit: __('This selection reached the compression memory limit.', 'pixelshed'),
		queueTimeout: __('The wait for compression timed out.', 'pixelshed'),
		timeout: __('Compression timed out.', 'pixelshed'),
		cancelled: __('Compression was cancelled.', 'pixelshed'),
		unsupported: __('This browser cannot compress images.', 'pixelshed'),
		larger: __('Compression did not make the file smaller.', 'pixelshed'),
		failed: __('Compression was unavailable for this file.', 'pixelshed')
	};
	const workerUrl = sameOriginUrl(config.workerUrl);
	const processor = codec.createProcessor(workerUrl && workerUrl.href);
	const supported = typeof AbortController === 'function' && codec.canCompress();
	const maxRetainedBytes = 32 * 1024 * 1024;
	const maxReservedBytes = 48 * 1024 * 1024;
	const kept = ['larger', 'failed', 'timeout', 'queueTimeout', 'cancelled'];
	const queue = [];
	const pageJobs = new Set();
	let processing = false;
	let retainedBytes = 0;
	let editorPanel;
	let mediaFrameHooked = false;
	let optionsScheduled = false;

	browser.addEventListener('pagehide', () => {
		pageJobs.forEach(cancel => cancel());
	});

	function numberFormat(options) {
		try {
			return new Intl.NumberFormat(locale || undefined, options);
		} catch (error) {
			return new Intl.NumberFormat(undefined, options);
		}
	}

	function sameOriginUrl(value) {
		try {
			const url = new URL(value, browser.location.href);
			return url.origin === browser.location.origin ? url : null;
		} catch (error) {
			return null;
		}
	}

	function element(tag, parent, className) {
		const node = document.createElement(tag);
		if (className) {
			node.className = className;
		}
		parent.appendChild(node);
		return node;
	}

	function fileSize(bytes) {
		if (bytes >= 1048576) {
			/* translators: %s: File size in megabytes. */
			return sprintf(__('%s MB', 'pixelshed'), unitNumber.format(bytes / 1048576));
		}
		if (bytes >= 1024) {
			/* translators: %s: File size in kilobytes. */
			return sprintf(__('%s KB', 'pixelshed'), unitNumber.format(bytes / 1024));
		}
		/* translators: %s: File size in bytes. */
		return sprintf(__('%s B', 'pixelshed'), unitNumber.format(bytes));
	}

	function makePanel(host, kind) {
		const region = element('section', host, 'pixelshed-app px-modal px-upload px-upload--' + kind);
		region.setAttribute('aria-label', __('Pixelshed upload compression', 'pixelshed'));
		region.hidden = true;
		const title = element('h3', region);
		title.textContent = __('Uploading', 'pixelshed');
		title.hidden = true;
		const rows = element('ul', region, 'px-files');
		rows.hidden = true;
		rows.tabIndex = 0;
		const live = element('div', region, 'px-sr');
		live.setAttribute('role', 'log');
		live.setAttribute('aria-live', 'polite');
		live.setAttribute('aria-relevant', 'additions');
		const active = new Map();

		function announce(message) {
			element('div', live).textContent = message;
			if (live.childElementCount > 24) {
				live.firstElementChild.remove();
			}
		}

		function isAtEnd() {
			return rows.scrollHeight - rows.scrollTop - rows.clientHeight < 8;
		}

		function followEnd(shouldFollow) {
			if (shouldFollow) {
				rows.scrollTop = rows.scrollHeight;
			}
		}

		function fileRow(key, name, size) {
			if (active.has(key)) {
				return active.get(key);
			}
			region.hidden = title.hidden = rows.hidden = false;
			const row = element('li', rows, 'px-file');
			const thumb = element('span', row, 'px-thumb px-thumb--file');
			thumb.setAttribute('aria-hidden', 'true');
			const body = element('div', row, 'px-file-body');
			element('div', body, 'px-name').textContent = name;
			const chip = element('span', body, 'px-chip');
			const detail = element('div', body, 'px-help');
			const bytes = element('b', row, 'px-res');
			bytes.textContent = fileSize(size);
			return { row, thumb, chip, detail, bytes };
		}

		return {
			region,
			begin() {
				for (const [key, file] of active) {
					if (file.row.classList.contains('px-done')) {
						file.row.remove();
						active.delete(key);
					}
				}
				region.hidden = title.hidden = rows.hidden = !rows.childElementCount;
			},
			thumbnail(key, pixels) {
				const file = active.get(key);
				if (!file || !pixels || !file.row.isConnected) {
					return;
				}
				try {
					const canvas = document.createElement('canvas');
					canvas.width = pixels.width;
					canvas.height = pixels.height;
					canvas.getContext('2d').putImageData(pixels, 0, 0);
					file.thumb.appendChild(canvas);
					file.thumb.classList.remove('px-thumb--file');
				} catch (error) {
					// Keep the file icon if thumbnail rendering fails.
				}
			},
			waiting(key, name, size) {
				const shouldFollow = isAtEnd();
				const file = fileRow(key, name, size);
				active.set(key, file);
				file.chip.textContent = __('Waiting for compression…', 'pixelshed');
				followEnd(shouldFollow);
			},
			progress(key, name, size, index, total) {
				const shouldFollow = isAtEnd();
				const file = fileRow(key, name, size);
				active.set(key, file);
				file.chip.classList.add('px-work');
				file.chip.textContent = __('Compressing…', 'pixelshed');
				file.bar = element('div', file.chip.parentElement, 'px-bar');
				file.bar.setAttribute('role', 'progressbar');
				file.bar.setAttribute('aria-label', file.chip.textContent);
				element('i', file.bar);
				/* translators: 1: File name. 2: Position in the batch. 3: Total files in the batch. */
				announce(sprintf(__('Compressing %1$s (%2$s of %3$s)…', 'pixelshed'), name, unitNumber.format(index), unitNumber.format(total)));
				followEnd(shouldFollow);
			},
			result(key, name, before, after, reason) {
				const shouldFollow = isAtEnd();
				const file = fileRow(key, name, before);
				if (file.bar) {
					file.bar.remove();
					file.bar = undefined;
				}
				active.set(key, file);
				file.row.classList.add('px-done');
				const saving = core.savings(before, after);
				file.chip.className = 'px-chip ' + (saving.bytes ? 'px-ok' : 'px-low');
				file.detail.textContent = '';
				if (saving.bytes) {
					/* translators: %s: Percentage of the file size saved. */
					file.chip.textContent = sprintf(__('Saved %s', 'pixelshed'), percentNumber.format((before - after) / before));
					/* translators: 1: Original file size. 2: Compressed file size. */
					file.bytes.textContent = sprintf(__('%1$s → %2$s', 'pixelshed'), fileSize(before), fileSize(after));
				} else {
					file.chip.textContent = kept.includes(reason) ? __('Original kept', 'pixelshed') : __('Skipped', 'pixelshed');
					file.detail.textContent = reasons[reason] || reasons.failed;
					file.bytes.textContent = fileSize(before);
				}
				announce([name, file.chip.textContent, file.bytes.textContent, file.detail.textContent].filter(Boolean).join('. '));
				followEnd(shouldFollow);
			},
			discard(key) {
				const file = active.get(key);
				if (file) {
					file.row.remove();
					active.delete(key);
					region.hidden = title.hidden = rows.hidden = !rows.childElementCount;
				}
			}
		};
	}

	function panelFor(host) {
		const parent = host.querySelector('.uploader-inline-content') || host;
		if (!panels.has(host)) {
			const kind = host.matches(modalUploader) ? 'modal' : host.id === 'wp-media-grid' ? 'grid' : 'inline';
			panels.set(host, makePanel(parent, kind));
		}
		const panel = panels.get(host);
		if (panel.region.parentElement !== parent) {
			parent.appendChild(panel.region);
		}
		return panel;
	}

	function visible(node) {
		return node.isConnected && node.getClientRects().length && !node.closest('[hidden], [aria-hidden="true"]') &&
			node.ownerDocument.defaultView.getComputedStyle(node).visibility === 'visible';
	}

	function addBypass(host) {
		const parent = host.querySelector('.upload-ui, #drag-drop-area .drag-drop-inside') || host;
		if (options.get(host)?.option.parentElement !== parent) {
			removeBypass(host);
			const option = element('div', parent, 'pixelshed-app px-opt');
			const label = element('label', option);
			const input = element('input', label);
			input.type = 'checkbox';
			label.append(document.createTextNode(__('Upload as is, without compression (this time only)', 'pixelshed')));
			options.set(host, { option, input });
		}
	}

	function removeBypass(host) {
		options.get(host)?.option.remove();
		options.delete(host);
	}

	function takeBypass(host) {
		const control = options.get(host);
		if (!control) {
			return false;
		}
		const checked = control.input.checked && visible(control.option);
		control.input.checked = false;
		return checked;
	}

	function uploadAreaIsActive(host) {
		const frame = mediaFrames.get(host.closest('.media-frame'));
		return visible(host) && (!frame || frame.content.mode() === 'upload');
	}

	function syncUploadOptions() {
		optionsScheduled = false;
		const current = new Set(Array.from(document.querySelectorAll(uploaderSelector)).filter(uploadAreaIsActive));
		for (const host of mountedOptions) {
			if (!current.has(host)) {
				removeBypass(host);
				mountedOptions.delete(host);
			}
		}
		for (const host of current) {
			addBypass(host);
			mountedOptions.add(host);
		}
	}

	function scheduleUploadOptions() {
		if (!optionsScheduled) {
			optionsScheduled = true;
			Promise.resolve().then(syncUploadOptions);
		}
	}

	function watchMediaFrames() {
		const frame = wp.media && wp.media.view && wp.media.view.MediaFrame;
		if (!mediaFrameHooked && frame) {
			mediaFrameHooked = true;
			const initialize = frame.prototype.initialize;
			frame.prototype.initialize = function () {
				mediaFrames.set(this.el, this);
				this.on('content:activate content:deactivate router:activate router:deactivate activate deactivate open close',
					scheduleUploadOptions);
				return initialize.apply(this, arguments);
			};
		}
	}

	function mountUploadOptions() {
		watchMediaFrames();
		syncUploadOptions();
		const observer = new MutationObserver(records => {
			const surfaces = '.media-modal, #plupload-upload-ui';
			if (records.some(({ target, addedNodes, removedNodes }) => target.nodeType === 1 &&
				!target.closest('.px-opt, .px-upload') && (target.closest(surfaces) ||
					[target, ...addedNodes, ...removedNodes].some(node => node.nodeType === 1 &&
						(node.matches(surfaces) || node.querySelector(surfaces)))))) {
				watchMediaFrames();
				scheduleUploadOptions();
			}
		});
		observer.observe(document.body, {
			childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden']
		});
	}

	function uploadHost(uploader) {
		let inlineHost;
		let modal;
		for (const option of ['browse_button', 'drop_element', 'container']) {
			const value = uploader.getOption(option);
			const node = typeof value === 'string' ? document.getElementById(value) : value;
			if (node && typeof node.closest === 'function') {
				modal ||= node.closest('.media-modal');
				const host = node.closest('#plupload-upload-ui');
				if (host && visible(host)) {
					inlineHost = host;
				}
			}
		}
		modal ||= Array.from(document.querySelectorAll('.media-modal')).reverse().find(visible);
		if (modal) {
			return Array.from(modal.querySelectorAll(modalUploader)).find(uploadAreaIsActive);
		}
		const inline = inlineHost || document.querySelector('#plupload-upload-ui');
		return inline && visible(inline) ? inline : null;
	}

	function blockPanel() {
		if (!editorPanel) {
			editorPanel = makePanel(document.body, 'editor');
		}
		return editorPanel;
	}

	function skipReason(file, batch) {
		const reason = core.skipReason(file, config.minKb, batch.bypass);
		if (reason === 'type' && file.type === 'image/gif') {
			return 'gif';
		}
		return reason || (supported ? '' : 'unsupported');
	}

	function pump() {
		// Waiting jobs own File references. Only the head reserves codec memory.
		const next = queue[0];
		if (!processing && next && (next.overBatchLimit() ||
			(retainedBytes + next.input <= maxReservedBytes && retainedBytes + next.reserve <= maxRetainedBytes))) {
			processing = true;
			queue.shift().run();
		}
	}

	function prepare(file, batch, index, allowWebp, signal, retainOriginal = false) {
		const reason = signal && signal.aborted ? 'cancelled' : skipReason(file, batch);
		if (reason) {
			return Promise.resolve({ file, reason });
		}
		if (batch.replacementBytes + file.size > maxReservedBytes) {
			return Promise.resolve({ file, reason: 'batchLimit' });
		}
		const key = batch.keys[index];
		async function compress(activeSignal) {
			if (batch.panel) {
				batch.panel.progress(key, file.name, file.size, index + 1, batch.keys.length);
			}
			const result = await processor(file, {
				maxWidth: config.maxWidth,
				maxHeight: config.maxHeight,
				quality: config.quality,
				minKb: config.minKb,
				webp: config.webp && allowWebp,
				pngWebp: config.pngWebp,
				keepHdr: config.keepHdr,
				uploadPreview: Boolean(batch.panel && batch.panel.thumbnail)
			}, activeSignal);
			if (activeSignal.aborted) {
				return { file, reason: 'timeout' };
			}
			if (result.uploadPreview && batch.panel?.thumbnail) {
				batch.panel.thumbnail(key, result.uploadPreview);
			}
			if (!result.blob || !core.isSmaller(file.size, result.blob.size)) {
				return { file, reason: result.reason || 'larger' };
			}
			const blob = result.blob;
			const retained = blob.size + (retainOriginal ? file.size : 0);
			if (retainedBytes + retained > maxRetainedBytes) {
				return { file, reason: 'batchLimit' };
			}
			const name = core.outputName(file.name, file.type, blob.type);
			const replacement = new browser.File([blob], name, { type: blob.type, lastModified: file.lastModified });
			if (retainOriginal) {
				retainedBytes += retained;
				let reserved = retained;
				return { file: replacement, release() {
					retainedBytes -= reserved;
					reserved = 0;
					pump();
				} };
			}
			if (batch.capturesReplacements) {
				batch.replacementBytes += retained;
				retainedBytes += retained;
			}
			return { file: replacement };
		}
		return new Promise(resolve => {
			const controller = new AbortController();
			let settled = false;
			let timer;
			let running = false;
			function finish(result) {
				if (settled) {
					return;
				}
				settled = true;
				browser.clearTimeout(timer);
				if (signal) {
					signal.removeEventListener('abort', cancel);
				}
				resolve(result);
				if (running) {
					// Native decode or encode can still hold memory after the upload deadline.
					Promise.resolve().then(() => processor.whenIdle && processor.whenIdle()).catch(() => {}).then(() => {
						processing = false;
						pump();
					});
				}
			}
			function expire(reason) {
				const position = queue.indexOf(job);
				if (position !== -1) {
					queue.splice(position, 1);
				}
				controller.abort();
				finish({ file, reason });
				pump();
			}
			function cancel() {
				expire('cancelled');
			}
			const job = {
				input: file.size,
				reserve: retainOriginal ? Math.min(file.size * 2, maxRetainedBytes) : 0,
				overBatchLimit: () => batch.replacementBytes + file.size > maxReservedBytes,
				run() {
					running = true;
					browser.clearTimeout(timer);
					if (job.overBatchLimit()) {
						finish({ file, reason: 'batchLimit' });
						return;
					}
					timer = browser.setTimeout(() => expire('timeout'), core.processingTimeout);
					Promise.resolve().then(() => {
						if (!controller.signal.aborted) {
							return compress(controller.signal);
						}
					}).catch(() => ({ file, reason: 'failed' })).then(finish);
				}
			};
			queue.push(job);
			if (signal) {
				signal.addEventListener('abort', cancel, { once: true });
			}
			const patience = Math.min(300000, Math.max(45000,
				core.processingTimeout * Math.max(queue.length, batch.keys.length)));
			timer = browser.setTimeout(() => expire('queueTimeout'), patience);
			pump();
		});
	}

	async function sendSavings(attachmentId, originalBytes) {
		const url = sameOriginUrl(config.savingsUrl);
		if (!url || !Number.isSafeInteger(attachmentId) || attachmentId < 1 || typeof browser.fetch !== 'function') {
			return;
		}
		const request = {
			method: 'POST',
			credentials: 'same-origin',
			redirect: 'error',
			headers: { 'Content-Type': 'application/json', 'X-WP-Nonce': config.nonce },
			body: JSON.stringify({ attachmentId, originalBytes }),
			keepalive: true
		};
		let delay = 500;
		try {
			const response = await browser.fetch(url.href, request);
			if (response.ok || ![408, 429, 500, 502, 503, 504].includes(response.status)) {
				return;
			}
			if (response.status === 429) {
				delay = 60000; // The server's quota window is one minute.
			}
		} catch (error) {
			// A temporary connection failure can use the same idempotent request.
		}
		try {
			await new Promise(resolve => browser.setTimeout(resolve, delay));
			await browser.fetch(url.href, request);
		} catch (error) {
			// Uploads and their feedback are independent of counters.
		}
	}

	function batchFor(panel, total, capturesReplacements = false, host) {
		if (panel && panel.begin) {
			panel.begin();
		}
		return {
			panel,
			bypass: takeBypass(host),
			keys: Array.from({ length: total }, () => ({})),
			capturesReplacements,
			replacementBytes: 0,
			release() {
				retainedBytes -= this.replacementBytes;
				this.replacementBytes = 0;
				pump();
			}
		};
	}

	function isCoreUpload(url) {
		const target = sameOriginUrl(config.uploadUrl);
		const actual = typeof url === 'string' && sameOriginUrl(url);
		return Boolean(target && actual && target.pathname === actual.pathname);
	}

	function allowsWebp(uploader) {
		if (uploader.getOption('unique_names')) {
			return false;
		}
		const filters = uploader.getOption('filters');
		const types = filters && filters.mime_types;
		if (!Array.isArray(types) || !types.length) {
			return true;
		}
		return types.some(type => type && typeof type.extensions === 'string' &&
			type.extensions.toLowerCase().split(/\s*,\s*/).some(extension => extension === '*' || extension === 'webp'));
	}

	function replaceSource(entry, file, uploader, release) {
		const moxie = browser.mOxie || browser.o;
		if (!moxie || typeof moxie.File !== 'function' || typeof entry.destroy !== 'function') {
			return false;
		}
		const original = entry.getSource();
		const renameTarget = entry.target_name && !uploader.getOption('unique_names');
		const source = new moxie.File(original.ruid || null, file);
		if (source.getSource() !== file || source.size !== file.size) {
			source.destroy();
			return false;
		}
		const originalDestroy = entry.destroy;
		const originalProperties = new Map();
		const replacement = {
			getSource: () => source,
			getNative: () => file,
			name: file.name,
			size: file.size,
			origSize: file.size,
			type: file.type,
			destroy() {
				try {
					discard();
				} finally {
					originalDestroy.call(this);
				}
			}
		};
		if (renameTarget) {
			replacement.target_name = file.name;
		}
		function restore() {
			for (const [name, descriptor] of originalProperties) {
				if (descriptor) {
					Object.defineProperty(entry, name, descriptor);
				} else {
					delete entry[name];
				}
			}
		}
		let installed = false;
		function discard() {
			if (!installed) {
				return;
			}
			installed = false;
			restore();
			try {
				source.destroy();
			} finally {
				release();
			}
		}
		const properties = {};
		for (const name of Object.keys(replacement)) {
			const descriptor = Object.getOwnPropertyDescriptor(entry, name);
			if (descriptor ? !descriptor.writable : !Object.isExtensible(entry)) {
				source.destroy();
				return false;
			}
			originalProperties.set(name, descriptor);
			properties[name] = Object.assign({ configurable: true, enumerable: true, writable: true }, descriptor,
				{ value: replacement[name] });
		}
		try {
			Object.defineProperties(entry, properties);
			installed = true;
		} catch (error) {
			try {
				restore();
			} finally {
				source.destroy();
			}
			return false;
		}
		return discard;
	}

	function installUploader(plupload) {
		if (!plupload || typeof plupload.Uploader !== 'function') {
			return;
		}
		const Original = plupload.Uploader;
		const watched = new WeakSet();
		function watch(up) {
			if (!watched.has(up)) {
				watched.add(up);
				watchUploader(up, plupload);
			}
		}
		function PixelshedUploader() {
			const uploader = Reflect.construct(Original, arguments, new.target || Original);
			if (arguments[0] && isCoreUpload(arguments[0].url)) {
				watch(uploader);
			} else {
			uploader.bind('Init', up => {
				if (isCoreUpload(up.getOption('url'))) {
					watch(up);
				}
			});
			}
			return uploader;
		}
		Object.setPrototypeOf(PixelshedUploader, Original);
		PixelshedUploader.prototype = Original.prototype;
		plupload.Uploader = PixelshedUploader;
	}

	function watchUploader(uploader, { QUEUED: queued, UPLOADING: uploading, STOPPED: stopped }) {
		const states = new WeakMap();
		const pending = new Set();
		const start = uploader.start;
		const stop = uploader.stop;
		const idleLimit = 20000;
		const frontLimit = 45000;
		let head;
		let deadline;
		let lastProgress;
		let watchdog;
		let warned = false;
		let pause;
		let inFlight;
		let resumeScheduled = false;
		let restartRequested = false;
		let restarting = false;
		let running = false;
		let destroyed = false;

		function firstQueued() {
			return uploader.files.find(entry => entry.status === queued);
		}

		function nativeBusy() {
			return inFlight && inFlight.status === uploading;
		}

		function resume() {
			if (resumeScheduled) {
				return;
			}
			resumeScheduled = true;
			// StateChanged can run inside stop(), while Plupload is still in BeforeUpload.
			Promise.resolve().then(() => {
				resumeScheduled = false;
				if (!running || destroyed || nativeBusy()) {
					return;
				}
				if (pause) {
					const state = states.get(pause);
					if (!state.result && !state.removed) {
						return;
					}
					pause = undefined;
				}
				const restart = restartRequested;
				restartRequested = false;
				if (firstQueued()) {
					if (restart && uploader.state !== stopped) {
						restarting = true;
						try {
							stop.call(uploader);
						} finally {
							restarting = false;
						}
					}
					if (uploader.state === stopped) {
						uploader.start();
					}
				}
			}).catch(() => {
				// Keep the watchdog armed if the native restart throws.
				watch();
			});
		}

		function watch(progress = false) {
			browser.clearTimeout(watchdog);
			// The native upload has its own lifecycle. Its network time is not preparation time.
			const now = browser.performance.now();
			let next;
			if (running && !nativeBusy()) {
				next = pause && !states.get(pause).removed ? pause : firstQueued();
			}
			if (next !== head) {
				head = next;
				deadline = now + frontLimit;
				progress = true;
			}
			if (progress || lastProgress === undefined) {
				lastProgress = now;
			}
			if (!running || (!pause && !pending.size)) {
				return;
			}
			const entry = head || [...pending].find(file => states.get(file).controller);
			if (!entry) {
				return;
			}
			const hardLimit = head ? deadline : Infinity;
			watchdog = browser.setTimeout(() => {
				const state = states.get(entry);
				const reason = browser.performance.now() >= hardLimit ? '45-second file deadline' : '20 seconds without queue progress';
				if (state && !state.removed) {
					keepOriginal(state, 'timeout');
				}
				if (!warned) {
					warned = true;
					browser.console?.warn('Pixelshed upload queue watchdog: ' + reason + '. Sending the original file.');
				}
				deadline = Infinity;
				restartRequested = !nativeBusy();
				resume();
				watch(true);
			}, Math.max(0, Math.min(lastProgress + idleLimit, hardLimit) - now));
		}

		function untrack(entry) {
			pending.delete(entry);
			if (!pending.size) {
				pageJobs.delete(cancel);
			}
		}

		function show(state, after, reason) {
			if (state.reported || !state.batch.panel) {
				return;
			}
			state.reported = true;
			const file = state.original;
			try {
				state.batch.panel.result(state.key, file.name, file.size, after, reason);
			} catch (error) {
				// Native upload is independent of panel rendering.
			}
		}

		function keepOriginal(state, reason) {
			const controller = state.controller;
			state.controller = undefined;
			if (controller) {
				controller.abort();
			}
			if (state.restore) {
				try {
					state.restore();
				} catch (error) {
					// Source cleanup must not prevent the native queue from continuing.
					state.result.release();
				}
				state.restore = undefined;
				state.ready = false;
				state.bytes = 0;
			} else if (state.result && state.result.release) {
				state.result.release();
			}
			state.result = { file: state.original, reason };
		}

		function cancel() {
			running = false;
			pause = inFlight = undefined;
			restartRequested = false;
			for (const entry of pending) {
				const state = states.get(entry);
				keepOriginal(state, 'cancelled');
				show(state, state.original.size, 'cancelled');
				untrack(entry);
			}
			watch();
		}

		uploader.stop = function () {
			if (nativeBusy()) {
				cancel(); // A stop during a native transfer cancels the selection.
			}
			const result = stop.apply(this, arguments);
			resume();
			return result;
		};
		uploader.start = function () {
			if (destroyed || restarting) {
				return;
			}
			if (!running) {
				running = true;
				lastProgress = undefined;
			}
			stage(this, this.files);
			watch();
			if (pause) {
				return;
			}
			return start.apply(this, arguments);
		};

		function register(files) {
			const fresh = files.filter(file => file.status === queued && !states.has(file));
			if (!fresh.length) {
				return;
			}
			let batch;
			try {
				const host = uploadHost(uploader);
				if (host) {
					addBypass(host);
					mountedOptions.add(host);
				}
				const feedbackHost = host || document.querySelector('#wp-media-grid');
				batch = batchFor(feedbackHost ? panelFor(feedbackHost) : config.editor ? blockPanel() : null,
					fresh.length, false, host);
			} catch (error) {
				batch = batchFor(null, fresh.length);
			}
			fresh.forEach((entry, index) => states.set(entry, { batch, index, key: batch.keys[index] }));
		}

		function stage(up, files) {
			if (!isCoreUpload(up.getOption('url'))) {
				return;
			}
			register(files);
			for (const entry of files) {
				const state = states.get(entry);
				if (entry.status !== queued || !state || state.controller || state.result || state.ready) {
					continue;
				}
				try {
					state.native = typeof entry.getNative === 'function' && entry.getNative();
				} catch (error) {
					// A runtime without a File source can still upload the entry.
				}
				const original = state.original = state.native || entry;
				const reason = skipReason(original, state.batch) || (!state.native || up.runtime !== 'html5' ? 'failed' : '');
				try {
					if (state.batch.panel) {
						state.batch.panel.waiting(state.key, original.name, original.size);
					}
				} catch (error) {
					// Native upload is independent of panel rendering.
				}
				if (reason) {
					state.result = { file: original, reason };
					continue;
				}
				let webp;
				try {
					webp = allowsWebp(up);
				} catch (error) {
					state.result = { file: original, reason: 'failed' };
					continue;
				}
				const controller = state.controller = new AbortController();
				pending.add(entry);
				pageJobs.add(cancel);
				Promise.resolve().then(() => prepare(original, state.batch, state.index, webp, controller.signal, true))
					.catch(() => ({ file: original, reason: 'failed' })).then(result => {
						if (state.controller !== controller) {
							if (result.release) {
								result.release();
							}
							return;
						}
						state.controller = undefined;
						state.result = result;
						watch(true);
						resume();
					});
			}
		}

		uploader.bind('FilesAdded', (up, files) => {
			if (isCoreUpload(up.getOption('url'))) {
				register(files);
				if (running) {
					stage(up, up.files);
					watch();
				}
			}
		});
		uploader.bind('FilesRemoved', (up, files) => {
			let advanced = false;
			for (const entry of files) {
				if (inFlight === entry) {
					inFlight = undefined;
					advanced = true;
				}
				const state = states.get(entry);
				if (!state) {
					continue;
				}
				state.removed = true;
				keepOriginal(state, 'cancelled');
				try {
					if (state.batch.panel) {
						state.batch.panel.discard(state.key);
					}
				} catch (error) {
					// Native upload is independent of panel rendering.
				}
				untrack(entry);
			}
			watch(advanced);
			resume();
		});
		uploader.bind('Destroy', () => {
			destroyed = true;
			cancel();
		});
		uploader.bind('BeforeUpload', (up, entry) => {
			if (nativeBusy()) {
				return false;
			}
			if (!isCoreUpload(up.getOption('url'))) {
				const state = states.get(entry);
				if (state && !state.ready && state.original) {
					keepOriginal(state, 'failed');
				}
				return true;
			}
			running = true;
			stage(up, [entry]);
			const state = states.get(entry);
			if (!state || state.ready) {
				return true;
			}
			if (state.result) {
				const result = state.result;
				const native = state.original;
				if (result.release) {
					try {
						state.restore = replaceSource(entry, result.file, up, result.release);
						if (state.restore) {
							state.bytes = core.savings(native.size, result.file.size).bytes;
							state.originalBytes = native.size;
						}
					} catch (error) {
						// A runtime that cannot accept the replacement keeps its original source.
					}
					if (!state.bytes) {
						result.release();
					}
				}
				state.ready = true;
				return true;
			}
			if (!pause) {
				pause = entry;
				watch();
				try {
					stop.call(up);
				} catch (error) {
					pause = undefined;
					keepOriginal(state, 'failed');
					state.ready = true;
					if (up.state === stopped) {
						resume();
						return false;
					}
					return true;
				}
			}
			return false;
		});
		uploader.bind('StateChanged', up => {
			if (up.state === stopped) {
				watch();
				resume();
			}
		});
		uploader.bind('UploadComplete', () => {
			if (!firstQueued()) {
				running = false;
				watch();
			}
		});
		uploader.bind('UploadFile', (up, entry) => {
			inFlight = entry;
			const state = states.get(entry);
			if (state && state.result) {
				state.restore = undefined;
				show(state, state.original.size - (state.bytes || 0), state.result.reason || 'failed');
				untrack(entry);
			}
			watch(true);
		});

		function advance(entry) {
			const state = states.get(entry);
			if (state && state.result && state.result.release) {
				state.result.release();
			}
			if (inFlight === entry) {
				inFlight = undefined;
			}
			watch(true);
			resume();
		}

		uploader.bind('Error', (up, error) => {
			if (error && error.file) {
				const entry = error.file;
				if (pending.has(entry) && entry.status !== queued) {
					keepOriginal(states.get(entry), 'failed');
					untrack(entry);
				}
				if (states.has(entry) || inFlight === entry) {
					advance(entry);
				}
			}
		});
		uploader.bind('FileUploaded', (up, entry, response) => {
			const state = states.get(entry);
			advance(entry);
			if (!state || !state.bytes || !isCoreUpload(up.getOption('url')) || !response || typeof response.response !== 'string') {
				return;
			}
			try {
				const value = JSON.parse(response.response);
				const params = up.getOption('multipart_params');
				const short = params && (params.short === '1' || params.short === 1);
				const id = short && Number.isSafeInteger(value) ? value : value && value.success === true && value.data && value.data.id;
				if (Number.isSafeInteger(id) && id > 0) {
					sendSavings(id, state.originalBytes);
					state.bytes = 0;
				}
			} catch (error) {
				// Core owns the upload response and displays any errors.
			}
		});
	}

	if (document.body) {
		mountUploadOptions();
	} else {
		document.addEventListener('DOMContentLoaded', mountUploadOptions, { once: true });
	}
	document.addEventListener('DOMContentLoaded', watchMediaFrames, { once: true });
	installUploader(browser.plupload);
	if (config.editor) {
		browser.pixelshed_editor_bridge = { prepare, batchFor, blockPanel, addBypass, removeBypass, sendSavings };
	}
}(window, document, window.wp));
