/* Shared browser codec for the worker and the HTML canvas fallback. */
(function (root) {
	'use strict';

	const core = root.pixelshed_core;
	delete root.pixelshed_core;
	const yieldTask = () => new Promise(resolve => root.setTimeout(resolve, 0));
	const jpeg = 'image/jpeg';
	const webp = 'image/webp';
	const thumbnailSide = 88;
	const thumbnailFileBytes = 4 * 1024 * 1024;
	const thumbnailPixels = 12000000;
	let resizeProbe;

	function readBytes(blob) {
		if (typeof blob.arrayBuffer === 'function') {
			return blob.arrayBuffer();
		}
		return new Promise((resolve, reject) => {
			const reader = new root.FileReader();
			reader.onload = () => resolve(reader.result);
			reader.onerror = () => reject(new Error('Could not read the image'));
			reader.readAsArrayBuffer(blob);
		});
	}

	function htmlCanvas(width, height) {
		const canvas = root.document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		return canvas;
	}

	function encode(canvas, type, quality) {
		if (typeof canvas.convertToBlob === 'function') {
			return canvas.convertToBlob({ type, quality });
		}
		return new Promise(resolve => canvas.toBlob(resolve, type, quality));
	}

	async function probeBitmapResize(makeCanvas) {
		let canvas;
		let bitmap;
		try {
			canvas = makeCanvas(16, 8);
			const context = canvas.getContext('2d');
			// A fixed 16x8 JPEG (left half black, right half white) with EXIF Orientation = 6 (90° clockwise).
			// Built once offline; splicing EXIF into a canvas-encoded JPEG is rejected by some decoders (Firefox).
			const probe = '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAAIABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD+f+v7/KKKAP/Z';
			const bytes = Uint8Array.from(root.atob(probe), character => character.charCodeAt(0));
			const source = new root.Blob([bytes], { type: jpeg });
			bitmap = await root.createImageBitmap(source, {
				resizeWidth: 6, resizeHeight: 4, resizeQuality: 'high', imageOrientation: 'from-image'
			});
			const resizeFirst = bitmap.width === 4 && bitmap.height === 6;
			if (!resizeFirst && (bitmap.width !== 6 || bitmap.height !== 4)) {
				return false;
			}
			// A browser can honor resize dimensions while ignoring orientation. Check the pixels as well.
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			context.drawImage(bitmap, 0, 0);
			const pixels = context.getImageData(Math.floor(bitmap.width / 2), 0, 1, bitmap.height).data;
			return pixels[0] < 64 && pixels[pixels.length - 4] > 192 && (resizeFirst ? 'before' : 'after');
		} catch (error) {
			return false;
		} finally {
			if (bitmap) {
				bitmap.close();
			}
			if (canvas) {
				canvas.width = canvas.height = 0;
			}
		}
	}

	async function decodeResized(source, size, swap) {
		const bitmap = await root.createImageBitmap(source, {
			resizeWidth: swap ? size.height : size.width,
			resizeHeight: swap ? size.width : size.height,
			resizeQuality: 'high',
			imageOrientation: 'from-image'
		});
		if (bitmap.width !== size.width || bitmap.height !== size.height) {
			bitmap.close();
			throw new Error('JPEG decoder returned unexpected dimensions');
		}
		return bitmap;
	}

	async function uploadThumbnail(file, makeCanvas, cancelled) {
		if (!file.size || file.size > thumbnailFileBytes || typeof file.slice !== 'function' ||
			typeof root.createImageBitmap !== 'function') {
			return;
		}
		const info = await core.inspect(file.type, file.size, (start, end) => {
			if (cancelled()) {
				throw new Error('Thumbnail row was removed');
			}
			return readBytes(file.slice(start, end));
		}, true);
		if (!info || info.skip || info.animated || info.depth === 16 || cancelled() ||
			!core.withinPixelLimit(info.width, info.height, info.progressive) || info.width * info.height > thumbnailPixels) {
			return;
		}
		const swapped = info.orientation >= 5;
		const size = core.dimensions(swapped ? info.height : info.width, swapped ? info.width : info.height,
			thumbnailSide, thumbnailSide);
		const bitmap = await root.createImageBitmap(file, {
			resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high', imageOrientation: 'from-image'
		});
		try {
			if (!cancelled() && bitmap.width === size.width && bitmap.height === size.height) {
				return uploadPixels(bitmap, makeCanvas);
			}
		} finally {
			bitmap.close();
		}
	}

	function uploadPixels(bitmap, makeCanvas) {
		const { width, height } = core.dimensions(bitmap.width, bitmap.height, thumbnailSide, thumbnailSide);
		let canvas;
		try {
			canvas = makeCanvas(width, height);
			const context = canvas.getContext('2d', { willReadFrequently: true });
			context.imageSmoothingQuality = 'high';
			context.drawImage(bitmap, 0, 0, width, height);
			return context.getImageData(0, 0, width, height);
		} catch (error) {
			return null;
		} finally {
			if (canvas) {
				canvas.width = canvas.height = 0;
			}
		}
	}

	async function probeWebp() {
		const canvas = htmlCanvas(1, 1);
		let timer;
		try {
			if (typeof canvas.toBlob !== 'function') {
				return false;
			}
			const limit = new Promise(resolve => { timer = root.setTimeout(resolve, 2000); });
			const blob = await Promise.race([encode(canvas, webp, 0.82), limit]);
			return Boolean(blob && blob.type === webp && blob.size > 0);
		} catch (error) {
			return false;
		} finally {
			root.clearTimeout(timer);
			canvas.width = 0;
			canvas.height = 0;
		}
	}

	async function isOpaque(bitmap, makeCanvas, yieldToPage, cancelled) {
		const tile = 256;
		const canvas = makeCanvas(tile, tile);
		let lastYield = Date.now();
		try {
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context) {
				return false;
			}
			for (let y = 0; y < bitmap.height; y += tile) {
				const height = Math.min(tile, bitmap.height - y);
				for (let x = 0; x < bitmap.width; x += tile) {
					if (cancelled()) {
						return false;
					}
					const width = Math.min(tile, bitmap.width - x);
					context.clearRect(0, 0, width, height);
					context.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
					const pixels = context.getImageData(0, 0, width, height).data;
					for (let i = 3; i < pixels.length; i += 4) {
						if (pixels[i] !== 255) {
							return false;
						}
					}
					if (yieldToPage && Date.now() - lastYield >= 8) {
						await yieldTask();
						lastYield = Date.now();
					}
				}
			}
			return true;
		} finally {
			canvas.width = 0;
			canvas.height = 0;
		}
	}

	async function compress(file, options, offscreen, cancelled = () => false) {
		const makeCanvas = offscreen ? (width, height) => new root.OffscreenCanvas(width, height) : htmlCanvas;
		const result = await encodeImage(file, options, makeCanvas, offscreen, cancelled);
		if (result.uploadPreview === null && !cancelled()) {
			// The source bitmap is closed. Retry only with a bounded, resized decode.
			result.uploadPreview = await uploadThumbnail(file, makeCanvas, cancelled).catch(() => undefined);
		}
		if (!options.preview || !result.blob) {
			return result;
		}
		if (cancelled()) {
			return { reason: 'timeout' };
		}
		// The source bitmap and full output canvas have already been released.
		const bitmap = await root.createImageBitmap(result.blob);
		try {
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			const afterPreview = await thumbnail(bitmap, makeCanvas);
			const { before, after, beforePreview, blob } = result;
			return { before, after, beforePreview, afterPreview, outputBytes: blob.size };
		} finally {
			bitmap.close();
		}
	}

	async function thumbnail(bitmap, makeCanvas) {
		const size = core.dimensions(bitmap.width, bitmap.height, 640, 640);
		const canvas = makeCanvas(size.width, size.height);
		try {
			const context = canvas.getContext('2d');
			context.imageSmoothingQuality = 'high';
			context.drawImage(bitmap, 0, 0, size.width, size.height);
			return await encode(canvas, 'image/png');
		} finally {
			canvas.width = 0;
			canvas.height = 0;
		}
	}

	async function encodeImage(file, options, makeCanvas, offscreen, cancelled) {
		const skip = core.skipReason(file, options.minKb || 0, false);
		if (skip && !(options.preview && skip === 'small')) {
			return { reason: skip };
		}
		if (!offscreen) {
			await yieldTask();
		}
		const info = await core.inspect(file.type, file.size, (start, end) => {
			if (cancelled()) {
				throw new Error('Image job expired');
			}
			return readBytes(file.slice(start, end));
		}, options.keepHdr);
		if (!info) {
			return { reason: file.type === jpeg ? 'jpegStructure' : 'type' };
		}
		if (info.animated) {
			return { reason: 'animation' };
		}
		if (info.skip) {
			return { reason: info.skip };
		}
		if (file.type === 'image/png' && info.depth === 16) {
			return { reason: 'pngDepth' };
		}
		const swapAxes = info.orientation >= 5;
		let before = swapAxes ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
		let size = core.dimensions(before.width, before.height, options.maxWidth, options.maxHeight);
		const downscale = size.width < before.width || size.height < before.height;
		const resizeOrder = file.type === jpeg && !skip && downscale && !cancelled() &&
			await (resizeProbe ??= probeBitmapResize(makeCanvas));
		if (cancelled()) {
			return { reason: 'timeout' };
		}
		if (!core.withinPixelLimit(info.width, info.height, info.progressive, Boolean(resizeOrder))) {
			return { reason: 'pixelLimit' };
		}
		// Isolate the primary JPEG before budgeting memory for the decode.
		const source = info.primaryBytes ? file.slice(0, info.primaryBytes, file.type) : file;
		const thumbnailSize = core.dimensions(before.width, before.height, 640, 640);
		if (resizeOrder) {
			if (!core.fitsMemory(source.size, size, size, !offscreen)) {
				return { reason: 'memoryLimit' };
			}
		} else {
			// With full-size decoding, reserve for either axis order and check the actual bitmap again.
			const flipped = core.dimensions(before.height, before.width, options.maxWidth, options.maxHeight);
			if (!core.fitsMemory(source.size, info, skip ? thumbnailSize : size, !offscreen) ||
				!core.fitsMemory(source.size, info, skip ? thumbnailSize : flipped, !offscreen)) {
				return { reason: 'memoryLimit' };
			}
		}
		const swapResize = swapAxes && resizeOrder === 'before';
		let beforePreview;
		if (resizeOrder && options.preview && (size.width < thumbnailSize.width || size.height < thumbnailSize.height)) {
			// Preserve the original thumbnail's detail when the chosen output is smaller.
			const previewBitmap = await decodeResized(source, thumbnailSize, swapResize);
			try {
				if (cancelled()) {
					return { reason: 'timeout' };
				}
				beforePreview = await thumbnail(previewBitmap, makeCanvas);
			} finally {
				previewBitmap.close();
			}
			if (cancelled()) {
				return { reason: 'timeout' };
			}
		}
		const bitmap = resizeOrder ? await decodeResized(source, size, swapResize) :
			await root.createImageBitmap(source, { imageOrientation: 'from-image' });
		let canvas;
		let uploadPreview;
		try {
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			if (!resizeOrder) {
				if (!core.withinPixelLimit(bitmap.width, bitmap.height, info.progressive)) {
					return { reason: 'pixelLimit' };
				}
				before = { width: bitmap.width, height: bitmap.height };
				size = core.dimensions(bitmap.width, bitmap.height, options.maxWidth, options.maxHeight);
				if (!core.fitsMemory(source.size, bitmap, skip ? thumbnailSize : size, !offscreen)) {
					return { reason: 'memoryLimit' };
				}
			}
			if (options.preview && !beforePreview) {
				beforePreview = await thumbnail(bitmap, makeCanvas);
			}
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			if (skip) {
				return { reason: skip, before, beforePreview };
			}
			if (options.uploadPreview) {
				uploadPreview = uploadPixels(bitmap, makeCanvas);
			}
			const checkAlpha = file.type === 'image/png' && options.webp && options.pngWebp && info.alpha;
			const opaque = !info.alpha || (checkAlpha && await isOpaque(bitmap, makeCanvas, !offscreen, cancelled));
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			const type = core.format(file.type, options, opaque);
			canvas = makeCanvas(size.width, size.height);
			const context = canvas.getContext('2d', { alpha: file.type !== jpeg });
			if (!context) {
				throw new Error('Canvas 2D context is unavailable');
			}
			context.imageSmoothingQuality = 'high';
			context.drawImage(bitmap, 0, 0, size.width, size.height);
			if (!offscreen) {
				await yieldTask();
			}
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			const blob = await encode(canvas, type, options.quality / 100);
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			if (!blob || blob.type !== type) {
				return { reason: 'failed', before, beforePreview, uploadPreview };
			}
			return core.isSmaller(file.size, blob.size) ? { blob, before, after: size, beforePreview, uploadPreview } :
				{ reason: 'larger', before, beforePreview, uploadPreview };
		} catch (error) {
			if (options.uploadPreview) {
				return { reason: 'failed', uploadPreview };
			}
			throw error;
		} finally {
			if (canvas) {
				canvas.width = 0;
				canvas.height = 0;
			}
			bitmap.close();
		}
	}

	function canCompress() {
		return typeof root.File === 'function' && typeof root.createImageBitmap === 'function' &&
			typeof root.document.createElement('canvas').toBlob === 'function';
	}

	function createProcessor(workerUrl) {
		let worker;
		let workerUsable = workerUrl && typeof root.Worker === 'function' && typeof root.OffscreenCanvas === 'function';
		let fallbackTask;
		let webpSupport;

		function useWorker(file, options, remaining, signal) {
			return new Promise(resolve => {
				if (!worker) {
					worker = new root.Worker(workerUrl);
				}
				const current = worker;
				const finish = (result, discard) => {
					root.clearTimeout(timer);
					if (signal) {
						signal.removeEventListener('abort', abort);
					}
					current.onmessage = current.onerror = current.onmessageerror = null;
					if (discard) {
						current.terminate();
						worker = null;
					}
					resolve(result);
				};
				const fail = event => {
					if (event && event.cancelable) {
						event.preventDefault();
					}
					workerUsable = false;
					finish({ reason: 'failed' }, true);
				};
				const abort = () => finish({ reason: 'timeout' }, true);
				const timer = root.setTimeout(abort, remaining);
				if (signal) {
					signal.addEventListener('abort', abort, { once: true });
				}
				current.onmessage = event => finish(event.data || { reason: 'failed' }, false);
				current.onerror = current.onmessageerror = fail;
				try {
					current.postMessage({ file, options });
				} catch (error) {
					fail();
				}
			});
		}

		async function run(file, options, signal) {
			const deadline = Date.now() + core.processingTimeout;
			const cancelled = () => (signal && signal.aborted) || Date.now() >= deadline;
			if (options.webp && (file.type === jpeg || (file.type === 'image/png' && options.pngWebp))) {
				const available = webpSupport ?? await probeWebp();
				if (!cancelled()) {
					webpSupport = available;
				}
				options = Object.assign({}, options, { webp: available });
			}
			if (cancelled()) {
				return { reason: 'timeout' };
			}
			if (workerUsable) {
				try {
					const result = await useWorker(file, options, Math.max(0, deadline - Date.now()), signal);
					return cancelled() ? { reason: 'timeout' } : result;
				} catch (error) {
					workerUsable = false;
					return { reason: 'failed' };
				}
			}
			if (fallbackTask || cancelled()) {
				return { reason: 'timeout' };
			}
			let timer;
			let expired = false;
			const limit = new Promise(resolve => {
				timer = root.setTimeout(() => {
					expired = true;
					resolve({ reason: 'timeout' });
				}, deadline - Date.now());
			});
			// Keep the fallback slot occupied until native decode/encode settles, even after returning the original.
			const task = fallbackTask = compress(file, options, false, () => expired || cancelled())
				.catch(() => ({ reason: cancelled() ? 'timeout' : 'failed' }))
				.finally(() => { fallbackTask = undefined; });
			try {
				return await Promise.race([task, limit]);
			} finally {
				root.clearTimeout(timer);
			}
		}
		async function process(file, options, signal) {
			if (!signal) {
				return run(file, options);
			}
			if (signal.aborted) {
				return { reason: 'timeout' };
			}
			let abort;
			const cancelled = new Promise(resolve => {
				abort = () => resolve({ reason: 'timeout' });
				signal.addEventListener('abort', abort, { once: true });
			});
			try {
				return await Promise.race([run(file, options, signal), cancelled]);
			} finally {
				signal.removeEventListener('abort', abort);
			}
		}
		process.whenIdle = () => fallbackTask;
		return process;
	}

	root.pixelshed_codec = { core, compress, probeWebp, canCompress, createProcessor };
}(self));
