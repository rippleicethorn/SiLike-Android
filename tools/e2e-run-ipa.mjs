// Installs and launches an IPA in the silike shell hosted by desktopHost, driven through the Chrome
// DevTools Protocol (Node 22+ built-in WebSocket, no dependencies).
//
//   node tools/e2e-run-ipa.mjs --ipa <path to .ipa> [--cdp 9333] [--url http://127.0.0.1:38219/]
//        [--install-timeout 300] [--launch-wait 25] [--shot build/out.png]
//
// Start `gradlew :app:desktopHost -Pport=38219` and a headless Chrome with
// `--remote-debugging-port=9333 --user-data-dir=<temp dir>` first. Prints page console output and
// exceptions, install progress, the app's bundle id, whether it was launched and a screenshot.
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(pair => {
    const [key, ...rest] = pair.trim().split(/\s+/);
    return [key, rest.join(' ') || true];
}));
if (!args.ipa) {
    console.error('usage: node tools/e2e-run-ipa.mjs --ipa <file.ipa> [--cdp 9333] [--url ...] [--shot out.png]');
    process.exit(2);
}
const ipaPath = resolve(args.ipa);
const cdpPort = Number(args.cdp ?? 9333);
const url = args.url ?? 'http://127.0.0.1:38219/';
const installTimeout = Number(args['install-timeout'] ?? 300);
const launchWait = Number(args['launch-wait'] ?? 25);
const shotPath = args.shot ?? null;
const existingBundle = args.bundle ?? null; // skip the install step and launch this already installed app

const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const since = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const log = (...parts) => console.log(`[${since()}]`, ...parts);

async function findPageTarget() {
    for (let attempt = 0; attempt < 60; ++attempt) {
        try {
            const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
            const page = list.find(t => t.type === 'page');
            if (page) return page;
        } catch {}
        await sleep(500);
    }
    throw new Error('Chrome DevTools endpoint not reachable on port ' + cdpPort);
}

const target = await findPageTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = e => bad(new Error('ws error ' + (e.message ?? ''))); });

let nextId = 0;
const pending = new Map();
ws.onmessage = event => {
    const m = JSON.parse(event.data);
    if (m.id && pending.has(m.id)) {
        const {resolve: res, reject} = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else res(m.result);
    } else if (m.method === 'Runtime.consoleAPICalled') {
        const text = m.params.args.map(a => a.value ?? a.description ?? '').join(' ');
        if (text.trim()) console.log(`[page:${m.params.type}] ${text.slice(0, 600)}`);
    } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        const desc = (d.exception?.description ?? d.text ?? '').split('\n').slice(0, 6).join(' | ');
        console.log(`[page:exception] ${desc}`.slice(0, 900));
    } else if (m.method === 'Log.entryAdded') {
        const e = m.params.entry;
        if (e.level === 'error' || e.level === 'warning') console.log(`[browser:${e.level}] ${e.text}`.slice(0, 500));
    } else if (args.net && m.method === 'Network.requestWillBeSent') {
        const u = m.params.request.url;
        if (!u.startsWith('http://127.0.0.1:')) console.log(`[net] ${m.params.request.method} ${u}`.slice(0, 220));
    } else if (args.net && m.method === 'Network.loadingFailed') {
        console.log(`[net:fail] ${m.params.errorText} ${m.params.type ?? ''}`);
    }
};
const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++nextId;
    pending.set(id, {resolve: res, reject: rej});
    ws.send(JSON.stringify({id, method, params}));
});
const evaluate = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise});
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description ?? ''));
    return r.result?.value;
};

const stateExpression = `JSON.stringify((() => {
    const el = id => document.getElementById(id);
    const apps = [...document.querySelectorAll('#installed .app')].map(n => ({
        bundle: n.getAttribute('data-bundle'),
        name: (n.querySelector('.app-name') || {}).textContent || '',
        disabled: n.disabled ?? !!(n.querySelector('button') || {}).disabled,
    }));
    const alertBox = el('alert');
    return {
        isolated: crossOriginIsolated,
        launcher: !(el('launcher') || {hidden: true}).hidden,
        apps,
        status: (el('status') || {}).textContent || '',
        stage: (el('preparation-stage') || {}).textContent || '',
        retryShown: !(el('prepare-retry') || {hidden: true}).hidden,
        leaveShown: !(el('leave') || {hidden: true}).hidden,
        screenShown: !(el('screen') || {hidden: true}).hidden,
        gpuShown: !(el('gpu-screen') || {hidden: true}).hidden,
        cardShown: !(el('card') || {hidden: true}).hidden,
        alertShown: !(alertBox || {hidden: true}).hidden,
        alertText: alertBox ? ((el('alert-title') || {}).textContent || '') + ' / ' + ((el('alert-text') || {}).textContent || '') : '',
    };
})())`;
const readState = async () => {
    try {
        const raw = await evaluate(stateExpression);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        log('evaluate failed:', error.message);
        return null;
    }
};
const describe = s => `launcher=${s.launcher} apps=[${s.apps.map(a => a.bundle).join(',')}] status="${s.status}" ` +
    `leave=${s.leaveShown} canvas[2d=${s.screenShown},gpu=${s.gpuShown}] card=${s.cardShown}` +
    `${s.alertShown ? ` ALERT="${s.alertText}"` : ''}${s.retryShown ? ` RETRY stage="${s.stage}"` : ''}`;
const screenshot = async path => {
    const shot = await send('Page.captureScreenshot', {format: 'png'});
    writeFileSync(path, Buffer.from(shot.data, 'base64'));
    log('screenshot saved to ' + path);
};

await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('DOM.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', {cacheDisabled: true});
await send('Page.navigate', {url});

// 1. Wait for the home screen.
let state = null;
let lastLine = '';
let homeAt = 0;
for (let i = 0; i < 120; i++) {
    await sleep(500);
    state = await readState();
    if (!state) continue;
    const line = describe(state);
    if (line !== lastLine) { log(line); lastLine = line; }
    if (state.launcher && state.apps.length > 0) { homeAt = Date.now(); break; }
}
if (!homeAt) { console.log('HOME NOT REACHED'); ws.close(); process.exit(1); }
log(`home ready (${(Date.now() - t0) / 1000}s)`);
// A brand-new profile installs the four bundled samples right after the shell appears; let that settle so
// they are not mistaken for the IPA being installed here.
if (!existingBundle || !state.apps.some(a => a.bundle === existingBundle)) {
    let prev = '', stableSince = Date.now();
    const settleEnd = Date.now() + 40000;
    while (Date.now() < settleEnd) {
        await sleep(500);
        const s = await readState();
        if (!s) continue;
        const key = s.apps.map(a => a.bundle).join(',');
        if (key !== prev) { prev = key; stableSince = Date.now(); }
        else if (Date.now() - stableSince >= 2500) { state = s; break; }
    }
    log(`samples settled: [${(state?.apps ?? []).map(a => a.bundle).join(',')}]`);
}
const before = new Set(state.apps.map(a => a.bundle));

let installed = null;
if (existingBundle && before.has(existingBundle)) {
    installed = state.apps.find(a => a.bundle === existingBundle);
    log(`already installed, skipping install: bundle=${installed.bundle} name="${installed.name}"`);
} else {
// 2. Hand the IPA to the page through its own file input (the same path as tapping "Install").
const doc = await send('DOM.getDocument', {depth: 1});
const node = await send('DOM.querySelector', {nodeId: doc.root.nodeId, selector: '#ipa'});
if (!node || !node.nodeId) throw new Error('#ipa input not found');
await send('DOM.setFileInputFiles', {files: [ipaPath], nodeId: node.nodeId});
log('submitted', ipaPath);

// 3. Wait for the new bundle to appear in the installed list.
const deadline = Date.now() + installTimeout * 1000;
let shotTaken = false;
while (Date.now() < deadline) {
    await sleep(1000);
    state = await readState();
    if (!state) continue;
    const line = describe(state);
    if (line !== lastLine) { log(line); lastLine = line; }
    const fresh = state.apps.find(a => !before.has(a.bundle));
    if (fresh && !fresh.disabled) { installed = fresh; break; }
    if (/Runtime exited|silike:|IPA:/.test(state.status)) break;
    if (state.retryShown) break;
    if (!shotTaken && Date.now() - homeAt > 8000) { shotTaken = true; await screenshot((shotPath ?? 'build/run-ipa').replace(/\.png$/, '') + '.install.png'); }
}
if (!installed) {
    console.log('INSTALL FAILED');
    if (shotPath) await screenshot(shotPath);
    ws.close();
    process.exit(1);
}
log(`INSTALLED bundle=${installed.bundle} name="${installed.name}"`);
}
await sleep(1500);
if (shotPath) await screenshot(shotPath.replace(/\.png$/, '') + '.installed.png');

// 4. Launch it by clicking its icon, then watch for a while.
const clicked = await evaluate(`(() => {
    const item = [...document.querySelectorAll('#installed .app')].find(n => n.getAttribute('data-bundle') === ${JSON.stringify(installed.bundle)});
    // The icon itself is the <button class="app">; older markup nested a button inside a container.
    const target = item && (item.matches('button') ? item : (item.querySelector('button') || item));
    if (!target) return false;
    target.click();
    return true;
})()`);
log('launch click:', clicked);
const launchEnd = Date.now() + launchWait * 1000;
let peak = {leave: false, canvas: false, card: false};
while (Date.now() < launchEnd) {
    await sleep(1000);
    state = await readState();
    if (!state) continue;
    peak.leave ||= state.leaveShown;
    peak.canvas ||= state.screenShown || state.gpuShown;
    peak.card ||= state.cardShown;
    const line = describe(state);
    if (line !== lastLine) { log(line); lastLine = line; }
}
if (shotPath) await screenshot(shotPath);
console.log('SUMMARY', JSON.stringify({bundle: installed.bundle, name: installed.name, launched: clicked, ...peak, status: state?.status ?? ''}));
ws.close();
process.exit(0);