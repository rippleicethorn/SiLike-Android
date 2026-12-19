// SPDX-License-Identifier: Apache-2.0
// OPFS reader Worker for immutable installed iOS app bundles (silike/bundles/<UUID>.pack).
// Mirrors wasm/web/image_fetch.js: synchronous reads from the Wasm pthread cross a shared
// memory mailbox and read directly into wasmMemory via SyncAccessHandle.
//
// Mailbox words (Int32Array over wasmMemory.buffer):
// 0 request seq, 1 answered seq, 2 op (1=open, 2=read, 3=closeAll), 3 status,
// 4 handle id, 5/6 offset (or size reply on open), 7 address, 8 size,
// 9 set when this Worker can serve no more (the waiting thread then gives up).
//
// A pack is read through a read-only SyncAccessHandle. Where that fails (another tab holds
// the file in a browser whose handles are all exclusive, or there are no such handles) the
// pack is read as a File snapshot instead, which takes no lock.

const decoder = new TextDecoder();

async function openBundlesDir() {
  const root = await navigator.storage.getDirectory();
  const silike = await root.getDirectoryHandle('silike', {create: true});
  return silike.getDirectoryHandle('bundles', {create: true});
}

async function serve({memory, mailbox}) {
  const base = mailbox >> 2;
  const handles = [];
  const sizes = [];
  let bundlesDir = null;
  let direct = true;

  let scratch = null;
  const readInto = (handle, offset, address, size) => {
    if (!size) return 0;
    if (handle.file) {
      const piece = new Uint8Array(new FileReaderSync().readAsArrayBuffer(handle.file.slice(offset, offset + size)));
      new Uint8Array(memory.buffer, address, piece.length).set(piece);
      return piece.length;
    }
    if (direct) {
      try {
        return handle.access.read(new Uint8Array(memory.buffer, address, size), {at: offset});
      } catch {
        direct = false;
      }
    }
    const cap = Math.min(size, 32 << 20);
    if (!scratch || scratch.byteLength < cap) scratch = new Uint8Array(Math.max(cap, 256 << 10));
    const dst = new Uint8Array(memory.buffer, address, size);
    let done = 0;
    while (done < size) {
      const n = Math.min(size - done, scratch.byteLength);
      const got = handle.access.read(scratch.subarray(0, n), {at: offset + done});
      if (got <= 0) break;
      dst.set(scratch.subarray(0, got), done);
      done += got;
    }
    return done;
  };

  for (let last = 0;;) {
    let words = new Int32Array(memory.buffer);
    while (Atomics.load(words, base) === last) Atomics.wait(words, base, last);
    last = Atomics.load(words, base);
    const op = Atomics.load(words, base + 2);
    const handleId = Atomics.load(words, base + 4);
    const offset = (Atomics.load(words, base + 6) >>> 0) * 4294967296 + (Atomics.load(words, base + 5) >>> 0);
    const address = Atomics.load(words, base + 7) >>> 0;
    const size = Atomics.load(words, base + 8) >>> 0;
    let status = 0;

    if (op === 1) {
      // Open silike/bundles/<UUID>.pack read-only.
      try {
        const nameBytes = new Uint8Array(memory.buffer, address, size).slice();
        const uuid = decoder.decode(nameBytes);
        if (!uuid || uuid.includes('/') || uuid.includes('..') || uuid.includes('\0')) {
          throw new Error('invalid bundle id');
        }
        bundlesDir ??= await openBundlesDir();
        const fileHandle = await bundlesDir.getFileHandle(`${uuid}.pack`);
        let opened;
        try {
          opened = {access: await fileHandle.createSyncAccessHandle({mode: 'read-only'})};
        } catch {
          opened = {file: await fileHandle.getFile()};
        }
        const total = opened.access ? opened.access.getSize() : opened.file.size;
        const id = handles.length;
        handles.push(opened);
        sizes.push(total);
        words = new Int32Array(memory.buffer);
        Atomics.store(words, base + 5, total >>> 0);
        Atomics.store(words, base + 6, Math.floor(total / 4294967296) | 0);
        status = id;
      } catch (e) {
        console.error('silike bundle open failed:', e);
        status = -1;
      }
    } else if (op === 2) {
      if (handleId < 0 || handleId >= handles.length || !handles[handleId] || offset + size > sizes[handleId]) {
        status = -1;
      } else {
        try {
          if (readInto(handles[handleId], offset, address, size) !== size) status = -1;
        } catch (e) {
          console.error('silike bundle read failed:', e);
          status = -1;
        }
      }
    } else if (op === 3) {
      for (let i = 0; i < handles.length; ++i) {
        try { handles[i]?.access?.close(); } catch {}
        handles[i] = null;
      }
      handles.length = 0;
      sizes.length = 0;
      scratch = null;
      status = 0;
    } else {
      status = -1;
    }

    words = new Int32Array(memory.buffer);
    Atomics.store(words, base + 3, status);
    Atomics.store(words, base + 1, last);
    Atomics.notify(words, base + 1);
  }
}

self.onmessage = ({data}) => {
  if (data.type !== 'open') return;
  serve(data).catch(error => {
    console.error('silike bundle worker stopped:', error);
    const words = new Int32Array(data.memory.buffer);
    Atomics.store(words, (data.mailbox >> 2) + 9, 1);
    Atomics.notify(words, (data.mailbox >> 2) + 1);
  });
};
