/* Pixelshed decisions and file-header inspection. No browser or WordPress UI dependencies. */
(function (root, factory) {
	'use strict';

	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.pixelshed_core = factory();
	}
}(typeof self === 'undefined' ? null : self, function () {
	'use strict';

	const jpeg = 'image/jpeg';
	const png = 'image/png';
	const webp = 'image/webp';
	const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
	const headerWindow = 65536;
	const maxChunks = 16384;
	const maxFileBytes = 24 * 1024 * 1024;
	const maxPixels = 24000000;
	const maxProgressivePixels = maxPixels / 2;
	const maxResizedJpegPixels = 52000000;
	const maxProgressiveScans = 32;
	const maxSide = 16384;
	const maxWorkingBytes = 144 * 1024 * 1024;
	const maxPageWorkingBytes = 80 * 1024 * 1024;
	const maxPageFileBytes = 12 * 1024 * 1024;
	const maxPngMetadataBytes = 256 * 1024;
	const maxJpegMetadataBytes = 1024 * 1024;
	const processingTimeout = 30000;

	function skipReason(file, minKb, bypass) {
		if (bypass) {
			return 'bypass';
		}
		if (![jpeg, png, webp].includes(file.type)) {
			return 'type';
		}
		return file.size > maxFileBytes ? 'fileLimit' : file.size < minKb * 1024 ? 'small' : '';
	}

	function withinPixelLimit(width, height, progressive = false, resizedJpeg = false) {
		const limit = resizedJpeg ? maxResizedJpegPixels : (progressive ? maxProgressivePixels : maxPixels);
		return width > 0 && height > 0 && width <= maxSide && height <= maxSide &&
			width * height <= limit;
	}

	function fitsMemory(bytes, bitmap, output, onPage = false) {
		// Budget the bitmap at its decoded size, plus a canvas and an extra encoding buffer.
		const budget = onPage ? maxPageWorkingBytes : maxWorkingBytes;
		return (!onPage || bytes <= maxPageFileBytes) &&
			bytes + 4 * bitmap.width * bitmap.height + 8 * output.width * output.height <= budget;
	}

	function dimensions(width, height, maxWidth, maxHeight) {
		const scale = Math.min(1, maxWidth ? maxWidth / width : 1, maxHeight ? maxHeight / height : 1);
		return {
			width: Math.max(1, Math.round(width * scale)),
			height: Math.max(1, Math.round(height * scale))
		};
	}

	function format(type, options, opaque) {
		if (options.webp && (type === jpeg || (type === png && options.pngWebp && opaque))) {
			return webp;
		}
		return type;
	}

	function outputName(name, originalType, outputType) {
		if (outputType !== webp || originalType === webp) {
			return name;
		}
		const dot = name.lastIndexOf('.');
		return (dot > 0 ? name.slice(0, dot) : name) + '.webp';
	}

	function savings(before, after) {
		const bytes = Math.max(0, before - after);
		return { bytes, percent: before > 0 ? Math.round(bytes / before * 1000) / 10 : 0 };
	}

	function isSmaller(before, after) {
		return after > 0 && after < before;
	}

	function fourCC(view, offset) {
		return String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
	}

	async function jpegScanEnd(offset, size, read) {
		let marker = -1;
		while (offset < size) {
			const view = await read(offset, Math.min(headerWindow, size - offset));
			const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
			for (let i = 0; i < bytes.length; i++) {
				const byte = bytes[i];
				if (byte === 0xff) {
					marker = offset + i;
				} else if (marker !== -1) {
					if (byte !== 0 && (byte < 0xd0 || byte > 0xd7)) {
						return marker;
					}
					marker = -1; // Stuffed FF or an in-scan restart marker.
				}
			}
			offset += bytes.length;
		}
		return size;
	}

	function exifOrientation(view) {
		const tiff = 6;
		if (view.byteLength < tiff + 8 || view.getUint32(0) !== 0x45786966 || view.getUint16(4) !== 0) {
			return;
		}
		const order = view.getUint16(tiff);
		const little = order === 0x4949;
		if ((!little && order !== 0x4d4d) || view.getUint16(tiff + 2, little) !== 42) {
			return;
		}
		const ifd = tiff + view.getUint32(tiff + 4, little);
		if (ifd < tiff + 8 || ifd + 2 > view.byteLength) {
			return;
		}
		const end = ifd + 2 + 12 * view.getUint16(ifd, little);
		if (end + 4 > view.byteLength) {
			return;
		}
		for (let entry = ifd + 2; entry < end; entry += 12) {
			if (view.getUint16(entry, little) === 0x0112 && view.getUint16(entry + 2, little) === 3 &&
				view.getUint32(entry + 4, little) === 1) {
				const value = view.getUint16(entry + 8, little);
				return value >= 1 && value <= 8 ? value : undefined;
			}
		}
	}

	async function inspectJpeg(size, read, keepHdr) {
		if ((await read(0, 2)).getUint16(0) !== 0xffd8) {
			return null;
		}
		let offset = 2;
		let frame;
		let components;
		let orientation;
		let scans = 0;
		let metadataBytes = 0;
		for (let count = 0; count < maxChunks && offset < size; count++) {
			const marker = await read(offset, 2);
			const tag = marker.getUint8(1);
			if (marker.getUint8(0) !== 0xff) {
				return null;
			}
			if (tag === 0xff) {
				offset++;
				continue;
			}
			offset += 2;
			if (tag === 0xd9) {
				if (!scans) {
					return null;
				}
				if (orientation !== undefined) {
					frame.orientation = orientation;
				}
				if (offset < size) {
					if (keepHdr) {
						return { skip: 'jpegExtra' };
					}
					frame.primaryBytes = offset;
				}
				return frame;
			}
			if (tag === 0 || (tag >= 0xd0 && tag <= 0xd8)) {
				return null;
			}
			if (tag === 0x01) {
				continue;
			}
			const length = (await read(offset, 2)).getUint16(0);
			if (length < 2 || offset + length > size) {
				return null;
			}
			if (tag === 0xda) {
				if (!frame || length < 8) {
					return null;
				}
				const scanComponents = (await read(offset + 2, 1)).getUint8(0);
				if (scanComponents < 1 || scanComponents > components || length !== 6 + 2 * scanComponents) {
					return null;
				}
				if (++scans > (frame.progressive ? maxProgressiveScans : components)) {
					return frame.progressive ? { skip: 'jpegScans' } : null;
				}
				offset = await jpegScanEnd(offset + length, size, read);
				continue;
			}
			if (tag >= 0xe0 && tag <= 0xef && length > 2) {
				metadataBytes += length;
				if (metadataBytes > maxJpegMetadataBytes) {
					return { skip: 'jpegMetadata' };
				}
				const payload = await read(offset + 2, length - 2);
				if (tag === 0xe1 && orientation === undefined) {
					orientation = exifOrientation(payload);
				}
				if (keepHdr) {
					const mpf = tag === 0xe2 && payload.byteLength >= 4 && payload.getUint32(0) === 0x4d504600;
					if (mpf || /hdr-gain-map|hdrgm:|gainmap|iso:ts:21496/i.test(new TextDecoder().decode(payload))) {
						return { skip: 'jpegExtra' };
					}
				}
			}
			if (tag >= 0xc0 && tag <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tag)) {
				if (length < 8 || frame) {
					return null;
				}
				const header = await read(offset, 8);
				const depth = header.getUint8(2);
				components = header.getUint8(7);
				if ((tag !== 0xc0 && tag !== 0xc2) || depth !== 8 || (components !== 1 && components !== 3)) {
					return { skip: 'jpegEncoding' };
				}
				if (length !== 8 + 3 * components) {
					return null;
				}
				frame = { animated: false, alpha: false, width: header.getUint16(5), height: header.getUint16(3), depth };
				if (tag === 0xc2) {
					frame.progressive = true;
				}
				// The codec checks the lower full-size limit once it knows whether it can downscale.
				if (!withinPixelLimit(frame.width, frame.height, frame.progressive, true)) {
					return { skip: 'pixelLimit' };
				}
			}
			if ([0xc8, 0xcc, 0xdc, 0xde, 0xdf].includes(tag)) {
				return { skip: 'jpegEncoding' };
			}
			if (tag === 0xdd && length !== 4) {
				return null;
			}
			offset += length;
		}
		return null;
	}

	function createReader(size, read) {
		let start = -1;
		let cached;
		return async function (offset, length) {
			if (offset < 0 || offset + length > size) {
				throw new RangeError('Image header is truncated');
			}
			if (offset < start || !cached || offset + length > start + cached.byteLength) {
				cached = await read(offset, Math.min(size, offset + headerWindow));
				start = offset;
			}
			return new DataView(cached, offset - start, length);
		};
	}

	async function inspectPng(size, read) {
		const header = await read(0, 29);
		if (!pngSignature.every((byte, index) => byte === header.getUint8(index)) ||
			header.getUint32(8) !== 13 || fourCC(header, 12) !== 'IHDR') {
			return null;
		}
		const depth = header.getUint8(24);
		const width = header.getUint32(16);
		const height = header.getUint32(20);
		const colorType = header.getUint8(25);
		let alpha = colorType === 4 || colorType === 6;
		let offset = 33;
		let foundData = false;
		let metadataBytes = 0;
		for (let count = 0; count < maxChunks && offset + 12 <= size; count++) {
			const chunk = await read(offset, 8);
			const length = chunk.getUint32(0);
			const tag = fourCC(chunk, 4);
			const data = offset + 8;
			offset += 12 + length;
			if (offset > size) {
				return null;
			}
			if (tag === 'acTL' || tag === 'fcTL' || tag === 'fdAT') {
				return { animated: true, alpha: true };
			}
			if (tag === 'cICP' || tag === 'mDCV' || tag === 'cLLI') {
				return { skip: 'pngColor' };
			}
			if (chunk.getUint8(4) & 32) {
				metadataBytes += 12 + length;
				if (metadataBytes > maxPngMetadataBytes || tag === 'zTXt' || tag === 'iCCP') {
					return { skip: 'pngMetadata' };
				}
				if (tag === 'iTXt') {
					const prefix = await read(data, Math.min(81, length));
					let end = 0;
					while (end < prefix.byteLength && prefix.getUint8(end) !== 0) {
						end++;
					}
					if (end === 0 || end + 1 >= prefix.byteLength || prefix.getUint8(end + 1) !== 0) {
						return { skip: 'pngMetadata' };
					}
				}
			}
			if (tag === 'tRNS') {
				alpha = true;
			}
			if (tag === 'IDAT') {
				foundData = true;
			}
			if (tag === 'IEND') {
				return foundData && length === 0 && offset === size ? { animated: false, alpha, depth, width, height } : null;
			}
		}
		return null;
	}

	function uint24le(view, offset) {
		return view.getUint16(offset, true) + 65536 * view.getUint8(offset + 2);
	}

	async function webpFrame(tag, read, data, length) {
		if (tag === 'VP8L') {
			if (length < 5) {
				return null;
			}
			const frame = await read(data, 5);
			const bits = frame.getUint32(1, true);
			return frame.getUint8(0) === 0x2f && (bits >>> 29) === 0 ?
				{ width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } : null;
		}
		if (length < 10) {
			return null;
		}
		const frame = await read(data, 10);
		return !(frame.getUint8(0) & 1) && frame.getUint16(3) === 0x9d01 && frame.getUint8(5) === 0x2a ?
			{ width: frame.getUint16(6, true) & 0x3fff, height: frame.getUint16(8, true) & 0x3fff } : null;
	}

	async function inspectWebp(size, read) {
		const header = await read(0, 12);
		if (fourCC(header, 0) !== 'RIFF' || fourCC(header, 8) !== 'WEBP' || header.getUint32(4, true) + 8 !== size) {
			return null;
		}
		let offset = 12;
		let frame;
		let canvas;
		for (let count = 0; count < maxChunks && offset + 8 <= size; count++) {
			const chunk = await read(offset, 8);
			const tag = fourCC(chunk, 0);
			const length = chunk.getUint32(4, true);
			const data = offset + 8;
			offset = data + length + (length % 2);
			if (offset > size) {
				return null;
			}
			if (tag === 'ANIM' || tag === 'ANMF') {
				return { animated: true, alpha: true };
			}
			if (tag === 'VP8X') {
				if (length !== 10 || canvas || data !== 20) {
					return null;
				}
				const flags = await read(data, 10);
				if (flags.getUint8(0) & 2) {
					return { animated: true, alpha: true };
				}
				canvas = { width: uint24le(flags, 4) + 1, height: uint24le(flags, 7) + 1 };
			}
			if (tag === 'VP8 ' || tag === 'VP8L') {
				if (frame) {
					return null;
				}
				frame = await webpFrame(tag, read, data, length);
				if (!frame) {
					return null;
				}
			}
		}
		if (!frame || offset !== size || (canvas && (frame.width !== canvas.width || frame.height !== canvas.height))) {
			return null;
		}
		return { animated: false, alpha: true, width: frame.width, height: frame.height };
	}

	// read(start, end) returns an ArrayBuffer. JPEG scan data is inspected in bounded windows.
	async function inspect(type, size, readBytes, keepHdr = false) {
		const read = createReader(size, readBytes);
		try {
			if (type === jpeg) {
				return await inspectJpeg(size, read, keepHdr);
			}
			if (type === png) {
				return await inspectPng(size, read);
			}
			if (type === webp) {
				return await inspectWebp(size, read);
			}
		} catch (error) {
			if (!(error instanceof RangeError)) {
				throw error;
			}
		}
		return null;
	}

	return Object.freeze({ skipReason, dimensions, format, outputName, savings, isSmaller, inspect, withinPixelLimit, fitsMemory, processingTimeout });
}));
