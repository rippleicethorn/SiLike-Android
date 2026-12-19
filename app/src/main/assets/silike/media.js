// SPDX-License-Identifier: Apache-2.0
// The host's media decoder in a browser (web_media.cpp): a guest's file played in a video element for its pictures
// (one seek a picture, at a fixed rate: the element does not say its frame rate) and decoded whole by Web Audio for
// its sound. Requests are answered on the page's thread; the guest's thread sleeps until `done` is set.
const REQUEST = {op: 0, handle: 4, pointer: 8, count: 12, value: 16, result: 24, done: 28};
const RATE = 30;

const once = (target, name, ms = 10_000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error(`no ${name} within ${ms} ms`)); }, ms);
    const fail = () => { done(); reject(new Error(target.error?.message ?? `the media element failed before ${name}`)); };
    const ok = () => { done(); resolve(); };
    const done = () => { clearTimeout(timer); target.removeEventListener(name, ok); target.removeEventListener('error', fail); };
    target.addEventListener(name, ok, {once: true});
    target.addEventListener('error', fail, {once: true});
});

export class Media {
    constructor(memory, log = console.warn) {
        this.memory = memory;
        this.log = log;
        this.table = new Map();
        this.next = 1;
    }
    view(pointer, length) { return new DataView(this.memory().buffer, pointer, length); }
    call(pointer) {
        const r = this.view(pointer, 32);
        const op = r.getUint32(REQUEST.op, true), handle = r.getUint32(REQUEST.handle, true);
        const at = r.getUint32(REQUEST.pointer, true), count = r.getUint32(REQUEST.count, true), value = r.getFloat64(REQUEST.value, true);
        const finish = (result, time = 0) => {
            const out = this.view(pointer, 32);
            out.setInt32(REQUEST.result, result, true);
            out.setFloat64(REQUEST.value, time, true);
            const done = new Int32Array(this.memory().buffer, pointer + REQUEST.done, 1);
            Atomics.store(done, 0, 1);
            Atomics.notify(done, 0);
        };
        const entry = this.table.get(handle);
        const work = op === 1 ? this.open(new Uint8Array(this.memory().buffer, at, count).slice())
            : !entry ? Promise.resolve([-1])
            : op === 2 ? this.picture(entry, at, count)
            : op === 3 ? Promise.resolve(this.sound(entry, at, count))
            : op === 4 ? Promise.resolve(this.seek(entry, value))
            : op === 5 ? Promise.resolve(this.close(handle, entry))
            : op === 6 ? Promise.resolve(this.info(entry, at, count))
            : Promise.resolve([-1]);
        work.then(([result, time]) => finish(result, time), error => { this.log(`NEO_DARWIN_MEDIA request ${op}: ${error?.message ?? error}`); finish(-1); });
    }
    async open(bytes) {
        const url = URL.createObjectURL(new Blob([bytes]));
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.src = url;
        let width = 0, height = 0, duration = 0;
        try {
            await once(video, 'loadeddata');
            width = video.videoWidth; height = video.videoHeight;
            duration = Number.isFinite(video.duration) ? video.duration : 0;
        } catch (error) {
            this.log(`NEO_DARWIN_MEDIA no pictures: ${error.message}`);
        }
        let sound = null;
        try {
            sound = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(bytes.buffer);
            duration = Math.max(duration, sound.duration);
        } catch {
            // no sound, or none this browser decodes
        }
        if (!width && !sound) { URL.revokeObjectURL(url); return [0]; }
        const handle = this.next++;
        this.table.set(handle, {
            video: width ? video : null, url, width, height, duration, frame: 0, sound, at: 0,
            context: width ? new OffscreenCanvas(width, height).getContext('2d', {willReadFrequently: true}) : null,
        });
        return [handle];
    }
    info(entry, pointer, length) {
        const out = this.view(pointer, length);
        out.setUint32(0, entry.width, true); out.setUint32(4, entry.height, true);
        out.setUint32(8, entry.sound ? entry.sound.sampleRate : 0, true);
        out.setUint32(12, entry.sound ? Math.min(2, entry.sound.numberOfChannels) : 0, true);
        out.setBigUint64(16, BigInt(Math.round(entry.duration * 1e9)), true);
        out.setFloat32(24, entry.width ? RATE : 0, true);
        out.setUint32(28, 0, true);
        return [0];
    }
    async picture(entry, pointer, length) {
        if (!entry.video) return [0];
        const time = entry.frame / RATE;
        if (time >= entry.duration) return [0];
        const video = entry.video;
        if (Math.abs(video.currentTime - time) > 1e-4) {
            const seeked = once(video, 'seeked');
            video.currentTime = time;
            await seeked;
        }
        entry.context.drawImage(video, 0, 0, entry.width, entry.height);
        const rgba = entry.context.getImageData(0, 0, entry.width, entry.height).data;
        new Uint8Array(this.memory().buffer, pointer, length).set(rgba.subarray(0, length));
        ++entry.frame;
        return [1, time * 1e9];
    }
    sound(entry, pointer, frames) {
        const sound = entry.sound;
        if (!sound) return [0];
        const channels = Math.min(2, sound.numberOfChannels);
        const count = Math.min(frames, sound.length - entry.at);
        if (count <= 0) return [0];
        const out = new Float32Array(this.memory().buffer, pointer, count * channels);
        for (let c = 0; c < channels; ++c) {
            const data = sound.getChannelData(c);
            for (let n = 0; n < count; ++n) out[n * channels + c] = data[entry.at + n];
        }
        const time = entry.at / sound.sampleRate * 1e9;
        entry.at += count;
        return [count, time];
    }
    seek(entry, nanoseconds) {
        const seconds = Math.max(0, nanoseconds / 1e9);
        entry.frame = Math.ceil(seconds * RATE - 1e-6);
        if (entry.sound) entry.at = Math.min(entry.sound.length, Math.round(seconds * entry.sound.sampleRate));
        return [0];
    }
    close(handle, entry) {
        this.table.delete(handle);
        if (entry.video) { entry.video.removeAttribute('src'); entry.video.load(); }
        URL.revokeObjectURL(entry.url);
        return [0];
    }
    dispose() { for (const [handle, entry] of this.table) this.close(handle, entry); }
}
