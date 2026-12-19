// SPDX-License-Identifier: Apache-2.0
import {prepareStoredImage} from './prepare_image.js';

export const imageStorage = 'silike-images';
const runtimePrefix = 'silike-runtime-';

async function runtimeAssets(runtime) {
    const cacheName = runtimePrefix + runtime.id;
    const cache = await caches.open(cacheName);
    let wire = 0;
    async function asset(name) {
        const url = new URL(runtime.base + name, location.href);
        const stored = await cache.match(url);
        if (stored) return stored;
        const response = await fetch(url, {cache: 'no-store'});
        if (!response.ok) throw new Error(`Cannot download the runtime (HTTP ${response.status}).`);
        wire += Number(response.headers.get('Content-Length')) || 0;
        // A cache response represents decoded bytes, even when the transfer used gzip.
        const decoded = new Response(response.body, {headers: {'Content-Type': response.headers.get('Content-Type')}});
        await cache.put(url, decoded.clone());
        return decoded;
    }
    const [script, wasm, reader, bundleReader] = await Promise.all([
        asset('silike-runtime.js'), asset('silike-runtime.wasm'), asset('image_fetch.js'), asset('bundle_fetch.js'),
    ]);
    return {cacheName, script, wasm, reader, bundleReader, wire};
}

async function prepare(progress, marks) {
    const now = () => performance.timeOrigin + performance.now();
    const response = await fetch('./prepared.json', {cache: 'no-store'});
    if (!response.ok) throw new Error(`Cannot check the prepared system (HTTP ${response.status}).`);
    const {root, runtime} = await response.json();
    const imageURL = new URL(root.url, location.href).href;
    if (marks) marks.manifest = now();

    // Fetch the small runtime assets during the system download. They are immutable
    // and can be used from Cache Storage even when the HTTP cache has been evicted.
    const loading = runtimeAssets(runtime).then(data => ({data}), error => ({error}));
    const image = await prepareStoredImage(imageURL, {
        ...root, imageId: root.id, name: 'image-' + root.id, storage: imageStorage, progress,
        onMiss: () => progress({phase: 'verify'}),
        workerURL: new URL('./resume_image.js', import.meta.url),
    });
    if (marks) {
        marks.imageReady = now();
        marks.rootBytes = image.size;
        marks.rootTransfer = image.timing?.wire ?? 0;
        marks.imageTiming = image.timing;
    }
    const {data, error} = await loading;
    if (error) throw error;
    progress({phase: 'compile'});
    if (marks) {
        marks.compileStart = now();
        marks.runtimeTransfer = data.wire;
    }
    const [script, reader, bundleReader, module] = await Promise.all([
        data.script.blob(), data.reader.blob(), data.bundleReader.blob(), WebAssembly.compileStreaming(data.wasm),
    ]);
    if (marks) marks.compileEnd = now();
    const storeKeys = await caches.keys();
    await Promise.all(storeKeys.filter(key => key.startsWith(runtimePrefix) && key !== data.cacheName)
        .map(key => caches.delete(key)));
    const scriptURL = URL.createObjectURL(script);
    const workerURL = URL.createObjectURL(reader);
    const bundleWorkerURL = URL.createObjectURL(bundleReader);
    try {
        const {default: create} = await import(scriptURL);
        // The shader compilers stay on the server until a guest compiles its first shader (gpu.js).
        const shaders = {shadersURL: new URL(runtime.base + 'silike-shaders.js', location.href).href,
            wgslURL: new URL(runtime.base + 'neo_wgsl.wasm', location.href).href};
        return {imageURL, imageName: image.name, runtimeId: runtime.id, scriptURL, workerURL, bundleWorkerURL, module, create, persisted: image.persisted, shaders};
    } catch (error) {
        URL.revokeObjectURL(scriptURL);
        URL.revokeObjectURL(workerURL);
        URL.revokeObjectURL(bundleWorkerURL);
        throw error;
    }
}

/** Whether the system this site serves is already stored complete: then starting downloads nothing but what
 *  the HTTP cache lacks of the small runtime. Also what a download would transfer. */
export async function storedSystem() {
    const response = await fetch('./prepared.json', {cache: 'no-store'});
    if (!response.ok) throw new Error(`Cannot check the prepared system (HTTP ${response.status}).`);
    const {root} = await response.json();
    let stored = false;
    try {
        const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(imageStorage);
        const name = 'image-' + root.id;
        const size = Number(await (await (await directory.getFileHandle(name + '.ok')).getFile()).text());
        stored = size > 0 && size === root.bytes && (await (await directory.getFileHandle(name)).getFile()).size === size;
    } catch (error) {
        if (error.name !== 'NotFoundError' && error.name !== 'TypeError') throw error;
    }
    return {stored, transferBytes: root.transferBytes};
}

export function prepareSystem(progress, marks) {
    return navigator.locks.request('silike-preparation', () => prepare(progress, marks));
}
