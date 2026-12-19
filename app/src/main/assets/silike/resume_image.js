// SPDX-License-Identifier: Apache-2.0
// The preparation worker writes the same decoded OPFS file ImageSource opens.
const HASH = /^[0-9a-f]{64}$/;
const MAX_PART = 8 << 20;
const NOT_FOUND = 'NotFoundError';
const decoder = new TextDecoder();
const encoder = new TextEncoder();

async function sha256(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function getFile(directory, name) {
    try {
        return await (await directory.getFileHandle(name)).getFile();
    } catch (error) {
        if (error.name !== NOT_FOUND) throw error;
        return null;
    }
}

async function remove(directory, name) {
    try {
        await directory.removeEntry(name);
    } catch (error) {
        if (error.name !== NOT_FOUND) throw error;
    }
}

async function writeSmallFile(directory, name, text) {
    const file = await (await directory.getFileHandle(name, {create: true})).createSyncAccessHandle();
    try {
        const bytes = encoder.encode(text);
        file.truncate(0);
        if (file.write(bytes) !== bytes.length) throw new Error('Cannot save the image checkpoint.');
        file.flush();
    } finally {
        file.close();
    }
}

async function retry(operation, waiting) {
    const delays = [180, 540];
    for (let attempt = 0; ; ++attempt) {
        try {
            return await operation();
        } catch (error) {
            if (attempt === delays.length || error.permanent) throw error;
            waiting?.();
            await new Promise(resolve => setTimeout(resolve, delays[attempt]));
        }
    }
}

async function responseAt(url) {
    const response = await fetch(url, {cache: 'no-store'});
    if (!response.ok) {
        const error = new Error(`Could not download the system image (HTTP ${response.status}).`);
        error.permanent = response.status < 500 && response.status !== 408 && response.status !== 429;
        throw error;
    }
    return response;
}

async function readExact(stream, size, progress) {
    const bytes = new Uint8Array(size);
    const reader = stream.getReader();
    let at = 0;
    try {
        for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            progress?.(value.length);
            if (at + value.length > size) throw new Error('The image part is larger than expected.');
            bytes.set(value, at);
            at += value.length;
        }
        if (at !== size) throw new Error('The image part download was incomplete.');
        return bytes;
    } finally {
        await reader.cancel().catch(() => {});
    }
}

async function manifestAt(url, bytes, transferBytes, imageId) {
    const key = /\/([0-9a-f]{64})\.parts\.json$/.exec(new URL(url).pathname)?.[1];
    if (!key) throw new Error('Unrecognized system image manifest URL.');
    const manifest = await retry(async () => {
        const response = await responseAt(url);
        const payload = await response.arrayBuffer();
        if (await sha256(payload) !== key) throw new Error('The system image manifest changed.');
        return JSON.parse(decoder.decode(payload));
    });
    if (manifest.version !== 1 || manifest.id !== imageId || !HASH.test(imageId) ||
        manifest.bytes !== bytes || manifest.transferBytes !== transferBytes || !Array.isArray(manifest.parts)) {
        throw new Error('The system image manifest does not match this revision.');
    }
    let offset = 0, transfer = 0;
    for (const part of manifest.parts) {
        if (part.offset !== offset || !Number.isSafeInteger(part.bytes) || part.bytes < 1 || part.bytes > MAX_PART ||
            !Number.isSafeInteger(part.encodedBytes) || part.encodedBytes < 1 || part.encodedBytes > MAX_PART + (64 << 10) ||
            !HASH.test(part.sha256) || !HASH.test(part.encodedSha256)) {
            throw new Error('The system image has an invalid part.');
        }
        offset += part.bytes;
        transfer += part.encodedBytes;
    }
    if (offset !== bytes || transfer !== transferBytes || !offset) throw new Error('The system image has an incomplete manifest.');
    return {key, parts: manifest.parts};
}

async function discardObsoletePartials(directory, current) {
    for await (const name of directory.keys()) {
        if (!/^image-[0-9a-f]{64}\.partial$/.test(name) || name === current + '.partial') continue;
        const imageName = name.slice(0, -'.partial'.length);
        const marker = await getFile(directory, imageName + '.ok');
        const image = await getFile(directory, imageName);
        if (!marker || !image || !image.size || Number(await marker.text()) !== image.size) {
            await remove(directory, imageName + '.ok');
            await remove(directory, imageName);
        }
        await remove(directory, name);
    }
}

async function download({url, storage, name, bytes, transferBytes, imageId}) {
    const started = performance.now();
    const {key, parts} = await manifestAt(url, bytes, transferBytes, imageId);
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(storage);
    await discardObsoletePartials(directory, name);
    const checkpoint = await getFile(directory, name + '.partial');
    const previous = await checkpoint?.text();
    const file = await (await directory.getFileHandle(name, {create: true})).createSyncAccessHandle();
    let verified = 0, wire = 0, downloadMs = 0, decodeMs = 0, storeMs = 0, resumed, verifyMs;
    const report = (phase, received = verified) => postMessage({type: 'progress', phase, received, total: transferBytes});
    try {
        if (previous !== key) {
            file.truncate(0);
            file.flush();
            await writeSmallFile(directory, name + '.partial', key);
        }
        const verifyStarted = performance.now();
        const size = file.getSize();
        const scratch = new Uint8Array(Math.max(...parts.map(part => part.bytes)));
        const present = [];
        for (const part of parts) {
            if (part.offset + part.bytes > size) break;
            const span = scratch.subarray(0, part.bytes);
            if (file.read(span, {at: part.offset}) === part.bytes && await sha256(span) === part.sha256) {
                present.push(part.offset);
                verified += part.encodedBytes;
            }
        }
        verifyMs = performance.now() - verifyStarted;
        resumed = verified;
        report('download');
        const existing = new Set(present);
        for (const part of parts) {
            if (existing.has(part.offset)) continue;
            const partURL = new URL(part.encodedSha256 + '.part.gz', url);
            const decoded = await retry(async () => {
                let received = 0;
                const downloadStarted = performance.now();
                let encoded;
                try {
                    const response = await responseAt(partURL);
                    encoded = await readExact(response.body, part.encodedBytes, count => {
                        wire += count;
                        received += count;
                        report('download', verified + received);
                    });
                } finally {
                    downloadMs += performance.now() - downloadStarted;
                }
                const decodeStarted = performance.now();
                try {
                    if (await sha256(encoded) !== part.encodedSha256) throw new Error('The downloaded image part has changed.');
                    const stream = new Blob([encoded]).stream().pipeThrough(new DecompressionStream('gzip'));
                    const raw = await readExact(stream, part.bytes);
                    if (await sha256(raw) !== part.sha256) throw new Error('The decoded image part failed verification.');
                    return raw;
                } finally {
                    decodeMs += performance.now() - decodeStarted;
                }
            }, () => report('retry'));
            const storeStarted = performance.now();
            for (let at = 0; at < decoded.length;) {
                const wrote = file.write(decoded.subarray(at), {at: part.offset + at});
                if (!wrote) throw new Error('Cannot store the system image.');
                at += wrote;
            }
            file.flush();
            storeMs += performance.now() - storeStarted;
            verified += part.encodedBytes;
        }
        report('store');
        if (file.getSize() !== bytes) throw new Error('The stored system image has the wrong length.');
    } finally {
        file.close();
    }
    await writeSmallFile(directory, name + '.ok', String(bytes));
    await remove(directory, name + '.partial');
    return {size: bytes, wire, resumed, verifyMs, downloadMs, decodeMs, storeMs, totalMs: performance.now() - started};
}

self.onmessage = ({data}) => {
    download(data).then(result => postMessage({type: 'done', ...result}),
        error => postMessage({type: 'error', name: error.name, message: error.message}));
};
