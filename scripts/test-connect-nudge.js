const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', 'platform.js'), 'utf8');
const code = source.slice(source.indexOf('function initConnectNudge()'), source.indexOf('/* ─── Toast notification'));
const day = 24 * 60 * 60 * 1000;

function setup(storage = new Map(), start = 1_000_000_000) {
    let now = start;
    let nextTimer = 0;
    const timers = new Map();
    const listeners = {};
    let card;
    let blocked = false;
    let observer;
    const events = [];
    function element() {
        const handlers = {};
        return {
            handlers,
            classList: { add() {}, remove() {} },
            setAttribute() {},
            addEventListener(type, handler) { handlers[type] = handler; },
            contains() { return false; },
            matches() { return false; },
            remove() { if (card === this) card = null; }
        };
    }
    const document = {
        activeElement: null,
        body: { appendChild(value) { card = value; } },
        addEventListener(type, handler) { listeners[type] = handler; },
        removeEventListener() {},
        querySelector() { return blocked ? {} : null; },
        createElement() {
            const result = element();
            const link = element();
            const button = element();
            result.querySelector = selector => selector === 'a' ? link : button;
            return result;
        }
    };
    const context = {
        document,
        localStorage: {
            getItem(key) { return storage.get(key) || null; },
            setItem(key, value) { storage.set(key, value); }
        },
        window: { matchMedia: () => ({ matches: false }) },
        Date: { now: () => now },
        console,
        MutationObserver: class {
            constructor(callback) { observer = callback; }
            observe() {}
            disconnect() { observer = null; }
        },
        track_page_event: event => events.push(event),
        requestAnimationFrame: callback => callback(),
        setTimeout(callback, delay) {
            const id = ++nextTimer;
            timers.set(id, { callback, at: now + delay });
            return id;
        },
        clearTimeout(id) { timers.delete(id); }
    };
    vm.runInNewContext(code + '\ninitConnectNudge();', context);
    return {
        events,
        get card() { return card; },
        action(action) { listeners['tool:action']({ detail: { action } }); },
        block(value) { blocked = value; if (observer) observer(); },
        advance(ms) {
            const end = now + ms;
            while (true) {
                const due = [...timers.entries()].filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) break;
                timers.delete(due[0]);
                now = due[1].at;
                due[1].callback();
            }
            now = end;
        }
    };
}

test('major actions show again after the banner times out', () => {
    const page = setup();
    page.action('convert');
    page.advance(3000);
    assert.ok(page.card);
    page.advance(15400);
    assert.equal(page.card, null);
    page.action('copy');
    page.advance(3000);
    assert.ok(page.card);
    assert.deepEqual(page.events, ['linkedin_view', 'linkedin_view']);
});

test('another operation refreshes the visible banner without duplicating it', () => {
    const page = setup();
    page.action('convert');
    page.advance(3000);
    const original = page.card;
    page.advance(14000);
    page.action('copy');
    page.advance(2000);
    assert.equal(page.card, original);
    assert.deepEqual(page.events, ['linkedin_view']);
    page.advance(13400);
    assert.equal(page.card, null);
});

for (const [control, days] of [['button', 3], ['a', 15]]) {
    test(`${control} snoozes for ${days} days across page loads`, () => {
        const storage = new Map();
        const page = setup(storage);
        page.action('download');
        page.advance(3000);
        page.card.querySelector(control).handlers.click();
        const until = Number(storage.get('upendra_connect_nudge_snooze_until_v2'));
        assert.equal(until, 1_000_003_000 + days * day);
        const nextPage = setup(storage, until - 3001);
        nextPage.action('copy');
        nextPage.advance(3000);
        assert.equal(nextPage.card, undefined);
        nextPage.advance(1);
        nextPage.action('copy');
        nextPage.advance(3000);
        assert.ok(nextPage.card);
    });
}

test('actions wait for an open dialog or domain notice to close', () => {
    const page = setup();
    page.block(true);
    page.action('convert');
    page.advance(3000);
    assert.equal(page.card, undefined);
    page.block(false);
    assert.ok(page.card);
});
