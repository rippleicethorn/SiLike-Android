// SPDX-License-Identifier: Apache-2.0
// Prepare the same decoded OPFS file that image_fetch.js opens for ImageSource.
export async function prepareStoredImage(url, {
    storage, bytes, transferBytes, encoding, imageId,
    name = 'image-' + url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]/g, '_'),
    workerURL = new URL('./image_fetch.js', import.meta.url),
    progress, onMiss,
} = {}) {
    if (!navigator.storage?.getDirectory) throw new Error('This browser cannot open private storage.');
    const root = await navigator.storage.getDirectory();
    const directory = storage ? await root.getDirectoryHandle(storage, {create: true}) : root;

    async function complete() {
        try {
            const mark = await (await directory.getFileHandle(name + '.ok')).getFile();
            const image = await (await directory.getFileHandle(name)).getFile();
            const size = Number(await mark.text());
            return image.size > 0 && image.size === size && (bytes === undefined || size === bytes) ? size : 0;
        } catch (error) {
            if (error.name === 'NotFoundError') return 0;
            throw error;
        }
    }

    let size = await complete();
    let timing;
    let persisted;
    if (!size) {
        await onMiss?.();
        persisted = await navigator.storage.persist?.().catch(() => false);
        await directory.removeEntry(name + '.ok').catch(error => {
            if (error.name !== 'NotFoundError') throw error;
        });
        timing = await new Promise((resolve, reject) => {
            const worker = new Worker(workerURL);
            const settle = (end, value) => { worker.terminate(); end(value); };
            worker.onerror = event => settle(reject, new Error(event.message || 'The image download stopped.'));
            worker.onmessage = ({data}) => {
                if (data.type === 'progress') progress?.(data);
                if (data.type === 'done') settle(resolve, data);
                if (data.type === 'error') {
                    const error = new Error(data.message);
                    error.name = data.name ?? 'Error';
                    settle(reject, error);
                }
            };
            worker.postMessage({type: 'download', url, storage, name, bytes, transferBytes, encoding,
                ...(imageId && {imageId})});
        });
        size = await complete();
        if (!size) throw new Error('The prepared image could not be verified.');
    }

    // Keep a working revision until its replacement has a verified marker.
    for await (const entry of directory.keys()) {
        if (entry.startsWith('image-') && entry !== name && entry !== name + '.ok') {
            await directory.removeEntry(entry).catch(() => {}); // a running tab may still hold the file
        }
    }
    return {name, size, timing, persisted};
}
