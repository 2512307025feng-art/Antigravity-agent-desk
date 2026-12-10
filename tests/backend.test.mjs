import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess, { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CODEX_RESET_NOTICE_FILE,
  COPILOT_PRICING_DOCS_URL,
  DEFAULT_BANNER_POSITION,
  DEFAULT_SETTINGS,
  PLUGIN_ROOT,
  appendActivityEvent,
  buildDshOverlayYaml,
  clearActivityBoard,
  detectAgentAvailability,
  encodeLspMessage,
  getChineseHolidaySchedule,
  getDashboardState,
  getDeepSeekPricingTier,
  normalizeCopilotModels,
  normalizeCopilotQuota,
  parseCopilotUsagePayload,
  parseLspFrames,
  pickCliCandidate,
  pickPreferredCodexCandidate,
  readBannerDataUrl,
  readBannerPosition,
  readActivityBoard,
  readActivityRunDocument,
  readCodexQuota,
  readCodexResetNotice,
  readCopilotCache,
  readCopilotCatalog,
  readCopilotUsage,
  readDshCatalog,
  readDshUsage,
  readGlobalConfig,
  readModelsCatalog,
  readSettings,
  recordCopilotUsage,
  recordCopilotUsageFromFile,
  refreshCopilotState,
  refreshDshUsage,
  resolveCliCandidate,
  resolveCodexAppServerSpawn,
  resolveCodexHome,
  resolveCopilotHome,
  resolveCopilotModelPricing,
  saveBannerDataUrl,
  saveBannerPosition,
  saveCodexResetNotice,
  stopActivityRun,
  syncAgentsPriorityRule,
  syncGlobalConfig,
  updateSettings,
  writeCopilotCache,
} from '../src/backend.mjs';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-agent-desk-test-'));
const TEST_HOMES = Object.freeze({
  CODEX_HOME: path.join(TEST_ROOT, 'codex'),
  DSH_HOME: path.join(TEST_ROOT, 'dsh'),
  COPILOT_HOME: path.join(TEST_ROOT, 'copilot'),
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

  const copilotHome = TEST_HOMES.COPILOT_HOME;
  fs.mkdirSync(copilotHome, { recursive: true });
  fs.writeFileSync(path.join(copilotHome, 'config.json'), JSON.stringify({
    lastLoggedInUser: { login: 'fixture-copilot-user', host: 'https://github.com' },
    loggedInUsers: [{ login: 'fixture-copilot-user', host: 'https://github.com' }],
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
  assert.equal(DEFAULT_SETTINGS.dsh.reasoningEffort, 'off');
  assert.equal(DEFAULT_SETTINGS.dsh.maxThinkingSec, 60);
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
    reasoningEffort: 'off',
    mode: 'workspace-write',
    timeoutSec: 240,
    maxTotalTimeoutSec: 1800,
    maxThinkingSec: 60,
  });
  assert.deepEqual(initial.copilot, {
    enabled: true,
    model: 'auto',
    reasoningEffort: 'medium',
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
    dsh: { timeoutSec: 300, maxTotalTimeoutSec: 60, maxThinkingSec: 14, reasoningEffort: 'unknown' },
    copilot: { timeoutSec: 360, maxTotalTimeoutSec: 90, reasoningEffort: 'invalid' },
  }));
  assert.deepEqual(readSettings(legacyDir), {
    ...initial,
    timeoutSec: 600,
    maxTotalTimeoutSec: 600,
    dsh: { ...initial.dsh, timeoutSec: 300, maxTotalTimeoutSec: 300 },
    copilot: { ...initial.copilot, timeoutSec: 360, maxTotalTimeoutSec: 360 },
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
    mode: 'workspace-write',
    fastMode: true,
    timeoutSec: 180,
    maxTotalTimeoutSec: 900,
    disableNodeRepl: false,
    dsh: initial.dsh,
    copilot: initial.copilot,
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

  const raisedIdle = updateSettings(dir, { timeoutSec: 1000, dsh: { timeoutSec: 1300 }, copilot: { timeoutSec: 900 } });
  assert.equal(raisedIdle.maxTotalTimeoutSec, 1000);
  assert.equal(raisedIdle.dsh.maxTotalTimeoutSec, 1300);
  assert.equal(raisedIdle.copilot.maxTotalTimeoutSec, 1800);
  assert.deepEqual(updateSettings(dir, { maxTotalTimeoutSec: 60, dsh: { maxTotalTimeoutSec: 60 }, copilot: { maxTotalTimeoutSec: 60 } }), {
    ...raisedIdle,
    copilot: { ...raisedIdle.copilot, maxTotalTimeoutSec: 900 },
  });
  assert.equal(updateSettings(dir, { fastMode: false }).fastMode, false);

  // Copilot 设置校验
  const copilotUpdated = updateSettings(dir, {
    copilot: { enabled: false, model: 'claude-sonnet-5.5', reasoningEffort: ' xhigh ', mode: 'read-only', timeoutSec: 180, maxTotalTimeoutSec: 1200 },
  });
  assert.deepEqual(copilotUpdated.copilot, {
    enabled: false,
    model: 'claude-sonnet-5.5',
    reasoningEffort: 'xhigh',
    mode: 'read-only',
    timeoutSec: 180,
    maxTotalTimeoutSec: 1200,
  });
  assert.throws(() => updateSettings(dir, { copilot: null }), /copilot/);
  for (const [field, value] of Object.entries({
    enabled: 'yes',
    model: '  ',
    reasoningEffort: 'ultra',
    mode: 'yolo',
    timeoutSec: 29,
    maxTotalTimeoutSec: 9999,
  })) {
    assert.throws(() => updateSettings(dir, { copilot: { [field]: value } }), new RegExp(`copilot\\.${field}`));
  }
  for (const maxThinkingSec of [0, 15, 45, 600]) {
    assert.equal(updateSettings(dir, { dsh: { maxThinkingSec } }).dsh.maxThinkingSec, maxThinkingSec);
    assert.equal(readSettings(dir).dsh.maxThinkingSec, maxThinkingSec);
  }
  for (const maxThinkingSec of [-1, 1, 14, 30.5, 601, '60', false, null]) {
    assert.throws(() => updateSettings(dir, { dsh: { maxThinkingSec } }), /dsh\.maxThinkingSec/);
  }
  assert.equal(readSettings(dir).dsh.maxThinkingSec, 600);
});

const DSH_OVERLAY_CHANNELS = [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      qwen:',
  '        baseURL: https://dashscope.example/v1',
  '        apiKey: ${env.QWEN_API_KEY}',
  '        models:',
  '          - id: qwen3.8-flash',
  '            name: Qwen Flash',
  "          - id: 'deepseek-v4.1-flash-1017' # Keep the original ID and comment",
  '            reasoningEfforts:',
  '              high: high',
  '            compat:',
  '              maxTokensField: max_tokens',
  '      cloudflare-workers-ai:',
  '        models:',
  '          - id: "@cf/zai-org/glm-5.3-flash"',
  '            reasoningEfforts: { high: high } # Preserve inline map',
  '            compat: { supportsDeveloperRole: false, maxTokensField: max_tokens }',
  '          - id: qwen3.8-flash',
  '            reasoningEfforts: false # No thinking support',
  '          - id: deepseek-v4.1-flash-1017',
  '          - id: generic-model',
  '            reasoningEfforts: { off: null, }',
  '      ali-gateway:',
  '        baseURL: https://dashscope.example/v1',
  '        models:',
  '          - id: deepseek-alias',
  '',
].join('\n');

test('buildDshOverlayYaml configures both DeepSeek official plugins for the chosen effort', () => {
  for (const [provider, reasoningEffort, effort] of [
    ['deepseek-official', 'off', 'off'],
    ['deepseek-official', 'low', 'low'],
    ['deepseek-official', 'high', 'high'],
    ['deepseek-account', 'max', 'max'],
    ['deepseek-account', 'medium', 'off'],
    ['deepseek-account', '', 'off'],
    ['deepseek-account', 'invalid', 'off'],
  ]) {
    const overlay = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: 'deepseek-flash', reasoningEffort });
    const thinking = effort === 'off' ? 'disabled' : 'enabled';
    assert.equal(overlay, DSH_OVERLAY_CHANNELS + [
      '- id: llm-deepseek',
      '  name: "@deepseek-ai/dsh-llm-deepseek-api-key"',
      '  config:',
      `    thinking: ${thinking}`,
      `    reasoningEffort: ${effort}`,
      '- id: llm-deepseek-account',
      '  name: "@deepseek-ai/dsh-llm-deepseek-account"',
      '  config:',
      `    thinking: ${thinking}`,
      `    reasoningEffort: ${effort}`,
      '- id: agent-default-model',
      '  name: "@deepseek-ai/dsh-agent-default-model"',
      '  config:',
      `    provider: "${provider}"`,
      '    model: "deepseek-flash"',
      `    reasoningEffort: "${effort}"`,
      '',
    ].join('\n'));
  }
});

test('buildDshOverlayYaml patches only the selected Qwen model and preserves CRLF', () => {
  for (const [model, updatedChannels] of [
    ['qwen3.8-flash', DSH_OVERLAY_CHANNELS.replace('            name: Qwen Flash\n', [
      '            reasoningEfforts:',
      '              off: null',
      '              low: low',
      '            compat:',
      '              supportsDeveloperRole: false',
      '              thinkingFormat: qwen',
      '            name: Qwen Flash',
      '',
    ].join('\n'))],
    ['deepseek-v4.1-flash-1017', DSH_OVERLAY_CHANNELS
      .replace('              high: high\n', '              off: null\n              low: low\n              high: high\n')
      .replace('              maxTokensField: max_tokens\n', [
        '              supportsDeveloperRole: false',
        '              thinkingFormat: qwen',
        '              maxTokensField: max_tokens',
        '',
      ].join('\n'))],
  ]) {
    const llmYaml = DSH_OVERLAY_CHANNELS.replaceAll('\n', '\r\n');
    const overlay = buildDshOverlayYaml({ llmYaml, provider: 'qwen', model, reasoningEffort: 'off' });
    const [channels, agent] = overlay.split('- id: agent-default-model\r\n');
    assert.equal(channels, updatedChannels.replaceAll('\n', '\r\n'), model);
    assert.ok(agent.includes(`    provider: "qwen"\r\n    model: "${model}"\r\n    reasoningEffort: "off"\r\n`));
    assert.doesNotMatch(overlay, /(?<!\r)\n/);
  }
});

test('buildDshOverlayYaml uses gateway and model formats and extends existing inline maps', () => {
  const provider = 'cloudflare-workers-ai';
  const glm = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: '@cf/zai-org/glm-5.3-flash' });
  assert.ok(glm.startsWith(DSH_OVERLAY_CHANNELS
    .replace('{ high: high } # Preserve inline map', '{ high: high, off: null, low: low } # Preserve inline map')
    .replace('{ supportsDeveloperRole: false, maxTokensField: max_tokens }',
      '{ supportsDeveloperRole: false, maxTokensField: max_tokens, thinkingFormat: zai }')));
  assert.match(glm, /    model: "@cf\/zai-org\/glm-5\.3-flash"\n    reasoningEffort: "off"\n$/);
  for (const [targetProvider, model, format] of [
    [provider, 'deepseek-v4.1-flash-1017', 'deepseek'],
    [provider, 'generic-model', 'qwen-chat-template'],
    ['ali-gateway', 'deepseek-alias', 'qwen'],
  ]) {
    const overlay = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider: targetProvider, model });
    assert.match(overlay, new RegExp(`supportsDeveloperRole: false\n +thinkingFormat: ${format}\n`));
    assert.match(overlay, /    reasoningEffort: "off"\n$/);
    if (model === 'generic-model') assert.ok(overlay.includes('reasoningEfforts: { off: null, low: low }'));
  }
});

test('buildDshOverlayYaml preserves channels for non-thinking or missing models', () => {
  const provider = 'cloudflare-workers-ai';
  const overlay = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: 'qwen3.8-flash', reasoningEffort: 'high' });
  const [channels, agent] = overlay.split('- id: agent-default-model\n');
  assert.equal(channels, DSH_OVERLAY_CHANNELS);
  assert.match(agent, /    model: "qwen3\.8-flash"\n$/);
  assert.doesNotMatch(agent, /reasoningEffort/);

  const missing = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: 'missing' });
  assert.ok(missing.startsWith(DSH_OVERLAY_CHANNELS + '- id: agent-default-model\n'));
});

test('buildDshOverlayYaml applies active Qwen and GLM effort mappings', () => {
  const llmYaml = DSH_OVERLAY_CHANNELS
    .replace('            name: Qwen Flash\n', [
      '            name: Qwen Flash',
      '            reasoningEfforts:',
      '              low: light',
      '              off: disabled',
      '            compat:',
      '              supportsDeveloperRole: true',
      '              thinkingFormat: qwen-chat-template',
      '',
    ].join('\n'))
    .replace('{ high: high } # Preserve inline map', '{ high: extended, off: disabled } # Preserve inline map');
  for (const effort of ['low', 'high', 'max', 'medium']) {
    const qwen = buildDshOverlayYaml({ llmYaml, provider: 'qwen', model: 'qwen3.8-flash', reasoningEffort: effort });
    const [qwenChannels, qwenAgent] = qwen.split('- id: agent-default-model\n');
    assert.equal(qwenChannels, llmYaml.replace('              low: light\n              off: disabled\n',
      (effort === 'low' ? '' : `              ${effort}: ${effort}\n`) + '              low: light\n              off: null\n'));
    assert.ok(qwenAgent.endsWith(`    provider: "qwen"\n    model: "qwen3.8-flash"\n    reasoningEffort: "${effort}"\n`));

    const provider = 'cloudflare-workers-ai';
    const model = '@cf/zai-org/glm-5.3-flash';
    const glm = buildDshOverlayYaml({ llmYaml, provider, model, reasoningEffort: effort });
    const [glmChannels, glmAgent] = glm.split('- id: agent-default-model\n');
    const newMapping = effort === 'high' ? '' : `, ${effort}: ${effort}`;
    assert.equal(glmChannels, llmYaml
      .replace('{ high: extended, off: disabled }', `{ high: extended, off: null${newMapping} }`)
      .replace('maxTokensField: max_tokens }', 'maxTokensField: max_tokens, thinkingFormat: zai }'));
    assert.ok(glmAgent.endsWith(`    provider: "${provider}"\n    model: "${model}"\n    reasoningEffort: "${effort}"\n`));
  }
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
  assert.deepEqual(getModel('qwen3.8-flash'), { id: 'qwen3.8-flash', name: 'Qwen Flash Fixture', ...officialEffort });
  assert.deepEqual(getModel('qwen-reasoning'), {
    id: 'qwen-reasoning', name: 'qwen-reasoning',
    reasoningSupported: true, efforts: ['off', 'minimal', 'high', 'max'], defaultEffort: 'high',
  });
  assert.deepEqual(getModel('qwen-flow'), {
    id: 'qwen-flow', name: 'qwen-flow',
    reasoningSupported: true, efforts: ['off', 'medium', 'xhigh'], defaultEffort: 'medium',
  });
  assert.deepEqual(getModel('qwen-false'), { id: 'qwen-false', name: 'qwen-false', ...unsupportedEffort });
  for (const id of ['qwen-empty', 'qwen-sequence', 'qwen-scalar']) {
    assert.deepEqual(getModel(id), { id, name: id, ...officialEffort });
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
    ['compatible', 'compatible-ledger-model', officialEffort],
    ['qwen', 'qwen-ledger-model', officialEffort],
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

test('DeepSeek pricing uses the 2027 official holidays and treats make-up weekends as weekends', () => {
  const holiday = '法定节假日全天谷价';
  const weekend = '周末全天谷价';
  assert.equal(getChineseHolidaySchedule(2027).source, 'official');
  for (const [day, reason, nextDay] of [
    ['01-01', holiday, '01-04'],
    ['01-31', weekend, '02-01'],
    ['02-05', holiday, '02-15'],
    ['02-13', holiday, '02-15'],
    ['02-14', weekend, '02-15'],
    ['04-05', holiday, '04-06'],
    ['05-05', holiday, '05-06'],
    ['05-08', weekend, '05-10'],
    ['06-09', holiday, '06-10'],
    ['09-15', holiday, '09-16'],
    ['09-26', weekend, '09-27'],
    ['10-01', holiday, '10-08'],
    ['10-07', holiday, '10-08'],
    ['10-09', weekend, '10-11'],
  ]) {
    const pricing = getDeepSeekPricingTier(Date.parse(`2027-${day}T10:00:00+08:00`));
    assert.equal(pricing.tier, 'valley', day);
    assert.equal(pricing.reason, reason, day);
    assert.equal(pricing.nextChangeAt, `2027-${nextDay}T01:00:00.000Z`, day);
    assert.equal(getDeepSeekPricingTier(Date.parse(pricing.nextChangeAt)).tier, 'peak', nextDay);
  }
  const yearEnd = getDeepSeekPricingTier(Date.parse('2026-12-31T18:00:00+08:00'));
  assert.equal(yearEnd.nextChangeAt, '2027-01-04T01:00:00.000Z');
});

test('DeepSeek pricing uses verified lunar festival dates for 2028–2035', () => {
  assert.deepEqual(getChineseHolidaySchedule(2028), {
    source: 'estimated',
    ranges: [
      ['2028-01-01', '2028-01-01'],
      ['2028-01-25', '2028-02-01'],
      ['2028-04-04', '2028-04-04'],
      ['2028-05-01', '2028-05-05'],
      ['2028-05-28', '2028-05-28'],
      ['2028-10-03', '2028-10-03'],
      ['2028-10-01', '2028-10-07'],
    ],
  });
  for (const day of [
    '2028-01-25', '2028-02-01', '2028-04-04', '2028-05-01', '2028-10-01',
    '2029-02-13', '2029-04-04', '2030-02-02', '2030-02-03', '2030-04-05',
    '2031-01-23', '2032-02-11', '2033-01-31', '2034-02-19', '2035-02-08',
  ]) {
    const pricing = getDeepSeekPricingTier(Date.parse(`${day}T10:00:00+08:00`));
    assert.equal(pricing.tier, 'valley', day);
    assert.equal(pricing.reason, '法定节假日全天谷价（历法推算）', day);
  }
  assert.equal(getDeepSeekPricingTier(Date.parse('2028-02-02T09:00:00+08:00')).tier, 'peak');
});

test('DeepSeek pricing estimates holidays with the offline calendar beyond 2035', () => {
  assert.deepEqual(getChineseHolidaySchedule(2038), {
    source: 'estimated',
    ranges: [
      ['2038-01-01', '2038-01-01'],
      ['2038-02-03', '2038-02-10'],
      ['2038-04-05', '2038-04-05'],
      ['2038-05-01', '2038-05-05'],
      ['2038-06-07', '2038-06-07'],
      ['2038-09-13', '2038-09-13'],
      ['2038-10-01', '2038-10-07'],
    ],
  });
  for (const day of ['01-01', '02-04', '04-05', '05-01', '06-07', '09-13', '10-01']) {
    const now = Date.parse(`2038-${day}T10:00:00+08:00`);
    const pricing = getDeepSeekPricingTier(now);
    assert.equal(pricing.tier, 'valley', day);
    assert.equal(pricing.reason, '法定节假日全天谷价（历法推算）', day);
    const nextChange = Date.parse(pricing.nextChangeAt);
    assert.ok(nextChange > now, day);
    assert.equal(getDeepSeekPricingTier(nextChange).tier, 'peak', day);
  }
  assert.ok(getChineseHolidaySchedule(2100).ranges.some(([start]) => start === '2100-04-05'));
});

test('DeepSeek pricing replaces a whole year with valid custom entries and caps searches at 60 days', () => {
  const customHolidays = {
    2027: ['2027-01-04', ['2027-02-02', '2027-02-01'], ['2027-1-05', '2027-01-06'], null],
    2028: [['2028-01-01', '2028-12-31']],
  };
  assert.deepEqual(getChineseHolidaySchedule(2027, customHolidays), {
    source: 'custom', ranges: [['2027-01-04', '2027-01-04']],
  });
  const formerHoliday = getDeepSeekPricingTier(Date.parse('2027-01-01T10:00:00+08:00'), { customHolidays });
  assert.equal(formerHoliday.tier, 'peak');
  const longHoliday = getDeepSeekPricingTier(Date.parse('2028-01-01T10:00:00+08:00'), { customHolidays });
  assert.equal(longHoliday.reason, '法定节假日全天谷价');
  assert.equal(longHoliday.nextChangeAt, null);
});

test('DSH usage and dashboard apply holidays.json and silently fall back if it is damaged', async (t) => {
  const dshHome = freshDir('dsh-custom-holidays');
  const dataDir = freshDir('custom-holidays');
  const file = path.join(dataDir, 'holidays.json');
  const customReason = '法定节假日全天谷价';
  let now = Date.parse('2028-01-02T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  fs.writeFileSync(file, JSON.stringify({
    2028: [['2028-01-01', '2028-01-03'], '2028-06-09', ['2028-13-3', '2028-13-4']],
    2029: ['invalid', '2029-02-29', ['2029-13-01', '2029-13-10']],
    '02028': [['2028-01-01', '2028-12-31']],
  }));
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: fixture-api-key\n');
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ balance_infos: [
    { currency: 'CNY', total_balance: '4', topped_up_balance: '4', granted_balance: '0' },
  ] }));

  assert.equal(readDshUsage(dshHome).pricingTier.reason, '周末全天谷价');
  assert.equal(readDshUsage(dshHome, { dataDir }).pricingTier.reason, customReason);
  now = Date.parse('2028-06-09T10:00:00+08:00');
  assert.equal(readDshUsage(dshHome, { dataDir }).pricingTier.reason, customReason);

  const availability = {
    codex: { installed: false, hasLocalData: false },
    dsh: { installed: true, hasLocalData: true },
  };
  const options = { dshHome, availability };
  const local = await getDashboardState(dataDir, options);
  assert.equal(local.dshUsage.pricingTier.reason, customReason);
  assert.equal(fetchMock.mock.callCount(), 0);
  const live = await getDashboardState(dataDir, { ...options, refreshDshBalance: true });
  assert.equal(live.dshUsage.source, 'live-api');
  assert.equal(live.dshUsage.pricingTier.reason, customReason);
  assert.equal(fetchMock.mock.callCount(), 1);
  const cooled = await refreshDshUsage(dshHome, { dataDir });
  assert.match(cooled.warning, /秒后刷新/);
  assert.equal(cooled.pricingTier.reason, customReason);
  const cached = readDshUsage(dshHome, dataDir);
  assert.equal(cached.source, 'cached-live');
  assert.equal(cached.balance, live.dshUsage.balance);
  assert.equal(cached.pricingTier.reason, customReason);

  now = Date.parse('2029-01-01T10:00:00+08:00');
  assert.equal(readDshUsage(dshHome, { dataDir }).pricingTier.reason, '法定节假日全天谷价（历法推算）');
  fs.writeFileSync(file, '{"2028": [');
  now = Date.parse('2028-01-25T10:00:00+08:00');
  const fallback = readDshUsage(dshHome, { dataDir });
  assert.equal(fallback.pricingTier.reason, '法定节假日全天谷价（历法推算）');
  assert.equal(fallback.warning, null);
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
  assert.equal(quota.resetCredits, null);
  assert.equal(quota.extraCredits, null);
});

test('readCodexQuota caches reset credits and extra credits from the existing app-server RPC', async (t) => {
  const dataDir = freshDir('codex-quota-meta');
  const rateLimits = {
    primary: { usedPercent: 45, windowDurationMins: 300 },
    secondary: { usedPercent: 60, windowDurationMins: 10080 },
    credits: { hasCredits: true, unlimited: false, balance: '12.50' },
    planType: 'plus',
  };
  const expiration = '2026-12-31T00:00:00Z';
  let response = {
    rateLimits,
    rateLimitResetCredits: {
      availableCount: 3,
      credits: [
        { id: 'one', type: 'weekly', label: '周额度', expiresAt: 1798675200 },
        { id: 'two', expires_at: expiration },
        { expiration },
      ],
    },
  };
  const calls = [];
  const mockSpawn = t.mock.method(childProcess, 'spawn', (command, args) => {
    assert.equal(command, process.execPath);
    assert.deepEqual(args, ['app-server']);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stdin = new Writable({
      write(chunk, encoding, callback) {
        const { id, method } = JSON.parse(chunk.toString('utf8'));
        calls.push(method);
        if (id != null) {
          const result = method === 'account/rateLimits/read' ? response : {};
          queueMicrotask(() => child.stdout.write(`${JSON.stringify({ id, result })}\n`));
        }
        callback();
      },
    });
    return child;
  });
  syncBuiltinESMExports();
  const previousBin = process.env.CODEX_BIN;
  process.env.CODEX_BIN = process.execPath;
  t.after(() => {
    mockSpawn.mock.restore();
    syncBuiltinESMExports();
    if (previousBin === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = previousBin;
  });
  let nowMs = Date.parse('2026-12-01T12:00:00Z');
  t.mock.method(Date, 'now', () => nowMs);

  const expectedResetCredits = {
    availableCount: 3,
    credits: [
      { id: 'one', type: 'weekly', label: '周额度', expiresAt: 1798675200 },
      { id: 'two', type: null, label: null, expiresAt: expiration },
      { id: null, type: null, label: null, expiresAt: expiration },
    ],
  };
  const metaPath = path.join(dataDir, 'codex-quota-meta.json');
  const live = await readCodexQuota(undefined, { dataDir, refreshLive: true });
  assert.equal(live.source, 'live-rpc', live.warning);
  assert.equal(live.fiveHour.remainingPercent, 55);
  assert.deepEqual(live.resetCredits, expectedResetCredits);
  assert.deepEqual(live.extraCredits, rateLimits.credits);
  assert.deepEqual(JSON.parse(fs.readFileSync(metaPath, 'utf8')), {
    updatedAt: live.updatedAt,
    resetCredits: expectedResetCredits,
    extraCredits: rateLimits.credits,
  });

  const passive = await readCodexQuota(undefined, { dataDir });
  assert.equal(passive.source, 'local-session');
  assert.equal(passive.fiveHour.remainingPercent, 75);
  assert.deepEqual(passive.resetCredits, expectedResetCredits);
  assert.deepEqual(passive.extraCredits, rateLimits.credits);
  assert.equal(passive.resetCreditsUpdatedAt, live.updatedAt);
  const state = await getDashboardState(dataDir, {
    availability: {
      codex: { installed: true, hasLocalData: true },
      dsh: { installed: true, hasLocalData: true },
      copilot: { installed: true, hasLocalData: true },
    },
  });
  assert.deepEqual(state.quota, passive);
  assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'account/rateLimits/read']);

  const localHome = freshDir('codex-quota-local');
  const sessions = path.join(localHome, 'sessions');
  fs.mkdirSync(sessions);
  const emptyResetCredits = { availableCount: 0, credits: [] };
  fs.writeFileSync(path.join(sessions, 'local.jsonl'), JSON.stringify({
    payload: {
      rateLimits: { primary: rateLimits.primary },
      rateLimitResetCredits: emptyResetCredits,
    },
  }));
  const mixed = await readCodexQuota(localHome, { dataDir });
  assert.deepEqual(mixed.resetCredits, emptyResetCredits);
  assert.deepEqual(mixed.extraCredits, rateLimits.credits);

  nowMs += 21_000;
  response = {
    rate_limits: rateLimits,
    rate_limit_reset_credits: { available_count: 0, credits: [] },
  };
  const snakeCase = await readCodexQuota(undefined, { dataDir, refreshLive: true });
  assert.equal(snakeCase.source, 'live-rpc', snakeCase.warning);
  assert.deepEqual(snakeCase.resetCredits, emptyResetCredits);
  assert.deepEqual((await readCodexQuota(undefined, { dataDir })).resetCredits, emptyResetCredits);

  fs.writeFileSync(metaPath, '{broken-json');
  const uncached = await readCodexQuota(undefined, { dataDir });
  assert.equal(uncached.source, 'local-session');
  assert.equal(uncached.resetCredits, null);
  assert.equal(uncached.extraCredits, null);
});

test('Codex reset notices persist, expire at reset time and can be cleared', () => {
  const dataDir = freshDir('codex-reset-notice');
  const filePath = path.join(dataDir, CODEX_RESET_NOTICE_FILE);
  const nowMs = Date.parse('2026-12-01T00:00:00Z');
  const resetAt = '2026-12-02T16:00:00-08:00';
  const empty = { active: false, expired: false, resetAt: null, label: '', note: '', updatedAt: null };
  assert.deepEqual(readCodexResetNotice(dataDir, { nowMs }), empty);
  fs.writeFileSync(filePath, '{broken-json');
  assert.deepEqual(readCodexResetNotice(dataDir, { nowMs }), empty);

  const notice = saveCodexResetNotice(dataDir, {
    resetAt, label: `  ${'全'.repeat(90)} `, note: `  ${'额'.repeat(210)}  `,
  }, { nowMs });
  assert.deepEqual(notice, {
    active: true,
    expired: false,
    resetAt: '2026-12-03T00:00:00.000Z',
    label: '全'.repeat(80),
    note: '额'.repeat(200),
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
  assert.throws(() => saveCodexResetNotice(dataDir, { resetAt: 'invalid' }, { nowMs }), /resetAt/);
  assert.deepEqual(readCodexResetNotice(dataDir, { nowMs: Date.parse(resetAt) }), {
    ...notice, active: false, expired: true,
  });
  for (const payload of [{ clear: true, resetAt }, { resetAt: '' }, null]) {
    assert.equal(saveCodexResetNotice(dataDir, { resetAt }, { nowMs }).label, '官方全局重置');
    assert.deepEqual(saveCodexResetNotice(dataDir, payload, { nowMs }), empty);
    assert.equal(fs.existsSync(filePath), false);
    assert.deepEqual(readCodexResetNotice(dataDir, { nowMs }), empty);
  }
});

test('Windows CLI discovery skips POSIX and PowerShell shims and ranks runnable suffixes', () => {
  const npmDir = freshDir('npm');
  const shim = path.join(npmDir, 'codex');
  const ps1 = shim + '.ps1';
  const cmd = shim + '.cmd';
  const bat = shim + '.bat';
  const com = shim + '.com';
  const exe = shim + '.EXE';
  const earlierCmd = path.join(freshDir('earlier-path'), 'codex.cmd');
  const directory = path.join(npmDir, 'directory.exe');

  fs.writeFileSync(shim, '#!/bin/sh\n');
  for (const file of [ps1, cmd, bat, com, exe, earlierCmd]) fs.writeFileSync(file, '');
  fs.mkdirSync(directory);

  assert.equal(pickCliCandidate(['', shim, ps1, directory], 'win32'), null);
  assert.equal(pickCliCandidate([shim, ps1, bat, cmd], 'win32'), cmd);
  assert.equal(pickCliCandidate([bat, earlierCmd, cmd], 'win32'), earlierCmd);
  assert.equal(pickCliCandidate([cmd, bat, com], 'win32'), com);
  assert.equal(pickCliCandidate([cmd, com, exe], 'win32'), exe);
  assert.equal(pickCliCandidate(['', shim, cmd], 'linux'), shim);
});

test('Windows CLI overrides resolve extensionless and PowerShell paths to runnable siblings', () => {
  const shim = path.join(freshDir('codex-override'), 'codex');
  const ps1 = shim + '.ps1';
  const cmd = shim + '.cmd';
  const exe = shim + '.exe';

  fs.writeFileSync(shim, '#!/bin/sh\n');
  fs.writeFileSync(ps1, '');
  assert.equal(resolveCliCandidate(shim, 'win32'), null);
  assert.equal(resolveCliCandidate(shim, 'linux'), shim);
  fs.writeFileSync(cmd, '');
  assert.equal(resolveCliCandidate(shim, 'win32'), cmd);
  assert.equal(resolveCliCandidate(ps1, 'win32'), cmd);
  assert.equal(resolveCliCandidate(exe, 'win32'), null);
  fs.writeFileSync(exe, '');
  assert.equal(resolveCliCandidate(shim, 'win32'), exe);
  assert.equal(resolveCliCandidate(ps1, 'win32'), exe);
  assert.equal(resolveCliCandidate(cmd, 'win32'), cmd);
});

test('Codex app-server launches native Windows and non-Windows binaries directly', () => {
  const dir = freshDir('codex-direct');
  const env = { CODEX_HOME: dir };
  for (const [platform, exe] of [['win32', 'codex.exe'], ['linux', 'codex.cmd']]) {
    const command = path.join(dir, exe);
    const launch = resolveCodexAppServerSpawn(command, env, { platform });
    assert.deepEqual(launch, {
      command,
      args: ['app-server'],
      env,
      windowsVerbatimArguments: false,
      mode: 'direct',
    });
    assert.notEqual(launch.env, env);
  }
});

test('Codex app-server launches the official npm entry point with Node', () => {
  const dir = freshDir('codex-npm-shim');
  const exe = path.join(dir, 'codex.cmd');
  const codexJs = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const env = { CODEX_HOME: dir };
  fs.mkdirSync(path.dirname(codexJs), { recursive: true });
  fs.writeFileSync(codexJs, '');

  assert.deepEqual(resolveCodexAppServerSpawn(exe, env, { platform: 'win32' }), {
    command: process.execPath,
    args: [codexJs, 'app-server'],
    env,
    windowsVerbatimArguments: false,
    mode: 'node-script',
  });
});

test('Codex app-server wraps standalone Windows shims with fixed cmd.exe arguments', () => {
  const dir = freshDir('codex shim & (standalone)');
  const exe = path.join(dir, 'codex.cmd');
  const bat = path.join(dir, 'codex.BAT');
  const env = { CODEX_HOME: dir };
  const options = { platform: 'win32' };

  assert.deepEqual(resolveCodexAppServerSpawn(exe, env, options), {
    command: 'cmd.exe',
    args: ['/d', '/v:off', '/s', '/c', '""%AGENT_DESK_CODEX_BIN%" app-server"'],
    env: { ...env, AGENT_DESK_CODEX_BIN: exe },
    windowsVerbatimArguments: true,
    mode: 'cmd-wrapper',
  });
  assert.equal(resolveCodexAppServerSpawn(bat, { COMSPEC: 'custom-cmd.exe' }, options).command, 'custom-cmd.exe');
  assert.equal(
    resolveCodexAppServerSpawn(bat, { ComSpec: 'preferred.exe', COMSPEC: 'other.exe' }, options).command,
    'preferred.exe',
  );
  assert.deepEqual(env, { CODEX_HOME: dir });

  for (const character of ['\r', '\n', '\0', '"']) {
    const invalid = path.join(dir, 'bad' + character + '.cmd');
    assert.throws(() => resolveCodexAppServerSpawn(invalid, env, options), /路径包含无效字符/);
  }
});

const pkgVersion = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')).version;
const mockCodexAppServer = String.raw`
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
assert.deepEqual(process.argv.slice(2), ['app-server']);

let initialized = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'notifications/initialized') {
    initialized = true;
    return;
  }
  let result = {};
  if (method === 'initialize') {
    assert.equal(params.clientInfo.name, 'antigravity-agent-desk');
    assert.equal(params.clientInfo.version, ${JSON.stringify(pkgVersion)});
  } else {
    assert.equal(method, 'account/rateLimits/read');
    assert.ok(initialized);
    result = {
      rateLimits: {
        planType: 'plus',
        primary: { usedPercent: 12, windowDurationMins: 300 },
        secondary: { usedPercent: 36, windowDurationMins: 10080 },
      },
    };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
});
`;

for (const mode of ['node-script', 'cmd-wrapper']) {
  test(`Windows live Codex quota works through ${mode}`, { skip: process.platform !== 'win32' }, async (t) => {
    const dir = freshDir(mode === 'node-script' ? 'codex-npm-global' : 'codex shim & (standalone) ! %SystemRoot%');
    const home = freshDir('live-codex-home');
    const shim = path.join(dir, 'codex');
    const cmd = shim + '.cmd';

    if (mode === 'node-script') {
      const codexJs = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      fs.mkdirSync(path.dirname(codexJs), { recursive: true });
      fs.writeFileSync(codexJs, mockCodexAppServer);
      fs.writeFileSync(shim, '#!/bin/sh\nexit 98\n');
      fs.writeFileSync(cmd, '@exit /b 99\r\n');
    } else {
      fs.writeFileSync(path.join(dir, 'mock-app-server.cjs'), mockCodexAppServer);
      fs.writeFileSync(cmd, '@echo off\r\n"%AGENT_DESK_TEST_NODE%" "%~dp0mock-app-server.cjs" %*\r\n');
    }

    const env = {
      CODEX_BIN: mode === 'node-script' ? shim : cmd,
      AGENT_DESK_TEST_NODE: process.execPath,
    };
    const previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    t.after(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, env);

    // Isolate the module-level live refresh cooldown for each scenario.
    const backendUrl = new URL('../src/backend.mjs', import.meta.url);
    backendUrl.searchParams.set('fixture', mode);
    const backend = await import(backendUrl);
    const quota = await backend.readCodexQuota(home, { refreshLive: true });
    assert.equal(quota.source, 'live-rpc', quota.warning);
    assert.equal(quota.available, true);
    assert.equal(quota.planType, 'plus');
    assert.equal(quota.fiveHour.remainingPercent, 88);
    assert.equal(quota.weekly.remainingPercent, 64);
  });
}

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
  const copilotHome = freshDir('detect-copilot');
  const options = { codexHome, dshHome, copilotHome, codexInstalled: false, dshInstalled: true, copilotInstalled: true };
  assert.deepEqual(detectAgentAvailability(options), {
    codex: { installed: false, hasLocalData: false },
    dsh: { installed: true, hasLocalData: false },
    copilot: { installed: true, hasLocalData: false },
  });

  fs.mkdirSync(path.join(codexHome, 'sessions'));
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), '');
  fs.writeFileSync(path.join(copilotHome, 'config.json'), '{}');
  assert.deepEqual(detectAgentAvailability(options), {
    codex: { installed: false, hasLocalData: true },
    dsh: { installed: true, hasLocalData: true },
    copilot: { installed: true, hasLocalData: true },
  });
});

for (const [name, codexInstalled, dshInstalled, copilotInstalled] of [
  ['DSH only', false, true, false],
  ['Codex only', true, false, false],
  ['Copilot only', false, false, true],
  ['all CLIs', true, true, true],
  ['no CLI', false, false, false],
]) {
  test('dashboard initializes settings with ' + name, async () => {
    const dataDir = freshDir('first-settings');
    const availability = {
      codex: { installed: codexInstalled, hasLocalData: codexInstalled },
      dsh: { installed: dshInstalled, hasLocalData: dshInstalled },
      copilot: { installed: copilotInstalled, hasLocalData: copilotInstalled },
    };
    const state = await getDashboardState(dataDir, { availability });
    const file = path.join(dataDir, 'settings.json');
    assert.deepEqual(state.availability, availability);
    const states = [codexInstalled, dshInstalled, copilotInstalled];
    const mixed = states.some(Boolean) && states.some((v) => !v);
    if (mixed) {
      assert.equal(state.settings.enabled, codexInstalled);
      assert.equal(state.settings.dsh.enabled, dshInstalled);
      assert.equal(state.settings.copilot.enabled, copilotInstalled);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), state.settings);
    } else {
      assert.equal(state.settings.enabled, true);
      assert.equal(state.settings.dsh.enabled, true);
      assert.equal(state.settings.copilot.enabled, true);
      assert.equal(fs.existsSync(file), false);
    }
  });
}

test('dashboard preserves manually saved settings when only one CLI is installed', async () => {
  const dataDir = freshDir('saved-settings');
  const file = path.join(dataDir, 'settings.json');
  const saved = '{ "enabled": true, "theme": "ink", "dsh": { "enabled": false }, "copilot": { "enabled": false } }\r\n';
  fs.writeFileSync(file, saved);
  const state = await getDashboardState(dataDir, {
    availability: {
      codex: { installed: false, hasLocalData: false },
      dsh: { installed: true, hasLocalData: true },
      copilot: { installed: true, hasLocalData: true },
    },
  });
  assert.equal(state.settings.enabled, true);
  assert.equal(state.settings.dsh.enabled, false);
  assert.equal(state.settings.copilot.enabled, false);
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
  const availability = detectAgentAvailability({
    codexHome, dshHome: dataDir, copilotHome: dataDir, codexInstalled: true, dshInstalled: false, copilotInstalled: false,
  });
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

function createDshLauncherFixture(t, { withMonitor = false } = {}) {
  const fixture = freshDir('dsh-launcher');
  for (const dir of ['scripts', 'src', 'data']) fs.mkdirSync(path.join(fixture, dir));
  const launcher = path.join(fixture, 'scripts', 'run-dsh-agent.ps1');
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'run-dsh-agent.ps1'), launcher);
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'src', 'backend.mjs'), path.join(fixture, 'src', 'backend.mjs'));
  if (withMonitor) {
    for (const script of ['liveness-monitor.ps1', 'activity-logger.ps1']) {
      fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', script), path.join(fixture, 'scripts', script));
    }
    // Restricted Windows sandboxes may deny both taskkill /T and Win32_Process.
    // Fall back to the real fixture PIDs so the test can still verify tree cleanup.
    fs.appendFileSync(path.join(fixture, 'scripts', 'liveness-monitor.ps1'), String.raw`
function Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName, [int]$OperationTimeoutSec)
    try {
        CimCmdlets\Get-CimInstance -ClassName $ClassName -OperationTimeoutSec $OperationTimeoutSec -ErrorAction Stop
        return
    } catch {}
    $childId = [int][IO.File]::ReadAllText($env:DESK_TEST_DSH_PID_FILE)
    $parentId = 0
    foreach ($processId in @($RootPid, $childId)) {
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) {
            [pscustomobject]@{
                ProcessId = $processId
                ParentProcessId = $parentId
                CreationDate = $process.StartTime
                KernelModeTime = $process.PrivilegedProcessorTime.Ticks
                UserModeTime = $process.UserProcessorTime.Ticks
                ReadTransferCount = 0
                WriteTransferCount = 0
            }
        }
        $parentId = $processId
    }
}
`);
  }

  const fakeDsh = path.join(fixture, 'fake-dsh.cmd');
  fs.writeFileSync(fakeDsh, '@echo off\r\nnode "%~dp0fake-dsh.cjs" "%~4" "%~5"\r\n');
  fs.writeFileSync(path.join(fixture, 'fake-dsh.cjs'), String.raw`
const fs = require('node:fs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const formatScenario = process.env.DESK_TEST_SCENARIO;
const scenario = formatScenario.replace(/^text-/, '');
const json = !formatScenario.startsWith('text-');
const emit = (type, fields) => process.stdout.write(JSON.stringify({ type, ...fields }) + '\n');
async function reasoningFor(ms) {
  if (!json) {
    // Split the reasoning header across separate reads, then stream without newlines.
    process.stderr.write('\ndsh: reas');
    await sleep(120);
    process.stderr.write('oning:\r\n');
  }
  const pulse = () => {
    if (json) emit('thinking');
    else process.stderr.write('thinking ');
  };
  const start = Date.now();
  do {
    pulse();
    await sleep(75);
  } while (Date.now() - start < ms);
  pulse();
}

async function main() {
  fs.readFileSync(0);
  if (process.argv[3] !== '--json') throw new Error('headless launcher must request --json');
  if (scenario === 'monitor') {
    fs.writeFileSync(process.env.DESK_TEST_DSH_PID_FILE, String(process.pid));
    process.stderr.write('fixture-pid=' + process.pid + '\n');
  }
  if (scenario === 'overlay') {
    process.stdout.write(fs.readFileSync(process.argv[2], 'utf8'));
    return;
  }
  if (scenario === 'tool') {
    await reasoningFor(600);
    if (json) emit('tool_start');
    await sleep(2200);
  } else if (scenario === 'rounds') {
    await reasoningFor(1300);
    if (json) emit('tool_start');
    await sleep(250);
    await reasoningFor(1300);
  } else {
    await reasoningFor(2600);
  }
  if (json) emit('result', { content: 'done' });
  else process.stdout.write('done\n');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
`);

  const run = (scenario, ...args) => {
    const stdoutPath = path.join(fixture, 'shell.stdout');
    const stderrPath = path.join(fixture, 'shell.stderr');
    const stdout = fs.openSync(stdoutPath, 'w');
    const stderr = fs.openSync(stderrPath, 'w');
    try {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
        env: {
          ...process.env,
          DESK_TEST_LAUNCHER: launcher,
          DESK_TEST_SCENARIO: scenario,
          DESK_TEST_DSH_PID_FILE: path.join(fixture, 'dsh.pid'),
        },
        stdio: ['ignore', stdout, stderr],
        timeout: 15_000,
        windowsHide: true,
      });
      return { ...result, stdout: fs.readFileSync(stdoutPath, 'utf8'), stderr: fs.readFileSync(stderrPath, 'utf8') };
    } finally {
      fs.closeSync(stdout);
      fs.closeSync(stderr);
    }
  };
  const parsed = run('overlay', '-Command', [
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

  const dataDir = path.join(fixture, 'data');
  const settingsFile = path.join(dataDir, 'settings.json');
  const launch = (dsh, args = [], scenario = 'overlay') => {
    fs.writeFileSync(settingsFile, JSON.stringify({ dsh }));
    return run(scenario, '-File', launcher, '-Prompt', 'fixture prompt', '-WorkDir', fixture, '-DshPath', fakeDsh, ...args);
  };
  return { launch, dataDir };
}

test('DSH PowerShell launcher applies settings and explicit effort overrides', {
  skip: process.platform !== 'win32',
}, (t) => {
  const fixture = createDshLauncherFixture(t);
  if (!fixture) return;
  const { launch, dataDir } = fixture;
  const qwen = { provider: 'qwen', model: 'qwen-reasoning' };
  const desktopPatch = path.join(TEST_HOMES.DSH_HOME, 'profiles', 'desktop', 'cordis.patch.yml');
  const originalDesktop = fs.readFileSync(desktopPatch, 'utf8');
  for (const [label, dsh, override, expected] of [
    ['official default', {}, undefined, 'off'],
    ['official saved and overridden', { reasoningEffort: 'high' }, 'max', 'max'],
    ['official saved and trimmed', { reasoningEffort: ' low ' }, undefined, 'low'],
    ['official invalid saved value', { reasoningEffort: 'medium' }, undefined, 'off'],
    ['official account override', { provider: 'deepseek-account', reasoningEffort: 'low' }, 'off', 'off'],
    ['third-party default with no declaration', { ...qwen, model: 'qwen3.8-flash' }, undefined, 'off'],
    ['third-party matching declaration', { ...qwen, reasoningEffort: ' max ' }, undefined, 'max'],
    ['third-party flow declaration', { ...qwen, model: 'qwen-flow', reasoningEffort: 'xhigh' }, undefined, 'xhigh'],
    ['third-party undeclared value', { ...qwen, reasoningEffort: 'low' }, undefined, 'low'],
    ['third-party absent declaration', { ...qwen, model: 'qwen3.8-flash', reasoningEffort: 'high' }, undefined, 'high'],
    ['third-party false declaration', { ...qwen, model: 'qwen-false', reasoningEffort: 'high' }, undefined, null],
    ['third-party explicit override', { ...qwen, model: 'qwen3.8-flash', reasoningEffort: 'high' }, 'medium', 'medium'],
  ]) {
    const launched = launch(dsh, override ? ['-ReasoningEffort', override] : []);
    assert.ifError(launched.error);
    assert.equal(launched.status, 0, label + ' - ' + (launched.stderr || launched.stdout));
    const official = dsh.provider !== 'qwen';
    assert.match(launched.stdout, /^- id: llm-pi-ai\r?$/m, label);
    if (official) {
      const thinking = expected === 'off' ? /^    thinking: disabled\r?$/gm : /^    thinking: enabled\r?$/gm;
      assert.equal(launched.stdout.match(thinking)?.length, 2, label);
    } else if (expected !== null) {
      assert.match(launched.stdout, /supportsDeveloperRole: false\r?\n +thinkingFormat: qwen/, label);
    }
    const overlay = launched.stdout.split('- id: agent-default-model')[1];
    assert.ok(overlay, label);
    const effort = overlay.match(/^    reasoningEffort: "([^"]+)"\r?$/m)?.[1] ?? null;
    assert.equal(effort, expected, label);
  }
  const rejected = launch({}, ['-ReasoningEffort', 'medium']);
  assert.ifError(rejected.error);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /off、low、high、max.*medium/);
  assert.equal(fs.readFileSync(desktopPatch, 'utf8'), originalDesktop);
  assert.deepEqual(fs.readdirSync(dataDir), ['settings.json']);
});

test('DSH PowerShell launcher trips the fuse only for continuous thinking', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const fixture = createDshLauncherFixture(t);
  if (!fixture) return;
  const { launch, dataDir } = fixture;

  for (const [label, scenario, saved, args, status] of [
    ['continuous stderr reasoning times out', 'text-continuous', 0, ['-MaxThinkingSec', '2'], 125],
    ['tool work after 0.6 s of thinking completes', 'text-tool', null, ['-MaxThinkingSec', '2'], 0],
    ['disabled fuse permits prolonged thinking', 'continuous', 60, ['-MaxThinkingSec', '0'], 0],
    ['invalid saved threshold falls back to the default', 'continuous', 2, [], 0],
    ['a new stderr marker restarts the timer', 'text-rounds', null, ['-MaxThinkingSec', '2'], 0],
    ['continuous JSON thinking times out in default mode', 'continuous', null, ['-MaxThinkingSec', '2'], 125],
    ['a JSON tool event ends the thinking round in default mode', 'rounds', null, ['-MaxThinkingSec', '2'], 0],
    ['continuous JSON thinking times out', 'continuous', null, ['-Json', '-MaxThinkingSec', '2'], 125],
    ['a JSON tool event ends the thinking round', 'rounds', null, ['-Json', '-MaxThinkingSec', '2'], 0],
  ]) {
    await t.test(label, () => {
      const dsh = saved === null ? {} : { maxThinkingSec: saved };
      const launched = launch(dsh, args, scenario);
      assert.ifError(launched.error);
      assert.equal(launched.status, status, launched.stderr || launched.stdout);
      if (status === 125) {
        assert.match(launched.stderr, /思考超时熔断.*阈值 2 秒.*已运行.*请切回 off 或拆小任务后重试/);
        assert.doesNotMatch(launched.stdout, /done|"type":"result"/);
      } else {
        assert.doesNotMatch(launched.stderr, /思考超时熔断/);
        assert.match(launched.stdout, args.includes('-Json') ? /"type":"result"/ : /done/);
      }
      assert.deepEqual(fs.readdirSync(dataDir), ['settings.json']);
    });
  }
});

test('DSH thinking timeout kills the monitored process tree before recording finish', {
  skip: process.platform !== 'win32',
}, (t) => {
  const fixture = createDshLauncherFixture(t, { withMonitor: true });
  if (!fixture) return;
  const { launch, dataDir } = fixture;
  const launched = launch({}, ['-MaxThinkingSec', '2'], 'monitor');
  assert.ifError(launched.error);
  assert.equal(launched.status, 125, launched.stderr || launched.stdout);
  const childPid = Number(launched.stderr.match(/fixture-pid=(\d+)/)?.[1]);
  assert.ok(childPid > 0);
  const events = fs.readFileSync(path.join(dataDir, 'activity.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.deepEqual(events.map(({ event }) => event), ['start', 'finish']);
  const [start, finish] = events;
  assert.equal(finish.runId, start.runId);
  assert.equal(finish.status, 'timeout');
  assert.equal(finish.exitCode, 125);
  assert.equal(finish.timeoutReason, 'thinking_timeout');
  assert.equal(finish.killOk, true);
  assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' }, finish.livenessDetail);
  assert.ok(finish.lastOutputAt);
  assert.match(finish.outputSummary, /思考超时熔断/);
  assert.equal(fs.readdirSync(dataDir).some((file) => file.startsWith('tmp-dsh-patch-')), false);
});

test('Copilot LSP framing handles UTF-8 multi-byte payloads, chunking and sticky frames', () => {
  const m1 = { jsonrpc: '2.0', id: 1, result: { login: '星弥测试', host: 'https://github.com' } };
  const m2 = { jsonrpc: '2.0', id: 2, result: { ok: true } };
  const combined = Buffer.concat([encodeLspMessage(m1), encodeLspMessage(m2)]);

  const half = parseLspFrames(combined.subarray(0, 25));
  assert.deepEqual(half.messages, []);
  const rest = parseLspFrames(Buffer.concat([half.remainder, combined.subarray(25)]));
  assert.deepEqual(rest.messages, [m1, m2]);
  assert.equal(rest.remainder.length, 0);
});

test('Copilot model normalization, cache persistence and local usage ledger aggregation', () => {
  const dataDir = freshDir('copilot-cache-ledger');
  const copilotHome = TEST_HOMES.COPILOT_HOME;
  assert.equal(resolveCopilotHome(copilotHome), copilotHome);

  // 未缓存时离线读取返回兜底 auto 模型
  const fallbackCatalog = readCopilotCatalog(dataDir, copilotHome);
  assert.equal(fallbackCatalog.cached, false);
  assert.equal(fallbackCatalog.models[0].id, 'auto');

  const normalizedModels = normalizeCopilotModels({
    models: [
      { id: 'auto', name: 'Auto', billing: {} },
      {
        id: 'claude-sonnet-5.5',
        name: 'Claude Sonnet 5.5',
        vendor: 'Anthropic',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['max', 'low', 'medium', 'high', 'invalid'],
        policy: { state: 'enabled' },
        modelPickerPriceCategory: 'medium',
        billing: { tokenPrices: { inputPrice: 200, outputPrice: 1000, cacheReadPrice: 10, cacheWritePrice: 250 } },
      },
      { id: 'disabled-model', policy: { state: 'disabled' } },
    ],
  });
  assert.equal(normalizedModels.length, 2);
  assert.deepEqual(normalizedModels[1].supportedReasoningEfforts, ['low', 'medium', 'high', 'max']);
  assert.equal(normalizedModels[1].vendor, 'Anthropic');
  assert.equal(normalizedModels[1].reasoningSupported, true);

  const quota = normalizeCopilotQuota({
    quotaSnapshots: {
      chat: { isUnlimitedEntitlement: true, remainingPercentage: 100, tokenBasedBilling: true, resetDate: '2026-12-01T00:00:00.000Z' },
      premium_interactions: { isUnlimitedEntitlement: false, remainingPercentage: 62.54, usedRequests: 150, entitlementRequests: 400, tokenBasedBilling: false, resetDate: '2026-12-01T00:00:00.000Z' },
    },
  });
  assert.equal(quota.chat.isUnlimited, true);
  assert.equal(quota.premium_interactions.remainingPercentage, 62.5);
  assert.equal(quota.premium_interactions.usedRequests, 150);

  writeCopilotCache(dataDir, {
    updatedAt: '2026-11-30T08:00:00.000Z',
    auth: { isAuthenticated: true, login: 'fixture-rpc-user' },
    quotaSnapshots: quota,
    models: normalizedModels,
  });
  const cached = readCopilotCache(dataDir);
  assert.equal(cached.auth.login, 'fixture-rpc-user');
  assert.equal(cached.models.length, 2);
  assert.equal(readCopilotCatalog(dataDir, copilotHome).cached, true);

  // 本地用量账本聚合（nano AIU -> AI Credits）与跨日切分
  const day1 = new Date('2026-11-30T10:00:00+08:00');
  const rawUsage1 = {
    totalNanoAiu: 2_500_000_000,
    totalPremiumRequestCost: 1,
    currentModel: 'claude-sonnet-5.5',
    modelMetrics: {
      'claude-sonnet-5.5': {
        usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 800, cacheWriteTokens: 400, reasoningTokens: 150 },
      },
    },
  };
  const parsed = parseCopilotUsagePayload(rawUsage1);
  assert.equal(parsed.aiCredits, 2.5);
  assert.equal(parsed.tokens.input, 1200);

  recordCopilotUsage(dataDir, rawUsage1, { now: day1 });
  const tmpUsageFile = path.join(dataDir, 'tmp-usage.json');
  fs.writeFileSync(tmpUsageFile, JSON.stringify({
    totalNanoAiu: 1_250_000_000,
    totalPremiumRequestCost: 0.5,
    currentModel: 'gpt-5.6-sol',
    modelMetrics: {
      'gpt-5.6-sol': {
        usage: { inputTokens: 500, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 50 },
      },
    },
  }));
  recordCopilotUsageFromFile(dataDir, tmpUsageFile, { now: day1 });

  const usageDay1 = readCopilotUsage(dataDir, { copilotHome, now: day1 });
  assert.equal(usageDay1.todayAiCredits, 3.75);
  assert.equal(usageDay1.todayPremiumRequests, 1.5);
  assert.equal(usageDay1.todayRuns, 2);
  assert.equal(usageDay1.todayTokens.input, 1700);
  assert.equal(usageDay1.todayTokens.output, 400);
  assert.deepEqual(usageDay1.recentModels, ['gpt-5.6-sol', 'claude-sonnet-5.5']);

  // 次日读取时今日消耗自动归零，保留近期模型列表
  const day2 = new Date('2026-12-01T09:00:00+08:00');
  const usageDay2 = readCopilotUsage(dataDir, { copilotHome, now: day2 });
  assert.equal(usageDay2.todayAiCredits, 0);
  assert.equal(usageDay2.todayRuns, 0);
  assert.deepEqual(usageDay2.recentModels, ['gpt-5.6-sol', 'claude-sonnet-5.5']);
});

test('Copilot model pricing resolves RPC rates, long-context tiers, active/expired promos and docs fallback', () => {
  const models = normalizeCopilotModels({
    models: [
      {
        id: 'gpt-6.2-sol',
        name: 'GPT-6.2 Sol',
        vendor: 'OpenAI',
        billing: {
          tokenPrices: {
            inputPrice: 200, outputPrice: 1000, cacheReadPrice: 10, cacheWritePrice: 250,
            maxPromptTokens: 272000, batchSize: 1000000,
            longContext: { inputPrice: 400, outputPrice: 1500, cacheReadPrice: 20, cacheWritePrice: 500, maxPromptTokens: 1050000 },
          },
        },
      },
      {
        id: 'claude-sonnet-5.5',
        name: 'Claude Sonnet 5.5',
        vendor: 'Anthropic',
        billing: {
          tokenPrices: {
            inputPrice: 200, outputPrice: 1000, cacheReadPrice: 10, cacheWritePrice: 250, maxPromptTokens: 200000,
            longContext: { inputPrice: 200, outputPrice: 1000, cacheReadPrice: 10, cacheWritePrice: 250, maxPromptTokens: 936000 },
          },
        },
      },
      {
        id: 'mai-code-2',
        name: 'MAI Code 2',
        vendor: 'Microsoft',
        billing: {
          promo: { discountPercent: 50, endsAt: '2027-05-18T00:00:00Z', message: 'Enjoy 50% off MAI Code 2.' },
          tokenPrices: { inputPrice: 100, outputPrice: 500, cacheReadPrice: 5, cacheWritePrice: 0 },
        },
      },
      { id: 'gpt-5.3-codex', name: 'GPT-5.3-Codex', vendor: 'OpenAI', billing: {} },
      { id: 'free-exp', name: 'Free', vendor: 'Experimental', billing: { tokenPrices: { inputPrice: 0, outputPrice: 0, cacheReadPrice: 0, cacheWritePrice: 0 } } },
    ],
  });

  const sol = resolveCopilotModelPricing(models[0]);
  assert.equal(sol.kind, 'token');
  assert.equal(sol.source, 'rpc');
  assert.equal(sol.docsUrl, COPILOT_PRICING_DOCS_URL);
  assert.equal(sol.standard.input.usd, 2);
  assert.equal(sol.standard.output.usd, 10);
  assert.equal(sol.standard.cacheRead.usd, 0.1);
  assert.equal(sol.standard.cacheWrite.usd, 2.5);
  assert.equal(sol.longContext.thresholdTokens, 272000);
  assert.equal(sol.longContext.input.usd, 4);
  assert.equal(sol.longContext.output.usd, 15);

  // 同价 longContext 自动去重
  const sonnet = resolveCopilotModelPricing(models[1]);
  assert.equal(sonnet.longContext, null);

  // 限时 5 折在有效期内生效，过期后自动还原原价
  const activePromo = resolveCopilotModelPricing(models[2], Date.parse('2026-11-30T00:00:00Z'));
  assert.equal(activePromo.promo.discountPercent, 50);
  assert.equal(activePromo.standard.input.usd, 0.5);
  assert.equal(activePromo.standard.input.baseUsd, 1);
  assert.equal(activePromo.standard.cacheRead.usd, 0.025);
  assert.equal(activePromo.standard.cacheWrite, null);
  assert.equal(activePromo.standard.output.usd, 2.5);

  const expiredPromo = resolveCopilotModelPricing(models[2], Date.parse('2027-05-19T00:00:00Z'));
  assert.equal(expiredPromo.promo, null);
  assert.equal(expiredPromo.standard.input.usd, 1);
  assert.equal(expiredPromo.standard.output.usd, 5);

  // RPC 缺失 tokenPrices 时回退官方文档参考定价
  const fallback = resolveCopilotModelPricing(models[3]);
  assert.equal(fallback.source, 'docs-reference');
  assert.equal(fallback.standard.input.usd, 1.75);
  assert.equal(fallback.standard.output.usd, 14);
  assert.equal(fallback.standard.cacheWrite, null);

  // 免费模型与 auto
  assert.equal(resolveCopilotModelPricing(models[4]).kind, 'free');
  assert.equal(resolveCopilotModelPricing({ id: 'auto' }).kind, 'auto');
});

test('refreshCopilotState queries headless LSP JSON-RPC, caches models, respects cooldown and falls back on error', async (t) => {
  const fixture = freshDir('copilot-rpc');
  const dataDir = path.join(fixture, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const fakeScript = path.join(fixture, 'fake-copilot-rpc.cjs');
  fs.writeFileSync(fakeScript, [
    "let buf = Buffer.alloc(0);",
    "const failFlag = process.env.FAKE_COPILOT_FAIL === '1';",
    "function reply(obj) {",
    "  const body = Buffer.from(JSON.stringify(obj), 'utf8');",
    "  process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n');",
    "  process.stdout.write(body);",
    "}",
    "process.stdin.on('data', (chunk) => {",
    "  if (failFlag) { process.exit(2); }",
    "  buf = Buffer.concat([buf, chunk]);",
    "  while (true) {",
    "    const idx = buf.indexOf('\\r\\n\\r\\n');",
    "    if (idx === -1) break;",
    "    const len = Number(buf.subarray(0, idx).toString('ascii').match(/Content-Length:\\s*(\\d+)/i)[1]);",
    "    if (buf.length < idx + 4 + len) break;",
    "    const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString('utf8'));",
    "    buf = buf.subarray(idx + 4 + len);",
    "    if (msg.method === 'auth.getStatus') reply({ jsonrpc: '2.0', id: msg.id, result: { isAuthenticated: true, login: 'rpc-alice', host: 'https://github.com' } });",
    "    else if (msg.method === 'account.getQuota') reply({ jsonrpc: '2.0', id: msg.id, result: { quotaSnapshots: { premium_interactions: { isUnlimitedEntitlement: true, remainingPercentage: 100, tokenBasedBilling: true, resetDate: '2026-12-31T00:00:00Z' } } } });",
    "    else if (msg.method === 'models.list') reply({ jsonrpc: '2.0', id: msg.id, result: { models: [{ id: 'auto', name: 'Auto' }, { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', vendor: 'Anthropic', supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' }] } });",
    "  }",
    "});",
  ].join('\n'));
  const fakeBin = path.join(fixture, process.platform === 'win32' ? 'fake-copilot.cmd' : 'fake-copilot.sh');
  if (process.platform === 'win32') {
    fs.writeFileSync(fakeBin, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`);
  } else {
    fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`, { mode: 0o755 });
  }

  let now = Date.parse('2026-11-30T12:00:00+08:00');
  t.mock.method(Date, 'now', () => now);

  const live = await refreshCopilotState(dataDir, { copilotBin: fakeBin, copilotHome: TEST_HOMES.COPILOT_HOME });
  assert.equal(live.usage.source, 'live-rpc');
  assert.equal(live.usage.warning, null);
  assert.equal(live.usage.auth.login, 'rpc-alice');
  assert.equal(live.usage.quotaSnapshots.premium_interactions.isUnlimited, true);
  assert.equal(live.catalog.cached, true);
  assert.deepEqual(live.catalog.models.map((m) => m.id), ['auto', 'claude-sonnet-5.5']);
  assert.ok(fs.existsSync(path.join(dataDir, 'copilot-models-cache.json')));

  // 冷却期内不再重复发起 RPC
  now += 10_000;
  const cooled = await refreshCopilotState(dataDir, { copilotBin: fakeBin, copilotHome: TEST_HOMES.COPILOT_HOME });
  assert.match(cooled.usage.warning, /冷却中/);
  assert.equal(cooled.usage.source, 'local-cache');

  // 冷却过后模拟 RPC 失败，优雅回退至本地缓存
  now += 6_000;
  process.env.FAKE_COPILOT_FAIL = '1';
  try {
    const failed = await refreshCopilotState(dataDir, { copilotBin: fakeBin, copilotHome: TEST_HOMES.COPILOT_HOME });
    assert.match(failed.usage.warning, /实时刷新失败/);
    assert.equal(failed.catalog.models.length, 2);
  } finally {
    delete process.env.FAKE_COPILOT_FAIL;
  }
});

test('pickPreferredCodexCandidate prefers native .exe over .cmd on Windows', {
  skip: process.platform !== 'win32',
}, () => {
  const dir = freshDir('codex-candidates');
  const cmdFile = path.join(dir, 'codex.cmd');
  const exeFile = path.join(dir, 'codex.exe');
  fs.writeFileSync(cmdFile, '@echo off\r\n');
  fs.writeFileSync(exeFile, 'MZ');
  assert.equal(pickPreferredCodexCandidate([cmdFile, exeFile]), exeFile);
  assert.equal(pickPreferredCodexCandidate([cmdFile]), cmdFile);
});

test('Copilot PowerShell launcher validates switches, modes, efforts, stdin and usage ledger', {
  skip: process.platform !== 'win32',
}, (t) => {
  const fixture = freshDir('copilot-launcher');
  for (const dir of ['scripts', 'src', 'data']) fs.mkdirSync(path.join(fixture, dir));
  const launcher = path.join(fixture, 'scripts', 'run-copilot-agent.ps1');
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', 'run-copilot-agent.ps1'), launcher);
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'src', 'backend.mjs'), path.join(fixture, 'src', 'backend.mjs'));

  const fakeCopilot = path.join(fixture, 'fake-copilot.cmd');
  const fakeScript = path.join(fixture, 'fake-copilot.cjs');
  fs.writeFileSync(fakeCopilot, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`);
  fs.writeFileSync(fakeScript, [
    "const fs = require('node:fs');",
    "const args = process.argv.slice(2);",
    "const stdin = fs.readFileSync(0, 'utf8');",
    "const usageIdx = args.indexOf('--usage-output-file');",
    "if (usageIdx !== -1 && args[usageIdx + 1]) {",
    "  fs.writeFileSync(args[usageIdx + 1], JSON.stringify({",
    "    totalNanoAiu: 1500000000,",
    "    totalPremiumRequestCost: 1,",
    "    currentModel: 'claude-sonnet-5.5',",
    "    modelMetrics: { 'claude-sonnet-5.5': { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 } } }",
    "  }));",
    "}",
    "process.stdout.write(JSON.stringify({ args, stdin }));",
  ].join('\n'));

  const run = (...args) => spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args,
  ], {
    env: { ...process.env, DESK_TEST_COPILOT_LAUNCHER: launcher },
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  });

  // 1. PowerShell 语法解析校验
  const parsed = run('-Command', [
    '$tokens = $null; $errors = $null;',
    '[void][System.Management.Automation.Language.Parser]::ParseFile($env:DESK_TEST_COPILOT_LAUNCHER, [ref]$tokens, [ref]$errors);',
    'if ($errors.Count) { $errors | Out-String; exit 1 }',
  ].join(' '));
  if (parsed.error?.code === 'ENOENT') {
    t.skip('Windows PowerShell is unavailable');
    return;
  }
  assert.ifError(parsed.error);
  assert.equal(parsed.status, 0, parsed.stderr || parsed.stdout);

  const settingsFile = path.join(fixture, 'data', 'settings.json');
  const cacheFile = path.join(fixture, 'data', 'copilot-models-cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({
    models: [
      { id: 'auto', name: 'Auto', supportedReasoningEfforts: [] },
      { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', supportedReasoningEfforts: ['low', 'medium', 'high'] },
    ],
  }));

  // 2. 开关关闭返回 42
  fs.writeFileSync(settingsFile, JSON.stringify({ copilot: { enabled: false } }));
  const disabledRes = run('-File', launcher, '-Prompt', 'hi', '-WorkDir', fixture, '-CopilotPath', fakeCopilot);
  assert.equal(disabledRes.status, 42);

  // 3. read-only 模式与支持推理强度的模型
  fs.writeFileSync(settingsFile, JSON.stringify({
    copilot: { enabled: true, model: 'claude-sonnet-5.5', reasoningEffort: 'high', mode: 'read-only' },
  }));
  const roRes = run('-File', launcher, '-Prompt', '只读检查', '-WorkDir', fixture, '-CopilotPath', fakeCopilot);
  assert.equal(roRes.status, 0, roRes.stderr || roRes.stdout);
  const roOut = JSON.parse(roRes.stdout);
  assert.ok(roOut.args.includes('-p'));
  assert.ok(roOut.args.includes('只读检查'));
  assert.ok(roOut.args.includes('--model'));
  assert.ok(roOut.args.includes('claude-sonnet-5.5'));
  assert.ok(roOut.args.includes('--reasoning-effort'));
  assert.ok(roOut.args.includes('high'));
  assert.ok(roOut.args.includes('--deny-tool=write'));
  assert.ok(roOut.args.includes('--deny-tool=shell'));
  assert.ok(!roOut.args.includes('--allow-all-tools'));

  // 4. workspace-write 模式 + auto 模型（不传 --reasoning-effort）+ -PromptFile 走 stdin 管道
  fs.writeFileSync(settingsFile, JSON.stringify({
    copilot: { enabled: true, model: 'auto', reasoningEffort: 'high', mode: 'workspace-write' },
  }));
  const promptFile = path.join(fixture, 'task.md');
  fs.writeFileSync(promptFile, '第一行任务\n第二行中文内容', 'utf8');
  const wwRes = run('-File', launcher, '-PromptFile', promptFile, '-WorkDir', fixture, '-CopilotPath', fakeCopilot);
  assert.equal(wwRes.status, 0, wwRes.stderr || wwRes.stdout);
  const wwOut = JSON.parse(wwRes.stdout);
  assert.ok(!wwOut.args.includes('-p'));
  assert.equal(wwOut.stdin, '第一行任务\n第二行中文内容');
  assert.ok(wwOut.args.includes('--allow-all-tools'));
  assert.ok(wwOut.args.includes('--deny-tool=shell(git push)'));
  assert.ok(!wwOut.args.includes('--allow-all-paths'));
  assert.ok(!wwOut.args.includes('--reasoning-effort'));

  // 5. 验证本地账本已累计 2 次调用（3.0 AIC）且临时文件已删除
  const ledger = readCopilotUsage(path.join(fixture, 'data'), { copilotHome: TEST_HOMES.COPILOT_HOME });
  assert.equal(ledger.todayAiCredits, 3);
  assert.equal(ledger.todayPremiumRequests, 2);
  assert.equal(ledger.todayRuns, 2);
  const leftover = fs.readdirSync(path.join(fixture, 'data')).filter((f) => f.startsWith('tmp-copilot-usage-'));
  assert.deepEqual(leftover, []);
});

test('Codex permission mode defaults to workspace-write, persists and rejects invalid values', () => {
  const dataDir = freshDir('codex-mode');
  const settingsFile = path.join(dataDir, 'settings.json');
  assert.equal(DEFAULT_SETTINGS.mode, 'workspace-write');
  assert.equal(readSettings(dataDir).mode, 'workspace-write');

  for (const mode of ['read-only', 'workspace-write']) {
    assert.equal(updateSettings(dataDir, { mode }).mode, mode);
    assert.equal(readSettings(dataDir).mode, mode);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).mode, mode);
  }

  for (const mode of ['invalid', 'READ-ONLY', '', null]) {
    assert.throws(() => updateSettings(dataDir, { mode }), /mode 必须为 read-only 或 workspace-write/);
  }
  assert.equal(readSettings(dataDir).mode, 'workspace-write');

  fs.writeFileSync(settingsFile, JSON.stringify({ mode: 'invalid' }));
  assert.throws(() => readSettings(dataDir), /mode 必须为 read-only 或 workspace-write/);
});

test('MCP desk_update_settings persists and returns the Codex permission mode', async () => {
  const dataDir = freshDir('mcp-codex-mode');
  const client = new Client({ name: 'codex-mode-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PLUGIN_ROOT, 'src', 'server.mjs')],
    env: {
      ...TEST_HOMES,
      AGENT_DESK_DATA_DIR: dataDir,
      CODEX_BIN: process.execPath,
      DSH_CLI_PATH: process.execPath,
      COPILOT_BIN: process.execPath,
    },
  });
  try {
    await client.connect(transport, { timeout: 15_000 });
    const response = await client.callTool({
      name: 'desk_update_settings',
      arguments: { mode: 'read-only' },
    });
    assert.ok(!response.isError, JSON.stringify(response.content));
    assert.equal(response.structuredContent.settings.mode, 'read-only');
    assert.equal(readSettings(dataDir).mode, 'read-only');
  } finally {
    await client.close();
  }
});

test('MCP stdio server exposes MCP App metadata, entrypoints, UI resource and tools', async () => {
  const dataDir = freshDir('mcp-data');
  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server.mjs');
  const appHtmlPath = path.join(freshDir('mcp-ui'), 'app.html');
  const builtUi = path.join(PLUGIN_ROOT, 'dist', 'app.html');
  const build = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'build-ui.mjs')], { encoding: 'utf8' });
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stderr);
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
      COPILOT_BIN: process.execPath,
    },
  });

  try {
    await client.connect(transport, { timeout: 15_000 });
    assert.equal(client.getServerVersion().name, 'antigravity-agent-desk');
    assert.equal(client.getServerVersion().version, pkgVersion);

    const toolsRes = await client.listTools();
    const openTool = toolsRes.tools.find((t) => t.name === 'open_agent_desk');
    assert.ok(openTool, 'open_agent_desk should be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://antigravity-agent-desk/app.html');
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.title === '子代理控制台'));
    assert.ok(entrypoints.some((e) => e.type === 'global' && e.title === '子代理控制台'));
    assert.equal(openTool.inputSchema.properties.refreshDshBalance.type, 'boolean');
    assert.equal(openTool.inputSchema.properties.refreshCopilot.type, 'boolean');
    const stateTool = toolsRes.tools.find((t) => t.name === 'desk_get_state');
    assert.equal(stateTool.inputSchema.properties.refreshDshBalance.type, 'boolean');
    assert.equal(stateTool.inputSchema.properties.refreshCopilot.type, 'boolean');

    const appOnlyTool = toolsRes.tools.find((t) => t.name === 'desk_update_settings');
    assert.deepEqual(appOnlyTool._meta?.ui?.visibility, ['app']);
    assert.equal(appOnlyTool.inputSchema.properties.fastMode.type, 'boolean');
    assert.deepEqual(appOnlyTool.inputSchema.properties.dsh.properties.reasoningEffort.enum,
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(appOnlyTool.inputSchema.properties.copilot.properties.reasoningEffort.enum,
      ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(appOnlyTool.inputSchema.properties.dsh.properties.maxThinkingSec.type, 'integer');

    const resourcesRes = await client.listResources();
    const uiRes = resourcesRes.resources.find((r) => r.uri === 'ui://antigravity-agent-desk/app.html');
    assert.ok(uiRes, 'UI resource must be listed');
    assert.equal(uiRes.name, 'antigravity-agent-desk-ui');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await client.readResource({ uri: 'ui://antigravity-agent-desk/app.html' });
    assert.equal(readRes.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(readRes.contents[0].text.includes('子代理控制台'));
    assert.ok(readRes.contents[0].text.includes('Codex (GPT)'));
    assert.match(readRes.contents[0].text, /id="dshTab"[^>]*aria-controls="dshPanel"[^>]*>\s*<span[^>]*id="dshStatusDot"[^>]*><\/span><span>DeepSeek Harness<\/span>/);
    assert.match(readRes.contents[0].text, /id="copilotTab"[^>]*aria-controls="copilotPanel"[^>]*>\s*<span[^>]*id="copilotStatusDot"[^>]*><\/span><span>GitHub Copilot<\/span>/);
    assert.doesNotMatch(readRes.contents[0].text, /DSH \(DeepSeek \/ Qwen\)/);
    assert.match(readRes.contents[0].text, /<html lang="zh-CN" data-theme="fuling">/);
    assert.ok(readRes.contents[0].text.includes('风绫'));
    assert.ok(readRes.contents[0].text.includes(`id="bannerImg" src="${bannerSrc}"`));
    for (const id of [
      'fastSpeedToggle', 'fastSpeedTrack', 'fastSpeedBadge', 'fastSpeedDesc',
      'codexMissingNotice', 'dshMissingNotice', 'copilotMissingNotice',
      'dshUpdatedLabel', 'dshSourceBadge', 'btnRefreshDsh', 'dshRefreshIcon',
      'dshWarningNotice', 'dshPricingBadge', 'dshPricingDetail', 'dshBalanceBreakdown',
      'dshEffortField', 'dshEffortLabel', 'dshEffortHint', 'dshEffortBar', 'dshEffortDesc', 'dshMaxThinkingSelect',
      'copilotToggle', 'btnRefreshCopilot', 'copilotRefreshIcon', 'copilotAccountBadge',
      'copilotQuotaRemain', 'copilotTodayAiCredits', 'copilotModelSelect', 'copilotEffortBar',
      'copilotPricingCard', 'copilotPricingGrid', 'copilotPricingLongRow', 'copilotPricingDocsLink',
    ]) {
      assert.ok(readRes.contents[0].text.includes(`id="${id}"`), `missing UI marker ${id}`);
    }
    assert.ok(readRes.contents[0].text.includes(COPILOT_PRICING_DOCS_URL));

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

    const dshPatch = { enabled: false, provider: 'qwen', model: 'qwen3.8-flash', reasoningEffort: 'max', maxTotalTimeoutSec: 1200, maxThinkingSec: 45 };
    const copilotPatch = { enabled: true, model: 'claude-sonnet-5.5', reasoningEffort: 'high', mode: 'read-only', timeoutSec: 180, maxTotalTimeoutSec: 900 };
    const updateRes = await client.callTool({
      name: 'desk_update_settings',
      arguments: { maxTotalTimeoutSec: 900, dsh: dshPatch, copilot: copilotPatch, fastMode: true },
    });
    assert.ok(!updateRes.isError, JSON.stringify(updateRes.content));
    const expectedDsh = { ...dshPatch, mode: 'workspace-write', timeoutSec: 240 };
    assert.equal(updateRes.structuredContent.settings.maxTotalTimeoutSec, 900);
    assert.equal(updateRes.structuredContent.settings.fastMode, true);
    assert.deepEqual(updateRes.structuredContent.settings.dsh, expectedDsh);
    assert.deepEqual(updateRes.structuredContent.settings.copilot, copilotPatch);
    assert.deepEqual(readSettings(dataDir).dsh, expectedDsh);
    assert.deepEqual(readSettings(dataDir).copilot, copilotPatch);

    const invalidEffort = await client.callTool({
      name: 'desk_update_settings', arguments: { dsh: { reasoningEffort: 'ultra' } },
    });
    assert.equal(invalidEffort.isError, true);
    for (const maxThinkingSec of [14, 601, 30.5, '60']) {
      const invalidLimit = await client.callTool({
        name: 'desk_update_settings', arguments: { dsh: { maxThinkingSec } },
      });
      assert.equal(invalidLimit.isError, true);
    }
    assert.deepEqual(readSettings(dataDir).dsh, expectedDsh);

    const callRes = await client.callTool({ name: 'open_agent_desk', arguments: {} });
    assert.deepEqual(callRes.structuredContent.availability, {
      codex: { installed: true, hasLocalData: true },
      dsh: { installed: true, hasLocalData: true },
      copilot: { installed: true, hasLocalData: true },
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
    assert.deepEqual(callRes.structuredContent.settings.copilot, copilotPatch);
    assert.equal(callRes.structuredContent.copilotUsage.auth.login, 'fixture-copilot-user');
    assert.match(callRes.content[0].text, /静默 300s \/ 兜底 900s/);
    assert.match(callRes.content[0].text, /⚡极速/);
    assert.match(callRes.content[0].text, /\(qwen\/qwen3\.8-flash · max · 静默 240s \/ 兜底 1200s \/ 思考熔断 45s\)/);
    assert.match(callRes.content[0].text, /Copilot：开启 \(claude-sonnet-5\.5 · 静默 180s \/ 兜底 900s\)/);
    assert.ok(callRes.structuredContent.dshCatalog.providers.some(({ id }) => id === 'qwen'));
    assert.equal(callRes.structuredContent.dshCatalog.dshHome, TEST_HOMES.DSH_HOME);
    assert.equal(callRes.structuredContent.dshUsage.balance, 8.25);
    assert.equal(callRes.structuredContent.dshUsage.todayUsage, 0.125);

    for (const [dsh, summary] of [
      [{ model: 'qwen-reasoning', maxThinkingSec: 0 }, /\(qwen\/qwen-reasoning · max · .*思考熔断 关闭/],
      [{ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' }, /\(deepseek-official\/deepseek-flash · low · 静默 240s/],
    ]) {
      const changed = await client.callTool({ name: 'desk_update_settings', arguments: { dsh } });
      assert.ok(!changed.isError, JSON.stringify(changed.content));
      const next = await client.callTool({ name: 'desk_get_state', arguments: {} });
      assert.equal(next.structuredContent.settings.dsh.maxThinkingSec, 0);
      assert.equal(readSettings(dataDir).dsh.maxThinkingSec, 0);
      assert.match(next.content[0].text, summary);
    }
  } finally {
    await client.close();
  }
});

test('MCP desk_set_codex_reset_notice saves and clears the notice in dashboard state', async (t) => {
  const dataDir = freshDir('mcp-codex-reset-notice');
  const client = new Client({ name: 'reset-notice-test', version: '1.0.0' });
  const [transport, serverTransport] = InMemoryTransport.createLinkedPair();
  const connect = McpServer.prototype.connect;
  t.mock.method(McpServer.prototype, 'connect', function () {
    return connect.call(this, serverTransport);
  });
  const env = {
    AGENT_DESK_DATA_DIR: dataDir,
    CODEX_BIN: process.execPath,
    DSH_CLI_PATH: process.execPath,
    COPILOT_BIN: process.execPath,
  };
  const previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  try {
    await import('../src/server.mjs');
    await client.connect(transport, { timeout: 15_000 });
    const { tools } = await client.listTools();
    const tool = tools.find(({ name }) => name === 'desk_set_codex_reset_notice');
    assert.deepEqual(tool?._meta?.ui?.visibility, ['app']);
    assert.equal(tool.inputSchema.properties.label.maxLength, 80);
    assert.equal(tool.inputSchema.properties.note.maxLength, 200);

    const args = { resetAt: '2099-12-31T16:00:00-08:00', label: '官方全局重置', note: '额度补满' };
    const saved = await client.callTool({ name: tool.name, arguments: args });
    assert.ok(!saved.isError, JSON.stringify(saved.content));
    const notice = saved.structuredContent.codexResetNotice;
    assert.equal(notice.resetAt, '2100-01-01T00:00:00.000Z');
    assert.equal(notice.active, true);
    assert.equal(notice.label, args.label);
    assert.equal(notice.note, args.note);
    assert.equal(saved.structuredContent.quota.source, 'local-session');
    assert.deepEqual(readCodexResetNotice(dataDir), notice);
    const state = await client.callTool({ name: 'desk_get_state', arguments: {} });
    assert.deepEqual(state.structuredContent.codexResetNotice, notice);

    const invalid = await client.callTool({ name: tool.name, arguments: { resetAt: 'invalid' } });
    assert.equal(invalid.isError, true);
    assert.deepEqual(readCodexResetNotice(dataDir), notice);

    const cleared = await client.callTool({ name: tool.name, arguments: { resetAt: null } });
    assert.ok(!cleared.isError, JSON.stringify(cleared.content));
    assert.deepEqual(cleared.structuredContent.codexResetNotice, {
      active: false, expired: false, resetAt: null, label: '', note: '', updatedAt: null,
    });
    assert.equal(fs.existsSync(path.join(dataDir, CODEX_RESET_NOTICE_FILE)), false);
  } finally {
    await client.close();
  }
});

test('activity board parses, aggregates and filters mixed agent events by normalized workDir', () => {
  const dataDir = freshDir('activity-aggregate');
  const primaryWorkDir = 'C:\\Work\\Collab\\';
  const otherWorkDir = 'D:\\Other\\Repo';
  const events = [
    { runId: 'copilot-run', event: 'start', agent: 'copilot', to: 'Copilot', model: 'claude-sonnet', mode: 'workspace-write', workDir: primaryWorkDir, pid: 101, promptSummary: '实现协作卡片', ts: '2026-11-30T01:00:00.000Z', status: 'running' },
    { runId: 'dsh-run', event: 'start', agent: 'dsh', to: 'DSH', model: 'deepseek-flash', mode: 'workspace-write', workDir: primaryWorkDir, pid: 102, promptSummary: '并发分析', ts: '2026-11-30T01:01:00.000Z', status: 'running' },
    { runId: 'dsh-run', event: 'finish', agent: 'dsh', to: 'DSH', model: 'deepseek-flash', workDir: 'c:\\work\\collab', status: 'done', exitCode: 0, durationMs: 1200, outputSummary: '分析完成', usage: { aiCredits: 0.25 }, ts: '2026-11-30T01:02:00.000Z' },
    { runId: 'copilot-run', event: 'finish', agent: 'copilot', to: 'Copilot', model: 'claude-sonnet', workDir: primaryWorkDir, status: 'failed', exitCode: 2, durationMs: 900, outputSummary: '需要修正', ts: '2026-11-30T01:03:00.000Z' },
    { runId: 'codex-run', event: 'start', agent: 'codex', to: 'Codex', model: 'gpt-6.2-sol', mode: 'read-only', workDir: 'c:\\WORK\\COLLAB', pid: 103, promptSummary: '复核实现', ts: '2026-11-30T01:04:00.000Z', status: 'running' },
    { runId: 'other-run', event: 'start', agent: 'copilot', to: 'Copilot', model: 'auto', mode: 'read-only', workDir: otherWorkDir, pid: 104, promptSummary: '其它工作区', ts: '2026-11-30T01:05:00.000Z', status: 'running' },
    { runId: 'other-run', event: 'finish', agent: 'copilot', to: 'Copilot', model: 'auto', workDir: otherWorkDir, status: 'done', exitCode: 0, outputSummary: '其它完成', ts: '2026-11-30T01:06:00.000Z' },
  ];
  fs.writeFileSync(path.join(dataDir, 'activity.jsonl'), [
    '',
    JSON.stringify(events[0]),
    '{broken-json',
    ...events.slice(1).map((event) => JSON.stringify(event)),
    '',
  ].join('\n'), 'utf8');

  const board = readActivityBoard(dataDir, {
    workDir: 'C:\\work\\collab\\',
    nowMs: Date.parse('2026-11-30T01:10:00.000Z'),
    isPidAlive: () => true,
  });
  assert.equal(board.totalRuns, 3);
  assert.equal(board.activeCount, 1);
  assert.deepEqual(board.workDirs, [otherWorkDir, 'c:\\WORK\\COLLAB']);
  assert.deepEqual(board.members.map(({ label }) => label), ['@主控', '@Copilot', '@DSH', '@Codex']);
  assert.equal(board.members.find(({ id }) => id === 'master').activeCount, 1);
  assert.equal(board.members.find(({ id }) => id === 'codex').status, 'working');
  assert.equal(board.messages.length, 5);
  assert.deepEqual(board.messages.slice(0, 2).map(({ id }) => id), [
    'codex-run:dispatch',
    'copilot-run:reply',
  ]);
  assert.equal(board.messages.filter(({ kind }) => kind === 'dispatch').length, 3);
  assert.equal(board.messages.filter(({ kind }) => kind === 'reply').length, 2);
  assert.equal(board.graph.nodes.length, 4);
  assert.equal(board.graph.edges.length, 3);
  assert.deepEqual(board.graph.edges.map(({ id, active, activeCount, totalCount }) => ({
    id, active, activeCount, totalCount,
  })), [
    { id: 'master->copilot', active: false, activeCount: 0, totalCount: 2 },
    { id: 'master->dsh', active: false, activeCount: 0, totalCount: 2 },
    { id: 'master->codex', active: true, activeCount: 1, totalCount: 1 },
  ]);
  assert.equal(board.trimmed, false);
  assert.equal(readActivityBoard(dataDir, {
    workDir: 'c:\\WORK\\COLLAB',
    nowMs: Date.parse('2026-11-30T01:10:00.000Z'),
    isPidAlive: () => true,
  }).totalRuns, 3);
});

test('activity board persists exited and stale calibrations once and keeps their timestamps fixed', () => {
  const dataDir = freshDir('activity-zombies');
  const logPath = path.join(dataDir, 'activity.jsonl');
  fs.writeFileSync(logPath, [
    JSON.stringify({
      runId: 'exited-zombie', event: 'start', agent: 'copilot', to: 'Copilot',
      workDir: 'C:\\zombie', pid: 501, status: 'running',
      promptSummary: '进程已退出', ts: '2026-11-30T10:59:50.000Z',
    }),
    JSON.stringify({
      runId: 'stale-zombie', event: 'start', agent: 'dsh', to: 'DSH',
      workDir: 'C:\\zombie', pid: 502, status: 'running',
      promptSummary: '超时但仍存活', ts: '2026-11-30T07:00:00.000Z',
    }),
  ].join('\n'), 'utf8');
  const original = fs.readFileSync(logPath, 'utf8');
  const options = {
    nowMs: Date.parse('2026-11-30T11:00:00.000Z'),
    maxRunningMs: 30_000,
    isPidAlive: (pid) => pid === 502 || pid === 503,
  };
  assert.equal(readActivityBoard(dataDir, { ...options, persistZombie: false }).activeCount, 0);
  assert.equal(fs.readFileSync(logPath, 'utf8'), original);
  const board = readActivityBoard(dataDir, options);
  const replies = Object.fromEntries(board.messages.filter(({ kind }) => kind === 'reply')
    .map((message) => [message.runId, message]));
  assert.equal(replies['exited-zombie'].status, 'aborted');
  assert.match(replies['exited-zombie'].summary, /自动校准为已终止/);
  assert.equal(replies['exited-zombie'].ts, '2026-11-30T11:00:00.000Z');
  assert.equal(replies['exited-zombie'].durationMs, 10_000);
  assert.equal(replies['stale-zombie'].status, 'aborted');
  assert.match(replies['stale-zombie'].summary, /最大运行上限/);
  assert.equal(replies['stale-zombie'].ts, '2026-11-30T07:00:30.000Z');
  assert.equal(replies['stale-zombie'].durationMs, 30_000);
  assert.equal(board.activeCount, 0);

  const calibrated = fs.readFileSync(logPath, 'utf8');
  assert.ok(calibrated.startsWith(original + '\n'));
  const events = calibrated.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(events.length, 4);
  assert.deepEqual(events.slice(2).map(({ runId, event, status, abortedReason, ts, exitCode, durationMs }) =>
    ({ runId, event, status, abortedReason, ts, exitCode, durationMs })), [
    {
      runId: 'exited-zombie', event: 'finish', status: 'aborted', abortedReason: 'process_exited',
      ts: '2026-11-30T11:00:00.000Z', exitCode: null, durationMs: 10_000,
    },
    {
      runId: 'stale-zombie', event: 'finish', status: 'aborted', abortedReason: 'stale_timeout',
      ts: '2026-11-30T07:00:30.000Z', exitCode: null, durationMs: 30_000,
    },
  ]);

  const later = { ...options, nowMs: options.nowMs + 60 * 60 * 1000 };
  assert.deepEqual(readActivityBoard(dataDir, later).messages, board.messages);
  assert.equal(fs.readFileSync(logPath, 'utf8'), calibrated);
  appendActivityEvent(dataDir, {
    runId: 'new-run', event: 'start', agent: 'codex', workDir: 'C:\\zombie',
    pid: 503, status: 'running', ts: '2026-11-30T11:59:55.000Z',
  });
  const withNewRun = readActivityBoard(dataDir, later);
  assert.equal(withNewRun.messages[0].id, 'new-run:dispatch');
  assert.deepEqual(withNewRun.messages.slice(1), board.messages);
  assert.equal(fs.readFileSync(logPath, 'utf8').trimEnd().split('\n').length, 5);
});

test('activity board trims more than 300 valid events to the latest 200 lines', () => {
  const dataDir = freshDir('activity-trim');
  const logPath = path.join(dataDir, 'activity.jsonl');
  const events = Array.from({ length: 315 }, (_, index) => ({
    runId: `trim-${index}`,
    event: 'disabled',
    agent: 'codex',
    to: 'Codex',
    workDir: `C:\\trim\\${index}`,
    status: 'disabled',
    ts: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  }));
  fs.writeFileSync(logPath, events.map((event) => JSON.stringify(event)).join('\n') + '\n', 'utf8');

  const board = readActivityBoard(dataDir, { nowMs: Date.parse('2026-01-01T01:00:00.000Z') });
  assert.equal(board.trimmed, true);
  const retained = fs.readFileSync(logPath, 'utf8').trimEnd().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.equal(retained.length, 200);
  assert.equal(retained[0].runId, 'trim-115');
  assert.equal(retained.at(-1).runId, 'trim-314');
  assert.equal(board.totalRuns, 200);
});

test('activity board clear and stop operations enforce runId whitelist before killing', () => {
  const dataDir = freshDir('activity-stop');
  const logPath = path.join(dataDir, 'activity.jsonl');
  const nowMs = Date.parse('2026-11-30T12:00:00.000Z');
  fs.writeFileSync(logPath, [
    JSON.stringify({
      runId: 'done-run', event: 'start', agent: 'copilot', to: 'Copilot',
      model: 'auto', workDir: 'C:\\safe', pid: 601, status: 'running',
      ts: '2026-11-30T11:58:00.000Z',
    }),
    JSON.stringify({
      runId: 'done-run', event: 'finish', agent: 'copilot', to: 'Copilot',
      model: 'auto', workDir: 'C:\\safe', pid: 601, status: 'done', exitCode: 0,
      ts: '2026-11-30T11:59:00.000Z',
    }),
    JSON.stringify({
      runId: 'live-run', event: 'start', agent: 'dsh', to: 'DSH',
      model: 'deepseek-flash', workDir: 'C:\\safe', pid: 602, status: 'running',
      promptSummary: '可终止任务', ts: '2026-11-30T11:59:30.000Z',
    }),
  ].join('\n') + '\n', 'utf8');
  const killed = [];
  const neverKill = (pid) => killed.push(pid);

  const missing = stopActivityRun(dataDir, 'non-existent', {
    nowMs, isPidAlive: () => true, killPid: neverKill,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'NOT_FOUND');
  assert.deepEqual(killed, []);

  const done = stopActivityRun(dataDir, 'done-run', {
    nowMs, isPidAlive: () => true, killPid: neverKill,
  });
  assert.equal(done.ok, false);
  assert.equal(done.code, 'NOT_RUNNING');
  assert.deepEqual(killed, []);

  const stopped = stopActivityRun(dataDir, 'live-run', {
    nowMs, isPidAlive: () => true, killPid: neverKill,
  });
  assert.equal(stopped.ok, true);
  assert.deepEqual(killed, [602]);
  assert.equal(stopped.runId, 'live-run');
  assert.equal(stopped.pid, 602);
  assert.equal(stopped.board.totalRuns, 2);
  const lastEvent = JSON.parse(fs.readFileSync(logPath, 'utf8').trimEnd().split(/\r?\n/).at(-1));
  assert.equal(lastEvent.runId, 'live-run');
  assert.equal(lastEvent.event, 'finish');
  assert.equal(lastEvent.status, 'aborted');
  assert.equal(lastEvent.exitCode, 137);
  assert.equal(stopped.board.messages.find(({ id }) => id === 'live-run:reply').status, 'aborted');

  const cleared = clearActivityBoard(dataDir);
  assert.equal(cleared.cleared, true);
  assert.equal(fs.readFileSync(logPath, 'utf8'), '');
  assert.equal(cleared.board.totalRuns, 0);
  assert.equal(cleared.board.messages.length, 0);
});

test('PowerShell Codex launcher keeps its BOM and applies permission mode precedence', (t) => {
  const launcher = path.join(PLUGIN_ROOT, 'scripts', 'run-codex-sol.ps1');
  assert.deepEqual(fs.readFileSync(launcher).subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  if (process.platform !== 'win32') {
    t.skip('Launcher execution requires Windows PowerShell');
    return;
  }

  const fixture = freshDir('codex-launcher-mode');
  const settingsFile = path.join(fixture, 'settings.json');
  const logFile = path.join(fixture, 'activity.jsonl');
  const fakeCodex = path.join(fixture, 'fake-codex.cmd');
  const fakeScript = path.join(fixture, 'fake-codex.cjs');
  fs.writeFileSync(fakeCodex, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`);
  fs.writeFileSync(fakeScript, [
    "require('node:fs').readFileSync(0, 'utf8');",
    'process.stdout.write(JSON.stringify(process.argv.slice(2)));',
  ].join('\n'));

  for (const { saved, explicit, expected } of [
    { saved: 'read-only', expected: 'read-only' },
    { saved: 'workspace-write', expected: 'workspace-write' },
    { saved: 'workspace-write', explicit: 'read-only', expected: 'read-only' },
    { expected: 'workspace-write' },
    { saved: 'invalid', expected: 'workspace-write' },
  ]) {
    fs.writeFileSync(settingsFile, JSON.stringify({ mode: saved }));
    fs.writeFileSync(logFile, '');
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', launcher, '-Prompt', 'mode fixture', '-WorkDir', fixture,
      '-SettingsPath', settingsFile, '-CodexPath', fakeCodex,
      ...(explicit ? ['-Mode', explicit] : []),
    ], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    if (result.error?.code === 'ENOENT') {
      t.skip('Windows PowerShell is unavailable');
      return;
    }
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const args = JSON.parse(result.stdout);
    assert.ok(args.includes('-s'), 'Codex exec must receive the sandbox flag');
    assert.equal(args[args.indexOf('-s') + 1], expected);
    const events = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.deepEqual(events.map(({ event, mode }) => [event, mode]), [
      ['start', expected], ['finish', expected],
    ]);
  }
});

test('PowerShell launchers emit consumable disabled, start and finish activity events', {
  skip: process.platform !== 'win32',
}, (t) => {
  const fixture = freshDir('copilot-activity-launcher');
  for (const dir of ['scripts', 'src', 'data']) fs.mkdirSync(path.join(fixture, dir));
  const launcher = path.join(fixture, 'scripts', 'run-copilot-agent.ps1');
  for (const name of ['activity-logger.ps1', 'run-copilot-agent.ps1']) {
    fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', name), path.join(fixture, 'scripts', name));
  }
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'src', 'backend.mjs'), path.join(fixture, 'src', 'backend.mjs'));
  const fakeCopilot = path.join(fixture, 'fake-copilot.cmd');
  const fakeScript = path.join(fixture, 'fake-copilot.cjs');
  fs.writeFileSync(fakeCopilot, `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`);
  fs.writeFileSync(fakeScript, [
    "const fs = require('node:fs');",
    "const args = process.argv.slice(2);",
    "fs.readFileSync(0, 'utf8');",
    "const index = args.indexOf('--usage-output-file');",
    "fs.writeFileSync(args[index + 1], JSON.stringify({ totalNanoAiu: 1750000000, currentModel: 'claude-sonnet-5.5' }));",
    "process.stdout.write('PowerShell activity output completed');",
  ].join('\n'));
  const settingsFile = path.join(fixture, 'data', 'settings.json');
  const run = (...args) => spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args,
  ], {
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
    env: {
      ...process.env,
      DESK_TEST_COPILOT_ACTIVITY: launcher,
      DESK_TEST_LOGGER: path.join(PLUGIN_ROOT, 'scripts', 'activity-logger.ps1'),
      DESK_TEST_DSH: path.join(PLUGIN_ROOT, 'scripts', 'run-dsh-agent.ps1'),
      DESK_TEST_CODEX: path.join(PLUGIN_ROOT, 'scripts', 'run-codex-sol.ps1'),
    },
  });

  const parsed = run('-Command', [
    '$paths = @($env:DESK_TEST_LOGGER, $env:DESK_TEST_COPILOT_ACTIVITY, $env:DESK_TEST_DSH, $env:DESK_TEST_CODEX);',
    'foreach ($path in $paths) {',
    '  $tokens = $null; $errors = $null;',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors);',
    '  if ($errors.Count) { $errors | Out-String; exit 1 }',
    '}',
  ].join(' '));
  if (parsed.error?.code === 'ENOENT') {
    t.skip('Windows PowerShell is unavailable');
    return;
  }
  assert.ifError(parsed.error);
  assert.equal(parsed.status, 0, parsed.stderr || parsed.stdout);

  fs.writeFileSync(settingsFile, JSON.stringify({ copilot: { enabled: false } }));
  const disabled = run('-File', launcher, '-Prompt', 'disabled prompt', '-WorkDir', fixture, '-CopilotPath', fakeCopilot, '-SettingsPath', settingsFile);
  assert.equal(disabled.status, 42, disabled.stderr || disabled.stdout);
  let events = fs.readFileSync(path.join(fixture, 'data', 'activity.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'disabled');
  assert.equal(events[0].exitCode, 42);

  fs.writeFileSync(settingsFile, JSON.stringify({
    copilot: { enabled: true, model: 'claude-sonnet-5.5', mode: 'workspace-write' },
  }));
  const longPrompt = `PowerShell activity prompt ${'x'.repeat(150)}`;
  const completed = run('-File', launcher, '-Prompt', longPrompt, '-WorkDir', fixture, '-CopilotPath', fakeCopilot, '-SettingsPath', settingsFile);
  assert.equal(completed.status, 0, completed.stderr || completed.stdout);
  events = fs.readFileSync(path.join(fixture, 'data', 'activity.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const successful = events.slice(-2);
  assert.deepEqual(successful.map(({ event }) => event), ['start', 'finish']);
  assert.equal(Number.isInteger(successful[0].pid), true);
  assert.ok(successful[0].pid > 0);
  assert.ok(successful[0].promptSummary.length < longPrompt.length);
  assert.ok(successful[0].promptSummary.length <= 121);
  assert.equal(successful[1].status, 'done');
  assert.equal(successful[1].exitCode, 0);
  assert.equal(Number.isFinite(successful[1].durationMs), true);
  assert.equal(successful[1].outputSummary, 'PowerShell activity output completed');
  assert.deepEqual(successful[1].usage, { aiCredits: 1.75, model: 'claude-sonnet-5.5' });

  const board = readActivityBoard(path.join(fixture, 'data'), {
    nowMs: Date.parse(successful[1].ts) + 1,
    isPidAlive: () => false,
  });
  assert.equal(board.totalRuns, 2);
  assert.equal(board.messages.filter(({ status }) => status === 'done').length, 2);
  assert.equal(board.members.find(({ id }) => id === 'copilot').todayDoneCount, 2);
});

test('MCP stdio server exposes and operates the second collab board app view', async () => {
  const dataDir = freshDir('mcp-board-data');
  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server.mjs');
  const appHtmlPath = path.join(PLUGIN_ROOT, 'dist', 'app.html');
  const boardHtmlPath = path.join(PLUGIN_ROOT, 'dist', 'board.html');
  const client = new Client({ name: 'board-test-client', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: {
      ...TEST_HOMES,
      AGENT_DESK_DATA_DIR: dataDir,
      AGENT_DESK_APP_HTML: appHtmlPath,
      AGENT_DESK_BOARD_HTML: boardHtmlPath,
      CODEX_BIN: process.execPath,
      DSH_CLI_PATH: process.execPath,
      COPILOT_BIN: process.execPath,
    },
  });

  try {
    await client.connect(transport, { timeout: 15_000 });
    const toolsRes = await client.listTools();
    const tools = new Map(toolsRes.tools.map((tool) => [tool.name, tool]));
    const deskTool = tools.get('open_agent_desk');
    assert.ok(deskTool);
    assert.equal(deskTool._meta?.ui?.resourceUri, 'ui://antigravity-agent-desk/app.html');
    assert.deepEqual(deskTool._meta?.['com.google.antigravity/ui']?.entrypoints.map(({ type }) => type), ['aux_pane', 'global']);

    const boardTool = tools.get('open_collab_board');
    assert.ok(boardTool);
    assert.equal(boardTool._meta?.ui?.resourceUri, 'ui://antigravity-agent-desk/board.html');
    assert.deepEqual(boardTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'aux_pane', title: '协作看板' },
    ]);
    for (const name of ['desk_get_activity', 'desk_clear_activity', 'desk_stop_run']) {
      assert.ok(tools.has(name), `${name} should be registered`);
      assert.deepEqual(tools.get(name)._meta?.ui?.visibility, ['app']);
    }

    const resourcesRes = await client.listResources();
    const boardResource = resourcesRes.resources.find(({ uri }) => uri === 'ui://antigravity-agent-desk/board.html');
    assert.ok(boardResource);
    assert.equal(boardResource.mimeType, 'text/html;profile=mcp-app');
    const boardHtml = await client.readResource({ uri: 'ui://antigravity-agent-desk/board.html' });
    assert.equal(boardHtml.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(boardHtml.contents[0].text.includes('<title>协作看板 · 子代理</title>'));
    assert.ok(boardHtml.contents[0].text.includes('id="membersGrid"'));
    assert.ok(boardHtml.contents[0].text.includes('id="collabGraph"'));
    assert.ok(boardHtml.contents[0].text.includes('id="messagesFeed"'));
    assert.doesNotMatch(boardHtml.contents[0].text, /<(?:script|img)[^>]+src=["']https?:\/\//i);
    assert.doesNotMatch(boardHtml.contents[0].text, /<link[^>]+href=["']https?:\/\//i);

    const opened = await client.callTool({ name: 'open_collab_board', arguments: {} });
    assert.equal(opened.isError, undefined);
    assert.equal(opened.structuredContent.totalRuns, 0);
    assert.match(opened.content[0].text, /协作看板已打开/);
    const read = await client.callTool({ name: 'desk_get_activity', arguments: {} });
    assert.equal(read.structuredContent.activeCount, 0);
    assert.deepEqual(read.structuredContent.messages, []);
    const stop = await client.callTool({
      name: 'desk_stop_run',
      arguments: { runId: 'non-existent' },
    });
    assert.equal(stop.isError, undefined);
    assert.equal(stop.structuredContent.ok, false);
    assert.equal(stop.structuredContent.code, 'NOT_FOUND');
    const cleared = await client.callTool({ name: 'desk_clear_activity', arguments: {} });
    assert.equal(cleared.isError, undefined);
    assert.equal(cleared.structuredContent.cleared, true);
    assert.equal(cleared.structuredContent.totalRuns, 0);
    assert.deepEqual(cleared.structuredContent.messages, []);
  } finally {
    await client.close();
  }
});

test('stage 3: DSH refresh persists the live balance for the initial read', async (t) => {
  const dshHome = freshDir('dsh-cached-balance');
  const dataDir = path.join(dshHome, 'data');
  const ledgerPath = path.join(dshHome, '.dshw-usage.json');
  const ledger = {
    lastBalance: 3,
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    todayUsage: 0.125,
    date: '2026-10-08',
    events: [{ model: 'deepseek-flash' }, { model: 'deepseek-pro' }],
  };
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: fixture-api-key\n');

  const now = Date.parse('2026-10-08T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const fetchBalance = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://api.deepseek.com/user/balance');
    return Response.json({
      balance_infos: [{ currency: 'CNY', total_balance: '12.5', topped_up_balance: '10', granted_balance: '2.5' }],
    });
  });
  const balance = { balance: 12.5, rechargeBalance: 10, bonusBalance: 2.5, currency: 'CNY' };
  const refreshed = await refreshDshUsage(dshHome, dataDir);
  assert.equal(refreshed.source, 'live-api');
  const cache = JSON.parse(fs.readFileSync(path.join(dataDir, 'dsh-usage-cache.json'), 'utf8'));
  assert.ok(Date.parse(cache.updatedAt) > Date.parse(ledger.updatedAt));
  assert.deepEqual(cache, { ...balance, source: 'live-api', updatedAt: refreshed.updatedAt });
  assert.deepEqual(JSON.parse(fs.readFileSync(ledgerPath, 'utf8')), ledger);

  const ledgerUsage = {
    todayUsage: 0.125,
    recentModels: ['deepseek-pro', 'deepseek-flash'],
    pricingTier: getDeepSeekPricingTier(now),
  };
  const assertCachedBalance = () => {
    const usage = readDshUsage(dshHome, dataDir);
    assert.equal(usage.source, 'cached-live');
    assert.equal(usage.available, true);
    assert.equal(usage.balanceUpdatedAt, cache.updatedAt);
    for (const [key, value] of Object.entries({ ...balance, ...ledgerUsage })) {
      assert.deepEqual(usage[key], value, key);
    }
  };
  assertCachedBalance();

  // A ledger with usage data but no balance should use the cache even when newer.
  const newer = { ...ledger, updatedAt: new Date(Date.parse(cache.updatedAt) + 1).toISOString() };
  fs.writeFileSync(ledgerPath, JSON.stringify({ ...newer, lastBalance: undefined }));
  assertCachedBalance();
  fs.writeFileSync(ledgerPath, JSON.stringify({ ...newer, lastBalance: 14 }));
  const local = readDshUsage(dshHome, dataDir);
  assert.equal(local.source, 'local-ledger');
  assert.equal(local.balance, 14);
  assert.equal(fetchBalance.mock.callCount(), 1);
});

test('stage 3: theme and agentPriority validate before writing and persist in order', () => {
  const dataDir = freshDir('board-settings');
  const settingsFile = path.join(dataDir, 'settings.json');
  const priority = ['dsh', 'codex', 'copilot'];
  updateSettings(dataDir, { theme: 'ink', agentPriority: priority });
  const saved = fs.readFileSync(settingsFile, 'utf8');
  assert.equal(JSON.parse(saved).theme, 'ink');
  assert.deepEqual(JSON.parse(saved).agentPriority, priority);
  assert.equal(readSettings(dataDir).theme, 'ink');
  assert.deepEqual(readSettings(dataDir).agentPriority, priority);

  assert.throws(() => updateSettings(dataDir, { theme: 'dark' }), /theme/);
  for (const invalid of [['dsh', 'dsh', 'copilot'], ['codex', 'dsh']]) {
    assert.throws(() => updateSettings(dataDir, { theme: 'fuling', agentPriority: invalid }), /agentPriority/);
  }
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), saved);
});

test('stage 3: syncing agentPriority replaces one top block and preserves the rules', () => {
  const fixture = freshDir('priority-rule');
  const rulesDir = path.join(fixture, 'rules');
  fs.mkdirSync(rulesDir);
  const rulePath = path.join(rulesDir, 'AGENTS.md');
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'rules', 'AGENTS.md'), rulePath);
  const readRule = () => fs.readFileSync(rulePath, 'utf8').replace(/\r\n/g, '\n');
  const original = readRule();
  const priorityBlock = /^<!-- AGENT_PRIORITY: [^\n]+ -->\n> 当前子代理优先顺位（由协作看板实时同步）：[^\n]+\n(?:\n)?/gm;
  const originalRules = original.replace(priorityBlock, '');
  const assertRule = (priority, display) => {
    const rule = readRule();
    const blocks = [...rule.matchAll(priorityBlock)];
    assert.equal(blocks.length, 1);
    assert.match(rule.slice(0, blocks[0].index), /^\uFEFF?#[^\n]+\n\n$/);
    assert.equal(blocks[0][0].trimEnd(), [
      '<!-- AGENT_PRIORITY: ' + priority.join(',') + ' -->',
      '> 当前子代理优先顺位（由协作看板实时同步）：' + display,
    ].join('\n'));
    assert.equal(rule.replace(priorityBlock, ''), originalRules);
  };
  const first = ['codex', 'copilot', 'dsh'];
  syncAgentsPriorityRule(fixture, first);
  assertRule(first, '① **Codex** → ② **GitHub Copilot CLI** → ③ **DSH**');

  const second = ['dsh', 'codex', 'copilot'];
  syncAgentsPriorityRule(fixture, second);
  assertRule(second, '① **DSH** → ② **Codex** → ③ **GitHub Copilot CLI**');
  const updated = fs.readFileSync(rulePath);
  syncAgentsPriorityRule(fixture, second);
  assert.deepEqual(fs.readFileSync(rulePath), updated);
});

test('stage 3: collaboration board filters by conversation, Git project and all runs', () => {
  const fixture = freshDir('board-scopes');
  const dataDir = path.join(fixture, 'data');
  const repo = path.join(fixture, 'repo');
  const nested = path.join(repo, 'sub', 'dir');
  const other = path.join(fixture, 'other');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(path.join(repo, '.git'));
  fs.mkdirSync(other);

  const nowMs = Date.parse('2026-10-08T04:00:00Z');
  const events = [
    { runId: 'target-root', conversationId: 'current', workDir: repo },
    { runId: 'target-nested', conversationId: 'current', workDir: nested },
    { runId: 'other-project', workDir: other },
    { runId: 'other-conversation', conversationId: 'other', workDir: nested },
    { runId: 'legacy-project', workDir: nested },
  ].map((event, index) => ({
    event: 'finish', agent: 'codex', status: 'done', ...event, ts: new Date(nowMs - (5 - index) * 1000).toISOString(),
  }));
  for (const event of events) appendActivityEvent(dataDir, event);
  const priority = ['dsh', 'copilot', 'codex'];
  updateSettings(dataDir, { theme: 'hanazuki', agentPriority: priority });
  const runIds = ({ messages }) => [...new Set(messages.map(({ runId }) => runId))].sort();

  const conversation = readActivityBoard(dataDir, { nowMs, scope: 'conversation', conversationId: 'current' });
  assert.equal(conversation.scope, 'conversation');
  assert.equal(conversation.scopeFallback, null);
  assert.equal(conversation.selectedConversationId, 'current');
  assert.deepEqual(runIds(conversation), ['target-nested', 'target-root']);

  const project = readActivityBoard(dataDir, { nowMs, scope: 'project', project: nested });
  assert.equal(project.scope, 'project');
  assert.equal(project.selectedProject, repo);
  const projectRunIds = ['legacy-project', 'other-conversation', 'target-nested', 'target-root'];
  assert.deepEqual(runIds(project), projectRunIds);
  assert.ok(project.messages.every(({ projectDir }) => projectDir === repo));

  const all = readActivityBoard(dataDir, { nowMs, scope: 'all', project: nested, conversationId: 'current' });
  assert.equal(all.scope, 'all');
  assert.equal(all.totalRuns, 5);
  assert.deepEqual(runIds(all), ['legacy-project', 'other-conversation', 'other-project', 'target-nested', 'target-root']);
  assert.equal(all.theme, 'hanazuki');
  assert.deepEqual(all.agentPriority, priority);
  assert.deepEqual(all.conversations.map(({ id, runCount }) => [id, runCount]), [['other', 1], ['current', 2]]);
  assert.deepEqual(all.projects.map(({ path: projectPath, runCount }) => [projectPath, runCount]), [[repo, 4], [other, 1]]);

  const legacyDir = path.join(fixture, 'legacy-data');
  for (const event of events) appendActivityEvent(legacyDir, { ...event, conversationId: undefined });
  const legacy = readActivityBoard(legacyDir, { nowMs, scope: 'conversation', conversationId: 'current' });
  assert.equal(legacy.scope, 'conversation');
  assert.equal(legacy.scopeFallback, 'recent-project');
  assert.equal(legacy.selectedProject, repo);
  assert.deepEqual(legacy.conversations, []);
  assert.deepEqual(runIds(legacy), projectRunIds);

  const unscopedDir = path.join(fixture, 'unscoped-data');
  appendActivityEvent(unscopedDir, { runId: 'unscoped', event: 'finish', agent: 'codex', status: 'done' });
  const unscoped = readActivityBoard(unscopedDir, { nowMs, scope: 'conversation' });
  assert.equal(unscoped.scopeFallback, 'all');
  assert.deepEqual(runIds(unscoped), ['unscoped']);
});

test('stage 3: board metadata and document reads use paths registered for the run', () => {
  const dataDir = freshDir('run-documents');
  const promptFile = path.join(dataDir, 'task #1.md');
  const outputFile = path.join(dataDir, 'reply #1.md');
  const prompt = '# 任务单\n\n请核对记录。\n';
  const output = '# 回执\n\n记录已核对。\n';
  fs.writeFileSync(promptFile, prompt, 'utf8');
  fs.writeFileSync(outputFile, output, 'utf8');
  const runId = 'registered';
  const conversationId = 'registered-conversation';
  const run = { runId, agent: 'copilot', workDir: dataDir };
  appendActivityEvent(dataDir, { ...run, event: 'start', conversationId, promptFile });
  appendActivityEvent(dataDir, { ...run, event: 'finish', status: 'done', outputFile });

  const board = readActivityBoard(dataDir, { scope: 'conversation', conversationId });
  assert.deepEqual(board.messages.map(({ kind }) => kind).sort(), ['dispatch', 'reply']);
  for (const message of board.messages) {
    assert.equal(message.runId, runId);
    assert.equal(message.conversationId, conversationId);
    assert.equal(message.promptFile, promptFile);
    assert.equal(message.outputFile, outputFile);
    assert.equal(message.promptFileUri, pathToFileURL(promptFile).href);
    assert.equal(message.outputFileUri, pathToFileURL(outputFile).href);
    assert.equal(message.hasPromptDoc, true);
    assert.equal(message.hasOutputDoc, true);
  }

  for (const [kind, filePath, content] of [['prompt', promptFile, prompt], ['output', outputFile, output]]) {
    assert.deepEqual(readActivityRunDocument(dataDir, runId, kind), {
      ok: true, runId, kind, filePath, fileUri: pathToFileURL(filePath).href, content, truncated: false,
    });
  }

  const runsDir = path.join(dataDir, 'runs');
  fs.mkdirSync(runsDir);
  fs.writeFileSync(path.join(runsDir, 'unregistered-output.md'), 'unregistered fixture');
  const missingFile = path.join(runsDir, 'missing-output.md');
  appendActivityEvent(dataDir, { ...run, runId: 'missing', event: 'finish', status: 'done', outputFile: missingFile });
  appendActivityEvent(dataDir, { ...run, runId: 'directory', event: 'finish', status: 'done', outputFile: runsDir });
  for (const [id, kind, code] of [
    ['unregistered', 'output', 'NOT_FOUND'],
    ['missing', 'output', 'DOC_NOT_FOUND'],
    ['missing', 'prompt', 'DOC_NOT_FOUND'],
    ['directory', 'output', 'DOC_NOT_FOUND'],
    [runId, 'arbitrary', 'INVALID_KIND'],
  ]) {
    const result = readActivityRunDocument(dataDir, id, kind);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(result.content, undefined);
    assert.equal(result.fileUri, undefined);
  }
});

test('stage 3: trimming 301 activity lines prunes only orphaned run documents', () => {
  const dataDir = freshDir('run-documents-trim');
  const runsDir = path.join(dataDir, 'runs');
  fs.mkdirSync(runsDir);
  const documents = new Map();
  for (const runId of ['run-100', 'run-101', 'run-300']) {
    const paths = {};
    for (const kind of ['prompt', 'output']) {
      const file = path.join(runsDir, `${runId}-${kind}.md`);
      fs.writeFileSync(file, `${runId} ${kind}\n`);
      paths[`${kind}File`] = file;
    }
    documents.set(runId, paths);
  }
  const notes = path.join(runsDir, 'notes.md');
  fs.writeFileSync(notes, 'unrelated notes\n');

  const events = Array.from({ length: 301 }, (_, index) => {
    const runId = `run-${index}`;
    return {
      runId,
      agent: 'codex',
      event: 'finish',
      status: 'done',
      ts: new Date(Date.UTC(2026, 9, 8) + index * 1000).toISOString(),
      ...documents.get(runId),
    };
  });
  const logPath = path.join(dataDir, 'activity.jsonl');
  fs.writeFileSync(logPath, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);

  const board = readActivityBoard(dataDir, { scope: 'all' });
  assert.equal(board.trimmed, true);
  assert.equal(board.totalRuns, 200);
  const kept = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.deepEqual(kept, events.slice(101));
  for (const file of Object.values(documents.get('run-100'))) assert.equal(fs.existsSync(file), false);
  assert.equal(readActivityRunDocument(dataDir, 'run-100', 'output').code, 'NOT_FOUND');
  for (const runId of ['run-101', 'run-300']) {
    for (const kind of ['prompt', 'output']) {
      const doc = readActivityRunDocument(dataDir, runId, kind);
      assert.equal(doc.ok, true);
      assert.equal(doc.content, `${runId} ${kind}\n`);
    }
  }
  assert.equal(fs.readFileSync(notes, 'utf8'), 'unrelated notes\n');
});

test('stage 3: MCP app tools persist theme and priority and read registered run documents', async (t) => {
  const fixture = freshDir('mcp-board-tools');
  const dataDir = path.join(fixture, 'data');
  const srcDir = path.join(fixture, 'src');
  const rulesDir = path.join(fixture, 'rules');
  fs.mkdirSync(dataDir);
  fs.mkdirSync(srcDir);
  fs.mkdirSync(rulesDir);
  for (const name of ['server.mjs', 'backend.mjs', 'sidebar-quota-server.mjs']) {
    fs.copyFileSync(path.join(PLUGIN_ROOT, 'src', name), path.join(srcDir, name));
  }
  const ruleFile = path.join(rulesDir, 'AGENTS.md');
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'rules', 'AGENTS.md'), ruleFile);
  // Resolve dependencies from the workspace while keeping PLUGIN_ROOT in the fixture.
  fs.symlinkSync(path.join(PLUGIN_ROOT, 'node_modules'), path.join(fixture, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir');

  const promptFile = path.join(dataDir, 'MCP prompt.md');
  const outputFile = path.join(dataDir, 'MCP reply.md');
  fs.writeFileSync(promptFile, '# MCP prompt\n');
  fs.writeFileSync(outputFile, '# MCP reply\n');
  const runId = 'mcp-doc';
  const conversationId = 'mcp-conversation';
  appendActivityEvent(dataDir, { runId, conversationId, event: 'start', agent: 'copilot', promptFile });
  appendActivityEvent(dataDir, { runId, event: 'finish', agent: 'copilot', status: 'done', outputFile });
  appendActivityEvent(dataDir, { runId: 'other', conversationId: 'other', event: 'finish', agent: 'dsh', status: 'done' });

  const client = new Client({ name: 'board-tools-test-client', version: '1.0.0' });
  const [transport, serverTransport] = InMemoryTransport.createLinkedPair();
  const connect = McpServer.prototype.connect;
  t.mock.method(McpServer.prototype, 'connect', function () {
    return connect.call(this, serverTransport);
  });
  try {
    const previousDataDir = process.env.AGENT_DESK_DATA_DIR;
    const previousDisableQuotaHttp = process.env.ANTIGRAVITY_DESK_DISABLE_QUOTA_HTTP;
    process.env.AGENT_DESK_DATA_DIR = dataDir;
    process.env.ANTIGRAVITY_DESK_DISABLE_QUOTA_HTTP = '1';
    try {
      await import(pathToFileURL(path.join(srcDir, 'server.mjs')).href);
    } finally {
      if (previousDataDir === undefined) delete process.env.AGENT_DESK_DATA_DIR;
      else process.env.AGENT_DESK_DATA_DIR = previousDataDir;
      if (previousDisableQuotaHttp === undefined) delete process.env.ANTIGRAVITY_DESK_DISABLE_QUOTA_HTTP;
      else process.env.ANTIGRAVITY_DESK_DISABLE_QUOTA_HTTP = previousDisableQuotaHttp;
    }
    await client.connect(transport, { timeout: 15_000 });
    const { tools } = await client.listTools();
    for (const name of ['desk_set_theme', 'desk_set_agent_priority', 'desk_read_run_doc']) {
      const tool = tools.find((entry) => entry.name === name);
      assert.ok(tool, `${name} should be registered`);
      assert.deepEqual(tool._meta?.ui?.visibility, ['app']);
    }
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      return result.structuredContent;
    };

    assert.deepEqual(await call('desk_set_theme', { theme: 'ink' }), { theme: 'ink' });
    const priority = ['dsh', 'copilot', 'codex'];
    const updated = await call('desk_set_agent_priority', { priority, scope: 'conversation', conversationId });
    assert.equal(updated.ok, true);
    assert.deepEqual(updated.agentPriority, priority);
    assert.equal(updated.board.theme, 'ink');
    assert.deepEqual(updated.board.agentPriority, priority);
    assert.equal(updated.board.selectedConversationId, conversationId);
    assert.equal(updated.board.totalRuns, 1);
    assert.deepEqual([...new Set(updated.board.messages.map((message) => message.runId))], [runId]);
    const settings = readSettings(dataDir);
    assert.equal(settings.theme, 'ink');
    assert.deepEqual(settings.agentPriority, priority);
    assert.match(fs.readFileSync(ruleFile, 'utf8'), /^<!-- AGENT_PRIORITY: dsh,copilot,codex -->$/m);

    for (const [kind, filePath, content] of [
      ['prompt', promptFile, '# MCP prompt\n'],
      ['output', outputFile, '# MCP reply\n'],
    ]) {
      const doc = await call('desk_read_run_doc', { runId, kind });
      assert.deepEqual(doc, {
        ok: true, runId, kind, filePath, fileUri: pathToFileURL(filePath).href, content, truncated: false,
      });
    }
    const missing = await call('desk_read_run_doc', { runId: 'unregistered', kind: 'output' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'NOT_FOUND');
  } finally {
    await client.close();
  }
});

test('stage 3: PowerShell Copilot logs the brain conversation and archives the reply', {
  skip: process.platform !== 'win32',
}, (t) => {
  const fixture = freshDir('copilot-conversation');
  const scriptsDir = path.join(fixture, 'scripts');
  const dataDir = path.join(fixture, 'data');
  fs.mkdirSync(scriptsDir);
  fs.mkdirSync(dataDir);
  for (const name of ['activity-logger.ps1', 'run-copilot-agent.ps1']) {
    fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts', name), path.join(scriptsDir, name));
  }

  const conversationId = '12345678-1234-4abc-8def-1234567890ab';
  const promptFile = path.join(fixture, 'brain', conversationId, 'scratch', 'task.md');
  const prompt = '# 脚本任务\n\nVerify the archive.\n';
  const output = '# 子代理回执\n\nArchive verified.\n';
  fs.mkdirSync(path.dirname(promptFile), { recursive: true });
  fs.writeFileSync(promptFile, prompt, 'utf8');
  const settingsFile = path.join(dataDir, 'settings.json');
  updateSettings(dataDir, { copilot: { enabled: true, mode: 'read-only' } });

  const fakeCopilot = path.join(fixture, 'fake-copilot.cmd');
  const fakeScript = path.join(fixture, 'fake-copilot.cjs');
  fs.writeFileSync(fakeCopilot, `@echo off\r\n"${process.execPath}" "${fakeScript}"\r\n`);
  fs.writeFileSync(fakeScript, [
    "const assert = require('node:assert/strict');",
    "const fs = require('node:fs');",
    `assert.equal(fs.readFileSync(0, 'utf8'), ${JSON.stringify(prompt)});`,
    `process.stdout.write(${JSON.stringify(output)});`,
  ].join('\n'), 'utf8');

  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(scriptsDir, 'run-copilot-agent.ps1'),
    '-PromptFile', promptFile, '-WorkDir', fixture, '-CopilotPath', fakeCopilot, '-SettingsPath', settingsFile,
  ], {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
    env: { ...process.env, ANTIGRAVITY_CONVERSATION_ID: '', AGY_CONVERSATION_ID: '' },
  });
  if (result.error?.code === 'ENOENT') {
    t.skip('Windows PowerShell is unavailable');
    return;
  }
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const events = fs.readFileSync(path.join(dataDir, 'activity.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.deepEqual(events.map(({ event }) => event), ['start', 'finish']);
  const [started, finished] = events;
  assert.match(started.runId, /^[0-9a-f]{12}$/);
  for (const event of events) {
    assert.equal(event.runId, started.runId);
    assert.equal(event.conversationId, conversationId);
    assert.equal(event.promptFile, promptFile);
  }
  assert.equal(finished.status, 'done');
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.outputFile, path.join(dataDir, 'runs', `${started.runId}-output.md`));
  assert.equal(fs.readFileSync(finished.outputFile, 'utf8'), output);
});
