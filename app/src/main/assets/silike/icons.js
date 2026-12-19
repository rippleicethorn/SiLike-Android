// SPDX-License-Identifier: Apache-2.0
function paeth(a, b, c) {
    const p = a + b - c;
    const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
    return da <= db && da <= dc ? a : db <= dc ? b : c;
}
async function inflate(chunks, length) {
    const reader = new Blob(chunks).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const raw = new Uint8Array(length);
    let offset = 0;
    for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        if (value.length > length - offset) {
            await reader.cancel();
            throw new Error('Icon decompressed beyond its dimensions.');
        }
        raw.set(value, offset);
        offset += value.length;
    }
    if (offset !== length) throw new Error('Incomplete compressed icon.');
    return raw;
}

export async function iconBlob(bytes) {
    const name = at => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (name(12) !== 'CgBI') return new Blob([bytes], {type: 'image/png'});

    // Xcode's CgBI stores raw deflate and premultiplied BGR(A) channels.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const compressed = [];
    let width = 0, height = 0, channels = 0;
    for (let at = 8; at + 12 <= bytes.length;) {
        const length = view.getUint32(at);
        const kind = name(at + 4), body = at + 8;
        if (length > bytes.length - at - 12) throw new Error('Incomplete icon chunk.');
        if (kind === 'IHDR' && length === 13) {
            width = view.getUint32(body);
            height = view.getUint32(body + 4);
            const color = bytes[body + 9];
            if (bytes[body + 8] !== 8 || bytes[body + 12] !== 0 || (color !== 2 && color !== 6)) {
                throw new Error('Unsupported CgBI icon layout.');
            }
            channels = color === 2 ? 3 : 4;
        } else if (kind === 'IDAT') compressed.push(bytes.subarray(body, body + length));
        else if (kind === 'IEND') break;
        at += length + 12;
    }
    if (!width || !height || !channels || width > 2048 || height > 2048) throw new Error('Invalid icon dimensions.');
    const stride = width * channels + 1;
    const raw = await inflate(compressed, stride * height);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; ++y) {
        const head = y * stride;
        const filter = raw[head];
        if (filter > 4) throw new Error('Unknown icon row filter.');
        for (let x = 0; x < stride - 1; ++x) {
            const at = head + 1 + x;
            const left = x >= channels ? raw[at - channels] : 0;
            const up = y ? raw[at - stride] : 0;
            const corner = y && x >= channels ? raw[at - stride - channels] : 0;
            switch (filter) {
            case 1: raw[at] += left; break;
            case 2: raw[at] += up; break;
            case 3: raw[at] += (left + up) >> 1; break;
            case 4: raw[at] += paeth(left, up, corner); break;
            }
        }
        for (let x = 0; x < width; ++x) {
            const source = head + 1 + x * channels, target = (y * width + x) * 4;
            const alpha = channels === 4 ? raw[source + 3] : 255;
            if (alpha) {
                rgba[target] = raw[source + 2] * 255 / alpha;
                rgba[target + 1] = raw[source + 1] * 255 / alpha;
                rgba[target + 2] = raw[source] * 255 / alpha;
            }
            rgba[target + 3] = alpha;
        }
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    if (!blob) throw new Error('Could not encode icon.');
    return blob;
}
