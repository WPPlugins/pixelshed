/* Prepare editor uploads before handing the selection back to WordPress. */
(function (browser, wp) {
	'use strict';

	const bridge = browser.pixelshed_editor_bridge;
	delete browser.pixelshed_editor_bridge;
	if (!bridge || !wp || !wp.data) {
		return;
	}

	const store = 'core/block-editor';
	const canvasFrame = 'iframe[name="editor-canvas"]';
	const placeholder = '.block-editor-media-placeholder';
	const blockPicker = placeholder + ', [data-type="core/image"], [data-type="core/gallery"], ' +
		'[data-type="core/cover"], [data-type="core/media-text"], [data-type="core/audio"], [data-type="core/video"], [data-type="core/file"]';
	const handedOff = new WeakMap();
	const replayed = new WeakSet();
	const pendingPickers = new WeakMap();
	const observed = new WeakSet();
	let installed = false;
	let unsubscribe;
	let dropHost;

	function prepareSelection(files, allowWebp, signal, handoff, host) {
		const batch = bridge.batchFor(bridge.blockPanel(), files.length, true, host);
		const controller = typeof AbortController === 'function' ? new AbortController() : null;
		const panel = batch.panel;
		let cancelled = false;
		let stop;
		const limit = new Promise(resolve => { stop = resolve; });
		const finished = new Set();

		function show(index, result) {
			const original = files[index];
			if (panel) {
				try {
					panel.result(batch.keys[index], original.name, original.size, result.file.size, result.reason, original);
				} catch (error) {
					// Native upload is independent of panel rendering.
				}
			}
		}

		function cancel() {
			if (cancelled) {
				return;
			}
			cancelled = true;
			if (controller) {
				controller.abort();
			}
			files.forEach((file, index) => {
				if (!finished.has(index)) {
					show(index, { file, reason: 'cancelled' });
				}
			});
			stop();
		}
		browser.addEventListener('pagehide', cancel, { once: true });
		if (signal) {
			signal.addEventListener('abort', cancel, { once: true });
		}
		files.forEach((file, index) => {
			if (panel && panel.waiting) {
				panel.waiting(batch.keys[index], file.name, file.size);
			}
		});
		if (signal && signal.aborted) {
			cancel();
		}
		const jobs = files.map(async (file, index) => {
			if (cancelled) {
				return file;
			}
			let result;
			try {
				result = await bridge.prepare(file, batch, index, allowWebp, controller && controller.signal);
			} catch (error) {
				result = { file, reason: 'failed' };
			}
			if (!cancelled) {
				finished.add(index);
				show(index, result);
			}
			return result.file;
		});
		return Promise.race([Promise.all(jobs), limit]).then(output => {
			if (!cancelled) {
				return handoff(output, show);
			}
		}).finally(() => {
			browser.removeEventListener('pagehide', cancel);
			if (signal) {
				signal.removeEventListener('abort', cancel);
			}
			batch.release();
		});
	}

	function withSavings(options, originalBytes) {
		let recorded = false;
		return Object.assign({}, options, {
			onFileChange(attachments) {
				const id = Array.isArray(attachments) && attachments.length === 1 && attachments[0] && attachments[0].id;
				if (!recorded && Number.isSafeInteger(id) && id > 0) {
					recorded = true;
					bridge.sendSavings(id, originalBytes);
				}
				if (typeof options.onFileChange === 'function') {
					return options.onFileChange.apply(this, arguments);
				}
			}
		});
	}

	function wrap(upload) {
		return function (options) {
			if (!options || !options.filesList || !options.filesList.length) {
				return upload.apply(this, arguments);
			}
			const files = Array.from(options.filesList);
			if (files.every(file => handedOff.has(file))) {
				const originalBytes = handedOff.get(files[0]);
				files.forEach(file => handedOff.delete(file));
				return upload.call(this, files.length === 1 && originalBytes ? withSavings(options, originalBytes) : options);
			}
			const types = options.allowedTypes;
			const allowWebp = !types || (Array.isArray(types) && (!types.length ||
				types.some(type => type === 'image' || type === 'image/*' || type === 'image/webp')));
			const task = prepareSelection(files, allowWebp, options.signal, output => {
				if (options.filesList.length !== files.length || files.some((file, index) => options.filesList[index] !== file) ||
					output.every((file, index) => file === files[index])) {
					return upload.call(this, options);
				}
				const input = Object.assign({}, options, { filesList: output });
				return upload.call(this, files.length === 1 ? withSavings(input, files[0].size) : input);
			}, dropHost);
			// Some editor callers use mediaUpload as a void callback.
			task.catch(() => {});
			return task;
		};
	}

	function pick(event) {
		const input = event.target;
		if (replayed.has(event) || !input.matches || !input.matches('input[type="file"]') ||
			!input.closest(blockPicker) || input.closest('.media-modal') || !input.files.length) {
			return;
		}
		const files = Array.from(input.files);
		const host = input.closest(placeholder);
		const view = input.ownerDocument.defaultView;
		let transfer;
		try {
			transfer = new view.DataTransfer();
		} catch (error) {
			const batch = bridge.batchFor(bridge.blockPanel(), files.length, true, host);
			files.forEach((file, index) => {
				handedOff.set(file, 0);
				batch.panel.result(batch.keys[index], file.name, file.size, file.size, batch.bypass ? 'bypass' : 'unsupported', file);
			});
			return;
		}

		// The media placeholder can use WordPress's upload queue directly, bypassing mediaUpload.
		if (pendingPickers.has(input)) {
			pendingPickers.get(input).abort();
		}
		const controller = typeof AbortController === 'function' ? new AbortController() : null;
		if (controller) {
			pendingPickers.set(input, controller);
		}
		const accept = input.accept.trim().toLowerCase().split(/\s*,\s*/);
		const allowWebp = accept.some(type => type === 'image/*' || type === 'image/webp' || type === '.webp');
		const stillSelected = () => input.isConnected && input.files.length === files.length &&
			files.every((file, index) => input.files[index] === file);
		function replay(output) {
			Array.from(input.files).forEach((file, index) => handedOff.set(file, output[index] !== files[index] ? files[index].size : 0));
			const change = new view.Event('change', { bubbles: true });
			replayed.add(change);
			input.dispatchEvent(change);
		}
		const task = prepareSelection(files, allowWebp, controller && controller.signal, (output, show) => {
			if (!stillSelected()) {
				return;
			}
			if (output.some((file, index) => file !== files[index])) {
				try {
					output.forEach(file => transfer.items.add(file));
					input.files = transfer.files;
				} catch (error) {
					output.forEach((file, index) => {
						if (file !== files[index]) {
							show(index, { file: files[index], reason: 'failed' });
						}
					});
					output = files;
				}
			}
			replay(output);
		}, host);
		event.stopImmediatePropagation();
		task.catch(() => {
			if (stillSelected() && (!controller || !controller.signal.aborted)) {
				replay(files);
			}
		}).finally(() => {
			if (pendingPickers.get(input) === controller) {
				pendingPickers.delete(input);
			}
		});
	}

	function observe(document) {
		if (!document || observed.has(document)) {
			return;
		}
		observed.add(document);
		document.addEventListener('change', pick, true);
		document.addEventListener('drop', event => {
			dropHost = event.target.closest?.(placeholder);
			Promise.resolve().then(() => { dropHost = undefined; });
		}, true);
		const mount = () => document.querySelectorAll(placeholder).forEach(host => {
			if (host.querySelector('input[type="file"]')) {
				bridge.addBypass(host);
			} else {
				bridge.removeBypass(host);
			}
		});
		mount();
		const Observer = document.defaultView && document.defaultView.MutationObserver;
		if (Observer) {
			new Observer(records => {
				if (records.some(({ target, addedNodes, removedNodes }) => !target.closest?.('.px-opt') &&
					(target.closest?.(placeholder) || [...addedNodes, ...removedNodes].some(node =>
						node.matches?.(placeholder) || node.querySelector?.(placeholder))))) {
					mount();
				}
			}).observe(document, { childList: true, subtree: true });
		}
	}

	function install() {
		if (installed) {
			return;
		}
		const selectors = wp.data.select(store);
		const settings = selectors && typeof selectors.getSettings === 'function' && selectors.getSettings();
		const upload = settings && settings.mediaUpload;
		if (typeof upload !== 'function') {
			return;
		}
		installed = true;
		if (unsubscribe) {
			unsubscribe();
		}
		wp.data.dispatch(store).updateSettings({ mediaUpload: wrap(upload) });
	}

	if (browser.document) {
		observe(browser.document);
		browser.document.querySelectorAll(canvasFrame).forEach(frame => observe(frame.contentDocument));
		browser.document.addEventListener('load', event => {
			if (event.target && event.target.matches && event.target.matches(canvasFrame)) {
				observe(event.target.contentDocument);
			}
		}, true);
	}
	install();
	if (!installed) {
		unsubscribe = wp.data.subscribe(install, store);
	}
}(window, window.wp));
