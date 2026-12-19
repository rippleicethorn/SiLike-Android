// SPDX-License-Identifier: Apache-2.0
// The GPU bridge of the browser: the requests of include/neo/darwin/gpu.h (Metal, as the guest's forwarding
// library records it) answered with WebGPU, as darwin/gpu-host/bridge.cpp answers them with indium on Vulkan.
// It runs on the page's thread, which owns the device; a guest thread posts a request record (web_gpu.cpp) and
// sleeps until `done` is set.
//
// What differs from Metal and how it is met:
// - Depth and stencil state, culling, winding, depth bias and the primitive type belong to a WebGPU pipeline:
//   a Metal pipeline is a description, and the WebGPU pipelines of it are made at the draws that need them.
// - Buffer contents arrive at the commit (the runtime copies the guest's bytes into the host copy), so passes
//   are kept as their request bytes and encoded at the commit, after the buffers are written.
// - Shaders come as Metal Shading Language source: mslc and the lowering pass (silike-shaders) give SPIR-V with
//   every buffer a read-only storage buffer at binding 64 + its member, naga (neo_wgsl) gives WGSL.
// - A8Unorm does not exist: such a texture is RGBA with the value in alpha, as Metal samples it.
// - The host's window (NEW_LAYER) is a WebGPU canvas of the page (Bridge.window): its drawables are textures of the
//   bridge's own, drawn onto the canvas's current texture when they are presented, after the work that draws them.
const NOENT = 2, IO = 5, NODEV = 19, INVAL = 22, NOSYS = 78;
const OP = {
    RELEASE: 1, DEVICE_DEFAULT: 2, NEW_LIBRARY: 3, NEW_FUNCTION: 4, NEW_RENDER_PIPELINE: 5, NEW_TEXTURE: 6, NEW_BUFFER: 7,
    NEW_COMMAND_QUEUE: 8, COMMAND_BUFFER: 9, ENCODE_RENDER_PASS: 10, COMMIT: 11, WAIT: 12, TEXTURE_GET_BYTES: 13,
    TEXTURE_REPLACE: 14, NEW_SAMPLER: 15, NEW_DEPTH_STENCIL: 16, FUNCTION_REFLECT: 17, NEW_LAYER: 18, NEXT_DRAWABLE: 19,
    PRESENT: 20, NEW_SPECIALIZED_FUNCTION: 21, PRESENT_TEXTURE: 22, ENCODE_BLIT_PASS: 23, NEW_LIBRARY_SOURCE: 24,
};
// The request record of web_gpu.cpp, in 32-bit words.
const CALL = {opcode: 0, request: 1, requestLength: 2, reply: 3, replyCapacity: 4, replied: 5, error: 6, message: 7, messageSize: 8, aux: 9, done: 10};
const BUFFER_BINDING = 64; // lower.h

const FORMATS = {
    1: 'a8', 10: 'r8unorm', 12: 'r8snorm', 13: 'r8uint', 14: 'r8sint', 20: 'r16unorm', 22: 'r16snorm', 23: 'r16uint', 24: 'r16sint',
    25: 'r16float', 30: 'rg8unorm', 32: 'rg8snorm', 33: 'rg8uint', 34: 'rg8sint', 53: 'r32uint', 54: 'r32sint', 55: 'r32float',
    60: 'rg16unorm', 62: 'rg16snorm', 63: 'rg16uint', 64: 'rg16sint', 65: 'rg16float', 70: 'rgba8unorm', 71: 'rgba8unorm-srgb',
    72: 'rgba8snorm', 73: 'rgba8uint', 74: 'rgba8sint', 80: 'bgra8unorm', 81: 'bgra8unorm-srgb', 90: 'rgb10a2unorm',
    92: 'rg11b10ufloat', 93: 'rgb9e5ufloat', 103: 'rg32uint', 104: 'rg32sint', 105: 'rg32float', 110: 'rgba16unorm',
    112: 'rgba16snorm', 113: 'rgba16uint', 114: 'rgba16sint', 115: 'rgba16float', 123: 'rgba32uint', 124: 'rgba32sint',
    125: 'rgba32float', 250: 'depth16unorm', 252: 'depth32float', 253: 'stencil8', 255: 'depth24plus-stencil8',
    260: 'depth32float-stencil8',
};
const ASTC_FORMATS = {
    186: {format: 'astc-4x4-unorm-srgb', bw: 4, bh: 4, srgb: true}, 187: {format: 'astc-5x4-unorm-srgb', bw: 5, bh: 4, srgb: true},
    188: {format: 'astc-5x5-unorm-srgb', bw: 5, bh: 5, srgb: true}, 189: {format: 'astc-6x5-unorm-srgb', bw: 6, bh: 5, srgb: true},
    190: {format: 'astc-6x6-unorm-srgb', bw: 6, bh: 6, srgb: true}, 192: {format: 'astc-8x5-unorm-srgb', bw: 8, bh: 5, srgb: true},
    193: {format: 'astc-8x6-unorm-srgb', bw: 8, bh: 6, srgb: true}, 194: {format: 'astc-8x8-unorm-srgb', bw: 8, bh: 8, srgb: true},
    195: {format: 'astc-10x5-unorm-srgb', bw: 10, bh: 5, srgb: true}, 196: {format: 'astc-10x6-unorm-srgb', bw: 10, bh: 6, srgb: true},
    197: {format: 'astc-10x8-unorm-srgb', bw: 10, bh: 8, srgb: true}, 198: {format: 'astc-10x10-unorm-srgb', bw: 10, bh: 10, srgb: true},
    199: {format: 'astc-12x10-unorm-srgb', bw: 12, bh: 10, srgb: true}, 200: {format: 'astc-12x12-unorm-srgb', bw: 12, bh: 12, srgb: true},
    204: {format: 'astc-4x4-unorm', bw: 4, bh: 4, srgb: false}, 205: {format: 'astc-5x4-unorm', bw: 5, bh: 4, srgb: false},
    206: {format: 'astc-5x5-unorm', bw: 5, bh: 5, srgb: false}, 207: {format: 'astc-6x5-unorm', bw: 6, bh: 5, srgb: false},
    208: {format: 'astc-6x6-unorm', bw: 6, bh: 6, srgb: false}, 210: {format: 'astc-8x5-unorm', bw: 8, bh: 5, srgb: false},
    211: {format: 'astc-8x6-unorm', bw: 8, bh: 6, srgb: false}, 212: {format: 'astc-8x8-unorm', bw: 8, bh: 8, srgb: false},
    213: {format: 'astc-10x5-unorm', bw: 10, bh: 5, srgb: false}, 214: {format: 'astc-10x6-unorm', bw: 10, bh: 6, srgb: false},
    215: {format: 'astc-10x8-unorm', bw: 10, bh: 8, srgb: false}, 216: {format: 'astc-10x10-unorm', bw: 10, bh: 10, srgb: false},
    217: {format: 'astc-12x10-unorm', bw: 12, bh: 10, srgb: false}, 218: {format: 'astc-12x12-unorm', bw: 12, bh: 12, srgb: false},
};
const TIER1 = /^(r|rg|rgba)16(unorm|snorm)$|^(r8|rg8|rgba8)snorm$/; // renderable and filterable only with texture-formats-tier1
const PIXEL_BYTES = format => {
    if (/^rgba32/.test(format)) return 16;
    if (/^(rgba16|rg32)/.test(format)) return 8;
    if (/^(rgba8|bgra8|rg16|r32|rgb10|rg11|rgb9|depth32float$)/.test(format)) return 4;
    if (/^(rg8|r16|depth16)/.test(format)) return 2;
    if (/^(r8|stencil8)/.test(format)) return 1;
    return 0;
};
const VERTEX_FORMATS = {
    1: 'uint8x2', 2: 'uint8x4', 3: 'uint8x4', 4: 'sint8x2', 5: 'sint8x4', 6: 'sint8x4', 7: 'unorm8x2', 8: 'unorm8x4', 9: 'unorm8x4',
    10: 'snorm8x2', 11: 'snorm8x4', 12: 'snorm8x4', 13: 'uint16x2', 14: 'uint16x4', 15: 'uint16x4', 16: 'sint16x2', 17: 'sint16x4',
    18: 'sint16x4', 19: 'unorm16x2', 20: 'unorm16x4', 21: 'unorm16x4', 22: 'snorm16x2', 23: 'snorm16x4', 24: 'snorm16x4',
    25: 'float16x2', 26: 'float16x4', 27: 'float16x4', 28: 'float32', 29: 'float32x2', 30: 'float32x3', 31: 'float32x4',
    32: 'sint32', 33: 'sint32x2', 34: 'sint32x3', 35: 'sint32x4', 36: 'uint32', 37: 'uint32x2', 38: 'uint32x3', 39: 'uint32x4',
    41: 'unorm10-10-10-2', 42: 'unorm8x4-bgra', 45: 'uint8', 46: 'sint8', 47: 'unorm8', 48: 'snorm8', 49: 'uint16', 50: 'sint16',
    51: 'unorm16', 52: 'snorm16', 53: 'float16',
};
const COMPARE = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];
const STENCIL = ['keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert', 'increment-wrap', 'decrement-wrap'];
const BLEND_FACTOR = ['zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst', 'one-minus-dst', 'dst-alpha',
    'one-minus-dst-alpha', 'src-alpha-saturated', 'constant', 'one-minus-constant', 'constant', 'one-minus-constant',
    'src1', 'one-minus-src1', 'src1-alpha', 'one-minus-src1-alpha'];
const BLEND_OPERATION = ['add', 'subtract', 'reverse-subtract', 'min', 'max'];
const TOPOLOGY = ['point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip'];
const ADDRESS = ['clamp-to-edge', 'mirror-repeat', 'repeat', 'mirror-repeat', 'clamp-to-edge', 'clamp-to-edge'];
const DIMENSION = {0: '1d', 2: '2d', 3: '2d', 4: '2d', 5: '2d', 6: '2d', 7: '3d', 8: '2d'};
const VIEW = {0: '1d', 2: '2d', 3: '2d-array', 4: '2d', 5: 'cube', 6: 'cube-array', 7: '3d', 8: '2d'};

class Failure extends Error {
    constructor(error, message) { super(message); this.error = error; }
}
const failure = (error, message) => { throw new Failure(error, message); };

// A request's or a command list's bytes, read in order (little-endian, as both sides are).
class Reader {
    constructor(bytes) { this.bytes = bytes; this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); this.at = 0; }
    get rest() { return this.bytes.byteLength - this.at; }
    need(n) { if (this.rest < n) failure(INVAL, 'a request is shorter than its record'); }
    u32() { this.need(4); const v = this.view.getUint32(this.at, true); this.at += 4; return v; }
    u64() { this.need(8); const v = Number(this.view.getBigUint64(this.at, true)); this.at += 8; return v; }
    i64() { this.need(8); const v = Number(this.view.getBigInt64(this.at, true)); this.at += 8; return v; }
    f32() { this.need(4); const v = this.view.getFloat32(this.at, true); this.at += 4; return v; }
    f64() { this.need(8); const v = this.view.getFloat64(this.at, true); this.at += 8; return v; }
    take(n) { this.need(n); const v = this.bytes.subarray(this.at, this.at + n); this.at += n; return v; }
    text(n) { return new TextDecoder().decode(this.take(n).slice()); }
    string() { return this.text(this.u32()); }
}
class Writer {
    constructor(bytes) { this.bytes = bytes; this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); this.at = 0; }
    room(n) { if (this.bytes.byteLength - this.at < n) failure(INVAL, 'reply space too small'); }
    u32(v) { this.room(4); this.view.setUint32(this.at, v >>> 0, true); this.at += 4; }
    u64(v) { this.room(8); this.view.setBigUint64(this.at, BigInt(Math.max(0, Math.floor(v))), true); this.at += 8; }
    put(bytes) { this.room(bytes.byteLength); this.bytes.set(bytes, this.at); this.at += bytes.byteLength; }
}

// The bindings an entry point of a WGSL module uses, as bind group layout entries: {group, binding, entry},
// and for a buffer `bytes`, the size of its type (0: it ends in an array of no fixed length), from
// neo_wgsl's `// neo-binding` lines. naga lays out each entry point's resources on its own and reuses
// group/binding numbers between entry points of the same module (what compositor_glass binds as a
// texture at group 1 binding 1 is backdrop_blur's sampler there), so only the globals the entry point's
// function and the functions it calls name are its bindings — taking every declaration with a matching
// number gives the layout another entry point's kind and WebGPU refuses the pipeline.
function declaredBindings(wgsl, entryName, visibility) {
    const found = [], sizes = new Map();
    for (const m of wgsl.matchAll(/^\/\/ neo-binding (\d+) (\d+) (\d+)$/gm)) sizes.set(`${m[1]} ${m[2]}`, Number(m[3]));
    const pattern = /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<([^>]*)>)?\s+(\w+)\s*:\s*([^;]+);/g;
    for (let m; (m = pattern.exec(wgsl));) {
        const type = m[5].trim();
        const entry = {binding: Number(m[2]), visibility};
        let kind;
        if (m[3]) {
            kind = 'buffer';
            entry.buffer = {type: m[3].startsWith('uniform') ? 'uniform' : 'read-only-storage'};
        } else if (type.startsWith('sampler')) {
            kind = 'sampler';
            entry.sampler = {type: type === 'sampler_comparison' ? 'comparison' : 'filtering'};
        } else {
            kind = 'texture';
            const t = /^texture_(depth_)?(multisampled_)?(1d|2d_array|2d|3d|cube_array|cube)(?:<(\w+)>)?$/.exec(type);
            if (!t) failure(INVAL, `a shader binds ${type}, which this bridge does not know`);
            entry.texture = {
                sampleType: t[1] ? 'depth' : t[4] === 'i32' ? 'sint' : t[4] === 'u32' ? 'uint' : 'float',
                viewDimension: t[3].replace('_', '-'), multisampled: Boolean(t[2]),
            };
        }
        found.push({name: m[4], group: Number(m[1]), binding: entry.binding, kind, entry, bytes: sizes.get(`${m[1]} ${m[2]}`) ?? 0});
    }
    const bodies = new Map(), fnRe = /\bfn\s+(\w+)\s*\(/g;
    for (let m; (m = fnRe.exec(wgsl));) {
        const open = wgsl.indexOf('{', fnRe.lastIndex);
        if (open < 0) break;
        let depth = 0, at = open;
        for (; at < wgsl.length; ++at) {
            if (wgsl[at] === '{') ++depth;
            else if (wgsl[at] === '}' && --depth === 0) break;
        }
        bodies.set(m[1], wgsl.slice(open + 1, at));
    }
    if (!bodies.has(entryName)) return found;
    const used = new Set(), seen = new Set([entryName]), queue = [entryName];
    while (queue.length) {
        const body = bodies.get(queue.pop());
        for (const [word] of body.matchAll(/[A-Za-z_]\w*/g)) {
            if (bodies.has(word)) {
                if (!seen.has(word)) { seen.add(word); queue.push(word); }
            } else if (/^global_\d+$/.test(word)) used.add(word);
        }
    }
    return found.filter(b => used.has(b.name));
}

export async function createGpu({log = console.warn, shadersURL, wgslURL} = {}) {
    if (!navigator.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
    if (!adapter) return null;
    const requiredFeatures = ['shader-f16', 'depth32float-stencil8', 'texture-formats-tier1', 'float32-filterable', 'depth-clip-control',
        'texture-compression-astc']
        .filter(name => adapter.features.has(name));
    const requiredLimits = {};
    for (const name of ['maxStorageBuffersPerShaderStage', 'maxBufferSize', 'maxStorageBufferBindingSize', 'maxTextureDimension2D',
        'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxVertexBuffers', 'maxVertexAttributes',
        'maxInterStageShaderVariables', 'maxColorAttachmentBytesPerSample'])
        if (adapter.limits[name] !== undefined) requiredLimits[name] = adapter.limits[name];
    const device = await adapter.requestDevice({requiredFeatures, requiredLimits});
    device.addEventListener('uncapturederror', event => log(`NEO_DARWIN_GPU WebGPU: ${event.error.message}`));
    const name = adapter.info ? [adapter.info.vendor, adapter.info.architecture, adapter.info.device].filter(Boolean).join(' ') || 'WebGPU' : 'WebGPU';
    // The compilers are fetched when the first library from source is asked for (and not found in the cache below).
    let compilers;
    const loadCompilers = () => compilers ??= (async () => {
        const [{default: createShaders}, wgslModule] = await Promise.all([
            import(shadersURL), WebAssembly.compileStreaming(fetch(wgslURL)),
        ]);
        const shaders = await createShaders({locateFile: file => new URL(file, shadersURL).href});
        const wgsl = (await WebAssembly.instantiate(wgslModule, {})).exports;
        return {shaders, wgsl};
    })();
    // Metal-to-WGSL translations, in memory and in IndexedDB, keyed by SHA-256 of the compilers' URLs (which name
    // the runtime build), the macros and the source. A store written by other compilers is emptied when opened.
    const shaderMem = new Map();
    const compilersId = `${shadersURL}\x1f${wgslURL}`;
    const shaderDbPromise = typeof indexedDB === 'undefined' ? Promise.resolve(null) : new Promise(resolve => {
        try {
            const req = indexedDB.open('silike-shader-cache-v1', 1);
            req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('shaders')) req.result.createObjectStore('shaders'); };
            req.onsuccess = () => {
                const db = req.result;
                try {
                    const tx = db.transaction('shaders', 'readwrite'), store = tx.objectStore('shaders');
                    const stamp = store.get('\0compilers');
                    stamp.onsuccess = () => {
                        if (stamp.result !== compilersId) { store.clear(); store.put(compilersId, '\0compilers'); }
                    };
                    tx.oncomplete = () => resolve(db);
                    tx.onerror = tx.onabort = () => resolve(null);
                } catch { resolve(null); }
            };
            req.onerror = () => resolve(null);
        } catch { resolve(null); }
    });
    const shaderCache = {
        async key(source, macros) {
            const raw = `${compilersId}\x1f${macros.join('\0')}\x1f${source}`;
            if (globalThis.crypto?.subtle) {
                const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
                return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
            }
            return raw;
        },
        async get(k) {
            const hit = shaderMem.get(k);
            if (hit) return hit;
            const db = await shaderDbPromise;
            if (!db) return null;
            return new Promise(resolve => {
                try {
                    const tx = db.transaction('shaders', 'readonly');
                    const req = tx.objectStore('shaders').get(k);
                    req.onsuccess = () => { if (req.result) shaderMem.set(k, req.result); resolve(req.result ?? null); };
                    req.onerror = () => resolve(null);
                } catch { resolve(null); }
            });
        },
        put(k, value) {
            shaderMem.set(k, value);
            shaderDbPromise.then(db => {
                if (!db) return;
                try {
                    const tx = db.transaction('shaders', 'readwrite');
                    tx.objectStore('shaders').put(value, k);
                } catch {}
            });
        },
    };
    return {device, name, features: device.features, loadCompilers, shaderCache, log, instance: memory => new Bridge({device, name, loadCompilers, shaderCache, log}, memory)};
}

// One guest process's objects. `memory` gives the runtime's WebAssembly.Memory (shared, and it may grow).
class Bridge {
    constructor(gpu, memory) {
        Object.assign(this, gpu);
        this.memory = memory;
        this.table = new Map();
        this.next = 1;
        this.said = new Set();
        this.mipmappers = new Map();
        this.astcUnpackers = new Map();
        this.alignment = this.device.limits.minStorageBufferOffsetAlignment;
        this.lost = false;
        // ?gputrace=1: what the guest asked for, every five seconds.
        if (new URLSearchParams(location.search).has('gputrace')) {
            this.counts = {};
            this.timer = setInterval(() => {
                this.log(`NEO_DARWIN_GPU_TRACE ${JSON.stringify(this.counts)}`);
                this.counts = {};
            }, 5000);
        }
        this.device.lost.then(info => { this.lost = true; this.log(`NEO_DARWIN_GPU the WebGPU device is lost: ${info.message}`); });
    }
    // ?gputrace=1: a sum in this window's counts.
    add = (key, value) => { if (this.counts) this.counts[key] = Math.round(((this.counts[key] ?? 0) + value) * 10) / 10; };
    words(pointer, count) { return new Uint32Array(this.memory().buffer, pointer, count); }
    bytes(pointer, length) { return new Uint8Array(this.memory().buffer, pointer, length); }
    once(text) { if (!this.said.has(text)) { this.said.add(text); this.log(`NEO_DARWIN_GPU ${text}`); } }
    insert(kind, value) { const handle = this.next++; value.kind = kind; value.handle = handle; this.table.set(handle, value); return handle; }
    get(handle, kind, optional = false) {
        if (!handle && optional) return null;
        const value = this.table.get(handle);
        if (!value || value.kind !== kind) failure(INVAL, `handle ${handle} is not a ${kind}`);
        return value;
    }
    // One request (the record at `pointer`): answered now or when its promise settles.
    call(pointer) {
        const record = this.words(pointer, 11);
        const opcode = record[CALL.opcode];
        const began = this.counts ? performance.now() : 0;
        const finish = (error, message, replied) => {
            // ?gputrace=1 also sums the page's time per opcode, from taking the request to answering it.
            if (began) this.add(`page ms op${opcode}`, performance.now() - began);
            const out = this.words(pointer, 11);
            out[CALL.replied] = replied; out[CALL.error] = error;
            if (message && out[CALL.messageSize]) {
                const text = new TextEncoder().encode(message).subarray(0, out[CALL.messageSize] - 1);
                const to = this.bytes(out[CALL.message], text.length + 1);
                to.set(text); to[text.length] = 0;
            }
            const done = new Int32Array(this.memory().buffer, pointer + CALL.done * 4, 1);
            Atomics.store(done, 0, 1);
            Atomics.notify(done, 0);
        };
        const failed = error => {
            if (error instanceof Failure) finish(error.error, error.message, 0);
            else { this.log(`NEO_DARWIN_GPU opcode ${opcode}: ${error?.stack ?? error}`); finish(IO, String(error?.message ?? error), 0); }
        };
        try {
            const request = new Reader(this.bytes(record[CALL.request], record[CALL.requestLength]));
            // The reply is written into the bridge's own bytes and copied when the request is done: a promise may
            // settle after the runtime's memory has grown.
            const reply = new Writer(new Uint8Array(record[CALL.replyCapacity]));
            const done = () => {
                if (reply.at) this.bytes(this.words(pointer, 11)[CALL.reply], reply.at).set(reply.bytes.subarray(0, reply.at));
                finish(0, '', reply.at);
            };
            const pending = this.handle(opcode, request, reply, record[CALL.aux]);
            if (pending && typeof pending.then === 'function') pending.then(done, failed);
            else done();
        } catch (error) {
            failed(error);
        }
    }
    count(name, n = 1) { if (this.counts) this.counts[name] = (this.counts[name] ?? 0) + n; }
    dispose() {
        // device.lost keeps this object as long as the device lives (all of the page's runtimes): not the
        // runtime, which `memory` and the window's `presented` reach (its memory is 1 GiB and more).
        this.memory = null;
        this.window = null;
        clearInterval(this.timer);
        for (const texture of this.ring ?? []) texture.destroy();
        for (const value of this.table.values()) {
            if (value.kind === 'buffer' || (value.kind === 'texture' && !value.borrowed)) value.gpu.destroy();
        }
        this.table.clear();
    }

    handle(opcode, r, w, aux) {
        const device = this.device;
        this.count(`op${opcode}`);
        switch (opcode) {
        case OP.RELEASE: {
            const value = this.table.get(r.u32());
            if (!value) return;
            this.table.delete(value.handle);
            // A buffer or texture a pass still names is in that pass's bytes by handle only, and a pass is encoded
            // at its commit: what a command buffer not yet committed uses is kept until then.
            if (value.kind === 'buffer' || (value.kind === 'texture' && !value.borrowed)) (this.retired ??= []).push(value);
            return;
        }
        case OP.DEVICE_DEFAULT: {
            w.u32(this.insert('device', {})); w.u32(device.features.has('texture-compression-astc') ? 1 : 0);
            w.u64(2 ** 31); w.u64(Math.min(device.limits.maxBufferSize, 2 ** 31));
            const text = new Uint8Array(128);
            text.set(new TextEncoder().encode(this.name).subarray(0, 127));
            w.put(text);
            return;
        }
        case OP.NEW_LIBRARY: {
            const device_ = r.u32(), length = r.u32();
            this.get(device_, 'device');
            // A library compiled ahead of time is AIR (LLVM bitcode): its translator (Iridium) is not in the browser
            // yet. As on a host whose translator refuses a library, it exists and has no functions.
            this.log(`NEO_DARWIN_GPU a Metal library of ${length} bytes is not translated in the browser: it has no functions`);
            w.u32(this.insert('library', {functions: new Map(), empty: true}));
            return;
        }
        case OP.NEW_LIBRARY_SOURCE: return this.librarySource(r, w);
        case OP.NEW_SPECIALIZED_FUNCTION:
        case OP.NEW_FUNCTION: {
            const library = this.get(r.u32(), 'library'), length = r.u32();
            const name = r.text(length).replace(/\0.*$/s, '');
            if (opcode === OP.NEW_SPECIALIZED_FUNCTION && r.u32()) failure(INVAL, `function ${name}: function constants are not specialized in the browser`);
            if (library.empty) failure(NOENT, `function ${name} is of a library that did not translate`);
            const found = library.functions.get(name);
            if (!found) failure(NOENT, `no function ${name}`);
            w.u32(this.insert('function', {...found, name}));
            w.u32(found.stage);
            if (w.bytes.byteLength - w.at >= 4) w.u32(0);
            return;
        }
        case OP.FUNCTION_REFLECT: {
            // Constants and arguments: none are described yet (an app that builds argument encoders asks).
            this.get(r.u32(), 'function');
            w.u32(0); w.u32(0); w.u32(0);
            return;
        }
        case OP.NEW_RENDER_PIPELINE: return this.renderPipeline(r, w);
        case OP.NEW_TEXTURE: {
            this.get(r.u32(), 'device');
            const q = {type: r.u32(), format: r.u32(), width: r.u32(), height: r.u32(), depth: r.u32() || 1, levels: r.u32() || 1,
                slices: r.u32() || 1, samples: r.u32() || 1, usage: r.u32(), storage: r.u32()};
            const astcDesc = ASTC_FORMATS[q.format];
            let format = astcDesc ? astcDesc.format : FORMATS[q.format];
            if (!format) failure(INVAL, `pixel format ${q.format} is not known to this bridge`);
            let astc = null, astcUnpack = null;
            if (astcDesc) {
                if (!device.features.has('texture-compression-astc'))
                    failure(INVAL, `pixel format ${q.format} (${format}) needs WebGPU's texture-compression-astc, which this browser lacks`);
                // WebGPU requires compressed base dimensions to be multiples of the block size.
                // Block-aligned textures stay hardware ASTC; unaligned ones (e.g. 1024x1024 ASTC 6x6)
                // unpack on the GPU via a temporary ASTC texture into RGBA8.
                if (q.width % astcDesc.bw === 0 && q.height % astcDesc.bh === 0 && q.type !== 7) {
                    astc = astcDesc;
                } else {
                    astcUnpack = astcDesc;
                    format = astcDesc.srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
                }
            }
            const a8 = format === 'a8';
            if (a8) format = 'rgba8unorm';
            if (format === 'depth32float-stencil8' && !device.features.has('depth32float-stencil8')) format = 'depth24plus-stencil8';
            if (/^(r|rg|rgba)16(unorm|snorm)$/.test(format) && !device.features.has('texture-formats-tier1'))
                failure(INVAL, `pixel format ${q.format} (${format}) needs WebGPU's texture-formats-tier1, which this browser lacks`);
            const depth = /^(depth|stencil)/.test(format);
            const renderable = !astc && (depth || !(format === 'rgb9e5ufloat' || (TIER1.test(format) && !device.features.has('texture-formats-tier1'))));
            const cube = q.type === 5 || q.type === 6;
            const layers = q.type === 7 ? q.depth : q.slices * (cube ? 6 : 1);
            let usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC;
            if (q.samples === 1) usage |= GPUTextureUsage.COPY_DST;
            // A render target when Metal says so, and for what Metal does to any texture that WebGPU does by drawing
            // (mipmaps, GPU ASTC unpack).
            if (renderable && ((q.usage & 4) || q.samples > 1 || depth || q.levels > 1 || astcUnpack)) usage |= GPUTextureUsage.RENDER_ATTACHMENT;
            const gpu = device.createTexture({
                dimension: DIMENSION[q.type] ?? '2d', format, usage, sampleCount: q.samples, mipLevelCount: q.samples > 1 ? 1 : q.levels,
                size: {width: q.width, height: q.height, depthOrArrayLayers: layers},
            });
            w.u32(this.insert('texture', {gpu, format, a8, astc, astcUnpack, type: q.type, width: q.width, height: q.height, levels: q.levels, samples: q.samples,
                layers, viewDimension: VIEW[q.type] ?? '2d', views: new Map()}));
            return;
        }
        case OP.NEW_BUFFER: {
            this.get(r.u32(), 'device'); r.u32();
            const length = r.u64(), options = r.u64();
            if (!length || length > device.limits.maxBufferSize) failure(INVAL, 'buffer length out of range');
            const gpu = device.createBuffer({
                size: Math.ceil(length / 4) * 4,
                usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
            });
            // aux: the host copy of the contents in the runtime's memory (0: the GPU's own, private storage).
            w.u32(this.insert('buffer', {gpu, length, host: aux, private: ((options >> 4) & 15) === 2}));
            return;
        }
        case OP.NEW_COMMAND_QUEUE:
            this.get(r.u32(), 'device');
            w.u32(this.insert('queue', {}));
            return;
        case OP.COMMAND_BUFFER:
            this.get(r.u32(), 'queue');
            w.u32(this.insert('commands', {passes: [], reads: [], completed: null}));
            return;
        case OP.ENCODE_RENDER_PASS: {
            const bytes = r.take(r.rest).slice();
            this.get(new Reader(bytes).u32(), 'commands').passes.push({render: bytes});
            return;
        }
        case OP.ENCODE_BLIT_PASS: {
            const bytes = r.take(r.rest).slice();
            this.get(new Reader(bytes).u32(), 'commands').passes.push({blit: bytes});
            return;
        }
        case OP.COMMIT: return this.commit(r);
        case OP.WAIT: {
            const commands = this.get(r.u32(), 'commands');
            return (async () => {
                await commands.completed;
                // What blits copied into buffers is in staging buffers: mapped now, into the host copies the runtime
                // gives back to the guest.
                for (const read of commands.reads) {
                    await read.staging.mapAsync(GPUMapMode.READ);
                    read.into(new Uint8Array(read.staging.getMappedRange()));
                    read.staging.destroy();
                }
                commands.reads = [];
                w.u32(this.lost ? 1 : 0);
            })();
        }
        case OP.TEXTURE_GET_BYTES: return this.getBytes(r, w);
        case OP.TEXTURE_REPLACE: {
            const q = this.region(r);
            const astc = q.texture.astc ?? q.texture.astcUnpack;
            const rows = astc ? Math.ceil(q.height / astc.bh) : q.height;
            const rowBytes = q.bytesPerRow || (astc ? Math.ceil(q.width / astc.bw) * 16 : 0);
            const size = q.bytesPerImage ? q.bytesPerImage * q.depth : rowBytes * rows;
            this.write(q.texture, r.take(size), q);
            return;
        }
        case OP.NEW_SAMPLER: {
            this.get(r.u32(), 'device');
            const q = {min: r.u32(), mag: r.u32(), mip: r.u32(), anisotropy: r.u32() || 1, s: r.u32(), t: r.u32(), r: r.u32(), border: r.u32(),
                normalized: r.u32(), compare: r.u32(), lodMin: r.f32(), lodMax: r.f32()};
            if (q.s > 3 || q.t > 3) this.once('a sampler clamps to zero or to a border color: WebGPU clamps to the edge');
            const linear = q.min === 1 && q.mag === 1 && q.mip === 2;
            const descriptor = {
                minFilter: q.min ? 'linear' : 'nearest', magFilter: q.mag ? 'linear' : 'nearest', mipmapFilter: q.mip === 2 ? 'linear' : 'nearest',
                addressModeU: ADDRESS[q.s] ?? 'clamp-to-edge', addressModeV: ADDRESS[q.t] ?? 'clamp-to-edge', addressModeW: ADDRESS[q.r] ?? 'clamp-to-edge',
                // Not mipmapped: the first level alone.
                lodMinClamp: q.mip ? Math.max(0, q.lodMin) : 0, lodMaxClamp: q.mip ? Math.min(32, Math.max(q.lodMin, q.lodMax)) : 0,
                maxAnisotropy: linear ? Math.min(16, q.anisotropy) : 1,
            };
            w.u32(this.insert('sampler', {descriptor, compare: COMPARE[q.compare] ?? 'never', made: {}}));
            return;
        }
        case OP.NEW_DEPTH_STENCIL: {
            this.get(r.u32(), 'device');
            const depthCompare = COMPARE[r.u32()] ?? 'always', depthWrite = r.u32() !== 0;
            const face = () => {
                const f = {present: r.u32(), compare: r.u32(), fail: r.u32(), depthFail: r.u32(), pass: r.u32(), read: r.u32(), write: r.u32()};
                return f.present ? f : null;
            };
            const front = face(), back = face();
            w.u32(this.insert('depthStencil', {depthCompare, depthWrite, front, back}));
            return;
        }
        case OP.NEW_LAYER: {
            this.get(r.u32(), 'device');
            if (!this.window) failure(NODEV, 'the page has no window for the GPU');
            // One window, so one layer: a second request names the same one.
            w.u32(this.layer ??= this.insert('layer', {}));
            return;
        }
        case OP.NEXT_DRAWABLE: {
            this.get(r.u32(), 'layer');
            const {width, height} = this.window;
            const ring = this.ring ??= [];
            if (ring.width !== width || ring.height !== height) {
                for (const texture of ring) texture.destroy();
                ring.length = 0;
                ring.width = width; ring.height = height;
                for (let n = 0; n < 3; ++n) ring.push(device.createTexture({size: [width, height], format: 'bgra8unorm',
                    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST}));
            }
            // In order: the GPU's queue keeps a drawable's presenting before the drawing into it a third frame later.
            const gpu = ring[(this.ringNext = ((this.ringNext ?? -1) + 1) % ring.length)];
            const texture = this.insert('texture', {gpu, format: 'bgra8unorm', a8: false, type: 2, width, height, levels: 1, samples: 1, layers: 1,
                viewDimension: '2d', views: new Map(), borrowed: true});
            w.u32(this.insert('drawable', {texture: this.table.get(texture)}));
            w.u32(texture); w.u32(width); w.u32(height);
            return;
        }
        case OP.PRESENT: {
            const buffer = r.u32();
            const drawable = this.get(r.u32(), 'drawable');
            if (buffer) this.get(buffer, 'commands').present = drawable.texture; // drawn onto the canvas at its commit
            else { // now: after the work committed so far, which the queue keeps in order
                const encoder = device.createCommandEncoder();
                this.show(encoder, drawable.texture);
                device.queue.submit([encoder.finish()]);
            }
            return;
        }
        case OP.PRESENT_TEXTURE: {
            this.get(r.u32(), 'layer');
            const encoder = device.createCommandEncoder();
            this.show(encoder, this.get(r.u32(), 'texture'));
            device.queue.submit([encoder.finish()]);
            return;
        }
        default:
            failure(INVAL, `opcode ${opcode} is not known`);
        }
    }

    async librarySource(r, w) {
        this.get(r.u32(), 'device'); r.u32();
        const macros = [];
        for (let count = r.u32(); count; --count) macros.push(r.string(), r.string());
        const source = r.string();
        const refuse = message => {
            this.log(`NEO_DARWIN_GPU shader source did not compile: ${message}`);
            const text = new TextEncoder().encode(message);
            w.u32(0); w.u32(text.length);
            w.put(text.subarray(0, w.bytes.byteLength - w.at));
        };
        const cacheKey = this.shaderCache ? await this.shaderCache.key(source, macros) : null;
        const cached = cacheKey ? await this.shaderCache.get(cacheKey) : null;
        let code, reflection, flags;
        if (cached) {
            ({code, reflection, flags} = cached);
        } else {
            const {shaders, wgsl} = await this.loadCompilers();
            const copy = text => {
                const size = shaders.lengthBytesUTF8(text) + 1, pointer = shaders._malloc(size);
                shaders.stringToUTF8(text, pointer, size);
                return [pointer, size - 1];
            };
            const [sourcePointer, sourceLength] = copy(source);
            const [macroPointer] = copy(macros.join('\0'));
            const result = shaders._neo_shader_compile(sourcePointer, sourceLength, macroPointer, macros.length / 2);
            shaders._free(sourcePointer); shaders._free(macroPointer);
            const [failed, spirv, words, reflectionPointer, messagePointer, compiledFlags] = shaders.HEAPU32.subarray(result >> 2, (result >> 2) + 6);
            if (failed) {
                const message = shaders.UTF8ToString(messagePointer);
                shaders._neo_shader_free(result);
                return refuse(message);
            }
            reflection = JSON.parse(shaders.UTF8ToString(reflectionPointer));
            flags = compiledFlags;
            const length = words * 4, input = wgsl.neo_wgsl_alloc(length);
            new Uint8Array(wgsl.memory.buffer, input, length).set(shaders.HEAPU8.subarray(spirv, spirv + length));
            shaders._neo_shader_free(result);
            const output = wgsl.neo_wgsl_translate(input, length);
            wgsl.neo_wgsl_free(input, length);
            const [untranslated, textLength] = new Uint32Array(wgsl.memory.buffer, output, 2);
            // Metal samples with implicit derivatives in branches that differ between fragments (the compositor's glass
            // does); WGSL refuses that unless told, and then does what Metal does.
            const written = new TextDecoder().decode(new Uint8Array(wgsl.memory.buffer, output + 8, textLength));
            code = written.replace(/^((?:enable [^;]*;\s*)*)/, '$1diagnostic(off, derivative_uniformity);\n');
            wgsl.neo_wgsl_free(output, 8 + textLength);
            if (untranslated) return refuse(`to WebGPU's shading language: ${code}`);
        }
        if (/^enable f16;/m.test(code) && !this.device.features.has('shader-f16')) return refuse('the shader uses half floats and this browser has no shader-f16');
        const module = this.device.createShaderModule({code});
        if (!cached) {
            const information = await module.getCompilationInfo();
            const errors = information.messages.filter(m => m.type === 'error');
            if (errors.length) return refuse(`WebGPU refused the translated shader: ${errors[0].message} (line ${errors[0].lineNum})`);
            if (cacheKey) this.shaderCache.put(cacheKey, {code, reflection, flags});
        }
        const functions = new Map();
        for (const entry of reflection.entry_points ?? []) {
            const stage = entry.stage === 'vertex' ? 0 : entry.stage === 'fragment' ? 1 : 2;
            if (stage === 2) continue; // no compute yet: asking for the function says so
            const declared = declaredBindings(code, entry.name, stage ? GPUShaderStage.FRAGMENT : GPUShaderStage.VERTEX);
            const bindings = [];
            for (const b of entry.bindings ?? []) {
                if (b.kind !== 'Buffer' && b.kind !== 'Texture' && b.kind !== 'Sampler') continue;
                const binding = b.kind === 'Buffer' ? BUFFER_BINDING + b.member : b.descriptor.binding;
                const found = declared.find(d => d.group === b.descriptor.set && d.binding === binding);
                if (found) bindings.push({kind: found.kind, index: b.metal_index, group: found.group, entry: found.entry, bytes: found.bytes});
            }
            const attributes = new Map();
            for (const b of entry.bindings ?? []) if (b.kind === 'VertexInput') attributes.set(b.metal_index, b.location);
            // What passes between the stages, by name: Metal pairs a fragment input with the vertex output of its
            // name, the translators number each function's by itself (linkedFragment).
            const passed = (entry.bindings ?? []).filter(b => b.kind === (stage ? 'StageInput' : 'StageOutput'))
                .map(b => ({name: b.name, type: b.type, location: b.location}));
            functions.set(entry.name, {module, code, entry: entry.name, stage, bindings, attributes, passed, linked: new Map(),
                baseInstance: Boolean(flags & 1)});
        }
        w.u32(this.insert('library', {functions}));
        w.u32(0);
    }

    renderPipeline(r, w) {
        const device = this.device;
        this.get(r.u32(), 'device');
        const vertex = this.get(r.u32(), 'function'), fragment = this.get(r.u32(), 'function', true);
        const colorCount = r.u32();
        if (colorCount > 8) failure(INVAL, 'more than 8 color attachments');
        const colors = [], blends = [];
        for (let i = 0; i < 8; ++i) colors.push(r.u32());
        for (let i = 0; i < 8; ++i) blends.push({enabled: r.u32(), masked: r.u32(), sourceRGB: r.u32(), destinationRGB: r.u32(), rgbOperation: r.u32(),
            sourceAlpha: r.u32(), destinationAlpha: r.u32(), alphaOperation: r.u32()});
        r.u32(); r.u32(); // the depth and stencil formats: the pass's attachment says
        const samples = r.u32() || 1, attributeCount = r.u32(), layoutCount = r.u32();
        const attributes = [], layouts = new Map();
        for (let i = 0; i < attributeCount; ++i) attributes.push({index: r.u32(), format: r.u32(), offset: r.u32(), buffer: r.u32()});
        for (let i = 0; i < layoutCount; ++i) { const buffer = r.u32(); layouts.set(buffer, {stride: r.u32(), step: r.u32(), rate: r.u32()}); }
        if (vertex.stage !== 0 || (fragment && fragment.stage !== 1)) failure(INVAL, 'a pipeline of functions of the wrong stage');
        // Vertex buffers: one WebGPU slot for each Metal buffer index a used attribute reads.
        const buffers = [];
        for (const a of attributes) {
            const location = vertex.attributes.get(a.index);
            if (location === undefined) continue; // the function does not read it
            const format = VERTEX_FORMATS[a.format];
            if (!format) failure(INVAL, `vertex format ${a.format} is not known to this bridge`);
            let slot = buffers.find(b => b.index === a.buffer);
            if (!slot) {
                const layout = layouts.get(a.buffer) ?? {stride: 0, step: 1, rate: 1};
                if (layout.step > 2 || (layout.step === 2 && layout.rate > 1)) this.once('a vertex buffer steps per patch or per several instances: taken per instance');
                slot = {index: a.buffer, arrayStride: layout.stride, stepMode: layout.step === 1 ? 'vertex' : 'instance', attributes: []};
                buffers.push(slot);
            }
            slot.attributes.push({shaderLocation: location, offset: a.offset, format});
        }
        const targets = [];
        for (let i = 0; i < colorCount; ++i) {
            let format = FORMATS[colors[i]];
            if (!format) { targets.push(null); continue; }
            if (format === 'a8') format = 'rgba8unorm';
            const b = blends[i];
            const target = {format, writeMask: ((b.masked & 8) ? 0 : 1) | ((b.masked & 4) ? 0 : 2) | ((b.masked & 2) ? 0 : 4) | ((b.masked & 1) ? 0 : 8)};
            if (b.enabled) {
                const part = (source, destination, operation) => {
                    const op = BLEND_OPERATION[operation] ?? 'add';
                    return op === 'min' || op === 'max' ? {operation: op, srcFactor: 'one', dstFactor: 'one'}
                        : {operation: op, srcFactor: BLEND_FACTOR[source] ?? 'one', dstFactor: BLEND_FACTOR[destination] ?? 'zero'};
                };
                target.blend = {color: part(b.sourceRGB, b.destinationRGB, b.rgbOperation), alpha: part(b.sourceAlpha, b.destinationAlpha, b.alphaOperation)};
            }
            targets.push(target);
        }
        // Group 0 is the vertex function's, group 1 the fragment function's (the translators' descriptor sets).
        const groups = [[], []];
        for (const f of [vertex, fragment]) for (const b of f?.bindings ?? []) {
            if (b.group > 1) failure(INVAL, 'a shader binds past descriptor set 1');
            groups[b.group].push(b.entry);
        }
        const layout = groups.map(entries => device.createBindGroupLayout({entries}));
        w.u32(this.insert('pipeline', {
            vertex, fragment, buffers, targets, samples, layout,
            pipelineLayout: device.createPipelineLayout({bindGroupLayouts: layout}), made: new Map(),
        }));
    }
    // The fragment function's module with its inputs at the locations of the vertex function's outputs of the same
    // name and type (as indium's fragmentModuleLinkedTo does in SPIR-V; here in the WGSL entry point's parameters).
    // An input no output has reads zero: WebGPU refuses a fragment input the vertex stage does not write.
    linkedFragment(vertex, fragment) {
        const wanted = fragment.passed.map(input =>
            vertex.passed.find(output => output.name === input.name && output.type === input.type)?.location ?? -1);
        if (wanted.every((location, n) => location === fragment.passed[n].location)) return fragment.module;
        const key = wanted.join(',');
        let module = fragment.linked.get(key);
        if (module) return module;
        const head = new RegExp(`(@fragment\\s*fn ${fragment.entry}\\()([\\s\\S]*?)(\\)\\s*(?:->[^{]*)?\\{)`);
        const code = fragment.code.replace(head, (all, open, parameters, close) => {
            const kept = [], zeroed = [];
            for (const parameter of parameters.split(/,\s*(?=@)/)) {
                const m = /^@location\((\d+)\)\s*((?:@\w+(?:\([^)]*\))?\s*)*)(\w+):\s*([\s\S]+?)\s*$/.exec(parameter.trim());
                const index = m ? fragment.passed.findIndex(input => input.location === Number(m[1])) : -1;
                if (index < 0) kept.push(parameter);
                else if (wanted[index] < 0) zeroed.push(`let ${m[3]} = ${m[4]}();`);
                else kept.push(`@location(${wanted[index]}) ${m[2]}${m[3]}: ${m[4]}`);
            }
            return `${open}${kept.join(', ')}${close}\n    ${zeroed.join(' ')}`;
        });
        module = this.device.createShaderModule({code});
        fragment.linked.set(key, module);
        return module;
    }
    // The WebGPU pipeline of a Metal pipeline for the state a draw is made in.
    pipelineFor(pipeline, state, pass) {
        const s = state.depthStencil;
        const key = [state.topology, s?.handle ?? 0, state.cull, state.winding, state.bias.join(','), pass.depthFormat ?? '', state.clip].join('|');
        let made = pipeline.made.get(key);
        if (made) return made;
        const descriptor = {
            layout: pipeline.pipelineLayout,
            vertex: {module: pipeline.vertex.module, entryPoint: pipeline.vertex.entry,
                buffers: pipeline.buffers.map(b => ({arrayStride: b.arrayStride, stepMode: b.stepMode, attributes: b.attributes}))},
            primitive: {topology: TOPOLOGY[state.topology] ?? 'triangle-list', cullMode: ['none', 'front', 'back'][state.cull] ?? 'none',
                frontFace: state.winding ? 'ccw' : 'cw'},
            multisample: {count: pipeline.samples},
        };
        if (state.topology === 2 || state.topology === 4) descriptor.primitive.stripIndexFormat = state.indexFormat;
        if (state.clip && this.device.features.has('depth-clip-control')) descriptor.primitive.unclippedDepth = true;
        if (pipeline.fragment) descriptor.fragment = {module: this.linkedFragment(pipeline.vertex, pipeline.fragment), entryPoint: pipeline.fragment.entry, targets: pipeline.targets};
        if (pass.depthFormat) {
            const hasDepth = pass.depthFormat !== 'stencil8', hasStencil = /stencil8$/.test(pass.depthFormat);
            const face = f => f ? {compare: COMPARE[f.compare] ?? 'always', failOp: STENCIL[f.fail] ?? 'keep', depthFailOp: STENCIL[f.depthFail] ?? 'keep',
                passOp: STENCIL[f.pass] ?? 'keep'} : {};
            const d = {format: pass.depthFormat};
            if (hasDepth) {
                d.depthWriteEnabled = Boolean(s?.depthWrite); d.depthCompare = s?.depthCompare ?? 'always';
                if (state.topology >= 3) { d.depthBias = Math.round(state.bias[0]); d.depthBiasSlopeScale = state.bias[1]; d.depthBiasClamp = state.bias[2]; }
            }
            if (hasStencil && s) {
                d.stencilFront = face(s.front); d.stencilBack = face(s.back);
                d.stencilReadMask = (s.front ?? s.back)?.read ?? 0xffffffff; d.stencilWriteMask = (s.front ?? s.back)?.write ?? 0xffffffff;
            }
            descriptor.depthStencil = d;
        }
        made = this.device.createRenderPipeline(descriptor);
        pipeline.made.set(key, made);
        return made;
    }

    view(texture, level = 0, slice = 0) {
        const key = `${level}/${slice}`;
        let view = texture.views.get(key);
        if (!view) texture.views.set(key, view = texture.gpu.createView({dimension: '2d', baseMipLevel: level, mipLevelCount: 1, baseArrayLayer: slice, arrayLayerCount: 1}));
        return view;
    }
    whole(texture, dimension) {
        const key = `whole/${dimension}`;
        let view = texture.views.get(key);
        if (!view) texture.views.set(key, view = texture.gpu.createView({dimension}));
        return view;
    }
    samplerFor(sampler, comparison) {
        const key = comparison ? 'comparison' : 'plain';
        return sampler.made[key] ??= this.device.createSampler(comparison ? {...sampler.descriptor, compare: sampler.compare} : sampler.descriptor);
    }
    // A buffer's host copy as it is now (the runtime has written the guest's bytes into it before the commit).
    hostBytes(buffer, offset = 0, length = buffer.length - offset) { return this.bytes(buffer.host + offset, length); }

    region(r) {
        const texture = this.get(r.u32(), 'texture');
        const q = {texture, x: r.u32(), y: r.u32(), z: r.u32(), width: r.u32(), height: r.u32(), depth: r.u32() || 1, level: r.u32(), slice: r.u32()};
        r.u32(); // the record's padding before its 64-bit fields
        q.bytesPerRow = r.u64(); q.bytesPerImage = r.u64();
        return q;
    }
    // Pixels into a texture's region, from bytes laid out as Metal lays them out.
    write(texture, bytes, q) {
        if (texture.astcUnpack) {
            const {format: astcFormat, bw, bh} = texture.astcUnpack;
            const blocksX = Math.ceil(q.width / bw), blocksY = Math.ceil(q.height / bh);
            const pw = blocksX * bw, ph = blocksY * bh;
            const rowBytes = q.bytesPerRow || blocksX * 16;
            const rowsPerImage = q.bytesPerImage ? Math.floor(q.bytesPerImage / rowBytes) : blocksY;
            const src = this.device.createTexture({
                size: {width: pw, height: ph, depthOrArrayLayers: q.depth},
                format: astcFormat,
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            this.device.queue.writeTexture({texture: src}, bytes, {bytesPerRow: rowBytes, rowsPerImage},
                {width: pw, height: ph, depthOrArrayLayers: q.depth});
            let made = this.astcUnpackers.get(texture.format);
            if (!made) {
                const module = this.device.createShaderModule({code: `
                    @group(0) @binding(0) var src: texture_2d<f32>;
                    @group(0) @binding(1) var<uniform> origin: vec2<i32>;
                    struct Out { @builtin(position) pos: vec4<f32> }
                    @vertex fn vs(@builtin(vertex_index) n: u32) -> Out {
                        let p = vec2<f32>(f32((n << 1u) & 2u), f32(n & 2u));
                        return Out(vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0));
                    }
                    @fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
                        return textureLoad(src, vec2<i32>(pos.xy) - origin, 0);
                    }`});
                const pipeline = this.device.createRenderPipeline({
                    layout: 'auto',
                    vertex: {module, entryPoint: 'vs'},
                    fragment: {module, entryPoint: 'fs', targets: [{format: texture.format}]},
                });
                const zeroOrigin = this.device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
                made = {pipeline, zeroOrigin};
                this.astcUnpackers.set(texture.format, made);
            }
            let originBuf = made.zeroOrigin, tempOrigin = null;
            if (q.x || q.y) {
                tempOrigin = originBuf = this.device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
                this.device.queue.writeBuffer(originBuf, 0, new Int32Array([q.x, q.y, 0, 0]));
            }
            const mw = Math.max(1, texture.width >> q.level), mh = Math.max(1, texture.height >> q.level);
            const full = q.x === 0 && q.y === 0 && q.width >= mw && q.height >= mh;
            const baseSlice = texture.type === 7 ? q.z : q.slice;
            const encoder = this.device.createCommandEncoder();
            for (let d = 0; d < q.depth; ++d) {
                const pass = encoder.beginRenderPass({colorAttachments: [{
                    view: this.view(texture, q.level, baseSlice + d),
                    loadOp: full ? 'clear' : 'load', storeOp: 'store',
                    clearValue: {r: 0, g: 0, b: 0, a: 0},
                }]});
                pass.setViewport(q.x, q.y, q.width, q.height, 0, 1);
                pass.setScissorRect(q.x, q.y, q.width, q.height);
                pass.setPipeline(made.pipeline);
                pass.setBindGroup(0, this.device.createBindGroup({
                    layout: made.pipeline.getBindGroupLayout(0),
                    entries: [
                        {binding: 0, resource: src.createView({dimension: '2d', baseArrayLayer: d, arrayLayerCount: 1})},
                        {binding: 1, resource: {buffer: originBuf}},
                    ],
                }));
                pass.draw(3);
                pass.end();
            }
            this.device.queue.submit([encoder.finish()]);
            this.device.queue.onSubmittedWorkDone().then(() => { src.destroy(); tempOrigin?.destroy(); }, () => {});
            return;
        }
        if (texture.astc) {
            const {bw, bh} = texture.astc;
            const blocksX = Math.ceil(q.width / bw), blocksY = Math.ceil(q.height / bh);
            const rowBytes = q.bytesPerRow || blocksX * 16;
            const rowsPerImage = q.bytesPerImage ? Math.floor(q.bytesPerImage / rowBytes) : blocksY;
            const origin = {x: q.x, y: q.y, z: texture.type === 7 ? q.z : q.slice};
            this.device.queue.writeTexture({texture: texture.gpu, mipLevel: q.level, origin}, bytes,
                {bytesPerRow: rowBytes, rowsPerImage},
                {width: blocksX * bw, height: blocksY * bh, depthOrArrayLayers: q.depth});
            return;
        }
        let data = bytes, bytesPerRow = q.bytesPerRow;
        if (texture.a8) { // one byte a pixel becomes four, the value in alpha
            const rows = q.height * q.depth, row = q.bytesPerRow || q.width;
            data = new Uint8Array(q.width * 4 * rows);
            for (let y = 0; y < rows; ++y) for (let x = 0; x < q.width; ++x) data[(y * q.width + x) * 4 + 3] = bytes[y * row + x];
            bytesPerRow = q.width * 4;
        }
        const origin = {x: q.x, y: q.y, z: texture.type === 7 ? q.z : q.slice};
        this.device.queue.writeTexture({texture: texture.gpu, mipLevel: q.level, origin}, data,
            {bytesPerRow, rowsPerImage: q.bytesPerImage && !texture.a8 ? q.bytesPerImage / q.bytesPerRow : q.height},
            {width: q.width, height: q.height, depthOrArrayLayers: q.depth});
    }
    async getBytes(r, w) {
        const q = this.region(r);
        const texture = q.texture;
        const pixel = PIXEL_BYTES(texture.format);
        if (!pixel || texture.samples > 1) failure(INVAL, `the bytes of a ${texture.format} texture with ${texture.samples} samples cannot be read back`);
        const size = q.bytesPerImage ? q.bytesPerImage * q.depth : q.bytesPerRow * q.height;
        w.room(size);
        const row = q.width * pixel, stride = Math.ceil(row / 256) * 256;
        const staging = this.device.createBuffer({size: stride * q.height * q.depth, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
        const encoder = this.device.createCommandEncoder();
        encoder.copyTextureToBuffer({texture: texture.gpu, mipLevel: q.level, origin: {x: q.x, y: q.y, z: texture.type === 7 ? q.z : q.slice}},
            {buffer: staging, bytesPerRow: stride, rowsPerImage: q.height}, {width: q.width, height: q.height, depthOrArrayLayers: q.depth});
        this.device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const from = new Uint8Array(staging.getMappedRange());
        const out = w.bytes.subarray(w.at, w.at + size);
        const outRow = q.bytesPerRow || (texture.a8 ? q.width : row);
        for (let y = 0; y < q.height * q.depth; ++y) {
            if (texture.a8) for (let x = 0; x < q.width; ++x) out[y * outRow + x] = from[y * stride + x * 4 + 3];
            else out.set(from.subarray(y * stride, y * stride + Math.min(row, outRow)), y * outRow);
        }
        if (this.counts) {
            let lit = 0;
            for (let n = 0; n < size; n += 4) if (out[n] | out[n + 1] | out[n + 2]) ++lit;
            this.count('lit pixels read back', lit);
        }
        w.at += size;
        staging.unmap(); staging.destroy();
    }

    commit(r) {
        const device = this.device;
        const commands = this.get(r.u32(), 'commands');
        const count = r.u32();
        // The runtime has copied the guest's bytes into each buffer's host copy: they go to the GPU's.
        for (let i = 0; i < count; ++i) {
            const handle = r.u32(); r.u32(); r.u64();
            const length = r.u64();
            const buffer = this.get(handle, 'buffer');
            if (!buffer.host) continue;
            const size = Math.min(buffer.gpu.size, Math.ceil(length / 4) * 4);
            device.queue.writeBuffer(buffer.gpu, 0, this.bytes(buffer.host, size), 0, size);
        }
        const work = {encoder: device.createCommandEncoder(), scratch: [], commands};
        for (const pass of commands.passes) {
            if (pass.render) this.encodeRender(new Reader(pass.render), work);
            else this.encodeBlit(new Reader(pass.blit), work);
        }
        commands.passes = [];
        if (commands.present) { this.show(work.encoder, commands.present); commands.present = null; }
        device.queue.submit([work.encoder.finish()]);
        commands.completed = device.queue.onSubmittedWorkDone();
        const retired = this.retired ?? [];
        this.retired = [];
        commands.completed.then(() => { for (const b of work.scratch) b.destroy(); for (const value of retired) value.gpu.destroy(); }, () => {});
    }
    // What a pass names by handle: an object released since the pass was recorded is still in `retired`.
    named(handle, kind, optional = false) {
        if (!handle && optional) return null;
        const live = this.table.get(handle);
        if (live && live.kind === kind) return live;
        const kept = this.retired?.find(value => value.handle === handle && value.kind === kind);
        if (!kept) failure(INVAL, `a pass names handle ${handle}, which is not a ${kind}`);
        return kept;
    }

    encodeRender(r, work) {
        r.u32(); // the command buffer
        const colorCount = r.u32();
        const attachment = () => {
            const a = {texture: r.u32(), resolve: r.u32(), level: r.u32(), slice: r.u32(), load: r.u32(), store: r.u32()};
            a.clear = [r.f64(), r.f64(), r.f64(), r.f64()];
            return a;
        };
        const colors = [];
        for (let i = 0; i < 8; ++i) colors.push(attachment());
        const depth = attachment(), stencil = attachment();
        const commandBytes = r.u32(); r.u32();
        const store = a => a.store === 1 || a.store === 3 || a.store === 4 ? 'store' : 'discard';
        const descriptor = {colorAttachments: []};
        const pass = {width: 0, height: 0, depthFormat: null};
        for (let i = 0; i < colorCount; ++i) {
            const a = colors[i];
            if (!a.texture) { descriptor.colorAttachments.push(null); continue; }
            const texture = this.named(a.texture, 'texture');
            this.count(`pass ${texture.width}x${texture.height} ${texture.format}`);
            pass.width = Math.max(1, texture.width >> a.level); pass.height = Math.max(1, texture.height >> a.level);
            const made = {view: this.view(texture, a.level, a.slice), loadOp: a.load === 1 ? 'load' : 'clear', storeOp: store(a),
                clearValue: {r: a.clear[0], g: a.clear[1], b: a.clear[2], a: a.clear[3]}};
            if (a.resolve) made.resolveTarget = this.view(this.named(a.resolve, 'texture'));
            descriptor.colorAttachments.push(made);
        }
        if (depth.texture || stencil.texture) {
            const a = depth.texture ? depth : stencil;
            const texture = this.named(a.texture, 'texture');
            pass.depthFormat = texture.format;
            if (!pass.width) { pass.width = texture.width; pass.height = texture.height; }
            const made = {view: this.view(texture, a.level, a.slice)};
            // An aspect the format has and the pass does not attach is kept as it is.
            if (texture.format !== 'stencil8') {
                made.depthLoadOp = depth.texture ? (depth.load === 1 ? 'load' : 'clear') : 'load';
                made.depthStoreOp = depth.texture ? store(depth) : 'store';
                made.depthClearValue = Math.min(1, Math.max(0, depth.clear[0]));
            }
            if (/stencil8$/.test(texture.format)) {
                made.stencilLoadOp = stencil.texture ? (stencil.load === 1 ? 'load' : 'clear') : 'load';
                made.stencilStoreOp = stencil.texture ? store(stencil) : 'store';
                made.stencilClearValue = stencil.clear[1] >>> 0;
            }
            descriptor.depthStencilAttachment = made;
        }
        const encoder = work.encoder.beginRenderPass(descriptor);
        const state = {
            pipeline: null, depthStencil: null, cull: 0, winding: 0, bias: [0, 0, 0], clip: 0, topology: 3, indexFormat: 'uint16',
            buffers: [[], []], textures: [[], []], samplers: [[], []], dirty: [true, true], dirtyVertex: true, bound: null,
        };
        const commands = new Reader(r.take(commandBytes));
        while (commands.rest) {
            const start = commands.at;
            const type = commands.u32(), length = commands.u32();
            const a = commands.u64(), b = commands.u64(), c = commands.u64(), d = commands.u64();
            if (length < 40 || length - 40 > commands.rest) failure(INVAL, 'malformed command');
            const tail = new Reader(commands.take(length - 40));
            const stage = a === 1 ? 1 : 0;
            switch (type) {
            case 1: state.pipeline = this.named(a, 'pipeline'); state.dirty = [true, true]; state.dirtyVertex = true; break;
            case 2: { // bytes: a buffer of their own for this pass
                const bytes = tail.take(tail.rest);
                const gpu = this.device.createBuffer({size: Math.max(4, Math.ceil(bytes.length / 4) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX, mappedAtCreation: true});
                new Uint8Array(gpu.getMappedRange()).set(bytes);
                gpu.unmap();
                work.scratch.push(gpu);
                state.buffers[stage][b] = {buffer: {gpu, length: bytes.length, host: 0}, offset: 0};
                state.dirty[stage] = true; state.dirtyVertex = true;
                break;
            }
            case 3: state.buffers[stage][b] = c ? {buffer: this.named(c, 'buffer'), offset: d} : null; state.dirty[stage] = true; state.dirtyVertex = true; break;
            case 4: state.textures[stage][b] = this.named(c, 'texture', true); state.dirty[stage] = true; break;
            case 5: state.samplers[stage][b] = this.named(c, 'sampler', true); state.dirty[stage] = true; break;
            case 6: {
                const v = [tail.f64(), tail.f64(), tail.f64(), tail.f64(), tail.f64(), tail.f64()];
                // WebGPU's viewport lies in the target; Metal's may reach outside it.
                const x = Math.max(0, v[0]), y = Math.max(0, v[1]);
                const width = Math.min(pass.width, v[0] + v[2]) - x, height = Math.min(pass.height, v[1] + v[3]) - y;
                if (x !== v[0] || y !== v[1] || width !== v[2] || height !== v[3]) this.once('a viewport reaches outside its render target: cut to it (what it draws is scaled)');
                if (width > 0 && height > 0) encoder.setViewport(x, y, width, height, Math.min(1, Math.max(0, v[4])), Math.min(1, Math.max(0, v[5])));
                break;
            }
            case 7: {
                const x = Math.min(a, pass.width), y = Math.min(b, pass.height);
                encoder.setScissorRect(x, y, Math.min(c, pass.width - x), Math.min(d, pass.height - y));
                break;
            }
            case 8: case 9: {
                if (!state.pipeline) failure(INVAL, 'a draw without a pipeline');
                state.topology = a;
                let indexBuffer, offset = 0, instances = type === 8 ? (d || 1) : 1, baseVertex = 0, baseInstance = 0;
                if (type === 9) {
                    indexBuffer = this.named(d, 'buffer');
                    offset = tail.u64();
                    if (tail.rest >= 24) { instances = tail.u64() || 1; baseVertex = tail.i64(); baseInstance = tail.u64(); }
                    state.indexFormat = c ? 'uint32' : 'uint16';
                }
                if (baseInstance && state.pipeline.vertex.baseInstance) this.once('a draw with a base instance by a shader that reads it: the shader reads zero');
                // ?gpudraws=N: only the first N draws of each pass (for finding what covers a picture).
                this.drawLimit ??= Number(new URLSearchParams(location.search).get('gpudraws') ?? -1);
                pass.draws = (pass.draws ?? 0) + 1;
                if (this.drawLimit >= 0 && pass.draws > this.drawLimit) break;
                if (!this.bind(encoder, state, pass, work)) break; // said why
                this.count('draws');
                if (type === 8) encoder.draw(c, instances, b, 0);
                else {
                    const width = c ? 4 : 2;
                    if (offset % width) { this.once('an index buffer offset that is not a multiple of the index size: the draw is left out'); break; }
                    encoder.setIndexBuffer(indexBuffer.gpu, state.indexFormat, offset);
                    encoder.drawIndexed(b, instances, 0, baseVertex, baseInstance);
                }
                break;
            }
            case 10: state.depthStencil = this.named(a, 'depthStencil', true); break;
            case 11: encoder.setStencilReference(a); if (a !== b) this.once('front and back stencil references differ: the front one is used'); break;
            case 12: state.cull = a; state.winding = b; break;
            case 13: state.bias = [tail.f32(), tail.f32(), tail.f32()]; break;
            case 14: if (a) this.once('lines as a triangle fill mode: WebGPU fills'); break;
            case 15: state.clip = a; break;
            case 16: encoder.setBlendConstant([tail.f32(), tail.f32(), tail.f32(), tail.f32()]); break;
            case 17: this.once('argument buffers are not bound in the browser yet'); break;
            default: failure(INVAL, `render command ${type} at byte ${start} is not known`);
            }
        }
        encoder.end();
    }
    // The pipeline, bind groups and vertex buffers of the state, before a draw. false: the draw cannot be made.
    bind(encoder, state, pass, work) {
        const pipeline = state.pipeline;
        const made = this.pipelineFor(pipeline, state, pass);
        if (state.bound !== made) { encoder.setPipeline(made); state.bound = made; }
        for (const f of [pipeline.vertex, pipeline.fragment]) {
            if (!f || !state.dirty[f.stage]) continue;
            const group = f.stage;
            const entries = [];
            for (const b of f.bindings) {
                if (b.kind === 'buffer') {
                    const bound = state.buffers[f.stage][b.index];
                    if (!bound) { this.once(`a draw without buffer ${b.index} of ${f.name}: left out`); return false; }
                    let {buffer, offset} = bound;
                    if (offset % this.alignment) {
                        // WebGPU binds at multiples of its alignment, Metal at multiples of 4 (16 for constants). A type
                        // of fixed size: its bytes from the offset, in a buffer of their own. An open array (Unity's
                        // per-instance arrays) has no size here: the buffer from the offset's remainder on, one copy per
                        // remainder for the commit (the host copy does not change within it), bound at offset - remainder.
                        if (!buffer.host || offset % 4) { this.once('a private buffer, or one bound at an offset not a multiple of 4, bound at an unaligned offset: the draw is left out'); return false; }
                        if (b.bytes) {
                            const size = Math.ceil(Math.min(b.bytes, buffer.length - offset) / 4) * 4;
                            const gpu = this.device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
                            this.device.queue.writeBuffer(gpu, 0, this.hostBytes(buffer, offset, Math.min(size, buffer.gpu.size - offset)));
                            work.scratch.push(gpu);
                            this.add('unaligned copies', 1); this.add('unaligned MB', size / 1e6);
                            buffer = {gpu}; offset = 0;
                        } else {
                            const remainder = offset % this.alignment;
                            const shifted = (work.shifted ??= new Map()).get(buffer) ?? new Map();
                            work.shifted.set(buffer, shifted);
                            let gpu = shifted.get(remainder);
                            if (!gpu) {
                                const size = Math.ceil((buffer.length - remainder) / 4) * 4;
                                gpu = this.device.createBuffer({size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
                                this.device.queue.writeBuffer(gpu, 0, this.hostBytes(buffer, remainder, Math.min(size, buffer.gpu.size - remainder)));
                                work.scratch.push(gpu);
                                shifted.set(remainder, gpu);
                                this.add('unaligned copies', 1); this.add('unaligned MB', size / 1e6);
                            }
                            buffer = {gpu}; offset -= remainder;
                        }
                    }
                    entries.push({binding: b.entry.binding, resource: {buffer: buffer.gpu, offset}});
                } else if (b.kind === 'texture') {
                    const texture = state.textures[f.stage][b.index];
                    if (!texture) { this.once(`a draw without texture ${b.index} of ${f.name}: left out`); return false; }
                    entries.push({binding: b.entry.binding, resource: this.whole(texture, b.entry.texture.viewDimension)});
                } else {
                    const sampler = state.samplers[f.stage][b.index];
                    if (!sampler) { this.once(`a draw without sampler ${b.index} of ${f.name}: left out`); return false; }
                    entries.push({binding: b.entry.binding, resource: this.samplerFor(sampler, b.entry.sampler.type === 'comparison')});
                }
            }
            encoder.setBindGroup(group, this.device.createBindGroup({layout: pipeline.layout[group], entries}));
            state.dirty[f.stage] = false;
        }
        if (!pipeline.fragment && state.dirty[1]) { encoder.setBindGroup(1, this.device.createBindGroup({layout: pipeline.layout[1], entries: []})); state.dirty[1] = false; }
        if (state.dirtyVertex) {
            for (let slot = 0; slot < pipeline.buffers.length; ++slot) {
                const bound = state.buffers[0][pipeline.buffers[slot].index];
                if (!bound) { this.once(`a draw without vertex buffer ${pipeline.buffers[slot].index}: left out`); return false; }
                encoder.setVertexBuffer(slot, bound.buffer.gpu, bound.offset);
            }
            state.dirtyVertex = false;
        }
        return true;
    }

    encodeBlit(r, work) {
        r.u32();
        const commands = new Reader(r.take(r.u32()));
        // Between copies that go through the queue (bytes the host has) and those the encoder records, order is
        // kept by submitting what is recorded so far.
        const flush = () => { this.device.queue.submit([work.encoder.finish()]); work.encoder = this.device.createCommandEncoder(); };
        while (commands.rest) {
            const type = commands.u32(), length = commands.u32();
            const a = commands.u64(), b = commands.u64(), c = commands.u64(), d = commands.u64();
            if (length < 40 || length - 40 > commands.rest) failure(INVAL, 'malformed command');
            const tail = new Reader(commands.take(length - 40));
            switch (type) {
            case 1: { // buffer to texture
                const buffer = this.named(a, 'buffer'), texture = this.named(b, 'texture');
                const bytesPerImage = tail.u64();
                const q = {width: tail.u32(), height: tail.u32(), depth: tail.u32() || 1, slice: tail.u32(), level: tail.u32(), x: tail.u32(), y: tail.u32(), z: tail.u32(),
                    bytesPerRow: d, bytesPerImage};
                if (!buffer.host) { this.once('a blit from a private buffer to a texture is not made in the browser'); break; }
                flush();
                const astc = texture.astc ?? texture.astcUnpack;
                const rows = astc ? Math.ceil(q.height / astc.bh) : q.height;
                const rowBytes = d || (astc ? Math.ceil(q.width / astc.bw) * 16 : 0);
                const size = bytesPerImage ? bytesPerImage * q.depth : rowBytes * rows;
                this.write(texture, this.hostBytes(buffer, c, Math.min(size, buffer.length - c)), q);
                break;
            }
            case 2: { // texture to texture
                const source = this.named(a, 'texture'), destination = this.named(b, 'texture');
                const q = {slice: tail.u32(), level: tail.u32(), x: tail.u32(), y: tail.u32(), z: tail.u32(), width: tail.u32(), height: tail.u32(), depth: tail.u32(),
                    toSlice: tail.u32(), toLevel: tail.u32(), toX: tail.u32(), toY: tail.u32(), toZ: tail.u32()};
                if (!q.width) {
                    for (let level = 0; level < Math.min(source.levels, destination.levels); ++level)
                        work.encoder.copyTextureToTexture({texture: source.gpu, mipLevel: level}, {texture: destination.gpu, mipLevel: level},
                            {width: Math.max(1, source.width >> level), height: Math.max(1, source.height >> level), depthOrArrayLayers: Math.min(source.layers, destination.layers)});
                } else work.encoder.copyTextureToTexture(
                    {texture: source.gpu, mipLevel: q.level, origin: {x: q.x, y: q.y, z: source.type === 7 ? q.z : q.slice}},
                    {texture: destination.gpu, mipLevel: q.toLevel, origin: {x: q.toX, y: q.toY, z: destination.type === 7 ? q.toZ : q.toSlice}},
                    {width: q.width, height: q.height, depthOrArrayLayers: q.depth || 1});
                break;
            }
            case 3: this.mipmaps(this.named(a, 'texture'), work); break;
            case 4: { // texture to buffer: into a staging buffer now, into the host copy at the wait
                const texture = this.named(a, 'texture'), buffer = this.named(b, 'buffer');
                const bytesPerImage = tail.u64();
                const q = {slice: tail.u32(), level: tail.u32(), x: tail.u32(), y: tail.u32(), z: tail.u32(), width: tail.u32(), height: tail.u32(), depth: tail.u32() || 1};
                const pixel = PIXEL_BYTES(texture.format);
                if (!pixel || !buffer.host) { this.once('a blit from a texture to a buffer that the browser cannot read back'); break; }
                const row = q.width * pixel, stride = Math.ceil(row / 256) * 256, rows = q.height * q.depth;
                const staging = this.device.createBuffer({size: stride * rows, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
                work.encoder.copyTextureToBuffer({texture: texture.gpu, mipLevel: q.level, origin: {x: q.x, y: q.y, z: texture.type === 7 ? q.z : q.slice}},
                    {buffer: staging, bytesPerRow: stride, rowsPerImage: q.height}, {width: q.width, height: q.height, depthOrArrayLayers: q.depth});
                const outRow = d || row, a8 = texture.a8;
                work.commands.reads.push({staging, into: from => {
                    const out = this.hostBytes(buffer, c);
                    for (let y = 0; y < rows; ++y) {
                        if (a8) for (let x = 0; x < q.width; ++x) out[y * outRow + x] = from[y * stride + x * 4 + 3];
                        else out.set(from.subarray(y * stride, y * stride + Math.min(row, outRow, out.length - y * outRow)), y * outRow);
                    }
                    void bytesPerImage;
                }});
                break;
            }
            case 5: { // buffer to buffer
                const source = this.named(a, 'buffer'), destination = this.named(b, 'buffer');
                const size = tail.u64();
                if (c % 4 || d % 4 || size % 4) { this.once('a buffer copy that is not in multiples of four bytes is left out'); break; }
                work.encoder.copyBufferToBuffer(source.gpu, c, destination.gpu, d, size);
                break;
            }
            default: failure(INVAL, `blit command ${type} is not known`);
            }
        }
    }
    // A texture onto the window's canvas, scaled to it (its format may be another: the browser's preferred one).
    show(encoder, texture) {
        const window = this.window;
        if (!window) return;
        let made = this.presenter;
        if (!made || made.format !== window.format) {
            const module = this.device.createShaderModule({code: `
                @group(0) @binding(0) var source: texture_2d<f32>;
                @group(0) @binding(1) var filtering: sampler;
                struct Out { @builtin(position) position: vec4<f32>, @location(0) at: vec2<f32> }
                @vertex fn vertex(@builtin(vertex_index) n: u32) -> Out {
                    let p = vec2<f32>(f32((n << 1u) & 2u), f32(n & 2u));
                    return Out(vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0), vec2<f32>(p.x, 1.0 - p.y));
                }
                @fragment fn fragment(in: Out) -> @location(0) vec4<f32> { return vec4<f32>(textureSample(source, filtering, in.at).rgb, 1.0); }`});
            made = this.presenter = {
                format: window.format,
                pipeline: this.device.createRenderPipeline({layout: 'auto', vertex: {module, entryPoint: 'vertex'},
                    fragment: {module, entryPoint: 'fragment', targets: [{format: window.format}]}}),
                sampler: this.device.createSampler({minFilter: 'linear', magFilter: 'linear'}),
            };
        }
        const pass = encoder.beginRenderPass({colorAttachments: [{view: window.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
            clearValue: {r: 0, g: 0, b: 0, a: 1}}]});
        pass.setPipeline(made.pipeline);
        pass.setBindGroup(0, this.device.createBindGroup({layout: made.pipeline.getBindGroupLayout(0),
            entries: [{binding: 0, resource: this.whole(texture, '2d')}, {binding: 1, resource: made.sampler}]}));
        pass.draw(3);
        pass.end();
        this.count('presented');
        window.presented?.();
    }
    // Each level drawn from the one above it, with linear filtering.
    mipmaps(texture, work) {
        if (texture.levels < 2) return;
        if (!(texture.gpu.usage & GPUTextureUsage.RENDER_ATTACHMENT) || /^(depth|stencil)|(uint|sint)$/.test(texture.format)) {
            this.once(`mipmaps of a ${texture.format} texture are not generated in the browser`);
            return;
        }
        let made = this.mipmappers.get(texture.format);
        if (!made) {
            const module = this.device.createShaderModule({code: `
                @group(0) @binding(0) var source: texture_2d<f32>;
                @group(0) @binding(1) var filtering: sampler;
                struct Out { @builtin(position) position: vec4<f32>, @location(0) at: vec2<f32> }
                @vertex fn vertex(@builtin(vertex_index) n: u32) -> Out {
                    let p = vec2<f32>(f32((n << 1u) & 2u), f32(n & 2u));
                    return Out(vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0), vec2<f32>(p.x, 1.0 - p.y));
                }
                @fragment fn fragment(in: Out) -> @location(0) vec4<f32> { return textureSample(source, filtering, in.at); }`});
            made = {
                pipeline: this.device.createRenderPipeline({layout: 'auto', vertex: {module, entryPoint: 'vertex'},
                    fragment: {module, entryPoint: 'fragment', targets: [{format: texture.format}]}}),
                sampler: this.device.createSampler({minFilter: 'linear', magFilter: 'linear'}),
            };
            this.mipmappers.set(texture.format, made);
        }
        for (let slice = 0; slice < texture.layers; ++slice) for (let level = 1; level < texture.levels; ++level) {
            const pass = work.encoder.beginRenderPass({colorAttachments: [{view: this.view(texture, level, slice), loadOp: 'clear', storeOp: 'store'}]});
            pass.setPipeline(made.pipeline);
            pass.setBindGroup(0, this.device.createBindGroup({layout: made.pipeline.getBindGroupLayout(0),
                entries: [{binding: 0, resource: this.view(texture, level - 1, slice)}, {binding: 1, resource: made.sampler}]}));
            pass.draw(3);
            pass.end();
        }
    }
}
