// End-to-end check of the silike shell hosted by LocalHostServer (desktopHost), driven through
// the Chrome DevTools Protocol with nothing but Node's built-in WebSocket (Node 22+).
//
//   node tools/e2e-boot-check.mjs [--url http://127.0.0.1:38219/] [--cdp 9333] [--timeout 300] [--shot build/e2e-home.png]
//
// Start `gradlew :app:desktopHost -Pport=38219` and a headless Chrome with
// `--remote-debugging-port=9333 --user-data-dir=<temp dir>` first. Exits 0 once the home screen
// is showing (the launcher is un-hidden by silike.js), 1 on timeout or a page error.
import {writeFileSync} from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(pair => {
    const [key, ...rest] = pair.trim().split(/\s+/);
    return [key, rest.join(' ') || true];
}));
const url = args.url ?? 'http://127.0.0.1:38219/';
const cdpPort = Number(args.cdp ?? 9333);
const timeoutSeconds = Number(args.timeout ?? 300);
const shotPath = args.shot ?? null;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function findPageTarget() {
    for (let attempt = 0; attempt < 60; ++attempt) {
        try {
            const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
            const page = list.find(target => target.type === 'page');
            if (page) return page;
        } catch {}
        await sleep(500);
    }
    throw new Error('Chrome DevTools endpoint not reachable on port ' + cdpPort);
}

const target = await findPageTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = e => reject(new Error('ws error ' + (e.message ?? ''))); });

let nextId = 0;
const pending = new Map();
ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
        const {resolve, reject} = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message}`));
        else resolve(message.result);
    } else if (message.method === 'Runtime.consoleAPICalled') {
        const text = message.params.args.map(a => a.value ?? a.description ?? '').join(' ');
        if (text.trim()) console.log(`[page:${message.params.type}] ${text.slice(0, 300)}`);
    } else if (message.method === 'Runtime.exceptionThrown') {
        const d = message.params.exceptionDetails;
        console.log(`[page:exception] ${d.text} ${d.exception?.description ?? ''}`.slice(0, 500));
    }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, {resolve, reject});
    ws.send(JSON.stringify({id, method, params}));
});
const evaluate = async expression => {
    const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: false});
    return result.result?.value;
};

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', {url});

const stateExpression = `JSON.stringify({
    href: location.href,
    isolated: crossOriginIsolated,
    stage: (document.getElementById('preparation-stage') || {}).textContent || '',
    bytes: (document.getElementById('preparation-bytes') || {}).textContent || '',
    launcherVisible: !(document.getElementById('launcher') || {hidden: true}).hidden,
    apps: [...document.querySelectorAll('#installed .app')].map(node => node.getAttribute('data-bundle')),
    status: (document.getElementById('status') || {}).textContent || '',
    error: (document.getElementById('prepare-retry') || {hidden: true}).hidden ? '' : (document.getElementById('preparation-stage') || {}).textContent || '',
})`;

const started = Date.now();
let last = '';
while ((Date.now() - started) / 1000 < timeoutSeconds) {
    await sleep(3000);
    let state;
    try {
        const raw = await evaluate(stateExpression);
        state = raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.log('evaluate failed:', error.message);
        continue;
    }
    if (!state) continue;
    const summary = `t=${Math.round((Date.now() - started) / 1000)}s isolated=${state.isolated} stage="${state.stage}" bytes="${state.bytes}" launcher=${state.launcherVisible} apps=${state.apps.length} status="${state.status}"${state.error ? ` ERROR="${state.error}"` : ''}`;
    if (summary !== last) {
        console.log(summary);
        last = summary;
    }
    if (state.error && state.stage && !state.launcherVisible && /Retry|full|Error|stopped|failed|could not.../i.test(state.error) && (Date.now() - started) > 60000) {
        console.log('preparation reported an error');
        break;
    }
    if (state.launcherVisible) {
        console.log(`HOME REACHED in ${Math.round((Date.now() - started) / 1000)}s: ${state.href} apps=${JSON.stringify(state.apps)}`);
        if (shotPath) {
            const shot = await send('Page.captureScreenshot', {format: 'png'});
            writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
            console.log('screenshot saved to ' + shotPath);
        }
        ws.close();
        process.exit(0);
    }
}
console.log('TIMEOUT waiting for the silike home screen');
ws.close();
process.exit(1);