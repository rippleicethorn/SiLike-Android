// SPDX-License-Identifier: Apache-2.0
const stateRoot = '/guest/private/var';
const catalogPath = 'installd/apps.tsv';
const bundleRoot = 'containers/Bundle/Application';
const stateName = 'state-v1';
const magic = 0x53494c31; // SIL1
const bundleMagic = 0x424c4953; // SILB (little-endian)
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function validPath(path) {
    return typeof path === 'string' && path.split('/').every(part => part && part !== '.' && part !== '..' && !part.includes('\0'));
}

function validBundleId(uuid) {
    return typeof uuid === 'string' && uuid.length > 0 && !uuid.includes('/') && !uuid.includes('..') && !uuid.includes('\0');
}

function unpack(bytes) {
    if (!bytes?.length) return {entries: [], icons: [], iconBlobs: new Map(), bundles: []};
    if (bytes.length < 8) throw new Error('The saved silike data is incomplete.');
    const header = new DataView(bytes.buffer, bytes.byteOffset, 8);
    const end = 8 + header.getUint32(4);
    if (header.getUint32(0) !== magic || end > bytes.length) throw new Error('Unrecognized silike storage format.');
    const index = JSON.parse(decoder.decode(bytes.subarray(8, end)));
    const records = Array.isArray(index) ? index : index.entries;
    let offset = end;
    const seen = new Map();
    if (!Array.isArray(records)) throw new Error('Invalid silike storage index.');
    const entries = records.map(record => {
        if (!Array.isArray(record) || !validPath(record[0])) throw new Error('Invalid path in saved silike data.');
        const [path, kind, mode, stamp, value] = record;
        const slash = path.lastIndexOf('/');
        if (seen.has(path) || (slash !== -1 && seen.get(path.slice(0, slash)) !== 'dir') ||
            !Number.isInteger(mode) || mode < 0 || mode > 0o7777 || !Number.isSafeInteger(stamp)) {
            throw new Error('Invalid path or metadata in saved silike data.');
        }
        seen.set(path, kind);
        if (kind === 'dir') return {path, kind, mode, stamp};
        if (kind === 'link' && typeof value === 'string') return {path, kind, mode, stamp, target: value};
        if (kind !== 'file' || !Number.isSafeInteger(value) || value < 0 || value > bytes.length - offset) {
            throw new Error('Invalid entry in saved silike data.');
        }
        const data = bytes.subarray(offset, offset + value);
        offset += value;
        return {path, kind, mode, stamp, data};
    });
    const icons = Array.isArray(index.icons) ? index.icons : [];
    const iconBlobs = new Map();
    if (Array.isArray(index.iconSizes)) {
        if (index.iconSizes.length !== icons.length) throw new Error('Invalid icon table in saved silike data.');
        for (let i = 0; i < icons.length; ++i) {
            const len = index.iconSizes[i];
            if (!Number.isSafeInteger(len) || len < 0 || len > bytes.length - offset) {
                throw new Error('Invalid icon payload in saved silike data.');
            }
            if (len > 0) iconBlobs.set(icons[i][0], bytes.subarray(offset, offset + len));
            offset += len;
        }
    }
    if (offset !== bytes.length) throw new Error('The saved silike data has unexpected trailing bytes.');
    const bundles = Array.isArray(index.bundles) ? index.bundles.filter(validBundleId) : [];
    return {entries, icons, iconBlobs, bundles};
}

async function directory() {
    return (await navigator.storage.getDirectory()).getDirectoryHandle('silike', {create: true});
}

async function bundlesDirectory() {
    return (await directory()).getDirectoryHandle('bundles', {create: true});
}

// A JIT cache holds Wasm that this runtime's translator made: each runtime (prepared.json's
// runtime id, a digest of its files) keeps its caches in a directory of its own under
// jit-cache, and Home removes the others (pruneJitCaches), so a fixed translator never runs
// the units an earlier one made.
let jitScope = null;

export function setJitCacheScope(runtimeId) {
    jitScope = typeof runtimeId === 'string' && /^[0-9a-f]{16,}$/.test(runtimeId) ? runtimeId.slice(0, 16) : null;
}

async function jitCacheRoot() {
    return (await directory()).getDirectoryHandle('jit-cache', {create: true});
}

async function jitCacheDirectory() {
    if (!jitScope) throw new DOMException('The runtime of the JIT cache is not known.', 'NotFoundError');
    return (await jitCacheRoot()).getDirectoryHandle(jitScope, {create: true});
}

export async function readJitCache(bundleId) {
    if (!validBundleId(bundleId)) return null;
    try {
        const dir = await jitCacheDirectory();
        const file = await (await dir.getFileHandle(`${bundleId}.jcache`)).getFile();
        return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
        if (error?.name !== 'NotFoundError') console.warn(`silike: could not read jit cache for ${bundleId}:`, error);
        return null;
    }
}

export async function writeJitCache(bundleId, bytes) {
    if (!jitScope || !validBundleId(bundleId) || !bytes?.length) return;
    const dir = await jitCacheDirectory();
    await writeFileBlob(dir, `${bundleId}.jcache`, new Blob([bytes]));
}

export async function deleteJitCache(bundleId) {
    if (!jitScope || !validBundleId(bundleId)) return;
    try {
        const dir = await jitCacheDirectory();
        await dir.removeEntry(`${bundleId}.jcache`);
    } catch (error) {
        if (error?.name !== 'NotFoundError') console.warn(`silike: could not remove jit cache for ${bundleId}:`, error);
    }
}

function validRootKey(rootKey) {
    return typeof rootKey === 'string' && /^[A-Za-z0-9._-]{8,96}$/.test(rootKey);
}

export async function readRootJitCache(rootKey) {
    if (!validRootKey(rootKey)) return null;
    try {
        const dir = await jitCacheDirectory();
        const file = await (await dir.getFileHandle(`_root-${rootKey}.jcache`)).getFile();
        return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
        if (error?.name !== 'NotFoundError') console.warn(`silike: could not read root jit cache:`, error);
        return null;
    }
}

export async function writeRootJitCache(rootKey, bytes) {
    if (!jitScope || !validRootKey(rootKey) || !bytes?.length) return;
    const dir = await jitCacheDirectory();
    await writeFileBlob(dir, `_root-${rootKey}.jcache`, new Blob([bytes]));
}

/** Removes the JIT caches of other runtimes and the root library caches of other roots. */
export async function pruneJitCaches(keepRootKey) {
    if (!jitScope) return;
    const keepName = validRootKey(keepRootKey) ? `_root-${keepRootKey}.jcache` : null;
    try {
        const top = await jitCacheRoot();
        const stale = [];
        for await (const [name] of top.entries()) if (name !== jitScope) stale.push(name);
        for (const name of stale) await top.removeEntry(name, {recursive: true}).catch(() => {});
        if (!keepName) return;
        const dir = await jitCacheDirectory();
        const roots = [];
        for await (const [name] of dir.entries()) {
            if (name.startsWith('_root-') && name.endsWith('.jcache') && name !== keepName) roots.push(name);
        }
        for (const name of roots) await dir.removeEntry(name).catch(() => {});
    } catch {}
}

function stateRev() {
    try { return localStorage.getItem('silike.stateRev') ?? '0'; } catch { return '0'; }
}

function bumpStateRev() {
    try { localStorage.setItem('silike.stateRev', String((Number(localStorage.getItem('silike.stateRev')) || 0) + 1)); } catch {}
}

export async function stateMeta() {
    const dir = await directory();
    try {
        const file = await (await dir.getFileHandle(stateName)).getFile();
        return `${file.size}:${file.lastModified}:${stateRev()}`;
    } catch (error) {
        if (error.name === 'NotFoundError') return `empty:${stateRev()}`;
        throw error;
    }
}

export async function readState() {
    const dir = await directory();
    try {
        const handle = await dir.getFileHandle(stateName);
        const file = await handle.getFile();
        const state = unpack(new Uint8Array(await file.arrayBuffer()));
        state.meta = `${file.size}:${file.lastModified}:${stateRev()}`;
        return state;
    } catch (error) {
        if (error.name === 'NotFoundError') return {...unpack(null), meta: `empty:${stateRev()}`};
        throw error;
    }
}

export function restoreState(fs, entries, bundles = []) {
    for (const entry of entries) {
        const path = `${stateRoot}/${entry.path}`;
        if (entry.kind === 'dir') fs.mkdir(path, 0o755);
        else if (entry.kind === 'link') {
            if (fs.symlink(entry.target, path) !== 0) throw new Error(`Cannot restore symbolic link ${entry.path}.`);
        } else fs.writeFile(path, entry.data);
    }
    for (const entry of entries.toReversed()) {
        if (entry.kind === 'link') continue;
        const path = `${stateRoot}/${entry.path}`;
        fs.utime(path, entry.stamp * 1000, entry.stamp * 1000);
        fs.chmod(path, entry.mode);
    }
    fs.writeFile('/bundles.txt', bundles.length ? bundles.join('\n') + '\n' : '');
}

/** Packs one installed app bundle (<UUID>/) into a SILB Blob with binary index + raw payloads. */
function packBundle(fs, uuid) {
    const base = `${stateRoot}/${bundleRoot}/${uuid}`;
    const meta = [];
    const payloads = [];
    function walk(rel) {
        const dir = rel ? `${base}/${rel}` : base;
        for (const name of fs.readdir(dir).filter(n => n !== '.' && n !== '..').sort()) {
            const childRel = rel ? `${rel}/${name}` : name;
            const full = `${base}/${childRel}`;
            const stat = fs.lstat(full);
            const mode = stat.mode & 0o7777;
            const stamp = Math.trunc(stat.mtime);
            const type = stat.mode & 0o170000;
            const pathBytes = encoder.encode(childRel);
            if (type === 0o040000) {
                meta.push({kind: 1, mode, stamp, pathBytes, size: 0});
                walk(childRel);
            } else if (type === 0o100000) {
                const bytes = fs.readFile(full);
                meta.push({kind: 2, mode, stamp, pathBytes, size: bytes.length});
                payloads.push(bytes);
            } else if (type === 0o120000) {
                const targetBytes = encoder.encode(fs.readlink(full));
                meta.push({kind: 3, mode, stamp, pathBytes, targetBytes, size: targetBytes.length});
            }
        }
    }
    walk('');
    let indexBytes = 0;
    for (const item of meta) indexBytes += 29 + item.pathBytes.length + (item.targetBytes?.length ?? 0);
    const headerAndIndex = new Uint8Array(12 + indexBytes);
    const view = new DataView(headerAndIndex.buffer);
    view.setUint32(0, bundleMagic, true);
    view.setUint32(4, meta.length, true);
    view.setUint32(8, indexBytes, true);
    let pos = 12;
    let dataOffset = 12 + indexBytes;
    for (const item of meta) {
        view.setUint8(pos, item.kind);
        view.setUint16(pos + 1, item.mode, true);
        view.setUint16(pos + 3, item.pathBytes.length, true);
        view.setBigUint64(pos + 5, BigInt(item.stamp), true);
        view.setBigUint64(pos + 13, BigInt(item.kind === 2 ? dataOffset : 0), true);
        view.setBigUint64(pos + 21, BigInt(item.size), true);
        pos += 29;
        headerAndIndex.set(item.pathBytes, pos);
        pos += item.pathBytes.length;
        if (item.targetBytes) {
            headerAndIndex.set(item.targetBytes, pos);
            pos += item.targetBytes.length;
        }
        if (item.kind === 2) dataOffset += item.size;
    }
    return new Blob([headerAndIndex, ...payloads]);
}

export function captureState(fs, icons, knownBundles = new Set()) {
    const records = [], data = [];
    const keptBundles = [];
    const newBundles = new Map();
    function capture(directory) {
        const parent = directory ? `${stateRoot}/${directory}` : stateRoot;
        for (const name of fs.readdir(parent).filter(name => name !== '.' && name !== '..').sort()) {
            const path = directory ? `${directory}/${name}` : name;
            const file = `${stateRoot}/${path}`;
            const stat = fs.lstat(file);
            const metadata = [stat.mode & 0o7777, stat.mtime];
            const type = stat.mode & 0o170000;
            if (directory === bundleRoot && type === 0o040000 && validBundleId(name)) {
                // Immutable app bundles live in OPFS (silike/bundles/<UUID>.pack), outside state-v1.
                keptBundles.push(name);
                if (!knownBundles.has(name)) newBundles.set(name, packBundle(fs, name));
                continue;
            }
            if (type === 0o040000) {
                records.push([path, 'dir', ...metadata]);
                capture(path);
            } else if (type === 0o100000) {
                const bytes = fs.readFile(file);
                records.push([path, 'file', ...metadata, bytes.length]);
                data.push(bytes);
            } else if (type === 0o120000) {
                records.push([path, 'link', ...metadata, fs.readlink(file)]);
            }
        }
    }
    capture('');
    const iconMeta = [], iconSizes = [], iconPayloads = [];
    for (const [id, info] of icons) {
        iconMeta.push([id, info.path]);
        const bytes = info.bytes?.length ? info.bytes : null;
        iconSizes.push(bytes ? bytes.length : 0);
        if (bytes) iconPayloads.push(bytes);
    }
    const index = encoder.encode(JSON.stringify({
        entries: records,
        icons: iconMeta,
        iconSizes,
        bundles: keptBundles,
    }));
    const header = new DataView(new ArrayBuffer(8));
    header.setUint32(0, magic);
    header.setUint32(4, index.length);
    return {
        stateBlob: new Blob([header, index, ...data, ...iconPayloads]),
        bundles: keptBundles,
        newBundles,
    };
}

async function writeFileBlob(dir, name, blob) {
    const handle = await dir.getFileHandle(name, {create: true});
    const writer = await handle.createWritable();
    try {
        await writer.write(blob);
        await writer.close();
    } catch (error) {
        await writer.abort().catch(() => {});
        throw error;
    }
}

export async function commitState(snapshot) {
    // 1. Write any newly installed (or migrated) app bundle packs first so state-v1 never names a missing pack.
    const bdir = await bundlesDirectory();
    if (snapshot.newBundles?.size) {
        for (const [uuid, blob] of snapshot.newBundles) {
            await writeFileBlob(bdir, `${uuid}.pack`, blob);
        }
    }
    // 2. Atomically commit the small mutable state-v1.
    await writeFileBlob(await directory(), stateName, snapshot.stateBlob);
    bumpStateRev();
    // 3. Remove orphaned packs after uninstall or upgrade.
    const keep = new Set((snapshot.bundles ?? []).map(uuid => `${uuid}.pack`));
    for await (const name of bdir.keys()) {
        if (!name.endsWith('.pack') || keep.has(name)) continue;
        for (let attempt = 0; attempt < 10; ++attempt) {
            try {
                await bdir.removeEntry(name);
                break;
            } catch (error) {
                if (attempt === 9) console.warn(`silike: could not remove old bundle pack ${name}:`, error);
                else await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
    }
}

export function catalog(state) {
    const paths = new Map(state.entries.map(entry => [entry.path, entry.data]));
    const icons = new Map(state.icons);
    const table = paths.get(catalogPath);
    if (!table) return [];
    return decoder.decode(table).trimEnd().split('\n').filter(Boolean).map(row => {
        const [id, name] = row.split('\t');
        const path = icons.get(id);
        const prefix = '/private/var/';
        const icon = state.iconBlobs?.get(id) ?? (path?.startsWith(prefix) ? paths.get(path.slice(prefix.length)) : null);
        return {id, name, icon};
    });
}
