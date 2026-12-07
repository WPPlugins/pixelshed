/* Runs one job at a time. The page owns timeouts and fallback. */
(function (worker) {
	'use strict';

	const version = worker.location.search;
	worker.importScripts('pixelshed-core.js' + version, 'pixelshed-codec.js' + version);
	const codec = worker.pixelshed_codec;
	delete worker.pixelshed_codec;

	worker.addEventListener('message', async event => {
		try {
			const result = await codec.compress(event.data.file, event.data.options, true);
			worker.postMessage(result);
		} catch (error) {
			worker.postMessage({ reason: 'failed' });
		}
	});
}(self));
