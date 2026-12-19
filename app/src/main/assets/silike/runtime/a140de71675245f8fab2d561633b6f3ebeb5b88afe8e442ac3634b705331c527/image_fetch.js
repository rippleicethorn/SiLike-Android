// SPDX-License-Identifier: Apache-2.0
// The EROFS image's Worker (docs/web/DESIGN.md "EROFS image"): it keeps the image as one file
// of the origin's private file system (OPFS) and reads it for the runtime.
//
// - 'download' (from the page, before a boot: index.html, prepareImage): one sequential
//   fetch, a .gz URL decoded on the way, written through a synchronous access handle as
//   it arrives - nothing of the image stays in memory. "<file>.ok" marks a complete one.
// - 'open' (from the runtime, src/image_source.cpp): the runtime's reader is synchronous
//   and runs in a Worker, so it hands requests to this Worker through a mailbox in the
//   shared memory and waits on it. An answer is one synchronous read of the file,
//   straight into the runtime's memory.
//
// Earlier forms kept the image in Cache Storage. As one 1.1 GB entry it failed on an iPad
// ("Internal error"); as 1 MiB entries every read was an asynchronous lookup (0.7 ms),
// and a boot reads the same 650 blocks five times over (2026-11-21).
//
// Mailbox words (Int32Array over the heap memory):
// 0 request seq, 1 answered seq, 2 lock, 3 status, 4/5 offset, 6 address, 7 size,
// 8 size reply. The layout is src/image_source.cpp's Mailbox.

// What this Worker does and what fails, for the page's console (it logs the channel).
const channel = new BroadcastChannel('neo-image');
const say = text => channel.postMessage(text);

// The image's file name: its URL, so another ROM's image is another file.
const fileOf = url => 'image-' + url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]/g, '_');

async function imageDirectory(storage) {
  const root = await navigator.storage.getDirectory();
  return storage ? root.getDirectoryHandle(storage, {create: true}) : root;
}

async function download({url, storage, name = fileOf(url), bytes, transferBytes, encoding}) {
  const started = performance.now();
  const directory = await imageDirectory(storage);
  const response = await fetch(url, {cache: 'no-store'});
  if (!response.ok) throw new Error(`cannot reach the system image (HTTP ${response.status})`);
  const codec = encoding ?? (url.endsWith('.gz') ? 'gzip' : undefined);
  const total = Number(response.headers.get('Content-Length')) || 0;
  if (transferBytes !== undefined && total !== transferBytes) throw new Error('Unexpected image download size.');
  let wire = 0, received = 0, last = 0, storeMs = 0, downloadMs = 0;
  const counted = new TransformStream({
    transform(chunk, controller) {
      wire += chunk.byteLength;
      controller.enqueue(chunk);
      if (wire - last >= 512 << 10) {
        last = wire;
        postMessage({type: 'progress', phase: 'download', received: wire, total});
      }
    },
    flush() {
      downloadMs = performance.now() - started;
      postMessage({type: 'progress', phase: 'decode', received: wire, total});
    },
  });
  const input = response.body.pipeThrough(counted);
  const reader = (codec ? input.pipeThrough(new DecompressionStream(codec)) : input).getReader();
  const file = await (await directory.getFileHandle(name, {create: true})).createSyncAccessHandle();
  let decodeMs;
  try {
    file.truncate(0);
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      if (bytes !== undefined && received + value.length > bytes) throw new Error('Unexpected decoded image size.');
      const writeStarted = performance.now();
      for (let at = 0; at < value.length;) {
        const wrote = file.write(value.subarray(at), {at: received + at});
        if (!wrote) throw new Error(`cannot store the system image (at ${Math.round((received + at) / 2 ** 20)} MB)`);
        at += wrote;
      }
      received += value.length;
      storeMs += performance.now() - writeStarted;
    }
    decodeMs = performance.now() - started;
    if ((total && wire !== total) || (bytes !== undefined && received !== bytes)) {
      throw new Error('The system image download was incomplete.');
    }
    postMessage({type: 'progress', phase: 'store', received: wire, total});
    const flushStarted = performance.now();
    file.flush();
    storeMs += performance.now() - flushStarted;
  } finally {
    file.close();
    await reader.cancel().catch(() => {});
  }
  const marker = new TextEncoder().encode(String(received));
  const mark = await (await directory.getFileHandle(name + '.ok', {create: true})).createSyncAccessHandle();
  try {
    mark.truncate(0);
    if (mark.write(marker, {at: 0}) !== marker.length) throw new Error('Cannot mark the system image complete.');
    mark.flush();
  } finally {
    mark.close();
  }
  say(`downloaded ${name} size=${received}`);
  return {size: received, wire, downloadMs, decodeMs, storeMs, totalMs: performance.now() - started};
}

async function serve({memory, mailbox, url, storage, name = fileOf(url)}) {
  const base = mailbox >> 2;
  let file = null, total = -1;
  try {
    const directory = await imageDirectory(storage);
    await directory.getFileHandle(name + '.ok'); // absent: the image is not (all) here
    // Read-only where the browser has the mode (a second tab can then read too).
    file = await (await directory.getFileHandle(name)).createSyncAccessHandle({mode: 'read-only'});
    total = file.getSize();
    say(`open ${name} size=${total}`);
  } catch (e) {
    say('open failed: ' + e);
  }
  // Reads go straight into the runtime's memory; a browser that refuses a shared buffer
  // there gets a copy through a private one.
  let direct = true;
  const read = (offset, address, size) => {
    if (direct) {
      try { return file.read(new Uint8Array(memory.buffer, address, size), {at: offset}); } catch (e) { direct = false; }
    }
    const piece = new Uint8Array(size);
    const got = file.read(piece, {at: offset});
    new Uint8Array(memory.buffer, address, size).set(piece);
    return got;
  };
  for (let last = 0, answered = 0;;) {
    let words = new Int32Array(memory.buffer); // fresh after a memory growth
    while (Atomics.load(words, base) === last) Atomics.wait(words, base, last);
    last = Atomics.load(words, base);
    const offset = (Atomics.load(words, base + 5) >>> 0) * 4294967296 + (Atomics.load(words, base + 4) >>> 0);
    const address = Atomics.load(words, base + 6) >>> 0, size = Atomics.load(words, base + 7) >>> 0;
    const op = Atomics.load(words, base + 8);
    let status = 0;
    if (total < 0) status = -1;
    else if (!address) Atomics.store(words, base + 8, total);
    else if (offset + size > total) status = -1;
    else if (op === -2) {
      // Hardware-accelerated SHA-256 of an image extent into the 32-byte buffer at `address`.
      if (typeof crypto === 'undefined' || !crypto.subtle) status = -2;
      else {
        try {
          const piece = new Uint8Array(size);
          if (size && file.read(piece, {at: offset}) !== size) status = -1;
          else {
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', piece));
            new Uint8Array(memory.buffer, address, 32).set(digest);
          }
        } catch (e) { say('sha256 failed: ' + e); status = -2; }
      }
    } else {
      try { if (read(offset, address, size) !== size) status = -1; } catch (e) { say('read failed: ' + e); status = -1; }
    }
    if (status < 0 || answered < 3 || answered === 100 || answered === 1000) say(`request ${answered} at=${offset} size=${size} status=${status} direct=${direct}`);
    answered++;
    words = new Int32Array(memory.buffer);
    Atomics.store(words, base + 3, status);
    Atomics.store(words, base + 1, last); // the seq this answers
    Atomics.notify(words, base + 1);
  }
}

self.onmessage = ({data}) => {
  say('message ' + data.type);
  if (data.type === 'open') serve(data);
  if (data.type === 'download') {
    download(data).then(measure => postMessage({type: 'done', ...measure}),
                        e => postMessage({type: 'error', name: e.name, message: String(e.message || e)}));
  }
};
