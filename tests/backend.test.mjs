import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  DEFAULT_BANNER_POSITION,
  DEFAULT_SETTINGS,
  PLUGIN_ROOT,
  detectAgentAvailability,
  getDashboardState,
  getDeepSeekPricingTier,
  readBannerDataUrl,
  readBannerPosition,
  readCodexQuota,
  readDshCatalog,
  readDshUsage,
  readGlobalConfig,
  readModelsCatalog,
  readSettings,
  refreshDshUsage,
  resolveCodexHome,
  saveBannerDataUrl,
  saveBannerPosition,
  syncGlobalConfig,
  updateSettings,
} from '../src/backend.mjs';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-codex-dsh-desk-test-'));
const TEST_HOMES = Object.freeze({
  CODEX_HOME: path.join(TEST_ROOT, 'codex'),
  DSH_HOME: path.join(TEST_ROOT, 'dsh'),
});
const PREVIOUS_HOMES = Object.fromEntries(Object.keys(TEST_HOMES).map((key) => [key, process.env[key]]));
const PNG_BANNER_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function freshDir(name) {
  return fs.mkdtempSync(path.join(TEST_ROOT, `${name}-`));
}

test.before(() => {
  const codexHome = TEST_HOMES.CODEX_HOME;
  const sessions = path.join(codexHome, 'sessions', '2026', '10', '08');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models: [
    {
      slug: 'gpt-6.2-sol',
      display_name: 'GPT-6.2 Sol Fixture',
      default_reasoning_level: 'high',
      supported_reasoning_levels: [
        { effort: 'high', description: 'Detailed reasoning' },
        { effort: 'ultra', description: 'Maximum reasoning' },
      ],
    },
    { slug: 'hidden-model', visibility: 'hide' },
  ] }));
  fs.writeFileSync(path.join(sessions, 'rollout-fixture.jsonl'), JSON.stringify({
    timestamp: '2026-10-08T02:00:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'plus',
        primary: { used_percent: 25, window_minutes: 300 },
        secondary: { used_percent: 40, window_minutes: 10080 },
      },
    },
  }) + '\n');

  const dshHome = TEST_HOMES.DSH_HOME;
  const desktop = path.join(dshHome, 'profiles', 'desktop');
  fs.mkdirSync(desktop, { recursive: true });
  fs.writeFileSync(path.join(desktop, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      qwen:',
    '        displayName: "Qwen Fixture"',
    '        models:',
    '          - id: qwen3.8-flash',
    '            name: "Qwen Flash Fixture"',
    '          - id: qwen-reasoning',
    '            reasoningEfforts:',
    '              max: maximum',
    '              "high": extended',
    '              custom: ignored',
    '              minimal: light',
    '              off: disabled',
    '          - id: qwen-flow',
    '            reasoningEfforts: { xhigh: { low: nested }, "medium": balanced } # inline map',
    '          - id: qwen-false',
    '            reasoningEfforts: false',
    '          - id: qwen-empty',
    '            reasoningEfforts: {}',
    '          - id: qwen-sequence',
    '            reasoningEfforts:',
    '              - high: extended',
    '          - id: qwen-scalar',
    '            reasoningEfforts: "{ high: extended }"',
    '      deepseek-account:',
    '        models:',
    '          - id: deepseek-account-flash',
    '            reasoningEfforts: false',
    '- id: agent-default-model',
    '  config:',
    '    provider: qwen',
    '    model: qwen-reasoning',
    '    reasoningEffort: "max"',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dshHome, '.dshw-usage.json'), JSON.stringify({
    lastBalance: 8.25,
    todayUsage: 0.125,
    date: '2026-10-08',
    accounting: { active: 'fixture', books: { fixture: { currency: 'CNY' } } },
    events: [{ model: 'deepseek-flash' }, { model: 'qwen3.8-flash' }],
  }));
  Object.assign(process.env, TEST_HOMES);
});

test.after(() => {
  for (const [key, value] of Object.entries(PREVIOUS_HOMES)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

test('settings CRUD and validation', () => {
  const dir = freshDir('settings');
  assert.equal(DEFAULT_SETTINGS.dsh.reasoningEffort, 'high');
  const initial = readSettings(dir);
  assert.equal(initial.enabled, true);
  assert.equal(initial.model, 'gpt-6.2-sol');
  assert.equal(initial.reasoningEffort, 'high');
  assert.equal(initial.fastMode, false);
  assert.equal(initial.timeoutSec, 300);
  assert.equal(initial.maxTotalTimeoutSec, 1800);
  assert.deepEqual(initial.dsh, {
    enabled: true,
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'high',
    mode: 'workspace-write',
    timeoutSec: 240,
    maxTotalTimeoutSec: 1800,
  });

  const legacyDir = freshDir('legacy-settings');
  const settingsPath = path.join(legacyDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ timeoutSec: 360, dsh: { timeoutSec: 480 } }));
  assert.deepEqual(readSettings(legacyDir), {
    ...initial,
    timeoutSec: 360,
    dsh: { ...initial.dsh, timeoutSec: 480 },
  });
  fs.writeFileSync(settingsPath, JSON.stringify({
    fastMode: 'true',
    timeoutSec: 600,
    maxTotalTimeoutSec: 120,
    dsh: { timeoutSec: 300, maxTotalTimeoutSec: 60, reasoningEffort: 'unknown' },
  }));
  assert.deepEqual(readSettings(legacyDir), {
    ...initial,
    timeoutSec: 600,
    maxTotalTimeoutSec: 600,
    dsh: { ...initial.dsh, timeoutSec: 300, maxTotalTimeoutSec: 300 },
  });

  const updated = updateSettings(dir, {
    enabled: false,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    fastMode: true,
    timeoutSec: 180,
    maxTotalTimeoutSec: 900,
    disableNodeRepl: false,
  });
  assert.deepEqual(updated, {
    enabled: false,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    fastMode: true,
    timeoutSec: 180,
    maxTotalTimeoutSec: 900,
    disableNodeRepl: false,
    dsh: initial.dsh,
  });
  assert.deepEqual(readSettings(dir), updated);

  assert.throws(() => updateSettings(dir, { reasoningEffort: 'super-invalid' }));
  assert.throws(() => updateSettings(dir, { timeoutSec: 5 }));
  assert.throws(() => updateSettings(dir, { enabled: 'yes' }));
  for (const fastMode of ['true', 1, null]) {
    assert.throws(() => updateSettings(dir, { fastMode }), /fastMode 必须为布尔值/);
  }

  const dshPatch = { provider: 'qwen', model: 'qwen3.7-plus', reasoningEffort: ' minimal ', mode: 'read-only', maxTotalTimeoutSec: 1200 };
  const dsh = { ...initial.dsh, ...dshPatch, reasoningEffort: 'minimal' };
  assert.deepEqual(updateSettings(dir, { dsh: dshPatch }), { ...updated, dsh });
  const partial = { ...updated, dsh: { ...dsh, enabled: false, timeoutSec: 600 } };
  assert.deepEqual(updateSettings(dir, { dsh: { enabled: false, timeoutSec: 600 } }), partial);

  assert.throws(() => updateSettings(dir, { dsh: null }), /dsh/);
  for (const [field, value] of Object.entries({
    enabled: 'yes',
    provider: ' ',
    model: '',
    mode: 'danger-full-access',
    timeoutSec: 1801,
  })) {
    assert.throws(() => updateSettings(dir, { dsh: { [field]: value } }), new RegExp(`dsh\\.${field}`));
  }
  for (const value of [59, 7201, 900.5, '900']) {
    assert.throws(() => updateSettings(dir, { maxTotalTimeoutSec: value }), /maxTotalTimeoutSec 必须/);
    assert.throws(() => updateSettings(dir, { dsh: { maxTotalTimeoutSec: value } }), /dsh\.maxTotalTimeoutSec/);
  }
  for (const value of ['none', 'ultra', ' ', 'HIGH', 3, false, null]) {
    assert.throws(() => updateSettings(dir, { dsh: { reasoningEffort: value } }), /dsh\.reasoningEffort/);
  }
  assert.deepEqual(readSettings(dir), partial);

  const raisedIdle = updateSettings(dir, { timeoutSec: 1000, dsh: { timeoutSec: 1300 } });
  assert.equal(raisedIdle.maxTotalTimeoutSec, 1000);
  assert.equal(raisedIdle.dsh.maxTotalTimeoutSec, 1300);
  assert.deepEqual(updateSettings(dir, { maxTotalTimeoutSec: 60, dsh: { maxTotalTimeoutSec: 60 } }), raisedIdle);
  assert.deepEqual(readSettings(dir), raisedIdle);
  assert.equal(updateSettings(dir, { fastMode: false }).fastMode, false);
});

test('readDshCatalog reads local provider reasoning capabilities and the desktop default', () => {
  const catalog = readDshCatalog();
  assert.equal(catalog.installed, true);
  assert.equal(catalog.dshHome, TEST_HOMES.DSH_HOME);
  assert.deepEqual(catalog.desktopDefault, { provider: 'qwen', model: 'qwen-reasoning', reasoningEffort: 'max' });
  const officialEffort = { reasoningSupported: true, efforts: ['off', 'low', 'high', 'max'], defaultEffort: 'high' };
  for (const providerId of ['deepseek-official', 'deepseek-account']) {
    const models = catalog.providers.find(({ id }) => id === providerId)?.models;
    assert.ok(models?.length, providerId);
    for (const { id, name, ...capabilities } of models) {
      assert.ok(id && name);
      assert.deepEqual(capabilities, officialEffort);
    }
  }
  const unsupportedEffort = { reasoningSupported: false, efforts: [], defaultEffort: null };
  const qwen = catalog.providers.find(({ id }) => id === 'qwen');
  assert.equal(qwen?.displayName, 'Qwen Fixture');
  const getModel = (modelId) => qwen.models.find(({ id }) => id === modelId);
  assert.deepEqual(getModel('qwen3.8-flash'), { id: 'qwen3.8-flash', name: 'Qwen Flash Fixture', ...unsupportedEffort });
  assert.deepEqual(getModel('qwen-reasoning'), {
    id: 'qwen-reasoning', name: 'qwen-reasoning',
    reasoningSupported: true, efforts: ['off', 'minimal', 'high', 'max'], defaultEffort: 'high',
  });
  assert.deepEqual(getModel('qwen-flow'), {
    id: 'qwen-flow', name: 'qwen-flow',
    reasoningSupported: true, efforts: ['medium', 'xhigh'], defaultEffort: 'medium',
  });
  for (const id of ['qwen-false', 'qwen-empty', 'qwen-sequence', 'qwen-scalar']) {
    assert.deepEqual(getModel(id), { id, name: id, ...unsupportedEffort });
  }

  const ledgerHome = freshDir('dsh-ledger');
  fs.writeFileSync(path.join(ledgerHome, '.dshw-usage.json'), JSON.stringify({ events: [
    { provider: 'deepseek-account', model: 'account-ledger-model' },
    { provider: 'deepseek-official', model: 'official-ledger-model' },
    { provider: 'compatible', model: 'compatible-ledger-model' },
    { model: 'qwen-ledger-model' },
  ] }));
  const ledgerCatalog = readDshCatalog(ledgerHome);
  assert.equal(ledgerCatalog.desktopDefault, null);
  for (const [provider, id, effort] of [
    ['deepseek-account', 'account-ledger-model', officialEffort],
    ['deepseek-official', 'official-ledger-model', officialEffort],
    ['compatible', 'compatible-ledger-model', unsupportedEffort],
    ['qwen', 'qwen-ledger-model', unsupportedEffort],
  ]) {
    const models = ledgerCatalog.providers.find((entry) => entry.id === provider)?.models;
    assert.deepEqual(models?.find((entry) => entry.id === id), { id, name: id, ...effort });
  }
});

test('readDshUsage reads numeric balance and daily usage from the local ledger', () => {
  const usage = readDshUsage();
  assert.equal(usage.available, true);
  assert.equal(usage.balance, 8.25);
  assert.equal(usage.todayUsage, 0.125);
  assert.equal(usage.currency, 'CNY');
  assert.equal(usage.date, '2026-10-08');
  assert.deepEqual(usage.recentModels, ['qwen3.8-flash', 'deepseek-flash']);
  assert.equal(usage.source, 'local-ledger');
  assert.equal(usage.warning, null);
  assert.ok(['peak', 'valley'].includes(usage.pricingTier.tier));
});

test('DeepSeek pricing follows Beijing boundaries, weekends and 2026 public holidays', () => {
  const peak = getDeepSeekPricingTier(Date.parse('2026-09-28T09:00:00+08:00'));
  assert.deepEqual(peak, {
    tier: 'peak',
    isPeak: true,
    label: '峰价',
    multiplier: 2,
    reason: '工作日高峰 (09:00-12:00 / 14:00-18:00)',
    nextChangeAt: '2026-09-28T04:00:00.000Z',
    nextTier: 'valley',
    nextLabel: '谷价',
  });

  for (const [time, reason, next] of [
    ['2026-09-28T08:59:59+08:00', '空闲时段', '2026-09-28T01:00:00.000Z'],
    ['2026-09-28T12:00:00+08:00', '空闲时段', '2026-09-28T06:00:00.000Z'],
    ['2026-10-09T18:00:00+08:00', '空闲时段', '2026-10-12T01:00:00.000Z'],
    ['2026-10-10T10:00:00+08:00', '周末全天谷价', '2026-10-12T01:00:00.000Z'],
    ['2026-10-01T10:00:00+08:00', '法定节假日全天谷价', '2026-10-08T01:00:00.000Z'],
    ['2026-10-07T23:59:59+08:00', '法定节假日全天谷价', '2026-10-08T01:00:00.000Z'],
  ]) {
    assert.deepEqual(getDeepSeekPricingTier(Date.parse(time)), {
      tier: 'valley',
      isPeak: false,
      label: '谷价',
      multiplier: 1,
      reason,
      nextChangeAt: next,
      nextTier: 'peak',
      nextLabel: '峰价',
    }, time);
  }
  const afternoon = getDeepSeekPricingTier(Date.parse('2026-09-28T14:00:00+08:00'));
  assert.equal(afternoon.tier, 'peak');
  assert.equal(afternoon.nextChangeAt, '2026-09-28T10:00:00.000Z');
});

test('DSH refresh prefers account wallets and falls back to the API or local ledger', async (t) => {
  const dshHome = freshDir('dsh-live');
  const ledgerPath = path.join(dshHome, '.dshw-usage.json');
  const ledger = JSON.stringify({ lastBalance: 3, todayUsage: 0.125, date: '2026-10-08', events: [{ model: 'deepseek-flash' }] });
  fs.writeFileSync(ledgerPath, ledger);
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), [
    'records:',
    '  "deepseek-account-platform/default":',
    '    payload:',
    '      token: "fixture-account-token"',
    '      issuer: https://platform.deepseek.com',
    'refs:',
    '  DEEPSEEK_API_KEY: fixture-api-key',
  ].join('\n'));

  let now = Date.parse('2026-10-08T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  let accountWorks = true;
  let apiWorks = true;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'https://platform.deepseek.com/api/v0/users/get_user_summary' && accountWorks) {
      return Response.json({ code: 0, data: { biz_code: 0, biz_data: {
        normal_wallets: [{ currency: 'USD', balance: '100' }, { currency: 'CNY', balance: '1.2345678' }],
        bonus_wallets: [{ currency: 'CNY', balance: '0.25' }, { currency: 'CNY', balance: '0.5' }],
      } } });
    }
    if (url === 'https://api.deepseek.com/user/balance' && apiWorks) {
      return Response.json({ balance_infos: [
        { currency: 'USD', total_balance: '9.25', topped_up_balance: '8', granted_balance: '1.25' },
      ] });
    }
    throw new Error('simulated request failure');
  });

  const pending = refreshDshUsage(dshHome);
  const concurrent = await refreshDshUsage(dshHome);
  assert.equal(concurrent.source, 'local-ledger');
  assert.match(concurrent.warning, /正在刷新/);
  const account = await pending;
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(account.source, 'live-account');
  assert.equal(account.currency, 'CNY');
  assert.equal(account.balance, 1.984568);
  assert.equal(account.rechargeBalance, 1.2345678);
  assert.equal(account.bonusBalance, 0.75);
  assert.equal(account.todayUsage, 0.125);
  assert.equal(account.date, '2026-10-08');
  assert.deepEqual(account.recentModels, ['deepseek-flash']);
  assert.equal(account.warning, null);

  now += 14_999;
  const cooled = await refreshDshUsage(dshHome);
  assert.equal(cooled.source, 'local-ledger');
  assert.equal(cooled.balance, 3);
  assert.match(cooled.warning, /1 秒后/);
  assert.equal(fetchMock.mock.callCount(), 1);

  now += 1;
  accountWorks = false;
  const api = await refreshDshUsage(dshHome);
  assert.equal(api.source, 'live-api');
  assert.equal(api.currency, 'USD');
  assert.equal(api.ledgerCurrency, 'CNY');
  assert.equal(api.balance, 9.25);
  assert.equal(api.rechargeBalance, 8);
  assert.equal(api.bonusBalance, 1.25);
  assert.equal(fetchMock.mock.callCount(), 3);

  now += 15_000;
  apiWorks = false;
  const failed = await refreshDshUsage(dshHome);
  assert.equal(failed.source, 'local-ledger');
  assert.match(failed.warning, /实时余额刷新失败/);
  assert.doesNotMatch(JSON.stringify(failed), /simulated request failure|fixture-account-token|fixture-api-key/);
  now += 2_999;
  assert.match((await refreshDshUsage(dshHome)).warning, /1 秒后/);
  assert.equal(fetchMock.mock.callCount(), 5);
  now += 1;
  await refreshDshUsage(dshHome);
  assert.equal(fetchMock.mock.callCount(), 7);
  assert.equal(fs.readFileSync(ledgerPath, 'utf8'), ledger);
});

test('model catalog detects priority and legacy fast tiers', () => {
  const codexHome = freshDir('models-fast');
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'priority-model', service_tiers: [{ id: 'priority', description: '1.5x speed' }] },
    { slug: 'legacy-model', additional_speed_tiers: ['fast'] },
    { slug: 'standard-model', service_tiers: [{ id: 'default' }] },
  ] }));
  const models = readModelsCatalog(codexHome);
  const tiers = Object.fromEntries(models.map(({ slug, supportsFast, fastTierDescription }) =>
    [slug, [supportsFast, fastTierDescription]]));
  assert.deepEqual(tiers, {
    'priority-model': [true, '1.5x speed'],
    'legacy-model': [true, null],
    'standard-model': [false, null],
  });
});

test('readModelsCatalog reads the cache under CODEX_HOME', () => {
  const models = readModelsCatalog();
  assert.deepEqual(models.map(({ slug }) => slug), ['gpt-6.2-sol']);
  const [sol] = models;
  assert.equal(sol.displayName, 'GPT-6.2 Sol Fixture');
  assert.equal(sol.defaultEffort, 'high');
  assert.deepEqual(sol.efforts.map(({ effort }) => effort), ['high', 'ultra']);
});

test('resolveCodexHome honors explicit paths, environment overrides and the home default', () => {
  const explicitHome = path.join(TEST_ROOT, 'explicit');
  assert.equal(resolveCodexHome(explicitHome), explicitHome);
  assert.equal(resolveCodexHome(), TEST_HOMES.CODEX_HOME);
  delete process.env.CODEX_HOME;
  try {
    assert.equal(resolveCodexHome(), path.join(os.homedir(), '.codex'));
  } finally {
    process.env.CODEX_HOME = TEST_HOMES.CODEX_HOME;
  }
});

test('readCodexQuota reads local session 5h & weekly rate limits passively', async () => {
  const quota = await readCodexQuota(undefined, { refreshLive: false });
  assert.equal(quota.source, 'local-session');
  assert.equal(quota.available, true);
  assert.equal(quota.planType, 'plus');
  assert.equal(quota.updatedAt, '2026-10-08T02:00:00.000Z');
  assert.equal(quota.fiveHour.remainingPercent, 75);
  assert.equal(quota.weekly.remainingPercent, 60);
  assert.equal(quota.fiveHour.windowMinutes, 300);
  assert.equal(quota.weekly.windowMinutes, 10080);
});

test('syncGlobalConfig edits top-level keys only and preserves all sections verbatim', () => {
  const fakeCodex = freshDir('codex-toml');
  const projectTable = `[projects.${JSON.stringify(path.join(TEST_ROOT, 'example-project'))}]`;
  const sampleToml = [
    'model = "gpt-6.2-sol"',
    'model_reasoning_effort = "high"',
    'service_tier = "priority"',
    '',
    '[windows]',
    'sandbox = "elevated"',
    'service_tier = "section-value"',
    '',
    '[mcp_servers.node_repl]',
    'startup_timeout_sec = 120',
    '',
    projectTable,
    'trust_level = "trusted"',
    '',
  ].join('\r\n');

  const cfgPath = path.join(fakeCodex, 'config.toml');
  fs.writeFileSync(cfgPath, sampleToml, 'utf8');

  const res = syncGlobalConfig(fakeCodex, { model: 'gpt-6.2-astra', reasoningEffort: 'medium' });
  assert.equal(res.synced, true);
  assert.ok(fs.existsSync(path.join(fakeCodex, 'config.toml.codex-desk.bak')));

  const afterText = fs.readFileSync(cfgPath, 'utf8');
  assert.ok(afterText.includes('model = "gpt-6.2-astra"'));
  assert.ok(afterText.includes('model_reasoning_effort = "medium"'));
  assert.ok(afterText.includes('service_tier = "priority"'));
  assert.ok(afterText.includes('[mcp_servers.node_repl]\r\nstartup_timeout_sec = 120'));
  assert.ok(afterText.includes(projectTable + '\r\ntrust_level = "trusted"'));

  const parsed = readGlobalConfig(fakeCodex);
  assert.equal(parsed.model, 'gpt-6.2-astra');
  assert.equal(parsed.reasoningEffort, 'medium');
  assert.equal(parsed.serviceTier, 'priority');
  assert.equal(parsed.fastMode, true);

  const options = { model: parsed.model, reasoningEffort: parsed.reasoningEffort };
  const sections = sampleToml.slice(sampleToml.indexOf('[windows]'));
  for (const [fastMode, tier] of [[false, 'default'], [true, 'priority']]) {
    const result = syncGlobalConfig(fakeCodex, { ...options, fastMode });
    assert.equal(result.globalConfig.fastMode, fastMode);
    assert.equal(result.globalConfig.serviceTier, tier);
    const content = fs.readFileSync(cfgPath, 'utf8');
    assert.equal(content.slice(content.indexOf('[windows]')), sections);
  }
  assert.throws(() => syncGlobalConfig(fakeCodex, { ...options, fastMode: 'true' }), /fastMode/);
});

test('agent availability reports CLI and local data independently', () => {
  const codexHome = freshDir('detect-codex');
  const dshHome = freshDir('detect-dsh');
  const options = { codexHome, dshHome, codexInstalled: false, dshInstalled: true };
  assert.deepEqual(detectAgentAvailability(options), {
    codex: { installed: false, hasLocalData: false },
    dsh: { installed: true, hasLocalData: false },
  });

  fs.mkdirSync(path.join(codexHome, 'sessions'));
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), '');
  assert.deepEqual(detectAgentAvailability(options), {
    codex: { installed: false, hasLocalData: true },
    dsh: { installed: true, hasLocalData: true },
  });
});

for (const [name, codexInstalled, dshInstalled] of [
  ['DSH only', false, true],
  ['Codex only', true, false],
  ['both CLIs', true, true],
  ['neither CLI', false, false],
]) {
  test('dashboard initializes settings with ' + name, async () => {
    const dataDir = freshDir('first-settings');
    const availability = {
      codex: { installed: codexInstalled, hasLocalData: codexInstalled },
      dsh: { installed: dshInstalled, hasLocalData: dshInstalled },
    };
    const state = await getDashboardState(dataDir, { availability });
    const file = path.join(dataDir, 'settings.json');
    assert.deepEqual(state.availability, availability);
    if (codexInstalled !== dshInstalled) {
      assert.equal(state.settings.enabled, codexInstalled);
      assert.equal(state.settings.dsh.enabled, dshInstalled);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), state.settings);
    } else {
      assert.equal(state.settings.enabled, true);
      assert.equal(state.settings.dsh.enabled, true);
      assert.equal(fs.existsSync(file), false);
    }
  });
}

test('dashboard preserves manually saved settings when only one CLI is installed', async () => {
  const dataDir = freshDir('saved-settings');
  const file = path.join(dataDir, 'settings.json');
  const saved = '{ "enabled": true, "theme": "ink", "dsh": { "enabled": false } }\r\n';
  fs.writeFileSync(file, saved);
  const state = await getDashboardState(dataDir, {
    availability: {
      codex: { installed: false, hasLocalData: false },
      dsh: { installed: true, hasLocalData: true },
    },
  });
  assert.equal(state.settings.enabled, true);
  assert.equal(state.settings.dsh.enabled, false);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
});

test('dashboard compares explicit tiers and sync inserts a missing tier before the tables', async () => {
  const codexHome = freshDir('codex-toml-no-tier');
  const dataDir = freshDir('dashboard-settings');
  const cfgPath = path.join(codexHome, 'config.toml');
  const top = 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"\nnotify = [\n  ["example"],\n]\n';
  const tables = '[profiles.custom]\r\nservice_tier = "default"\n';
  fs.writeFileSync(cfgPath, top + tables);
  const settings = updateSettings(dataDir, { fastMode: true });
  const availability = detectAgentAvailability({ codexHome, dshHome: dataDir, codexInstalled: true, dshInstalled: false });
  const getState = () => getDashboardState(dataDir, { codexHome, dshHome: dataDir, availability });
  const unsynced = await getState();
  assert.equal(unsynced.globalConfig.serviceTier, null);
  assert.equal(unsynced.globalConfig.inSync, true);

  syncGlobalConfig(codexHome, settings);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), top + 'service_tier = "priority"\r\n' + tables);
  assert.equal((await getState()).globalConfig.inSync, true);
  updateSettings(dataDir, { fastMode: false });
  assert.equal((await getState()).globalConfig.inSync, false);

  fs.writeFileSync(cfgPath, top + "'service_tier' = 'fast' # legacy\n" + tables);
  assert.equal(readGlobalConfig(codexHome).fastMode, true);
  syncGlobalConfig(codexHome, { ...settings, fastMode: false });
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), top + "'service_tier' = \"default\" # legacy\n" + tables);
  assert.equal((await getState()).globalConfig.inSync, true);
});

test('banner position persists rounded coordinates and falls back for invalid metadata', () => {
  const dir = freshDir('banner-position');
  const metaPath = path.join(dir, 'banner-meta.json');
  assert.deepEqual(readBannerPosition(dir), { x: 50, y: 50, scale: 1 });

  const position = { x: 31.23, y: 70.09, scale: 1.55 };
  assert.deepEqual(saveBannerPosition(dir, { x: 31.234, y: 70.088, scale: 1.549 }), position);
  assert.deepEqual(readBannerPosition(dir), position);
  assert.deepEqual(JSON.parse(fs.readFileSync(metaPath, 'utf8')), position);
  assert.throws(() => saveBannerPosition(dir, { x: -1, y: 50 }), /横幅位置/);
  assert.throws(() => saveBannerPosition(dir, { x: 50, y: 101 }), /横幅位置/);
  assert.throws(() => saveBannerPosition(dir, { x: 50, y: 50, scale: 2.51 }), /横幅缩放/);
  assert.deepEqual(readBannerPosition(dir), position);

  for (const invalid of ['{', '{"x":50,"y":24,"scale":0}']) {
    fs.writeFileSync(metaPath, invalid);
    assert.deepEqual(readBannerPosition(dir), DEFAULT_BANNER_POSITION);
  }

  fs.writeFileSync(path.join(dir, 'custom-banner.png'), 'legacy image');
  const centered = { x: 50, y: 50, scale: 1 };
  assert.deepEqual(readBannerPosition(dir), centered);
  fs.unlinkSync(metaPath);
  assert.deepEqual(readBannerPosition(dir), centered);
  assert.deepEqual(saveBannerPosition(dir, { x: 0, y: 100 }), { x: 0, y: 100, scale: 1 });
});

test('banner uploads replace the composition and reset restores the built-in crop', () => {
  const dir = freshDir('banner');
  assert.equal(readBannerDataUrl(dir), null);
  saveBannerPosition(dir, { x: 32, y: 27, scale: 1.25 });
  assert.equal(saveBannerDataUrl(dir, PNG_BANNER_DATA_URL), PNG_BANNER_DATA_URL);
  assert.equal(readBannerDataUrl(dir), PNG_BANNER_DATA_URL);
  assert.deepEqual(readBannerPosition(dir), { x: 50, y: 50, scale: 1 });

  const position = { x: 40, y: 70, scale: 1.75 };
  saveBannerDataUrl(dir, PNG_BANNER_DATA_URL, position);
  assert.deepEqual(readBannerPosition(dir), position);

  const cleared = saveBannerDataUrl(dir, null, position);
  assert.equal(cleared, null);
  assert.equal(readBannerDataUrl(dir), null);
  assert.deepEqual(readBannerPosition(dir), DEFAULT_BANNER_POSITION);
});

test('DSH PowerShell launcher emits reasoning effort only when applicable or explicitly overridden', {
  skip: process.platform !== 'win32',
}, (t) => {
  const fixture = freshDir('dsh-launcher');
  for (const dir of ['scripts', 'src', 'data']) fs.mkdirSync(path.join(fixture, dir));
  const launcher = path.join(fixture, 'scripts', 'run-dsh-agent.ps1');
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'run-dsh-agent.ps1'), launcher);
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'src', 'backend.mjs'), path.join(fixture, 'src', 'backend.mjs'));

  const fakeDsh = path.join(fixture, 'fake-dsh.cmd');
  fs.writeFileSync(fakeDsh, '@echo off\r\nnode "%~dp0fake-dsh.cjs" "%~4"\r\n');
  fs.writeFileSync(path.join(fixture, 'fake-dsh.cjs'), [
    "const fs = require('node:fs');",
    'fs.readFileSync(0);',
    "process.stdout.write(fs.readFileSync(process.argv[2], 'utf8'));",
  ].join('\n'));

  const run = (...args) => spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args,
  ], {
    env: { ...process.env, DESK_TEST_LAUNCHER: launcher },
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  const parsed = run('-Command', [
    '$tokens = $null; $errors = $null;',
    '[void][System.Management.Automation.Language.Parser]::ParseFile($env:DESK_TEST_LAUNCHER, [ref]$tokens, [ref]$errors);',
    'if ($errors.Count) { $errors | Out-String; exit 1 }',
  ].join(' '));
  if (parsed.error?.code === 'ENOENT') {
    t.skip('Windows PowerShell is unavailable');
    return;
  }
  assert.ifError(parsed.error);
  assert.equal(parsed.status, 0, parsed.stderr || parsed.stdout);

  const settingsFile = path.join(fixture, 'data', 'settings.json');
  const launch = (dsh, override) => {
    fs.writeFileSync(settingsFile, JSON.stringify({ dsh }));
    return run('-File', launcher, '-Prompt', 'fixture prompt', '-WorkDir', fixture, '-DshPath', fakeDsh,
      ...(override ? ['-ReasoningEffort', override] : []));
  };
  const qwen = { provider: 'qwen', model: 'qwen-reasoning' };
  for (const [label, dsh, override, expected] of [
    ['official default', {}, undefined, 'high'],
    ['official saved and trimmed', { reasoningEffort: ' low ' }, undefined, 'low'],
    ['official invalid saved value', { reasoningEffort: 'medium' }, undefined, 'high'],
    ['official account override', { provider: 'deepseek-account', reasoningEffort: 'low' }, 'off', 'off'],
    ['third-party matching declaration', { ...qwen, reasoningEffort: ' max ' }, undefined, 'max'],
    ['third-party flow declaration', { ...qwen, model: 'qwen-flow', reasoningEffort: 'xhigh' }, undefined, 'xhigh'],
    ['third-party undeclared value', { ...qwen, reasoningEffort: 'low' }, undefined, null],
    ['third-party absent declaration', { ...qwen, model: 'qwen3.8-flash', reasoningEffort: 'high' }, undefined, null],
    ['third-party false declaration', { ...qwen, model: 'qwen-false', reasoningEffort: 'high' }, undefined, null],
    ['third-party explicit override', { ...qwen, model: 'qwen3.8-flash' }, 'medium', 'medium'],
  ]) {
    const launched = launch(dsh, override);
    assert.ifError(launched.error);
    assert.equal(launched.status, 0, label + ' - ' + (launched.stderr || launched.stdout));
    assert.match(launched.stdout, /^- id: llm-pi-ai\r?$/m, label);
    const overlay = launched.stdout.split('- id: agent-default-model')[1];
    assert.ok(overlay, label);
    const effort = overlay.match(/^    reasoningEffort: "([^"]+)"\r?$/m)?.[1] ?? null;
    assert.equal(effort, expected, label);
  }
  const rejected = launch({}, 'medium');
  assert.ifError(rejected.error);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /off、low、high、max.*medium/);
  assert.deepEqual(fs.readdirSync(path.join(fixture, 'data')), ['settings.json']);
});

test('MCP stdio server exposes MCP App metadata, entrypoints, UI resource and tools', async () => {
  const dataDir = freshDir('mcp-data');
  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server.mjs');
  const appHtmlPath = path.join(freshDir('mcp-ui'), 'app.html');
  const builtUi = path.join(PLUGIN_ROOT, 'dist', 'app.html');
  if (!fs.existsSync(builtUi)) {
    const build = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'build-ui.mjs')], { encoding: 'utf8' });
    assert.ifError(build.error);
    assert.equal(build.status, 0, build.stderr);
  }
  fs.copyFileSync(builtUi, appHtmlPath);
  const banner = fs.readFileSync(path.join(PLUGIN_ROOT, 'assets', 'default-banner.svg'));
  const bannerSrc = `data:image/svg+xml;base64,${banner.toString('base64')}`;

  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: {
      ...TEST_HOMES,
      AGENT_DESK_DATA_DIR: dataDir,
      AGENT_DESK_APP_HTML: appHtmlPath,
      CODEX_BIN: process.execPath,
      DSH_CLI_PATH: process.execPath,
    },
  });

  try {
    await client.connect(transport, { timeout: 15_000 });
    assert.equal(client.getServerVersion().name, 'antigravity-codex-dsh-desk');
    assert.equal(client.getServerVersion().version, '1.3.0');

    const toolsRes = await client.listTools();
    const openTool = toolsRes.tools.find((t) => t.name === 'open_agent_desk');
    assert.ok(openTool, 'open_agent_desk should be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://antigravity-codex-dsh-desk/app.html');
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.title === '子代理控制台'));
    assert.ok(entrypoints.some((e) => e.type === 'global' && e.title === '子代理控制台'));
    assert.equal(openTool.inputSchema.properties.refreshDshBalance.type, 'boolean');
    const stateTool = toolsRes.tools.find((t) => t.name === 'desk_get_state');
    assert.equal(stateTool.inputSchema.properties.refreshDshBalance.type, 'boolean');

    const appOnlyTool = toolsRes.tools.find((t) => t.name === 'desk_update_settings');
    assert.deepEqual(appOnlyTool._meta?.ui?.visibility, ['app']);
    assert.equal(appOnlyTool.inputSchema.properties.fastMode.type, 'boolean');
    assert.deepEqual(appOnlyTool.inputSchema.properties.dsh.properties.reasoningEffort.enum,
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

    const resourcesRes = await client.listResources();
    const uiRes = resourcesRes.resources.find((r) => r.uri === 'ui://antigravity-codex-dsh-desk/app.html');
    assert.ok(uiRes, 'UI resource must be listed');
    assert.equal(uiRes.name, 'antigravity-codex-dsh-desk-ui');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await client.readResource({ uri: 'ui://antigravity-codex-dsh-desk/app.html' });
    assert.equal(readRes.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(readRes.contents[0].text.includes('子代理控制台'));
    assert.ok(readRes.contents[0].text.includes('Codex (GPT)'));
    assert.match(readRes.contents[0].text, /id="dshTab"[^>]*aria-controls="dshPanel"[^>]*>\s*<span[^>]*id="dshStatusDot"[^>]*><\/span><span>DeepSeek Harness<\/span>/);
    assert.doesNotMatch(readRes.contents[0].text, /DSH \(DeepSeek \/ Qwen\)/);
    assert.match(readRes.contents[0].text, /<html lang="zh-CN" data-theme="fuling">/);
    assert.ok(readRes.contents[0].text.includes('风绫'));
    assert.ok(readRes.contents[0].text.includes(`id="bannerImg" src="${bannerSrc}"`));
    for (const id of [
      'fastSpeedToggle', 'fastSpeedTrack', 'fastSpeedBadge', 'fastSpeedDesc',
      'codexMissingNotice', 'dshMissingNotice',
      'dshUpdatedLabel', 'dshSourceBadge', 'btnRefreshDsh', 'dshRefreshIcon',
      'dshWarningNotice', 'dshPricingBadge', 'dshPricingDetail', 'dshBalanceBreakdown',
      'dshEffortField', 'dshEffortLabel', 'dshEffortHint', 'dshEffortBar', 'dshEffortDesc',
    ]) {
      assert.ok(readRes.contents[0].text.includes(`id="${id}"`), `missing UI marker ${id}`);
    }

    const uploadRes = await client.callTool({
      name: 'desk_set_banner',
      arguments: { dataUrl: PNG_BANNER_DATA_URL, position: { x: 40, y: 33, scale: 1.5 } },
    });
    assert.ok(!uploadRes.isError, JSON.stringify(uploadRes.content));
    assert.deepEqual(uploadRes.structuredContent, {
      bannerDataUrl: PNG_BANNER_DATA_URL,
      bannerPosition: { x: 40, y: 33, scale: 1.5 },
    });

    const moveRes = await client.callTool({
      name: 'desk_set_banner',
      arguments: { position: { x: 30, y: 65 } },
    });
    assert.ok(!moveRes.isError, JSON.stringify(moveRes.content));
    assert.deepEqual(moveRes.structuredContent, {
      bannerDataUrl: PNG_BANNER_DATA_URL,
      bannerPosition: { x: 30, y: 65, scale: 1 },
    });
    const bannerState = await client.callTool({ name: 'desk_get_state', arguments: {} });
    assert.equal(bannerState.structuredContent.bannerDataUrl, PNG_BANNER_DATA_URL);
    assert.deepEqual(bannerState.structuredContent.bannerPosition, moveRes.structuredContent.bannerPosition);

    const resetRes = await client.callTool({ name: 'desk_set_banner', arguments: { dataUrl: null } });
    assert.ok(!resetRes.isError, JSON.stringify(resetRes.content));
    assert.deepEqual(resetRes.structuredContent, { bannerDataUrl: null, bannerPosition: DEFAULT_BANNER_POSITION });

    const dshPatch = { enabled: false, provider: 'qwen', model: 'qwen3.8-flash', reasoningEffort: 'max', maxTotalTimeoutSec: 1200 };
    const updateRes = await client.callTool({
      name: 'desk_update_settings',
      arguments: { maxTotalTimeoutSec: 900, dsh: dshPatch, fastMode: true },
    });
    assert.ok(!updateRes.isError, JSON.stringify(updateRes.content));
    const expectedDsh = { ...dshPatch, mode: 'workspace-write', timeoutSec: 240 };
    assert.equal(updateRes.structuredContent.settings.maxTotalTimeoutSec, 900);
    assert.equal(updateRes.structuredContent.settings.fastMode, true);
    assert.deepEqual(updateRes.structuredContent.settings.dsh, expectedDsh);
    assert.deepEqual(readSettings(dataDir).dsh, expectedDsh);

    const invalidEffort = await client.callTool({
      name: 'desk_update_settings', arguments: { dsh: { reasoningEffort: 'ultra' } },
    });
    assert.equal(invalidEffort.isError, true);
    assert.deepEqual(readSettings(dataDir).dsh, expectedDsh);

    const callRes = await client.callTool({ name: 'open_agent_desk', arguments: {} });
    assert.deepEqual(callRes.structuredContent.availability, {
      codex: { installed: true, hasLocalData: true },
      dsh: { installed: true, hasLocalData: true },
    });
    assert.equal(callRes.structuredContent.dataDir, dataDir);
    assert.equal(callRes.structuredContent.settings.model, 'gpt-6.2-sol');
    assert.equal(callRes.structuredContent.settings.maxTotalTimeoutSec, 900);
    assert.equal(callRes.structuredContent.codexHome, TEST_HOMES.CODEX_HOME);
    assert.equal(callRes.structuredContent.quota.source, 'local-session');
    assert.equal(callRes.structuredContent.quota.fiveHour.remainingPercent, 75);
    assert.equal(callRes.structuredContent.bannerDataUrl, null);
    assert.deepEqual(callRes.structuredContent.bannerPosition, DEFAULT_BANNER_POSITION);
    assert.deepEqual(callRes.structuredContent.settings.dsh, expectedDsh);
    assert.match(callRes.content[0].text, /静默 300s \/ 兜底 900s/);
    assert.match(callRes.content[0].text, /⚡极速/);
    assert.match(callRes.content[0].text, /\(qwen\/qwen3\.8-flash · 静默 240s \/ 兜底 1200s\)/);
    assert.ok(callRes.structuredContent.dshCatalog.providers.some(({ id }) => id === 'qwen'));
    assert.equal(callRes.structuredContent.dshCatalog.dshHome, TEST_HOMES.DSH_HOME);
    assert.equal(callRes.structuredContent.dshUsage.balance, 8.25);
    assert.equal(callRes.structuredContent.dshUsage.todayUsage, 0.125);

    for (const [dsh, summary] of [
      [{ model: 'qwen-reasoning' }, /\(qwen\/qwen-reasoning · max · 静默 240s/],
      [{ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' }, /\(deepseek-official\/deepseek-flash · low · 静默 240s/],
    ]) {
      const changed = await client.callTool({ name: 'desk_update_settings', arguments: { dsh } });
      assert.ok(!changed.isError, JSON.stringify(changed.content));
      const next = await client.callTool({ name: 'desk_get_state', arguments: {} });
      assert.match(next.content[0].text, summary);
    }
  } finally {
    await client.close();
  }
});
