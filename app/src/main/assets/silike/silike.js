// SPDX-License-Identifier: Apache-2.0
import {prepareSystem, imageStorage, storedSystem} from './preparation.js';
import {iconBlob} from './icons.js';
import {Home} from './home.js';
import {createGpu} from './gpu.js';
import {Media} from './media.js';
import {captureState, catalog, commitState, deleteJitCache, pruneJitCaches, readJitCache, readRootJitCache, readState, restoreState, setJitCacheScope, stateMeta, writeJitCache, writeRootJitCache} from './storage.js';

const $ = selector => document.querySelector(selector);
const screen = $('#screen');
// The app's frames when they are put together on the GPU (gpu.js presents onto it); `screen` takes them otherwise.
const gpuScreen = $('#gpu-screen');
const readBack = new URLSearchParams(location.search).get('present') === 'readback';
const context = screen.getContext('2d', {alpha: false});
const launcher = $('#launcher');
const file = $('#ipa');
const installed = $('#installed');
const empty = $('#empty');
const leave = $('#leave');
const status = $('#status');
const preparation = $('#preparation');
const preparationStage = $('#preparation-stage');
const meter = $('#preparation-meter');
const meterText = $('#preparation-bytes');
const retry = $('#prepare-retry');
const startButton = $('#prepare-start');
// Framed by the site's home page (silike.app): a first visit waits for a tap before it downloads the system.
const embedded = new URLSearchParams(location.search).has('embed');
let downloading = false;
const alertBox = $('#alert');
const fingers = new Map();
const chinese = (navigator.language ?? '').toLowerCase().startsWith('zh');
const text = (english, translated) => chinese ? translated : english;
let pending = [];
let active = null;
let busy = true;

// Hot guest code is translated to Wasm at run time (include/neo/jit.h), with the shared block cache; ?jit=off
// interprets only, with the private block caches, or with ?blockcache=shared the shared one.
const engineParams = new URLSearchParams(location.search);
const engineSwitches = engineParams.get('jit') !== 'off' ? ['--jit']
    : engineParams.get('blockcache') === 'shared' ? ['--block-cache-shared'] : [];
const timings = new URLSearchParams(location.search).get('timing') === '1'
    ? {page: {script: performance.timeOrigin + performance.now()}, completed: []} : null;
if (timings) window.silikeTiming = timings;
const stamp = () => performance.timeOrigin + performance.now();

let system, standby, statusTimer;
// The page's WebGPU device, made once (null: the browser has none, and the guest's Metal has no device).
let gpu;
const gpuReady = () => gpu ??= createGpu({log: text => console.warn(text), ...system.shaders})
    .catch(error => { console.warn('silike: no WebGPU device.', error); return null; });

/** What the page has to say, in the capsule under the status bar: for a while, or until it is replaced. */
/** What needs no capsule (the icons show it): for assistive technology and the checks only. */
function note(message) {
    clearTimeout(statusTimer);
    status.classList.remove('shown');
    status.textContent = message;
}

function say(message, {stay = false, long = false} = {}) {
    clearTimeout(statusTimer);
    status.textContent = message;
    status.classList.toggle('shown', Boolean(message));
    if (message && !stay) statusTimer = setTimeout(() => status.classList.remove('shown'), long ? 6000 : 2600);
}

empty.textContent = text('Drop an IPA here, or tap Install.', '把 IPA 拖到这里，或者轻点“安装”。');
const home = new Home({
    launcher, list: installed, empty, screen, gpuScreen,
    behind: $('#home-behind'), glass: $('#home-glass'), front: $('#home-front'),
    layers: $('#home-layers'), dim: $('#home-dim'),
    card: $('#card'), cardIcon: $('#card-icon'), cardFill: $('#card-fill'),
}, {
    launch: id => void operation('launch', id),
    remove: id => askRemove(id),
    add: () => { if (!busy) file.click(); },
});

if (timings) window.silikeHome = home; // for the checks, as the timings are

/** The boot screen is there from the first paint. A start that downloads nothing shows only its mark, as a
 *  phone shows its logo; the stages and the meter are for a visit that downloads. */
function showPreparation({phase, received, total}) {
    if (phase === 'verify' || phase === 'download') downloading = true;
    if (!downloading) return;
    preparation.classList.remove('idle');
    startButton.hidden = true;
    retry.hidden = true;
    preparationStage.textContent = {
        verify: text('Checking saved download', '正在检查已下载的部分'),
        download: text('Downloading system', '正在下载系统'),
        store: text('Saving system', '正在保存系统'),
        retry: text('Connection interrupted. Retrying…', '连接中断，正在重试…'),
        compile: text('Compiling runtime', '正在编译运行时'),
        warm: text('Starting runtime workers', '正在启动运行时'),
    }[phase];
    const showBytes = total > 0;
    meter.hidden = meterText.hidden = !showBytes;
    if (showBytes) {
        meter.max = total;
        meter.value = received;
        meterText.textContent = `${received.toLocaleString()} / ${total.toLocaleString()} bytes`;
    }
}

function preparationError(error) {
    console.error(error);
    busy = true;
    file.disabled = true;
    launcher.hidden = true;
    preparation.hidden = false;
    meter.hidden = meterText.hidden = true;
    preparationStage.textContent = error.name === 'QuotaExceededError'
        ? text('Private storage is full. Free some browser storage and retry.', '浏览器存储空间已满。请清理一些空间后重试。')
        : error.message;
    retry.hidden = false;
}

async function warmRuntime() {
    const run = {serial: 0, gpuFrames: 0, stderr: [], snapshot: null, exited: false, warm: timings ? {} : null};
    const icons = new Map();
    let complete, prepared, failInstantiation;
    run.done = new Promise(resolve => { complete = resolve; });
    const waiting = new Promise(resolve => { prepared = resolve; });
    const failed = new Promise((_, reject) => { failInstantiation = reject; });
    const stopped = code => {
        run.exited = true;
        run.imageWorker?.terminate();
        run.bundleWorker?.terminate();
        run.gpu?.dispose();
        run.media?.dispose();
        if (run.marks) run.marks.runtimeExit = stamp();
        prepared();
        complete(code);
    };
    function filesystem(operation) {
        try {
            operation(run.module.FS);
            return 1;
        } catch (error) {
            run.error = error;
            return 0;
        }
    }
    if (run.warm) run.warm.start = stamp();
    const device = await gpuReady();
    if (device) run.gpu = device.instance(() => run.module.wasmMemory);
    run.media = new Media(() => run.module.wasmMemory);
    const options = {
        noInitialRun: true,
        // ?env=NEO_NAME=VALUE (repeatable): a runtime switch that the Node runner takes from its environment.
        neoEnv: Object.fromEntries(engineParams.getAll('env').map(pair => pair.split(/=(.*)/s).slice(0, 2))),
        mainScriptUrlOrBlob: system.scriptURL,
        neoImageWorkerURL: system.workerURL,
        neoImageStorage: imageStorage,
        neoImageName: system.imageName,
        neoImageWorker: worker => { run.imageWorker = worker; },
        silikeBundleWorkerURL: system.bundleWorkerURL,
        silikeBundleWorker: worker => { run.bundleWorker = worker; },
        instantiateWasm(imports, ready) {
            WebAssembly.instantiate(system.module, imports).then(instance => ready(instance, system.module))
                .catch(failInstantiation);
            return {};
        },
        silikePrepared: prepared,
        // Metal's requests (web_gpu.cpp), answered on this thread by the guest's own bridge objects.
        silikeGpu: run.gpu ? record => run.gpu.call(record) : undefined,
        // The app's display as the GPU's window: frames are presented onto gpuScreen (1), or read back (0).
        silikeGpuWindow: run.gpu && !readBack ? (width, height) => {
            gpuScreen.width = width;
            gpuScreen.height = height;
            const context = gpuScreen.getContext('webgpu');
            const format = navigator.gpu.getPreferredCanvasFormat();
            context.configure({device: run.gpu.device, format, alphaMode: 'opaque'});
            run.gpu.window = {context, format, width, height, presented: () => gpuPresented(run)};
            return 1;
        } : undefined,
        // Media files the guest plays (web_media.cpp): decoded by the browser.
        silikeMedia: record => run.media.call(record),
        silikeRestore: () => run.restoredMeta ? 1 : filesystem(fs => {
            restoreState(fs, run.state.entries, run.state.bundles);
            run.knownBundles = new Set(run.state.bundles ?? []);
        }),
        silikeIcon: (id, path, ptr, len) => icons.set(id, {
            path,
            bytes: len > 0 ? new Uint8Array(run.module.wasmMemory.buffer, ptr, len).slice() : null,
        }),
        silikeJitCache: (id, ptr, len) => {
            run.jitCache = len > 0 ? {id, bytes: new Uint8Array(run.module.wasmMemory.buffer, ptr, len).slice()} : null;
        },
        silikeRootJitCache: (ptr, len) => {
            run.rootJitCache = len > 0 ? new Uint8Array(run.module.wasmMemory.buffer, ptr, len).slice() : null;
        },
        // While an app is installed: its icon's guest path once its bundle has it, then how far it is unpacked.
        silikeIdentified: path => {
            try {
                iconBlob(run.module.FS.readFile(`/guest${path}`)).then(blob => home.installIcon(blob),
                    error => console.warn('Could not render the installing app icon.', error));
            } catch (error) {
                console.warn('Could not read the installing app icon.', error);
            }
        },
        silikeUnpacked: fraction => home.installProgress('installing', fraction),
        silikeCapture: () => filesystem(fs => { run.snapshot = captureState(fs, icons, run.knownBundles ?? new Set()); }),
        print: text => console.log(text),
        printErr: text => { run.stderr.push(text); console.error(text); },
        onExit: stopped,
        onAbort: reason => { run.error = new Error(`Runtime stopped. ${reason}`); stopped(125); },
    };
    if (timings) options.silikeMark = (name, at) => { (run.marks ?? run.warm)[name] = at; };
    run.module = await Promise.race([system.create(options), failed]);
    if (run.warm) run.warm.instance = stamp();
    run.module.callMain([...(timings ? ['--timing'] : []), ...engineSwitches, system.imageURL]);
    await waiting;
    if (run.exited) throw run.error ?? new Error(run.stderr.at(-1) || 'The prepared system could not be opened.');
    if (run.warm) run.warm.ready = stamp();
    return run;
}

function nextRuntime() {
    return standby ??= warmRuntime().then(run => ({run}), error => ({error}));
}

async function readyRuntime() {
    const {run, error} = await nextRuntime();
    if (error) throw error;
    return run;
}

function showApps(state) {
    const apps = catalog(state).map(app => ({id: app.id, name: app.name, icon: app.icon ? iconBlob(app.icon) : null}));
    home.update(apps);
}

/** Whether the foot of a frame, where the home indicator is, is dark: then the indicator is light. */
function darkFoot(rgba, width, height) {
    const y = Math.max(0, height - Math.round(height * 0.012) - 1);
    let sum = 0, count = 0;
    for (let x = Math.round(width * 0.3); x < width * 0.7; x += 4, ++count) {
        const at = (y * width + x) * 4;
        sum += 0.2126 * rgba[at] + 0.7152 * rgba[at + 1] + 0.0722 * rgba[at + 2];
    }
    return count > 0 && sum / count < 128;
}

/** A frame on gpuScreen: shown, and counted where the page's checks look (screen.dataset.frame). */
function gpuPresented(run) {
    if (active !== run || run.exited) return;
    if (gpuScreen.hidden) {
        gpuScreen.hidden = false;
        if (run.marks) run.marks.canvas = stamp();
    }
    screen.dataset.frame = ++run.gpuFrames;
}

function paint(run) {
    if (active !== run || run.exited) return;
    const mod = run.module;
    while (pending.length && mod._silike_touch(...pending[0])) pending.shift();
    const address = mod._silike_frame();
    const buffer = mod.wasmMemory.buffer;
    const [serial, width, height, pixels] = new Uint32Array(buffer, address, 4);
    if (serial && serial !== run.serial) {
        if (screen.width !== width || screen.height !== height) {
            screen.width = width;
            screen.height = height;
        }
        const rgba = new Uint8ClampedArray(buffer, pixels, width * height * 4).slice();
        context.putImageData(new ImageData(rgba, width, height), 0, 0);
        leave.classList.toggle('light', darkFoot(rgba, width, height));
        if (!run.serial) {
            screen.hidden = false;
            if (run.marks) run.marks.canvas = stamp();
        }
        run.serial = serial;
        screen.dataset.frame = serial;
    }
    requestAnimationFrame(() => paint(run));
}

const COMMANDS = {install: 1, launch: 2, uninstall: 3};

/** The runtime's inflate refuses a DEFLATE entry that decodes to zero bytes ("damaged deflate data (error 8)"):
 *  some packers (Python's zipfile; the Kugou concept edition IPA) write empty files that way as a two-byte
 *  0x03 0x00 stream. Rewrite those entries as STORED (empty) so the archive installs; all other bytes are kept
 *  as they are, only the offsets of the following central directory records are updated. */
function repairIpa(bytes) {
    if (bytes.length < 22) return bytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); --at) {
        if (view.getUint32(at, true) === 0x06054b50) { eocd = at; break; }
    }
    if (eocd < 0) return bytes;
    const count = view.getUint16(eocd + 10, true);
    const cdSize = view.getUint32(eocd + 12, true), cdOffset = view.getUint32(eocd + 16, true);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff || cdOffset + cdSize > eocd) return bytes;
    const entries = [];
    let at = cdOffset, emptyCount = 0;
    for (let n = 0; n < count; ++n) {
        if (at + 46 > eocd || view.getUint32(at, true) !== 0x02014b50) return bytes;
        const flags = view.getUint16(at + 8, true), method = view.getUint16(at + 10, true);
        const crc = view.getUint32(at + 16, true), usize = view.getUint32(at + 24, true);
        const nameLen = view.getUint16(at + 28, true), extraLen = view.getUint16(at + 30, true), commentLen = view.getUint16(at + 32, true);
        const local = view.getUint32(at + 42, true);
        const recordLen = 46 + nameLen + extraLen + commentLen;
        if (at + recordLen > eocd) return bytes;
        const empty = method === 8 && usize === 0 && crc === 0 && !(flags & 8);
        entries.push({record: at, recordLen, local, empty, newLocal: 0});
        if (empty) ++emptyCount;
        at += recordLen;
    }
    if (!emptyCount) return bytes;
    const byLocal = entries.slice().sort((a, b) => a.local - b.local);
    const parts = [];
    let length = 0;
    const place = part => { parts.push(part); length += part.length; };
    for (let n = 0; n < byLocal.length; ++n) {
        const e = byLocal[n];
        const end = n + 1 < byLocal.length ? byLocal[n + 1].local : cdOffset;
        if (end > cdOffset || end < e.local || view.getUint32(e.local, true) !== 0x04034b50) return bytes;
        e.newLocal = length;
        if (!e.empty) { place(bytes.subarray(e.local, end)); continue; }
        const nameLen = view.getUint16(e.local + 26, true), extraLen = view.getUint16(e.local + 28, true);
        if (e.local + 30 + nameLen + extraLen > end) return bytes;
        const localRecord = bytes.slice(e.local, e.local + 30 + nameLen + extraLen);
        const lv = new DataView(localRecord.buffer);
        lv.setUint16(6, lv.getUint16(6, true) & ~8, true);
        lv.setUint16(8, 0, true);       // method: STORED
        lv.setUint32(14, 0, true);      // crc32
        lv.setUint32(18, 0, true);      // compressed size
        lv.setUint32(22, 0, true);      // uncompressed size
        place(localRecord);
    }
    const newCdOffset = length;
    for (const e of entries) {
        const record = bytes.slice(e.record, e.record + e.recordLen);
        const rv = new DataView(record.buffer);
        if (e.empty) {
            rv.setUint16(6, rv.getUint16(6, true) & ~8, true);
            rv.setUint16(10, 0, true);
            rv.setUint32(16, 0, true);
            rv.setUint32(20, 0, true);
            rv.setUint32(24, 0, true);
        }
        rv.setUint32(42, e.newLocal, true);
        place(record);
    }
    if (length !== newCdOffset + cdSize) return bytes; // the directory was not what the records describe; leave it alone
    const trailer = bytes.slice(eocd, bytes.length);
    new DataView(trailer.buffer).setUint32(16, newCdOffset, true);
    place(trailer);
    const fixed = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) { fixed.set(part, offset); offset += part.length; }
    console.info(`silike: repaired ${emptyCount} empty deflate entr${emptyCount === 1 ? 'y' : 'ies'} (stored instead)`);
    return fixed;
}

/** The IPA's bytes, read in pieces so that the icon's pie can show how far loading is. */
async function readIpa(blob) {
    const bytes = new Uint8Array(blob.size);
    const reader = blob.stream().getReader();
    home.installProgress('loading', 0);
    for (let offset = 0; ;) {
        const {value, done} = await reader.read();
        if (done) break;
        bytes.set(value, offset);
        offset += value.length;
        home.installProgress('loading', blob.size ? offset / blob.size : 1);
    }
    return bytes;
}

/** Restores the saved state into the standby runtime ahead of the next operation, which then skips reading it. */
function preRestore(run, state) {
    if (!run || run.exited || run.restoredMeta || !state?.meta) return;
    try {
        restoreState(run.module.FS, state.entries, state.bundles);
        run.knownBundles = new Set(state.bundles ?? []);
        run.restoredMeta = state.meta;
    } catch (error) {
        // A restore that failed may have written part of /guest/private/var: that runtime is not used.
        console.warn('silike: standby pre-restore failed, will restore on demand.', error);
        if (standby) {
            standby = null;
            try { run.module._silike_start(-1); } catch {}
        }
    }
}

let prewarmPool = null;
let prewarmSeq = 0;
const PREWARM_SCRIPT = `
const mem = new WebAssembly.Memory({initial: 1, maximum: 65536, shared: true});
const tbl = new WebAssembly.Table({initial: 1, element: 'anyfunc'});
const noop = () => 0;
const imports = {env: {memory: mem, table: tbl, step: noop, fill: noop, crc: noop, fma64: noop, fma32: noop, aux: noop, ah: 0, ap: 0, ar: 0, ub: 0}};
self.onmessage = ({data}) => {
    const {id, mods} = data;
    let warmed = 0;
    for (let m = 0; m < mods.length; ++m) {
        try {
            const inst = new WebAssembly.Instance(mods[m], imports);
            const t = inst.exports.t;
            if (t) {
                t.get(6)?.(0, 0n, 0n);
                t.get(8)?.(0, 0, 0, 0n, 0n, 0n, 0, 0, 0n, 0n);
                for (let i = 9; i < t.length - 1; ++i) t.get(i)?.(0, 0, 0, 0n, 0n, -1, 0n, 0, 0, 0n, 0n);
                warmed += Math.max(0, t.length - 9);
            } else if (inst.exports.u) {
                inst.exports.u(0, 0, 0, 0n, 0n, 0, 0n, 0, 0, 0n, 0n);
                ++warmed;
            }
        } catch {}
    }
    self.postMessage({id, warmed});
};
`;

function ensurePrewarmPool() {
    if (prewarmPool || !engineSwitches.includes('--jit')) return prewarmPool;
    try {
        const count = Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
        const url = URL.createObjectURL(new Blob([PREWARM_SCRIPT], {type: 'text/javascript'}));
        prewarmPool = Array.from({length: count}, () => new Worker(url));
    } catch {
        prewarmPool = [];
    }
    return prewarmPool;
}

/** Triggers V8 eager Liftoff compilation of cached Wasm modules across background Workers in parallel. */
function prewarmJitModules(pairs, marks, isRoot = false) {
    const pool = ensurePrewarmPool();
    if (!pool?.length || !pairs.length) return;
    const id = ++prewarmSeq;
    const shards = Array.from({length: pool.length}, () => []);
    for (let i = 0; i < pairs.length; ++i) shards[i % pool.length].push(pairs[i][1]);
    let remaining = 0, totalWarmed = 0;
    for (let i = 0; i < pool.length; ++i) {
        if (!shards[i].length) continue;
        ++remaining;
        const w = pool[i];
        const onMsg = ({data}) => {
            if (data?.id !== id) return;
            w.removeEventListener('message', onMsg);
            totalWarmed += data.warmed || 0;
            if (--remaining === 0 && marks) {
                if (isRoot) {
                    marks.rootPrewarmEnd = stamp();
                    marks.rootPrewarmFuncs = totalWarmed;
                } else {
                    marks.jitPrewarmEnd = stamp();
                    marks.jitPrewarmFuncs = (marks.jitPrewarmFuncs || 0) + totalWarmed;
                }
            }
        };
        w.addEventListener('message', onMsg);
        w.postMessage({id, mods: shards[i]});
    }
}

/** Parses an SJIT v4 cache blob and compiles every cached Wasm unit in parallel on V8's background threads. */
async function precompileJitCache(bytes) {
    if (!bytes || bytes.length < 48) return [];
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== 0x54494a53 || dv.getUint32(4, true) !== 4) return [];
    const count = dv.getUint32(36, true);
    let pos = 48;
    const tasks = [];
    for (let i = 0; i < count; ++i) {
        if (pos + 100 > bytes.length) break;
        const wasmSize = dv.getUint32(pos + 12, true);
        const uflags = dv.getUint32(pos + 24, true);
        const tileCount = dv.getUint32(pos + 28, true);
        const entryCount = dv.getUint32(pos + 32, true);
        let key = '';
        for (let k = 0; k < 32; ++k) key += String.fromCharCode(bytes[pos + 68 + k]);
        pos += 100;
        if (uflags & 4) {
            if (pos + 4 > bytes.length) break;
            const nameLen = dv.getUint32(pos, true);
            const namePadded = (nameLen + 3) & ~3;
            pos += 4 + namePadded;
            if (pos > bytes.length) break;
        }
        const metaBytes = ((uflags & 1) ? tileCount * 4 : 0) + entryCount * 8;
        const wasmStart = pos + metaBytes;
        const wasmEnd = wasmStart + wasmSize;
        if (wasmEnd > bytes.length || wasmSize < 8) break;
        const slice = bytes.subarray(wasmStart, wasmEnd);
        tasks.push(WebAssembly.compile(slice).then(mod => [key, mod], () => null));
        pos = wasmEnd;
    }
    const compiled = await Promise.all(tasks);
    return compiled.filter(Boolean);
}

let warmRootJit = null; // {key, bytesPromise, pairsPromise, warmed}

function rootJitKey() {
    return system?.imageName ? system.imageName.slice(0, 22) : null;
}

/** Loads, compiles and Liftoff-prewarms the shared root-library JIT cache in the background while Home is idle. */
function startWarmRootJit(existingBytes = null) {
    if (!engineSwitches.includes('--jit')) return null;
    const key = rootJitKey();
    if (!key) return null;
    if (!existingBytes && warmRootJit?.key === key) return warmRootJit;
    const bytesPromise = existingBytes ? Promise.resolve(existingBytes) : readRootJitCache(key);
    const entry = {key, bytesPromise, pairsPromise: null, warmed: false};
    entry.pairsPromise = bytesPromise.then(async bytes => {
        if (!bytes?.length) return [];
        const pairs = await precompileJitCache(bytes);
        if (pairs.length && !entry.warmed) {
            entry.warmed = true;
            prewarmJitModules(pairs, null, true);
        }
        return pairs;
    }).catch(() => []);
    warmRootJit = entry;
    return entry;
}

async function runGuest(command, argument, state, marks, jcachePromise = null) {
    const ipa = command === 'install' ? repairIpa(await readIpa(argument)) : null;
    const run = await readyRuntime();
    if (ipa) run.module.FS.writeFile('/input.ipa', ipa);
    else run.module.FS.writeFile('/bundle', argument);
    if (command === 'launch' && engineSwitches.includes('--jit')) {
        const rootEntry = startWarmRootJit();
        const [jcache, rootBytes] = await Promise.all([
            jcachePromise ?? Promise.resolve(null),
            rootEntry ? rootEntry.bytesPromise : Promise.resolve(null),
        ]);
        const hasApp = Boolean(jcache?.length);
        const hasRoot = Boolean(rootBytes?.length);
        if (hasRoot) {
            if (marks) marks.rootJitCacheBytes = rootBytes.length;
            run.module.FS.writeFile('/jit-root-cache', rootBytes);
        }
        if (hasApp) {
            if (marks) marks.jitCacheBytes = jcache.length;
            run.module.FS.writeFile('/jit-cache', jcache);
        }
        if (hasRoot || hasApp) {
            run.module._silike_set_jit_pending?.(1);
            const appCompile = hasApp ? precompileJitCache(jcache) : Promise.resolve([]);
            const rootCompile = hasRoot ? rootEntry.pairsPromise : Promise.resolve([]);
            Promise.all([rootCompile, appCompile]).then(([rootPairs, appPairs]) => {
                const combinedCount = rootPairs.length + appPairs.length;
                if (marks) {
                    marks.jitPrecompileEnd = stamp();
                    marks.jitPrecompileCount = combinedCount;
                    if (rootPairs.length) marks.rootJitPrecompileCount = rootPairs.length;
                }
                if (rootPairs.length) run.module.neoBroadcastJitPre?.(rootPairs);
                if (appPairs.length) {
                    run.module.neoBroadcastJitPre?.(appPairs);
                    prewarmJitModules(appPairs, marks, false);
                }
            }).catch(error => console.warn('silike: jit precompile skipped:', error))
              .finally(() => { try { run.module._silike_jit_ready?.(); } catch {} });
        }
    }
    run.state = state;
    run.marks = marks;
    standby = null;
    active = run;
    if (marks) marks.start = stamp();
    if (ipa) home.installProgress('installing', 0);
    run.module._silike_start(COMMANDS[command]);
    if (command === 'launch') paint(run);
    const code = await run.done;
    nextRuntime(); // overlap the next mount and worker pool with committing this operation
    if (run.error) throw run.error;
    if (code !== 0) throw new Error(`Runtime exited (${code}). ${run.stderr.at(-1) ?? ''}`);
    if (!run.snapshot) throw new Error('The runtime did not return the app data.');
    if (run.jitCache) run.snapshot.jitCache = run.jitCache;
    if (run.rootJitCache) run.snapshot.rootJitCache = run.rootJitCache;
    return run.snapshot;
}

function setButtons(disabled) {
    for (const button of installed.querySelectorAll('button')) button.disabled = disabled;
}

async function operation(command, argument) {
    if (busy || !argument) return;
    const marks = timings ? {command, click: stamp()} : null;
    busy = true;
    home.locked = true;
    if (command === 'launch') delete screen.dataset.frame;
    file.disabled = true;
    setButtons(true);
    if (command === 'launch') {
        say('');
        leave.hidden = false;
        // The app starts while its card grows; when the card is the whole display, home is behind it, hidden.
        home.openApp(argument).then(covers => { if (covers) launcher.hidden = true; });
    } else if (command === 'install') {
        home.installing(true);
        note(text('Installing…', '正在安装…'));
    } else {
        home.removing(argument);
        note(text('Removing…', '正在移除…'));
    }
    let latestState = null;
    const jcachePromise = (command === 'launch' && engineSwitches.includes('--jit')) ? readJitCache(argument) : null;
    try {
        await navigator.locks.request('silike-storage', {ifAvailable: true}, async lock => {
            if (!lock) throw new Error(text('silike is busy in another tab.', 'silike 正在另一个标签页中使用。'));
            if (marks) marks.stateReadStart = stamp();
            let state = null;
            const currentMeta = await stateMeta();
            const run = await readyRuntime();
            if (run.restoredMeta !== currentMeta) {
                if (run.restoredMeta) {
                    // Another tab updated saved state while this standby was pre-restored: replace with a clean runtime.
                    standby = null;
                    try { run.module._silike_start(-1); } catch {}
                }
                state = await readState();
            }
            if (marks) marks.stateReadEnd = stamp();
            const snapshot = await runGuest(command, argument, state, marks, jcachePromise);
            if (command !== 'launch') note(text('Saving…', '正在保存…'));
            if (marks) marks.commitStart = stamp();
            const rkey = rootJitKey();
            await Promise.all([
                commitState(snapshot),
                snapshot.jitCache ? writeJitCache(snapshot.jitCache.id, snapshot.jitCache.bytes)
                    .catch(error => console.warn('silike: jit cache save skipped:', error)) : null,
                snapshot.rootJitCache && rkey ? writeRootJitCache(rkey, snapshot.rootJitCache)
                    .catch(error => console.warn('silike: root jit cache save skipped:', error)) : null,
                command === 'uninstall' ? deleteJitCache(argument).catch(() => {}) : null,
            ]);
            if (snapshot.rootJitCache && rkey) startWarmRootJit(snapshot.rootJitCache);
            if (marks) marks.commitEnd = stamp();
            latestState = await readState();
            showApps(latestState);
        });
        note(chinese ? {install: 'App 已安装。', launch: 'App 已关闭。', uninstall: 'App 已移除。'}[command]
            : {install: 'App installed.', launch: 'App closed.', uninstall: 'App removed.'}[command]);
    } catch (error) {
        if (marks) marks.error = String(error);
        console.error(error);
        say(error.message, {long: true});
    } finally {
        active = null;
        pending = [];
        fingers.clear();
        if (command === 'launch') {
            launcher.hidden = false;
            await home.closeApp();
        }
        screen.hidden = gpuScreen.hidden = leave.hidden = true;
        leave.disabled = false;
        home.installing(false);
        if (command === 'uninstall') showApps(await readState().catch(() => ({entries: [], icons: [], iconBlobs: new Map(), bundles: []})));
        try {
            const next = await readyRuntime();
            if (latestState) preRestore(next, latestState);
            launcher.hidden = false;
            file.disabled = false;
            setButtons(false);
            home.locked = false;
            if (command === 'launch') installed.querySelector(`.app[data-bundle="${CSS.escape(argument)}"]`)?.focus({preventScroll: true, focusVisible: false});
            busy = false;
        } catch (error) {
            if (marks) marks.error ??= String(error);
            preparationError(error);
        }
        if (marks) {
            marks.done = stamp();
            timings.completed.push(marks);
        }
    }
}

/** Asks before an app is removed, as iOS does. */
function askRemove(id) {
    if (busy) return;
    const name = installed.querySelector(`.app[data-bundle="${CSS.escape(id)}"] .app-name`)?.textContent ?? id;
    $('#alert-title').textContent = text(`Remove “${name}”?`, `移除“${name}”？`);
    $('#alert-text').textContent = text('Removing this app also deletes its data.', '移除此 App 将同时删除其数据。');
    $('#alert-cancel').textContent = text('Cancel', '取消');
    $('#alert-confirm').textContent = text('Delete App', '删除 App');
    alertBox.hidden = false;
    alertBox.dataset.bundle = id;
    $('#alert-cancel').focus();
}
function answerRemove(remove) {
    if (alertBox.hidden) return;
    alertBox.hidden = true;
    if (remove) void operation('uninstall', alertBox.dataset.bundle);
}
$('#alert-cancel').addEventListener('click', () => answerRemove(false));
$('#alert-confirm').addEventListener('click', () => answerRemove(true));
alertBox.addEventListener('pointerdown', event => { if (event.target === alertBox) answerRemove(false); });

file.addEventListener('change', () => {
    const ipa = file.files[0];
    file.value = '';
    void operation('install', ipa);
});
function leaveApp() {
    if (leave.hidden || leave.disabled || !active?.module || active.exited) return;
    if (active.marks) active.marks.leave = stamp();
    leave.disabled = true;
    active.module._silike_quit();
    // The app shrinks back into its icon now, showing what it showed last; its data is saved meanwhile.
    launcher.hidden = false;
    void home.closeApp();
}
leave.addEventListener('click', leaveApp);
document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        if (!alertBox.hidden) answerRemove(false);
        else if (!leave.hidden) leaveApp();
        else home.cancel();
    } else if (!active && alertBox.hidden && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
        && !event.target.closest?.('input, textarea')) {
        home.page(event.key === 'ArrowLeft' ? -1 : 1);
    }
});
for (const eventName of ['dragover', 'drop']) document.addEventListener(eventName, event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    if (eventName === 'drop') void operation('install', event.dataTransfer.files[0]);
});

function pointer(event, type) {
    if (!active?.module || active.exited || leave.disabled) return;
    let finger = fingers.get(event.pointerId);
    if (type === 1) {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const inUse = new Set(fingers.values());
        finger = Array.from({length: 10}, (_, i) => i).find(i => !inUse.has(i));
        if (finger === undefined) return;
        fingers.set(event.pointerId, finger);
        event.currentTarget.setPointerCapture(event.pointerId);
    } else if (finger === undefined) {
        return;
    }
    // The picture is contained in the canvas's box: on a display of other proportions there are bars beside it.
    const shown = event.currentTarget;
    const rect = shown.getBoundingClientRect();
    const scale = Math.min(rect.width / shown.width, rect.height / shown.height);
    const left = rect.left + (rect.width - shown.width * scale) / 2, top = rect.top + (rect.height - shown.height * scale) / 2;
    const x = (event.clientX - left) / scale;
    const y = (event.clientY - top) / scale;
    if (type === 2 && pending.at(-1)?.[0] === type && pending.at(-1)[1] === finger) pending.pop();
    pending.push([type, finger, x, y]);
    if (type >= 3) fingers.delete(event.pointerId);
}
for (const [name, type] of [['pointerdown', 1], ['pointermove', 2], ['pointerup', 3], ['pointercancel', 4], ['lostpointercapture', 4]]) {
    for (const canvas of [screen, gpuScreen]) canvas.addEventListener(name, event => pointer(event, type));
}

/** An embedded first visit: the boot screen says what starting costs and waits for a tap. */
function waitForStart(transferBytes) {
    preparation.classList.add('idle');
    const megabytes = Math.max(1, Math.round(transferBytes / 1e6));
    preparationStage.textContent = text(`The first start downloads about ${megabytes} MB`, `首次启动需下载约 ${megabytes} MB`);
    startButton.textContent = text('Start', '启动');
    startButton.hidden = false;
    return new Promise(resolve => startButton.addEventListener('click', () => {
        downloading = true;
        startButton.hidden = true;
        preparation.classList.remove('idle');
        preparationStage.textContent = text('Checking saved download', '正在检查已下载的部分');
        resolve();
    }, {once: true}));
}

/** Home appears under the boot screen, which fades away. */
function revealHome() {
    preparation.classList.add('leaving');
    const done = () => { preparation.hidden = true; preparation.classList.remove('leaving'); };
    preparation.addEventListener('transitionend', done, {once: true});
    setTimeout(done, 600); // reduced motion or a background tab: no transition event
}

async function prepareHome() {
    retry.hidden = true;
    try {
        if (!crossOriginIsolated) throw new Error('silike requires a cross-origin isolated page.');
        standby = null;
        if (system) {
            URL.revokeObjectURL(system.scriptURL);
            URL.revokeObjectURL(system.workerURL);
            if (system.bundleWorkerURL) URL.revokeObjectURL(system.bundleWorkerURL);
        }
        if (embedded && !downloading) {
            const {stored, transferBytes} = await storedSystem();
            if (!stored) await waitForStart(transferBytes);
        }
        system = await prepareSystem(showPreparation, timings?.page);
        setJitCacheScope(system.runtimeId);
        showPreparation({phase: 'warm'});
        const [runtime, state] = await Promise.all([readyRuntime(), readState()]);
        preRestore(runtime, state);
        launcher.hidden = false;
        showApps(state);
        revealHome();
        if (system.persisted === false) say(text('This browser may clear offline storage when space runs low.', '空间不足时，浏览器可能会清除离线存储。'), {long: true});
        else say('');
        file.disabled = false;
        home.locked = false;
        busy = false;
        if (timings) Object.assign(timings.page, {warm: runtime.warm, ready: stamp()});
        // Preload, compile and Liftoff-prewarm the shared root-library JIT cache while Home is idle.
        startWarmRootJit();
        const rkey = rootJitKey();
        void pruneJitCaches(rkey);
        // The shell's worker (sw.js) lets a page added to a home screen open offline; registered once Home is
        // ready so its own downloads never compete with preparation. Timed runs leave it out.
        if (!timings && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
        if (!timings) void installSamples().catch(error => console.error(error));
    } catch (error) {
        preparationError(error);
    }
}

/** The samples a site lists in samples.json, installed one by one on the first visit that reaches Home with no
 *  apps; once tried, never again, so an app the user removes stays removed. A site without the list has none. */
async function installSamples() {
    const key = 'silike.samples';
    if (localStorage.getItem(key) || catalog(await readState()).length) return;
    const response = await fetch('./samples.json', {cache: 'no-cache'}).catch(() => null);
    if (!response?.ok) return;
    const urls = await response.json().catch(() => []);
    localStorage.setItem(key, '1');
    for (const url of urls) {
        const ipa = await fetch(url).then(answer => answer.ok ? answer.blob() : null).catch(() => null);
        if (ipa) await operation('install', ipa);
    }
}

retry.addEventListener('click', () => void prepareHome());
home.locked = true;
await prepareHome();
