import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  CODEX_QUOTA_START_MARKER as start,
  CODEX_QUOTA_END_MARKER as end,
  removeMarkedBlock,
  resolveDefaultThemePatchUserDir,
  syncThemePatchCodexCard,
  upsertMarkedBlock,
} from '../src/theme-patch-sync.mjs';

const ghang = '/* __AG_PLUGIN_QUOTA_BAR_START__ */\r\n/* existing customization  */\r\n'
  + '/* __AG_PLUGIN_QUOTA_BAR_END__ */';
const block = `${start}\nfirst\n${end}`;
const cardSource = fs.readFileSync(new URL('../src/theme-patch/codex-quota.js', import.meta.url), 'utf8');
const cardCss = fs.readFileSync(new URL('../src/theme-patch/codex-quota.css', import.meta.url), 'utf8');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-desk-theme-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('upsert appends with a blank line and is idempotent', () => {
  const original = `/* before ghang */\n${ghang}\n`;
  const installed = upsertMarkedBlock(original, start, end, 'first\r\n\n');
  assert.equal(installed, `${original}\n${block}\n`);
  assert.equal(upsertMarkedBlock(installed, start, end, 'first\n'), installed);
  assert.equal(upsertMarkedBlock('', start, end, 'first'), `${block}\n`);
  assert.equal(upsertMarkedBlock(ghang, start, end, 'first'), `${ghang}\n\n${block}\n`);
});

test('upsert preserves every byte outside the existing markers', () => {
  const before = `${ghang}\r\n\r\n`;
  const after = '\r\n/* another section */  \r\n\r\n';
  assert.equal(upsertMarkedBlock(`${before}${block}${after}`, start, end, 'updated'),
    `${before}${start}\nupdated\n${end}${after}`);
});

test('remove only deletes the Codex block and cleans up its adjacent blank line', () => {
  const original = `${ghang}\r\n`;
  assert.equal(removeMarkedBlock(upsertMarkedBlock(original, start, end, 'first'), start, end), original);
  assert.equal(removeMarkedBlock(`${block}\n\n${original}`, start, end), original);
  assert.equal(removeMarkedBlock(`${original}\n${block}\n\n/* after */`, start, end),
    `${original}\n/* after */`);
  assert.equal(removeMarkedBlock(`a${block}b\n`, start, end), 'ab\n');
  assert.equal(removeMarkedBlock(`${block}\n`, start, end), '');
  assert.equal(removeMarkedBlock(original, start, end), original);
});

test('ambiguous marker ranges are rejected instead of consuming surrounding text', () => {
  assert.throws(() => upsertMarkedBlock(`${start}\n${ghang}`, start, end, 'new'), /marked block/);
  assert.throws(() => removeMarkedBlock(`${block}\n${ghang}\n${block}`, start, end), /marked block/);
});

test('sync skips a missing user directory without creating it', (t) => {
  const dir = tempDir(t);
  const themePatchUserDir = resolveDefaultThemePatchUserDir(dir);
  assert.equal(themePatchUserDir, path.join(dir, '.gemini', 'antigravity', 'theme-patch', 'user'));
  assert.deepEqual(syncThemePatchCodexCard({ themePatchUserDir }), {
    status: 'skipped', reason: 'theme-patch-not-found', themePatchUserDir,
  });
  assert.equal(fs.existsSync(themePatchUserDir), false);
});

test('sync installs both default assets, skips identical writes, updates and uninstalls', (t) => {
  const dir = tempDir(t);
  const themePatchUserDir = fs.mkdirSync(path.join(dir, 'user'), { recursive: true });
  const original = `${ghang}\r\n`;
  const files = {
    js: path.join(themePatchUserDir, 'custom.js'),
    css: path.join(themePatchUserDir, 'custom.css'),
  };
  fs.writeFileSync(files.js, `\uFEFF${original}`);

  assert.deepEqual(syncThemePatchCodexCard({ themePatchUserDir }), { status: 'synced', files });
  const installed = Object.fromEntries(Object.entries(files).map(([ext, file]) => [ext, fs.readFileSync(file, 'utf8')]));
  assert.ok(installed.js.startsWith(`${original}\n${start}\n`));
  assert.ok(installed.css.startsWith(`${start}\n`));
  for (const [ext, file] of Object.entries(files)) {
    const source = fs.readFileSync(new URL(`../src/theme-patch/codex-quota.${ext}`, import.meta.url), 'utf8');
    assert.equal(installed[ext], upsertMarkedBlock(ext === 'js' ? original : '', start, end, source));
    fs.utimesSync(file, 1000000000, 1000000000);
  }
  assert.deepEqual(syncThemePatchCodexCard({ themePatchUserDir }), { status: 'unchanged', files });
  for (const file of Object.values(files)) assert.equal(fs.statSync(file).mtimeMs, 1000000000000);

  const assetDir = fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(assetDir, 'codex-quota.js'), '/* updated JS */');
  fs.writeFileSync(path.join(assetDir, 'codex-quota.css'), '/* updated CSS */');
  assert.deepEqual(syncThemePatchCodexCard({ themePatchUserDir, assetDir }), { status: 'synced', files });
  assert.equal(fs.readFileSync(files.js, 'utf8'), `${original}\n${start}\n/* updated JS */\n${end}\n`);
  assert.equal(fs.readFileSync(files.css, 'utf8'), `${start}\n/* updated CSS */\n${end}\n`);

  const uninstall = { themePatchUserDir, assetDir: path.join(dir, 'missing-assets'), enabled: false };
  assert.deepEqual(syncThemePatchCodexCard(uninstall), { status: 'removed', files });
  assert.equal(fs.readFileSync(files.js, 'utf8'), original);
  assert.equal(fs.readFileSync(files.css, 'utf8'), '');
  assert.deepEqual(syncThemePatchCodexCard(uninstall), { status: 'unchanged', files });
  assert.deepEqual(fs.readdirSync(themePatchUserDir).sort(), ['custom.css', 'custom.js']);
});

test('the JavaScript asset parses as a custom.js function body', () => {
  assert.doesNotThrow(() => new Function('ctx', 'boot', cardSource));
});

class Element extends EventTarget {
  nodeType = 1;
  children = [];
  attributes = new Map();
  dataset = {};
  style = {};
  classNames = new Set();
  parentElement = null;
  text = '';

  constructor(tag, namespaceURI) {
    super();
    this.tag = tag;
    this.namespaceURI = namespaceURI;
    this.classList = {
      add: (...names) => names.forEach((name) => this.classNames.add(name)),
      contains: (name) => this.classNames.has(name),
    };
  }

  get isConnected() {
    return this.tag === 'body' || Boolean(this.parentElement?.isConnected);
  }

  get previousElementSibling() {
    const siblings = this.parentElement?.children;
    const index = siblings?.indexOf(this) ?? -1;
    return index > 0 ? siblings[index - 1] : null;
  }

  get nextElementSibling() {
    const siblings = this.parentElement?.children;
    return siblings?.[siblings.indexOf(this) + 1] ?? null;
  }

  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join('');
  }

  set textContent(text) {
    this.text = text;
    this.replaceChildren();
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  set title(value) {
    this.setAttribute('title', value);
  }

  append(...children) {
    for (const child of children) this.insertBefore(child, null);
  }

  replaceChildren(...children) {
    for (const child of [...this.children]) child.remove();
    this.append(...children);
  }

  insertBefore(child, anchor) {
    child.remove();
    const index = anchor ? this.children.indexOf(anchor) : this.children.length;
    assert.notEqual(index, -1);
    this.children.splice(index, 0, child);
    child.parentElement = this;
  }

  remove() {
    const siblings = this.parentElement?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }

  querySelector(selector) {
    assert.equal(selector, ':scope > #ag-sidebar-quota-wrap');
    return this.children.find((child) => child.id === 'ag-sidebar-quota-wrap') ?? null;
  }

  getBoundingClientRect() {
    return { width: 240 };
  }
}

function setupCard(t, fetchCard, { cached = null, mount = true } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000000 });
  const body = new Element('body');
  const settings = new Element('button');
  let quotaBtn;
  let fadeObserver;
  function addSidebar() {
    const sidebar = new Element('div');
    const ghangCard = new Element('div');
    ghangCard.id = 'ag-sidebar-quota-wrap';
    quotaBtn = new Element('button');
    quotaBtn.id = 'ag-sidebar-quota-btn';
    ghangCard.append(quotaBtn);
    sidebar.append(ghangCard, settings);
    body.append(sidebar);
    return sidebar;
  }
  if (mount) addSidebar();

  const document = Object.assign(new EventTarget(), {
    body,
    documentElement: new Element('html'),
    hidden: false,
    baseURI: 'https://app.example/',
    createElement: (tag) => new Element(tag),
    createElementNS: (namespace, tag) => new Element(tag, namespace),
    getElementById(id) {
      assert.equal(id, 'ag-sidebar-quota-btn');
      return quotaBtn?.isConnected ? quotaBtn : null;
    },
    querySelector(selector) {
      assert.equal(selector, '[data-testid="settings-button"]');
      return settings.isConnected ? settings : null;
    },
  });
  const window = {
    location: { protocol: 'https:' },
    localStorage: { getItem: () => JSON.stringify(cached), setItem() {} },
    getComputedStyle(el) {
      return el?.computedStyle ?? null;
    },
  };
  window.top = window;
  const fetch = t.mock.fn(fetchCard);
  let teardown;
  runInNewContext(cardSource, {
    window, document, fetch, AbortController, URL, Date,
    setTimeout, clearTimeout, setInterval, clearInterval,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) {
        assert.equal(options.attributes, true);
        assert.deepEqual(Array.from(options.attributeFilter), ['data-card-fade']);
        assert.deepEqual(Object.keys(options).sort(), ['attributeFilter', 'attributes']);
        assert.equal(fadeObserver, null);
        fadeObserver = { target, notify: this.callback };
      }
      disconnect() { fadeObserver = null; }
    },
    console: { warn() {} },
    ctx: { onCleanup: (callback) => { teardown = callback; } },
  });
  t.after(teardown);
  return { body, addSidebar, settings, teardown, fetch, window, getFadeObserver: () => fadeObserver };
}

const quota = {
  weekly: { remainingPercent: 80, resetsAt: 10000 },
  fiveHour: { remainingPercent: 60, resetsAt: 5000 },
};
const quotaResponse = (payload = { quota }) => ({ ok: true, json: async () => payload });
const settleFetch = () => new Promise((resolve) => setImmediate(resolve));

test('card renders aligned labels and the inline ChatGPT mark without tooltip attributes', (t) => {
  const { body } = setupCard(t, async () => quotaResponse());
  const [wrap] = body.children[0].children;
  const [btn] = wrap.children;
  const [weekly, fiveHour, footer, rings] = btn.children;
  assert.deepEqual([weekly, fiveHour].map((row) => row.children[0].textContent), ['周限额', '5h限额']);
  assert.equal(footer.className, 'ag-dcq-footer');
  assert.equal(rings.attributes.get('class'), 'ag-dcq-rings');
  const [reset, brand] = footer.children;
  assert.equal(reset.className, 'ag-dcq-sub-reset');
  assert.equal(brand.tag, 'svg');
  assert.equal(brand.namespaceURI, 'http://www.w3.org/2000/svg');
  assert.deepEqual(Object.fromEntries(brand.attributes), {
    class: 'ag-dcq-brand', viewBox: '118 119 485 481', fill: 'currentColor', 'aria-hidden': 'true',
  });
  const [brandPath] = brand.children;
  assert.equal(brandPath.tag, 'path');
  assert.equal(createHash('sha256').update(brandPath.attributes.get('d')).digest('hex'),
    'a97792df460762ea2d96331060bd6b5c7e2bf6a1e34b44ef6ddbf8a4e83bc096');
  function checkNoTitle(element) {
    assert.equal(element.attributes.has('title'), false);
    for (const child of element.children) checkNoTitle(child);
  }
  checkNoTitle(btn);
  assert.doesNotMatch(cardSource, /btn\.title\s*=/);

  assert.match(cardCss, /\.ag-dcq-label\s*\{[^}]*min-width:\s*38px;/);
  assert.match(cardCss, /\.ag-dcq-row\s*\{[^}]*grid-template-columns: subgrid;/);
  assert.match(cardCss, /@keyframes ag-dcq-spin\s*\{/);
  assert.match(cardCss, /\[data-loading="1"\] \.ag-dcq-brand\s*\{[^}]*animation:\s*ag-dcq-spin 0\.85s linear infinite;/);
  assert.match(cardCss, /\[data-compact="1"\] :is\(\.ag-dcq-row, \.ag-dcq-footer\)\s*\{\s*display: none;/);
});

test('expanded card styles provide themed prism, press, staggered fade and reduced motion', () => {
  const expanded = '#ag-desk-codex-quota-wrap:not([data-compact="1"]) #ag-desk-codex-quota-btn';
  const fade = `${expanded}:not([data-card-fade="0"])`;
  function rule(selector, source = cardCss) {
    const header = `${selector} {`;
    const start = source.indexOf(header);
    assert.notEqual(start, -1, selector);
    return source.slice(start + header.length, source.indexOf('}', start));
  }

  assert.match(rule(expanded), /background: var\(--ag-qb-sidebar-rest-bg, var\(--ag-dcq-sidebar-rest-bg\)\);/);
  assert.match(rule(`${expanded}:hover`), /transform: translateY\(-1px\);/);
  assert.match(rule(`${expanded}:hover::before`), /animation: ag-dcq-prism-sweep 740ms /);
  assert.match(rule(`${expanded}:hover::after`), /opacity: 1;/);
  const pressed = `${expanded}:is(:active, [data-pressed="1"])`;
  assert.match(rule(pressed), /transform: translateY\(1\.5px\) scale\(0\.978\);/);
  assert.match(rule(`${pressed}::after`), /opacity: 0\.35;/);

  assert.match(rule(`${fade} .ag-dcq-pct`), /color: var\(--ag-qb-rest-pct, var\(--ag-dcq-rest-pct\)\);/);
  assert.match(rule(`${fade}:hover .ag-dcq-fill::after`), /transform: scaleX\(1\);/);
  assert.match(rule(`${fade}:hover .ag-dcq-row:nth-of-type(2) .ag-dcq-fill::after`), /transition-delay: 125ms, 140ms;/);
  assert.match(rule(`${fade}:hover .ag-dcq-row:nth-of-type(2) .ag-dcq-pct`), /transition-delay: 285ms;/);

  const reduced = cardCss.slice(cardCss.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduced, /^@media \(prefers-reduced-motion: reduce\)/);
  assert.match(rule(`${expanded}:hover::before`, reduced), /animation: none;/);
  assert.match(reduced, /\.ag-dcq-fill::after,\s*[^{}]+ \.ag-dcq-pct\s*\{[^}]*transition-duration: 120ms !important;[^}]*transition-delay: 0ms !important;[^}]*transform: none !important;/);
});

test('card fade follows the neighboring button, rebinds on rebuild and falls back to the global preference', (t) => {
  const { body, addSidebar, window, teardown, getFadeObserver } = setupCard(t, async () => quotaResponse());
  const [sidebar] = body.children;
  const [wrap] = sidebar.children;
  const [btn] = wrap.children;
  function checkFade(expected) {
    assert.equal(wrap.dataset.cardFade, expected);
    assert.equal(btn.dataset.cardFade, expected);
  }

  const firstObserver = getFadeObserver();
  checkFade('1');
  firstObserver.target.setAttribute('data-card-fade', '0');
  firstObserver.notify();
  checkFade('0');
  window.__ag_quota_bar_card_fade = false;
  firstObserver.target.setAttribute('data-card-fade', '1');
  firstObserver.notify();
  checkFade('1');

  sidebar.remove();
  const rebuilt = addSidebar();
  const replacement = rebuilt.children[0].children[0];
  t.mock.timers.tick(2000);
  assert.equal(rebuilt.children[0], wrap);
  assert.equal(getFadeObserver().target, replacement);
  checkFade('0');

  window.__ag_quota_bar_card_fade = true;
  btn.dispatchEvent(new Event('pointerenter'));
  checkFade('1');
  teardown();
  assert.equal(getFadeObserver(), null);
  window.__ag_quota_bar_card_fade = false;
  btn.dispatchEvent(new Event('pointerenter'));
  checkFade('1');
});

test('pointer press lasts 150 ms, restarts on repeated presses and is cleared on teardown', (t) => {
  const { body, teardown } = setupCard(t, async () => quotaResponse());
  const [btn] = body.children[0].children[0].children;
  btn.dispatchEvent(new Event('pointerdown'));
  assert.equal(btn.dataset.pressed, '1');
  t.mock.timers.tick(100);
  btn.dispatchEvent(new Event('pointerdown'));
  t.mock.timers.tick(149);
  assert.equal(btn.dataset.pressed, '1');
  t.mock.timers.tick(1);
  assert.equal(btn.dataset.pressed, undefined);

  btn.dispatchEvent(new Event('pointerdown'));
  teardown();
  assert.equal(btn.dataset.pressed, undefined);
  btn.dispatchEvent(new Event('pointerdown'));
  assert.equal(btn.dataset.pressed, undefined);
});

test('manual refresh spins for at least 450 ms and preserves the countdown on throttled responses', async (t) => {
  const manual = Promise.withResolvers();
  const { body, fetch, teardown } = setupCard(t, (url) => new URL(url).searchParams.has('force')
    ? manual.promise
    : Promise.resolve(quotaResponse()), { cached: quota });
  await settleFetch();

  const [btn] = body.children[0].children[0].children;
  const [reset] = btn.children[2].children;
  const countdown = reset.textContent;
  assert.match(countdown, /周限额 .*后重置\|5h限额 .*后重置/);
  btn.dispatchEvent(new Event('click'));
  assert.equal(btn.dataset.loading, '1');
  assert.equal(reset.textContent, countdown);
  assert.equal(new URL(fetch.mock.calls[1].arguments[0]).searchParams.get('force'), '1');

  manual.resolve(quotaResponse({ quota, throttled: true }));
  await settleFetch();
  t.mock.timers.tick(449);
  assert.equal(btn.dataset.loading, '1');
  assert.equal(reset.textContent, countdown);
  t.mock.timers.tick(1);
  assert.equal(btn.dataset.loading, undefined);

  btn.dispatchEvent(new Event('click'));
  await settleFetch();
  teardown();
  t.mock.timers.tick(450);
  assert.equal(btn.dataset.loading, undefined);
  assert.equal(btn.isConnected, false);
});

test('fast mount picks up delayed settings and restarts when the sidebar is rebuilt', (t) => {
  const { addSidebar, settings, teardown } = setupCard(t, async () => quotaResponse(), { mount: false });
  t.mock.timers.tick(120);
  const first = addSidebar();
  t.mock.timers.tick(119);
  assert.equal(first.children.length, 2);
  t.mock.timers.tick(1);
  const [wrap, ghangCard] = first.children;
  assert.equal(wrap.id, 'ag-desk-codex-quota-wrap');
  assert.equal(ghangCard.id, 'ag-sidebar-quota-wrap');

  first.remove();
  t.mock.timers.tick(1760);
  const rebuilt = addSidebar();
  t.mock.timers.tick(120);
  assert.equal(rebuilt.children[0], wrap);
  assert.equal(rebuilt.children[2], settings);
  teardown();
  t.mock.timers.tick(2000);
  assert.equal(rebuilt.children.length, 2);
});

test('automatic startup failures retry on backoff and success restores the 45 second poll', async (t) => {
  let attempts = 0;
  const { body, fetch, teardown } = setupCard(t, async () => {
    if (++attempts <= 2) throw new Error('connection refused');
    return quotaResponse();
  });
  await settleFetch();
  t.mock.timers.tick(599);
  assert.equal(fetch.mock.callCount(), 1);
  t.mock.timers.tick(1);
  assert.equal(fetch.mock.callCount(), 2);
  await settleFetch();
  t.mock.timers.tick(1199);
  assert.equal(fetch.mock.callCount(), 2);
  t.mock.timers.tick(1);
  assert.equal(fetch.mock.callCount(), 3);
  await settleFetch();
  const [btn] = body.children[0].children[0].children;
  assert.equal(btn.children[0].children[2].textContent, '80%');
  t.mock.timers.tick(44999);
  assert.equal(fetch.mock.callCount(), 3);
  t.mock.timers.tick(1);
  assert.equal(fetch.mock.callCount(), 4);
  await settleFetch();
  teardown();
  t.mock.timers.tick(45000);
  assert.equal(fetch.mock.callCount(), 4);
});

test('automatic and forced requests time out after 5 and 15 seconds respectively', async (t) => {
  const { body, fetch } = setupCard(t, (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const firstSignal = fetch.mock.calls[0].arguments[1].signal;
  t.mock.timers.tick(4999);
  assert.equal(firstSignal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(firstSignal.aborted, true);
  await settleFetch();

  const [btn] = body.children[0].children[0].children;
  btn.dispatchEvent(new Event('click'));
  const manualSignal = fetch.mock.calls[1].arguments[1].signal;
  t.mock.timers.tick(14999);
  assert.equal(manualSignal.aborted, false);
  assert.equal(btn.dataset.loading, '1');
  t.mock.timers.tick(1);
  assert.equal(manualSignal.aborted, true);
  await settleFetch();
  assert.equal(btn.dataset.loading, undefined);
  assert.equal(fetch.mock.callCount(), 2);
});

test('teardown cancels a scheduled startup retry', async (t) => {
  const { fetch, teardown } = setupCard(t, async () => { throw new Error('connection refused'); });
  await settleFetch();
  teardown();
  t.mock.timers.tick(600);
  assert.equal(fetch.mock.callCount(), 1);
});

test('card escapes a horizontal settings row and mounts above other cards or directly above settings', (t) => {
  const { body, settings } = setupCard(t, async () => quotaResponse(), { mount: false });
  const sidebar = new Element('div');
  sidebar.computedStyle = { display: 'flex', flexDirection: 'column' };
  const nav = new Element('nav');
  const otherCard = new Element('div');
  otherCard.id = 'custom-usage-card';
  const ghangCard = new Element('div');
  ghangCard.id = 'ag-sidebar-quota-wrap';
  ghangCard.setAttribute('data-ag-quota-ui', '1');
  const settingsRow = new Element('div');
  settingsRow.computedStyle = { display: 'flex', flexDirection: 'row' };
  const extraIcon = new Element('button');
  settingsRow.append(settings, extraIcon);
  sidebar.append(nav, otherCard, ghangCard, settingsRow);
  body.append(sidebar);

  t.mock.timers.tick(120);
  assert.deepEqual(settingsRow.children, [settings, extraIcon]);
  assert.equal(sidebar.children[0], nav);
  assert.equal(sidebar.children[1].id, 'ag-desk-codex-quota-wrap');
  assert.equal(sidebar.children[2], otherCard);
  assert.equal(sidebar.children[3], ghangCard);
  assert.equal(sidebar.children[4], settingsRow);

  // Removing other cards keeps Codex directly above the horizontal settings row.
  otherCard.remove();
  ghangCard.remove();
  t.mock.timers.tick(2000);
  assert.deepEqual(settingsRow.children, [settings, extraIcon]);
  assert.equal(sidebar.children[0], nav);
  assert.equal(sidebar.children[1].id, 'ag-desk-codex-quota-wrap');
  assert.equal(sidebar.children[2], settingsRow);
});
