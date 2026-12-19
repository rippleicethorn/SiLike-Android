// SPDX-License-Identifier: Apache-2.0
// The home screen, in the manner of iOS and of the Android App's (android/kotlin/app/twoyi/darwin/HomeState.kt and
// Home.kt, whose layout, springs and drawing this follows): pages of app icons in a grid of four columns, a dock
// of glass, page dots. A tap opens an app out of its icon; a long press (or a right click) starts editing, where the
// icons jiggle, can be dragged to another place or into the dock, and have a badge that removes the app after an
// alert. Lengths are in units of one iPhone point: the home screen is 390 of them wide. One icon is this page's own:
// Install, which chooses an IPA; it can be moved and not removed.
//
// Layers, bottom to top: a canvas with the wallpaper, the status bar, the page dots and the grid's icons; a WebGL
// canvas with the panes of glass (glass.js), which bend what that one shows; a canvas with what is in front of the
// glass (the dock's icons, the icon a finger drags, the labels of the editing buttons); buttons over the icons for
// the keyboard and assistive technology; the card an app grows into.
import {Glass} from './glass.js';

export const INSTALL = 'app.twoyi.silike.install';
const COLUMNS = 4;
const DOCK_LIMIT = 4;
const INSTALLED_MS = 450; // how long the ring takes to open when an install is done
const ORDER_KEY = 'silike-home-order';

function hash(text) {
    let value = 0;
    for (const char of text) value = (value * 31 + char.codePointAt(0)) | 0;
    return value >>> 0;
}

function hsv(h, s, v) {
    const f = n => {
        const k = (n + h / 60) % 6;
        return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
    };
    return `rgb(${f(5)}, ${f(3)}, ${f(1)})`;
}

/** The outline of an icon: a superellipse of exponent 5, as the Android App's (Icons.kt). */
function outline(size) {
    const path = new Path2D();
    const r = size / 2;
    for (let n = 0; n < 180; ++n) {
        const angle = 2 * Math.PI * n / 180;
        const c = Math.cos(angle), s = Math.sin(angle);
        const x = r + r * Math.sign(c) * Math.abs(c) ** 0.4;
        const y = r + r * Math.sign(s) * Math.abs(s) ** 0.4;
        if (n === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
    }
    path.closePath();
    return path;
}

function surface(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
}

/** An icon made from an app's name: its first letter on a gradient of a hue from its identifier. */
function generatedIcon(id, name, size) {
    const canvas = surface(size, size);
    const g = canvas.getContext('2d');
    const hue = hash(id) % 360;
    const fill = g.createLinearGradient(0, 0, 0, size);
    fill.addColorStop(0, hsv(hue, 0.55, 0.95));
    fill.addColorStop(1, hsv((hue + 20) % 360, 0.8, 0.7));
    g.fillStyle = fill;
    g.fillRect(0, 0, size, size);
    g.fillStyle = '#fff';
    g.font = `700 ${size * 0.5}px system-ui, -apple-system, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(([...name][0] ?? '?').toUpperCase(), size / 2, size / 2 + size * 0.02);
    return canvas;
}

/** What stands for an app being installed: a blank tile. */
function blankIcon(size) {
    const canvas = surface(size, size);
    const g = canvas.getContext('2d');
    const fill = g.createLinearGradient(0, 0, 0, size);
    fill.addColorStop(0, '#f2f2f7');
    fill.addColorStop(1, '#d8d8de');
    g.fillStyle = fill;
    g.fillRect(0, 0, size, size);
    return canvas;
}

/** The icon of this page's own Install: an arrow into a tray, white on blue. */
function installIcon(size) {
    const canvas = surface(size, size);
    const g = canvas.getContext('2d');
    const fill = g.createLinearGradient(0, 0, 0, size);
    fill.addColorStop(0, '#5ab0ff');
    fill.addColorStop(1, '#1a6cf0');
    g.fillStyle = fill;
    g.fillRect(0, 0, size, size);
    const s = size / 60;
    g.strokeStyle = '#fff';
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = 4.2 * s;
    g.beginPath();
    g.moveTo(30 * s, 14 * s);
    g.lineTo(30 * s, 35 * s);
    g.moveTo(21 * s, 27 * s);
    g.lineTo(30 * s, 36 * s);
    g.lineTo(39 * s, 27 * s);
    g.stroke();
    g.beginPath();
    g.moveTo(15 * s, 34 * s);
    g.lineTo(15 * s, 42 * s);
    g.quadraticCurveTo(15 * s, 46 * s, 19 * s, 46 * s);
    g.lineTo(41 * s, 46 * s);
    g.quadraticCurveTo(45 * s, 46 * s, 45 * s, 42 * s);
    g.lineTo(45 * s, 34 * s);
    g.stroke();
    return canvas;
}

const spring = (w, t) => 1 - (1 + w * t) * Math.exp(-w * t);

export class Home {
    /**
     * `elements`: {launcher, behind, glass, front, layers, dim, list, card, cardIcon, cardFill, screen, empty}.
     * `listener`: {launch(id), remove(id), add(), arranged()}.
     */
    constructor(elements, listener) {
        Object.assign(this, elements);
        this.listener = listener;
        this.chinese = (navigator.language ?? '').toLowerCase().startsWith('zh');
        this.glassPanes = new Glass(this.glass);
        this.items = new Map();
        this.grid = [];
        this.dock = [];
        this.width = 0;
        this.height = 0;
        this.u = 0;
        this.scroll = 0;
        this.scrollTarget = 0;
        this.editing = false;
        this.doneShown = 0;
        this.locked = false;
        this.drag = null;
        this.opened = null;
        this.open = 0;
        this.openTall = 0;
        this.frameRequested = false;
        this.dirty = true;
        this.lastFrame = performance.now();
        this.touching = null; // the pointer that is down on home
        this.wheel = 0;
        this.wheelTurned = 0;
        this.contexts = {behind: this.behind.getContext('2d'), front: this.front.getContext('2d')};
        this.longPress = 0;
        const saved = (() => {
            try { return JSON.parse(localStorage.getItem(ORDER_KEY)) ?? {}; } catch { return {}; }
        })();
        this.saved = {grid: Array.isArray(saved.grid) ? saved.grid : [], dock: Array.isArray(saved.dock) ? saved.dock : [INSTALL]};
        new ResizeObserver(() => this.measure()).observe(this.launcher);
        for (const [name, handler] of [['pointerdown', this.down], ['pointermove', this.move], ['pointerup', this.up],
            ['pointercancel', this.up], ['contextmenu', this.context], ['wheel', this.scrolled]]) {
            this.launcher.addEventListener(name, handler.bind(this), name === 'wheel' ? {passive: false} : undefined);
        }
        setInterval(() => this.invalidate(), 15_000); // the clock in the status bar
        this.measure();
    }

    text(english, chinese) { return this.chinese ? chinese : english; }

    // --- the apps ---

    /** The apps to show: [{id, name, icon (a promise of a Blob, or null)}]; the order is the page's own, saved. */
    update(apps) {
        const listed = new Set([INSTALL, ...apps.map(app => app.id)]);
        for (const [id, item] of this.items) {
            if (!listed.has(id) && !item.placeholder) {
                item.button?.parentElement.remove();
                this.items.delete(id);
            }
        }
        const builtin = {id: INSTALL, name: this.text('Install', '安装'), builtin: true};
        const pending = this.grid.find(item => item.placeholder);
        for (const app of [builtin, ...apps]) {
            let item = this.items.get(app.id);
            if (!item) {
                item = {id: app.id, name: app.name, builtin: Boolean(app.builtin), x: 0, y: 0, placed: false,
                    phase: Math.random() * Math.PI * 2, source: null, masked: null, image: null};
                if (pending) { // in the place its install had, out of the opening ring
                    item.x = pending.x;
                    item.y = pending.y;
                    item.placed = true;
                    item.installed = performance.now();
                    if (pending.source) item.source = pending.source;
                }
                this.items.set(app.id, item);
                this.button(item);
            }
            item.name = app.name;
            item.removing = false;
            if (item.button) item.button.querySelector('.app-name').textContent = app.name;
            if (app.icon && !item.image) this.loadIcon(item, app.icon);
        }
        if (pending) this.items.delete(pending.id);
        const order = this.order();
        const placed = new Set([...order.grid, ...order.dock]);
        const fresh = [...this.items.values()].filter(item => !placed.has(item.id) && !item.placeholder);
        this.dock = order.dock.map(id => this.items.get(id)).filter(Boolean);
        this.grid = order.grid.map(id => this.items.get(id)).filter(Boolean);
        this.grid.push(...fresh); // where an install's tile was: that is the last place
        for (const item of this.dock) item.dock = true;
        for (const item of this.grid) item.dock = false;
        this.empty.hidden = apps.length !== 0;
        this.save();
        this.prepare();
        this.invalidate();
    }

    order() {
        const ids = new Set(this.items.keys());
        const dock = this.saved.dock.filter(id => ids.has(id)).slice(0, DOCK_LIMIT);
        const grid = this.saved.grid.filter(id => ids.has(id) && !dock.includes(id));
        if (this.grid.length || this.dock.length) { // what is on screen is newer than what was saved
            return {grid: this.grid.filter(item => ids.has(item.id)).map(item => item.id), dock: this.dock.map(item => item.id)};
        }
        return {grid, dock};
    }

    save() {
        this.saved = {grid: this.grid.filter(item => !item.placeholder).map(item => item.id), dock: this.dock.map(item => item.id)};
        try { localStorage.setItem(ORDER_KEY, JSON.stringify(this.saved)); } catch { /* the order is a nicety */ }
    }

    /** An app is being installed: a blank tile at the end of the grid until it is there. */
    installing(on) {
        const old = this.grid.find(item => item.placeholder);
        if (on && !old) {
            const item = {id: `placeholder-${Date.now()}`, name: '', placeholder: true, x: 0, y: 0, placed: false,
                phase: Math.random() * Math.PI * 2, install: {stage: 'waiting', target: 0, shown: 0}};
            this.items.set(item.id, item);
            this.grid.push(item);
            this.prepare();
            if (this.u) this.scrollTarget = Math.floor((this.grid.length - 1) / this.perPage()) * this.width;
        } else if (!on && old) {
            this.grid.splice(this.grid.indexOf(old), 1);
            this.items.delete(old.id);
        }
        this.invalidate();
    }

    /**
     * How far the install is, as the Android App weighs it (Installs.kt): 'waiting' (nothing yet), 'loading' (the IPA
     * is read: the first 15%), 'installing' (it is unpacked: the rest). `progress` is of the stage, 0 to 1.
     */
    installProgress(stage, progress = 0) {
        const install = this.grid.find(item => item.placeholder)?.install;
        if (!install) return;
        install.stage = stage;
        const loading = 0.15;
        install.target = Math.max(install.target, stage === 'waiting' ? 0
            : stage === 'loading' ? loading * progress : loading + (1 - loading) * progress);
        this.invalidate();
    }

    /** The installing app's own icon, once its bundle has it: the blank tile becomes it, as on iOS. */
    installIcon(blob) {
        const item = this.grid.find(item => item.placeholder);
        if (!item || !blob) return;
        const image = new Image();
        const url = URL.createObjectURL(blob);
        image.onload = () => {
            URL.revokeObjectURL(url);
            if (this.items.get(item.id) !== item) return;
            item.source = image;
            this.prepare();
            this.invalidate();
        };
        image.onerror = () => URL.revokeObjectURL(url);
        image.src = url;
    }

    /** An app is on its way out (its removal runs): it is drawn faint. */
    removing(id) {
        const item = this.items.get(id);
        if (item) item.removing = true;
        this.invalidate();
    }

    async loadIcon(item, icon) {
        const image = new Image();
        image.alt = '';
        item.image = image;
        let blob;
        try {
            blob = await icon;
        } catch (error) {
            console.warn('Could not render app icon.', error);
            return;
        }
        const url = URL.createObjectURL(blob);
        image.onload = () => {
            URL.revokeObjectURL(url);
            if (this.items.get(item.id) !== item) return;
            item.source = image;
            item.masked = null;
            this.prepare();
            this.invalidate();
        };
        image.onerror = () => { URL.revokeObjectURL(url); image.remove(); };
        image.src = url;
        item.button?.querySelector('.icon').append(image);
    }

    /** The button over an icon: what the keyboard focuses and assistive technology reads. */
    button(item) {
        const entry = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = item.builtin ? 'app builtin' : 'app';
        if (item.builtin) button.id = 'install';
        else button.dataset.bundle = item.id;
        const icon = document.createElement('span');
        icon.className = 'icon';
        icon.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'app-name';
        name.textContent = item.name;
        button.append(icon, name);
        button.addEventListener('click', () => this.activate(item));
        button.addEventListener('focus', () => {
            if (item.dock || !this.u) return;
            const page = Math.floor(this.grid.indexOf(item) / this.perPage());
            if (page >= 0) this.turnTo(page);
        });
        entry.append(button);
        this.list.append(entry);
        item.button = button;
    }

    // --- layout ---

    measure() {
        const box = this.launcher.getBoundingClientRect();
        const w = box.width, h = box.height;
        const ratio = window.devicePixelRatio || 1;
        if (!w || !h || (w === this.width && h === this.height && ratio === this.ratio)) return;
        const page = this.width ? Math.round(this.scrollTarget / this.width) : 0;
        this.width = w;
        this.height = h;
        this.ratio = ratio;
        const u = this.u = w / 390;
        this.icon = Math.round(60 * u);
        this.outline = outline(this.icon);
        this.marginX = 27 * u;
        this.pitchX = (w - 2 * this.marginX - this.icon) / (COLUMNS - 1);
        this.pitchY = 88 * u;
        this.topInset = 47 * u;
        this.top = this.topInset + 30 * u;
        this.dockRect = {x: 12 * u, y: h - 12 * u - 96 * u, width: w - 24 * u, height: 96 * u};
        this.dotsY = this.dockRect.y - 22 * u;
        this.rows = Math.max(1, Math.min(6, Math.floor((this.dotsY - 12 * u - this.top) / this.pitchY)));
        this.doneRect = {x: w - 16 * u - 66 * u, y: this.topInset + 2 * u, width: 66 * u, height: 32 * u};
        this.plusRect = {x: 16 * u, y: this.doneRect.y, width: 44 * u, height: 32 * u};
        this.corner = (parseFloat(getComputedStyle(this.launcher).getPropertyValue('--display-corner')) || 0) * u;
        for (const canvas of [this.behind, this.glass, this.front]) {
            canvas.width = Math.round(w * ratio);
            canvas.height = Math.round(h * ratio);
        }
        this.scroll = this.scrollTarget = Math.min(page, this.pages() - 1) * w;
        // The wallpaper: this page's own, drawn small and scaled up, so it is soft everywhere (the Android App's).
        const small = surface(w / 8, h / 8);
        const g = small.getContext('2d');
        const sw = small.width, sh = small.height;
        const fill = g.createLinearGradient(0, 0, 0, sh);
        fill.addColorStop(0, '#16225c');
        fill.addColorStop(0.55, '#5b3a9e');
        fill.addColorStop(1, '#e27a5f');
        g.fillStyle = fill;
        g.fillRect(0, 0, sw, sh);
        for (const [x, y, r, color] of [[0.15, 0.22, 0.75, '56, 198, 192, 0.6'], [0.95, 0.55, 0.65, '255, 111, 168, 0.6'],
            [0.25, 0.98, 0.70, '255, 200, 87, 0.5']]) {
            const light = g.createRadialGradient(x * sw, y * sh, 0, x * sw, y * sh, r * sw);
            light.addColorStop(0, `rgba(${color})`);
            light.addColorStop(1, `rgba(${color.replace(/[\d.]+$/, '0')})`);
            g.fillStyle = light;
            g.fillRect(0, 0, sw, sh);
        }
        this.wallpaper = surface(w * ratio, h * ratio);
        const wg = this.wallpaper.getContext('2d');
        wg.imageSmoothingQuality = 'high';
        wg.drawImage(small, 0, 0, this.wallpaper.width, this.wallpaper.height);
        for (const item of this.items.values()) item.masked = null;
        this.prepare();
        this.layout(false, 0);
        this.invalidate();
    }

    /** What each item is drawn with at the current size. */
    prepare() {
        if (!this.u) return;
        const size = Math.round(this.icon * this.ratio);
        const font = `400 ${12 * this.u}px system-ui, -apple-system, sans-serif`;
        const measure = this.contexts.front;
        measure.font = font;
        for (const item of this.items.values()) {
            if (!item.source) {
                if (item.builtin) item.source = installIcon(180);
                else if (item.placeholder) item.source = blankIcon(180);
            }
            const source = item.source ?? (item.generated ??= generatedIcon(item.id, item.name, 180));
            if (!item.masked || item.masked.width !== size || item.maskedFrom !== source) {
                const canvas = surface(size, size);
                const g = canvas.getContext('2d');
                g.scale(size / this.icon, size / this.icon);
                g.clip(this.outline);
                g.imageSmoothingQuality = 'high';
                g.drawImage(source, 0, 0, this.icon, this.icon);
                item.masked = canvas;
                item.maskedFrom = source;
            }
            let label = item.name;
            if (measure.measureText(label).width > 78 * this.u) {
                const chars = [...label];
                while (chars.length && measure.measureText(chars.join('') + '…').width > 78 * this.u) chars.pop();
                label = chars.join('') + '…';
            }
            item.label = label;
        }
    }

    perPage() { return COLUMNS * this.rows; }

    // While an icon is dragged there is room for it after the last one.
    pages() { return Math.max(1, Math.ceil((this.grid.length + (this.drag ? 1 : 0)) / this.perPage())); }

    /** Moves every icon toward its place (at once when not animated). true: some are still on their way. */
    layout(animated, dt) {
        let moving = false;
        const rate = animated ? 1 - Math.exp(-dt * 16) : 1;
        for (const [n, item] of this.grid.entries()) {
            const page = Math.floor(n / this.perPage()), k = n % this.perPage();
            const x = page * this.width + this.marginX + this.icon / 2 + (k % COLUMNS) * this.pitchX;
            if (this.settle(item, x, this.top + this.icon / 2 + Math.floor(k / COLUMNS) * this.pitchY, rate)) moving = true;
        }
        for (const [n, item] of this.dock.entries()) {
            const x = this.width / 2 + (n - (this.dock.length - 1) / 2) * this.pitchX;
            if (this.settle(item, x, this.dockRect.y + this.dockRect.height / 2, rate)) moving = true;
        }
        return moving;
    }

    settle(item, x, y, rate) {
        if (item === this.drag) return false;
        if (!item.placed) {
            Object.assign(item, {x, y, placed: true});
            return false;
        }
        const dx = x - item.x, dy = y - item.y;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
            item.x = x;
            item.y = y;
            return false;
        }
        item.x += dx * rate;
        item.y += dy * rate;
        return true;
    }

    screenX(item) { return item.dock ? item.x : item.x - this.scroll; }

    turnTo(page) {
        this.scrollTarget = Math.max(0, Math.min(this.pages() - 1, page)) * this.width;
        this.invalidate();
    }

    // --- the frame loop ---

    /** Something changed: draw again at the next frame. */
    invalidate() {
        this.dirty = true;
        this.requestFrame();
    }

    requestFrame() {
        if (this.frameRequested) return;
        this.frameRequested = true;
        requestAnimationFrame(now => this.step(now));
    }

    step(now) {
        this.frameRequested = false;
        if (!this.u) return;
        const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
        this.lastFrame = now;
        let more = this.editing;
        if (!this.paging) {
            const d = this.scrollTarget - this.scroll;
            if (Math.abs(d) > 0.5) {
                this.scroll += d * (1 - Math.exp(-dt * 14));
                more = true;
            } else this.scroll = this.scrollTarget;
        }
        // A dragged icon held at an edge turns the page.
        if (this.drag && this.edge && now - this.edgeSince > 650) {
            const page = Math.round(this.scrollTarget / this.width) + this.edge;
            if (page >= 0 && page < this.pages()) this.scrollTarget = page * this.width;
            this.edgeSince = now;
            this.hover(this.dragX, this.dragY);
        }
        if (this.layout(true, dt)) more = true;
        const done = this.editing ? 1 : 0;
        if (Math.abs(this.doneShown - done) > 0.01) {
            this.doneShown += (done - this.doneShown) * (1 - Math.exp(-dt * 18));
            more = true;
        } else this.doneShown = done;
        for (const item of this.items.values()) {
            const install = item.install;
            if (install) {
                if (Math.abs(install.target - install.shown) > 0.002) {
                    install.shown += (install.target - install.shown) * (1 - Math.exp(-dt * 12));
                    more = true;
                } else install.shown = install.target;
            }
            if (item.installed) {
                if (now - item.installed >= INSTALLED_MS) item.installed = 0;
                else more = true;
            }
        }
        // While only the card of an opening or closing app moves, home is not drawn again: it is a picture that is
        // blurred and darkened behind the card.
        const card = this.opened ? this.animateCard(now) : false;
        if ((more || this.dirty) && this.open < 0.999) this.draw(now);
        this.dirty = false;
        this.place();
        if (more || card) this.requestFrame();
    }

    /**
     * As iOS's home screen does it (the Android App's measurements of iOS 27 in the Simulator): the card's width and
     * height each follow a critically damped spring, 1 - (1 + wt)e^-wt, with w = 24 and 21.5 a second when opening,
     * 21.8 and 26.2 when closing. The animation's own time goes on by what a frame took, by no more than three frames'.
     */
    animateCard(now) {
        const gap = now - this.openFrame;
        this.openFrame = now;
        if (this.openFrames++ > 0) this.openTime += Math.min(gap, 48) / 1000;
        const t = this.openTime;
        let more = true;
        if (this.held) {
            this.open = this.openTall = 1;
            more = false;
        } else if (this.opening) {
            this.open = spring(24, t);
            this.openTall = spring(21.5, t);
            if (t >= 0.36) {
                this.held = true;
                this.open = this.openTall = 1;
                const after = this.afterOpen;
                this.afterOpen = null;
                after?.(true);
            }
        } else {
            this.open = 1 - spring(21.8, t);
            this.openTall = 1 - spring(26.2, t);
            if (t >= 0.45) {
                this.opened = null;
                this.open = this.openTall = 0;
                this.card.hidden = true;
                this.layers.style.filter = '';
                this.dim.style.opacity = 0;
                const after = this.afterClose;
                this.afterClose = null;
                after?.();
                this.dirty = true;
                return true;
            }
        }
        this.drawCard();
        return more;
    }

    /** Opens an app out of its icon; resolves when the icon has grown to the whole screen. */
    /**
     * An app opens: its card grows from its icon. Resolves with whether the app now has the whole display (not when
     * it was left before the card got there). Home is measured here if it has not been yet: an icon can be chosen
     * (by a key, or a script) before the first report of home's size, and without a card the app, which is drawn
     * in it, would run unseen.
     */
    openApp(id) {
        if (!this.u) this.measure();
        const item = this.items.get(id);
        if (!item || !this.u) {
            console.warn(`silike: no card for ${id} (${item ? 'home has no size' : 'no such icon'})`);
            return Promise.resolve(true);
        }
        this.endEditing();
        this.opened = item;
        this.opening = true;
        this.held = false;
        this.openTime = 0;
        this.openFrames = 0;
        this.openFrame = performance.now();
        this.cardIcon.width = item.masked?.width ?? 1;
        this.cardIcon.height = item.masked?.height ?? 1;
        const source = item.source ?? item.generated;
        if (source) this.cardIcon.getContext('2d').drawImage(source, 0, 0, this.cardIcon.width, this.cardIcon.height);
        this.card.hidden = false;
        this.drawCard();
        this.invalidate();
        return new Promise(resolve => { this.afterOpen = resolve; });
    }

    /** The app has been left: it shrinks back into its icon, showing what it showed last. Resolves when it is there. */
    closeApp() {
        if (!this.opened) return Promise.resolve();
        if (!this.opening && !this.held) return new Promise(resolve => { const before = this.afterClose; this.afterClose = () => { before?.(); resolve(); }; });
        this.afterOpen?.(false);
        this.afterOpen = null;
        this.opening = false;
        this.held = false;
        this.openTime = 0;
        this.openFrames = 0;
        this.openFrame = performance.now();
        this.dirty = true;
        this.invalidate();
        return new Promise(resolve => { this.afterClose = resolve; });
    }

    /**
     * The card an app is between its icon and the whole screen. Its corners are round all the way (the icon's at one
     * end, the display's at the other); opening, the icon gives way to the app in the first quarter of the way;
     * closing, the card shows the app as it was left and gives way to the icon between two fifths and one fifth.
     */
    drawCard() {
        const item = this.opened;
        if (!item) return;
        const wide = this.open, tall = this.openTall, icon = this.icon;
        const sx = this.screenX(item), sy = item.y;
        const left = (sx - icon / 2) * (1 - wide), right = sx + icon / 2 + (this.width - (sx + icon / 2)) * wide;
        const top = (sy - icon / 2) * (1 - tall), bottom = sy + icon / 2 + (this.height - (sy + icon / 2)) * tall;
        const style = this.card.style;
        if (this.held) { // the whole display, whatever its size becomes
            Object.assign(style, {left: '0', top: '0', width: '100%', height: '100%', borderRadius: `${this.corner}px`});
            return;
        }
        style.left = `${left}px`;
        style.top = `${top}px`;
        style.width = `${right - left}px`;
        style.height = `${bottom - top}px`;
        style.borderRadius = `${icon * 0.225 + (this.corner - icon * 0.225) * wide}px`;
        const content = this.opening || this.held ? Math.min(1, wide / 0.25) : Math.min(1, Math.max(0, (wide - 0.2) / 0.2));
        this.cardIcon.style.opacity = content < 1 ? 1 : 0;
        this.cardFill.style.opacity = content;
        this.screen.style.opacity = content;
        if (this.gpuScreen) this.gpuScreen.style.opacity = content;
        // Behind it the home screen blurs and darkens, as on iOS.
        this.layers.style.filter = wide > 0.01 ? `blur(${18 * this.u * wide}px)` : '';
        this.dim.style.opacity = 0.55 * wide;
    }

    // --- drawing ---

    draw(now) {
        const g = this.contexts.behind, f = this.contexts.front;
        const ratio = this.ratio, u = this.u, w = this.width;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.drawImage(this.wallpaper, 0, 0);
        g.setTransform(ratio, 0, 0, ratio, 0, 0);
        this.drawStatus(g);
        const pages = this.pages();
        if (pages > 1) {
            const current = this.scroll / w;
            for (let n = 0; n < pages; ++n) {
                g.fillStyle = `rgba(255, 255, 255, ${0.4 + 0.6 * Math.max(0, 1 - Math.abs(current - n))})`;
                g.beginPath();
                g.arc(w / 2 + (n - (pages - 1) / 2) * 16 * u, this.dotsY, 3.5 * u, 0, Math.PI * 2);
                g.fill();
            }
        }
        for (const item of this.grid) {
            const sx = item.x - this.scroll;
            if (item !== this.drag && item !== this.opened && sx > -this.icon && sx < w + this.icon) this.drawItem(g, item, sx, item.y, 1, now);
        }
        // The glass, over what is behind it.
        const done = this.doneShown;
        const capsule = (rect, alpha) => ({...rect, radius: rect.height / 2, blur: 2 * u, refractionHeight: 8 * u,
            refractionAmount: 16 * u, chromatic: true, tint: [1, 1, 1, 0.16], alpha, scale: 0.7 + 0.3 * done});
        const panes = [{...this.dockRect, radius: 34 * u, blur: 3 * u, refractionHeight: 18 * u, refractionAmount: 36 * u,
            chromatic: true, tint: [1, 1, 1, 0.12], alpha: 1, scale: 1}];
        if (done > 0.001) panes.push(capsule(this.doneRect, done), capsule(this.plusRect, done));
        const drawn = this.glassPanes.draw(this.behind, panes, ratio);
        f.setTransform(1, 0, 0, 1, 0, 0);
        f.clearRect(0, 0, this.front.width, this.front.height);
        f.setTransform(ratio, 0, 0, ratio, 0, 0);
        if (!drawn) for (const pane of panes) this.drawPlainPane(f, pane); // before WebGL 2: the tint alone, frosted
        for (const item of this.dock) if (item !== this.drag && item !== this.opened) this.drawItem(f, item, item.x, item.y, 1, now);
        if (done > 0.001) {
            f.save();
            f.globalAlpha = done;
            const at = (rect, draw) => {
                f.save();
                f.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
                f.scale(0.7 + 0.3 * done, 0.7 + 0.3 * done);
                draw();
                f.restore();
            };
            at(this.doneRect, () => {
                f.fillStyle = '#fff';
                f.font = `600 ${15 * u}px system-ui, -apple-system, sans-serif`;
                f.textAlign = 'center';
                f.textBaseline = 'middle';
                f.fillText(this.text('Done', '完成'), 0, 0);
            });
            at(this.plusRect, () => {
                const arm = 7.5 * u;
                f.strokeStyle = '#fff';
                f.lineWidth = 2.2 * u;
                f.lineCap = 'round';
                f.beginPath();
                f.moveTo(-arm, 0);
                f.lineTo(arm, 0);
                f.moveTo(0, -arm);
                f.lineTo(0, arm);
                f.stroke();
            });
            f.restore();
        }
        if (this.drag) this.drawItem(f, this.drag, this.dragX, this.dragY, 0.92, now);
    }

    drawPlainPane(g, pane) {
        g.save();
        g.globalAlpha = pane.alpha;
        const s = pane.scale ?? 1;
        g.translate(pane.x + pane.width / 2, pane.y + pane.height / 2);
        g.scale(s, s);
        g.beginPath();
        g.roundRect(-pane.width / 2, -pane.height / 2, pane.width, pane.height, Math.min(pane.radius, pane.height / 2));
        g.fillStyle = 'rgba(255, 255, 255, 0.28)';
        g.fill();
        g.restore();
    }

    /** The status bar: the time at the leading side; signal, Wi-Fi and battery at the trailing side. */
    drawStatus(g) {
        const u = this.u, w = this.width, y = 25 * u;
        const parts = new Intl.DateTimeFormat(navigator.language, {hour: 'numeric', minute: '2-digit'}).formatToParts(new Date());
        const time = parts.filter(part => part.type !== 'dayPeriod').map(part => part.value).join('').trim();
        g.fillStyle = '#fff';
        g.font = `600 ${17 * u}px system-ui, -apple-system, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(time, 64 * u, y + u);
        let x = w - 30 * u;
        // Battery.
        g.globalAlpha = 0.4;
        g.beginPath();
        g.roundRect(x - 24.5 * u, y - 6 * u, 24.5 * u, 12 * u, 3.8 * u);
        g.lineWidth = u;
        g.strokeStyle = '#fff';
        g.stroke();
        g.beginPath();
        g.roundRect(x + 1.2 * u, y - 2 * u, 1.6 * u, 4 * u, [0, u, u, 0]);
        g.fill();
        g.globalAlpha = 1;
        g.beginPath();
        g.roundRect(x - 22.5 * u, y - 4 * u, 18 * u, 8 * u, 2.2 * u);
        g.fill();
        // Wi-Fi: a fan of three filled quarter rings about one centre, the innermost a wedge, as iOS draws it. It
        // stands on the signal's foot and is 10.8 points tall, as the bars and the battery are about; its half width
        // is 10.8 sin 45°, 7.6 points. It keeps about 5 points from the battery, and the signal as much from it.
        x -= 24.5 * u + 5 * u + 7.6 * u;
        const foot = y + 5.5 * u;
        g.lineJoin = 'round';
        g.lineWidth = 0.6 * u; // rounds the sectors' corners a little
        g.strokeStyle = '#fff';
        for (const [inner, outer] of [[0, 3.4], [4.9, 7.1], [8.6, 10.5]]) {
            g.beginPath();
            g.arc(x, foot, outer * u, -Math.PI * 0.75, -Math.PI * 0.25);
            if (inner) g.arc(x, foot, inner * u, -Math.PI * 0.25, -Math.PI * 0.75, true);
            else g.lineTo(x, foot);
            g.closePath();
            g.fill();
            g.stroke();
        }
        x -= 7.6 * u + 5 * u + 9.6 * u;
        // Signal: four bars, from 8 points before x to 9.6 after it.
        for (let n = 0; n < 4; ++n) {
            const h = (4 + n * 2.6) * u;
            g.beginPath();
            g.roundRect(x + n * 4.8 * u - 8 * u, y + 5.5 * u - h, 3.2 * u, h, 0.9 * u);
            g.fill();
        }
    }

    drawItem(g, item, x, y, alpha, now) {
        const picture = item.masked;
        if (!picture) return;
        const icon = this.icon, u = this.u;
        g.save();
        g.translate(x, y);
        if (item === this.drag) g.scale(1.14, 1.14);
        else if (this.editing) g.rotate(2.1 * Math.PI / 180 * Math.sin(now / 1000 * 2 * Math.PI / 0.27 + item.phase));
        g.globalAlpha = alpha * (item.removing ? 0.4 : 1);
        g.drawImage(picture, -icon / 2, -icon / 2, icon, icon);
        if (item === this.pressed && !this.editing && !this.moved) {
            g.translate(-icon / 2, -icon / 2);
            g.fillStyle = 'rgba(0, 0, 0, 0.3)';
            g.fill(this.outline);
            g.translate(icon / 2, icon / 2);
        }
        if (item.placeholder || item.installed) this.drawInstalling(g, item, now);
        if (!item.dock && item !== this.drag) {
            g.font = `400 ${12 * u}px system-ui, -apple-system, sans-serif`;
            g.textAlign = 'center';
            g.textBaseline = 'alphabetic';
            g.fillStyle = '#fff';
            g.shadowColor = 'rgba(0, 0, 0, 0.4)';
            g.shadowBlur = 3 * u * this.ratio;
            g.shadowOffsetY = u * this.ratio;
            const stage = item.install?.stage;
            const label = !item.placeholder ? item.label : stage === 'installing' ? this.text('Installing…', '正在安装…')
                : stage === 'loading' ? this.text('Loading…', '正在载入…') : this.text('Waiting…', '正在等待…');
            g.fillText(label, 0, icon / 2 + 17 * u);
            g.shadowColor = 'transparent';
        }
        if (this.editing && item !== this.drag && !item.builtin && !item.placeholder && !item.removing) {
            // The badge that removes the app.
            const bx = -icon / 2 + 2 * u, by = -icon / 2 + 2 * u;
            g.fillStyle = 'rgba(209, 209, 214, 0.94)';
            g.beginPath();
            g.arc(bx, by, 11 * u, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = '#3a3a3c';
            g.beginPath();
            g.roundRect(bx - 5.5 * u, by - u, 11 * u, 2 * u, u);
            g.fill();
        }
        g.restore();
    }

    /**
     * The shade over an icon whose app is being installed, as the Android App draws it after iOS: a translucent
     * black over the icon; a clear ring 0.32 to 0.285 of the icon's width from the centre, and in it a pie of 0.255
     * that uncovers the icon clockwise from the top as the install goes on. When the app is there, the ring opens out
     * past the corners.
     */
    drawInstalling(g, item, now) {
        const icon = this.icon, half = icon / 2;
        const t = item.installed ? Math.min(1, (now - item.installed) / INSTALLED_MS) : 0;
        const ease = 1 - (1 - t) ** 3;
        const outer = icon * 0.32, inner = icon * 0.285;
        const layer = this.shade ??= surface(1, 1);
        const size = Math.round(icon * this.ratio);
        if (layer.width !== size) layer.width = layer.height = size;
        const s = layer.getContext('2d');
        s.setTransform(1, 0, 0, 1, 0, 0);
        s.clearRect(0, 0, size, size);
        s.scale(size / icon, size / icon);
        s.fillStyle = `rgba(0, 0, 0, ${0.52 * (1 - ease)})`;
        s.fill(this.outline);
        s.globalCompositeOperation = 'destination-out';
        s.translate(half, half);
        if (t > 0) {
            s.beginPath();
            s.arc(0, 0, outer + (icon * 0.75 - outer) * ease, 0, Math.PI * 2);
            s.fill();
        } else {
            s.lineWidth = outer - inner;
            s.beginPath();
            s.arc(0, 0, (outer + inner) / 2, 0, Math.PI * 2);
            s.stroke();
            const sweep = 2 * Math.PI * (item.install?.shown ?? 0);
            if (sweep > 0.01) {
                s.beginPath();
                s.moveTo(0, 0);
                s.arc(0, 0, icon * 0.255, -Math.PI / 2, sweep - Math.PI / 2);
                s.closePath();
                s.fill();
            }
        }
        s.globalCompositeOperation = 'source-over';
        g.drawImage(layer, -half, -half, icon, icon);
    }

    /** The buttons over the icons follow them. */
    place() {
        const half = this.icon / 2 + 8 * this.u;
        for (const item of this.items.values()) {
            const button = item.button;
            if (!button) continue;
            const x = item === this.drag ? this.dragX : this.screenX(item), y = item === this.drag ? this.dragY : item.y;
            const key = `${Math.round(x)},${Math.round(y)},${Math.round(half)}`;
            if (button.dataset.at === key) continue;
            button.dataset.at = key;
            Object.assign(button.style, {left: `${x - half}px`, top: `${y - half}px`, width: `${2 * half}px`, height: `${2 * half}px`});
        }
    }

    // --- touches ---

    hit(x, y) {
        for (const item of [...this.dock, ...this.grid]) {
            if (Math.abs(x - this.screenX(item)) < this.icon / 2 + 8 * this.u && y > item.y - this.icon / 2 - 8 * this.u &&
                y < item.y + this.icon / 2 + (item.dock ? 8 : 22) * this.u) return item;
        }
        return null;
    }

    badge(x, y) {
        for (const item of [...this.dock, ...this.grid]) {
            if (item.builtin || item.placeholder || item.removing) continue;
            if (Math.hypot(x - (this.screenX(item) - this.icon / 2 + 2 * this.u), y - (item.y - this.icon / 2 + 2 * this.u)) < 17 * this.u) return item;
        }
        return null;
    }

    /** Past the first or the last page the pages follow the finger less and less. */
    rubber(value) {
        const w = this.width, last = (this.pages() - 1) * w;
        const band = over => (1 - 1 / (over * 0.55 / w + 1)) * w;
        if (value < 0) return -band(-value);
        if (value > last) return last + band(value - last);
        return value;
    }

    inside(rect, x, y) { return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height; }

    local(event) {
        const box = this.launcher.getBoundingClientRect();
        return [event.clientX - box.left, event.clientY - box.top];
    }

    down(event) {
        if (this.locked || this.opened || !this.u || this.touching != null) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (event.target.closest?.('button:not(.app)')) return;
        this.launcher.setPointerCapture(event.pointerId);
        const [x, y] = this.local(event);
        this.touching = event.pointerId;
        this.downX = x;
        this.downY = y;
        this.downScroll = this.scroll;
        this.samples = [[event.timeStamp, x]];
        this.moved = false;
        this.paging = false;
        this.longPressed = false;
        this.pressed = this.hit(x, y);
        clearTimeout(this.longPress);
        this.longPress = setTimeout(() => {
            if (this.touching == null || this.moved || this.locked || this.opened) return;
            this.longPressed = true;
            if (!this.editing) {
                this.editing = true;
                navigator.vibrate?.(10);
            }
            this.invalidate();
        }, 450);
        this.invalidate();
    }

    move(event) {
        if (this.touching !== event.pointerId) return;
        const [x, y] = this.local(event);
        this.samples.push([event.timeStamp, x]);
        if (this.samples.length > 6) this.samples.shift();
        if (this.drag) {
            this.hover(x, y);
            this.invalidate();
            return;
        }
        if (!this.moved && Math.hypot(x - this.downX, y - this.downY) > 8) {
            this.moved = true;
            clearTimeout(this.longPress);
            if (this.editing && this.pressed && !this.pressed.placeholder && !this.badge(this.downX, this.downY)) {
                this.drag = this.pressed;
                this.edge = 0;
                this.hover(x, y);
                this.invalidate();
                return;
            }
            this.pressed = null;
            this.paging = true;
        }
        if (this.paging) {
            this.scroll = this.rubber(this.downScroll - (x - this.downX));
            this.invalidate();
        }
    }

    up(event) {
        if (this.touching !== event.pointerId) return;
        clearTimeout(this.longPress);
        this.touching = null;
        const [x, y] = this.local(event);
        const w = this.width;
        if (this.drag) this.drop();
        else if (this.paging) {
            const [first, last] = [this.samples[0], this.samples.at(-1)];
            const v = last[0] > first[0] ? (last[1] - first[1]) / (last[0] - first[0]) * 1000 : 0;
            const start = Math.round(this.downScroll / w);
            let page = Math.round(this.scroll / w);
            if (v < -600 * this.u) page = start + 1; // a flick turns one page, however short
            else if (v > 600 * this.u) page = start - 1;
            this.scrollTarget = Math.max(0, Math.min(this.pages() - 1, page)) * w;
            this.paging = false;
        } else if (event.type === 'pointerup' && !this.moved && !this.longPressed) this.tap(x, y);
        this.pressed = null;
        this.invalidate();
    }

    context(event) {
        event.preventDefault();
        if (this.locked || this.opened || this.editing) return;
        this.editing = true;
        this.invalidate();
    }

    scrolled(event) {
        if (this.locked || this.opened || !this.u) return;
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.shiftKey ? event.deltaY : 0;
        if (!delta) return;
        event.preventDefault();
        const now = performance.now();
        if (now - this.wheelTurned < 450) return;
        this.wheel += delta;
        if (Math.abs(this.wheel) > 40) {
            this.turnTo(Math.round(this.scrollTarget / this.width) + Math.sign(this.wheel));
            this.wheel = 0;
            this.wheelTurned = now;
        }
    }

    tap(x, y) {
        if (this.editing) {
            // The badge first: the first icon's lies under the plus's lower edge.
            const badge = this.badge(x, y);
            if (badge) this.listener.remove(badge.id);
            else if (this.inside(this.doneRect, x, y)) this.endEditing();
            else if (this.inside(this.plusRect, x, y)) this.listener.add();
            else if (!this.hit(x, y)) this.endEditing();
            return;
        }
        const item = this.hit(x, y);
        if (item) this.activate(item);
    }

    activate(item) {
        if (this.locked || this.opened || item.placeholder || item.removing) return;
        if (this.editing) {
            if (!item.builtin) return;
            this.endEditing();
        }
        if (item.builtin) this.listener.add();
        else this.listener.launch(item.id);
    }

    endEditing() {
        if (!this.editing) return false;
        this.editing = false;
        if (this.drag) this.drop();
        this.invalidate();
        return true;
    }

    /** The dragged icon is at the finger: the others make room where it would land. */
    hover(x, y) {
        const item = this.drag;
        if (!item) return;
        this.dragX = x;
        this.dragY = y;
        const w = this.width, u = this.u;
        const side = x < 22 * u ? -1 : x > w - 22 * u ? 1 : 0;
        if (side !== this.edge) {
            this.edge = side;
            this.edgeSince = performance.now();
        }
        for (const list of [this.grid, this.dock]) {
            const at = list.indexOf(item);
            if (at >= 0) list.splice(at, 1);
        }
        if (y > this.dockRect.y - 12 * u && this.dock.length < DOCK_LIMIT) {
            const count = this.dock.length + 1;
            item.dock = true;
            this.dock.splice(Math.max(0, Math.min(this.dock.length, Math.round((x - w / 2) / this.pitchX + (count - 1) / 2))), 0, item);
        } else {
            const page = Math.round(this.scrollTarget / w);
            const column = Math.max(0, Math.min(COLUMNS - 1, Math.round((x - this.marginX - this.icon / 2) / this.pitchX)));
            const row = Math.max(0, Math.min(this.rows - 1, Math.round((y - this.top - this.icon / 2) / this.pitchY)));
            item.dock = false;
            this.grid.splice(Math.min(this.grid.length, page * this.perPage() + row * COLUMNS + column), 0, item);
        }
    }

    drop() {
        const item = this.drag;
        if (!item) return;
        item.x = item.dock ? this.dragX : this.dragX + this.scroll;
        item.y = this.dragY;
        this.drag = null;
        this.edge = 0;
        this.scrollTarget = Math.min(this.scrollTarget, (this.pages() - 1) * this.width);
        this.save();
        this.listener.arranged?.();
    }

    /** Leaves editing (Escape). true when there was something to leave. */
    cancel() { return this.endEditing(); }

    /** Pages by the keyboard. */
    page(direction) {
        if (this.locked || this.opened) return;
        this.turnTo(Math.round(this.scrollTarget / this.width) + direction);
    }
}
