import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, '..');

export const ALLOWED_EFFORTS = new Set([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);

const AGENT_MODES = new Set(['read-only', 'workspace-write']);
export const DSH_OFFICIAL_PROVIDERS = new Set(['deepseek-official', 'deepseek-account']);
export const DSH_OFFICIAL_EFFORTS = Object.freeze(['off', 'low', 'high', 'max']);
const DSH_EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const DSH_ALLOWED_EFFORTS = new Set(DSH_EFFORT_ORDER);
const DEFAULT_DSH_SETTINGS = Object.freeze({
  enabled: true,
  provider: 'deepseek-official',
  model: 'deepseek-flash',
  reasoningEffort: 'off',
  mode: 'workspace-write',
  timeoutSec: 240,
  maxTotalTimeoutSec: 1800,
  maxThinkingSec: 60,
});

export const COPILOT_EFFORT_ORDER = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export const COPILOT_ALLOWED_EFFORTS = new Set(COPILOT_EFFORT_ORDER);
const DEFAULT_COPILOT_SETTINGS = Object.freeze({
  enabled: true,
  model: 'auto',
  reasoningEffort: 'medium',
  mode: 'workspace-write',
  timeoutSec: 240,
  maxTotalTimeoutSec: 1800,
});

const TIMEOUT_VALIDATORS = {
  timeoutSec: [(value) => Number.isInteger(value) && value >= 30 && value <= 1800, '必须为 30 到 1800 之间的整数'],
  maxTotalTimeoutSec: [(value) => Number.isInteger(value) && value >= 60 && value <= 7200, '必须为 60 到 7200 之间的整数'],
};

const MODE_VALIDATOR = [(value) => AGENT_MODES.has(value), '必须为 read-only 或 workspace-write'];

const DSH_SETTING_VALIDATORS = {
  enabled: [(value) => typeof value === 'boolean', '必须为布尔值'],
  provider: [(value) => typeof value === 'string' && Boolean(value.trim()), '必须为非空字符串'],
  model: [(value) => typeof value === 'string' && Boolean(value.trim()), '必须为非空字符串'],
  reasoningEffort: [
    (value) => typeof value === 'string' && DSH_ALLOWED_EFFORTS.has(value.trim()),
    `必须为 ${DSH_EFFORT_ORDER.join('、')} 之一`,
  ],
  mode: MODE_VALIDATOR,
  ...TIMEOUT_VALIDATORS,
  maxThinkingSec: [
    (value) => Number.isInteger(value) && (value === 0 || (value >= 15 && value <= 600)),
    '必须为 0 或 15 到 600 之间的整数',
  ],
};

const COPILOT_SETTING_VALIDATORS = {
  enabled: [(value) => typeof value === 'boolean', '必须为布尔值'],
  model: [(value) => typeof value === 'string' && Boolean(value.trim()), '必须为非空字符串'],
  reasoningEffort: [
    (value) => typeof value === 'string' && COPILOT_ALLOWED_EFFORTS.has(value.trim()),
    `必须为 ${COPILOT_EFFORT_ORDER.join('、')} 之一`,
  ],
  mode: MODE_VALIDATOR,
  ...TIMEOUT_VALIDATORS,
};

export const ALLOWED_THEMES = new Set(['fuling', 'hanazuki', 'ink']);
export const ALLOWED_PRIORITY_AGENTS = Object.freeze(['copilot', 'codex', 'dsh']);
export const DEFAULT_AGENT_PRIORITY = Object.freeze(['copilot', 'codex', 'dsh']);

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  model: 'gpt-6.2-sol',
  reasoningEffort: 'high',
  mode: 'workspace-write',
  fastMode: false,
  timeoutSec: 300,
  maxTotalTimeoutSec: 1800,
  disableNodeRepl: true,
  theme: 'fuling',
  agentPriority: DEFAULT_AGENT_PRIORITY,
  dsh: DEFAULT_DSH_SETTINGS,
  copilot: DEFAULT_COPILOT_SETTINGS,
});

const PRIORITY_MODELS = [
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-sol',
  'gpt-6-sol',
  'gpt-5.6-sol',
  'gpt-5.4',
  'gpt-5.3-codex',
];

const FALLBACK_EFFORTS = [
  { effort: 'low', description: 'Fast responses with lighter reasoning' },
  { effort: 'medium', description: 'Balances speed and reasoning depth for everyday tasks' },
  { effort: 'high', description: 'Greater reasoning depth for complex problems' },
  { effort: 'xhigh', description: 'Extra high reasoning depth for complex problems' },
  { effort: 'max', description: 'Maximum reasoning depth for the hardest problems' },
  { effort: 'ultra', description: 'Maximum reasoning with automatic task delegation' },
];

const BANNER_EXTS = ['webp', 'png', 'jpg', 'jpeg', 'gif'];
const MAX_BANNER_BYTES = Math.floor(2.5 * 1024 * 1024);
export const DEFAULT_BANNER_POSITION = Object.freeze({ x: 50, y: 50, scale: 1 });
const CUSTOM_BANNER_POSITION = Object.freeze({ x: 50, y: 50, scale: 1 });
const BANNER_META_FILE = 'banner-meta.json';
const LIVE_REFRESH_COOLDOWN_MS = 20_000;
const LIVE_ERROR_COOLDOWN_MS = 3_000;
const LIVE_RPC_TIMEOUT_MS = 15_000;
const CODEX_QUOTA_META_FILE = 'codex-quota-meta.json';
export const CODEX_QUOTA_SNAPSHOT_FILE = 'codex-quota-snapshot.json';
const DSH_USAGE_CACHE_FILE = 'dsh-usage-cache.json';
export const CODEX_RESET_NOTICE_FILE = 'codex-reset-notice.json';

export const ACTIVITY_LOG_FILE = 'activity.jsonl';
export const ACTIVITY_TRIM_THRESHOLD = 300;
export const ACTIVITY_KEEP_LINES = 200;
const MAX_RUN_DOC_BYTES = 200 * 1024;

let lastLiveRefreshAt = 0;
let lastLiveRefreshFailed = false;

export function resolveCodexHome(explicitHome) {
  return path.resolve(explicitHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

export function ensureDataDir(dataDir) {
  const resolved = path.resolve(dataDir || path.join(PLUGIN_ROOT, 'data'));
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function getActivityLogPath(dataDir) {
  return path.join(ensureDataDir(dataDir), ACTIVITY_LOG_FILE);
}

function normalizeActivityAgent(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/^@/, '').toLowerCase() : '';
  if (raw.includes('copilot')) return 'copilot';
  if (raw.includes('dsh') || raw.includes('deepseek') || raw.includes('qwen')) return 'dsh';
  return 'codex';
}

export function appendActivityEvent(dataDir, event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new TypeError('activity event 必须为对象');
  }
  const normalized = {
    ...event,
    ts: typeof event.ts === 'string' && event.ts ? event.ts : new Date().toISOString(),
  };
  const log = fs.openSync(getActivityLogPath(dataDir), 'a+');
  try {
    const { size } = fs.fstatSync(log);
    const lastByte = Buffer.alloc(1);
    const needsNewline = size > 0 && fs.readSync(log, lastByte, 0, 1, size - 1) === 1 && lastByte[0] !== 10;
    fs.appendFileSync(log, `${needsNewline ? '\n' : ''}${JSON.stringify(normalized)}\n`, 'utf8');
  } finally {
    fs.closeSync(log);
  }
  return normalized;
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function killProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, error: 'invalid pid' };
  }
  if (process.platform === 'win32') {
    try {
      const result = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 8000,
      });
      if (result.error) return { ok: false, error: result.error.message };
      if (result.status !== 0) {
        return {
          ok: false,
          error: String(result.stderr || result.stdout || `taskkill exited with ${result.status}`).trim(),
        };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
  try {
    process.kill(pid, 'SIGTERM');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function parseActivityEntries(dataDir, { trim = true } = {}) {
  const logPath = getActivityLogPath(dataDir);
  let content = '';
  try {
    content = fs.readFileSync(logPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: [], trimmed: false };
    throw error;
  }

  const entries = [];
  for (const [lineIndex, rawLine] of content.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      entries.push({ event: JSON.parse(line), line, lineIndex });
    } catch {
      // Ignore incomplete or malformed JSONL records.
    }
  }

  const trimmed = trim && entries.length > ACTIVITY_TRIM_THRESHOLD;
  if (trimmed) {
    const splitIndex = entries.length - ACTIVITY_KEEP_LINES;
    const head = entries.slice(0, splitIndex);
    const tail = entries.slice(splitIndex);
    const finishedRunIds = new Set();
    for (const { event } of entries) {
      const id = typeof event?.runId === 'string' ? event.runId.trim() : '';
      if (id && event?.event === 'finish') finishedRunIds.add(id);
    }
    const tailRunIds = new Set();
    const tailHasStart = new Set();
    for (const { event } of tail) {
      const id = typeof event?.runId === 'string' ? event.runId.trim() : '';
      if (!id) continue;
      tailRunIds.add(id);
      if (event?.event === 'start') tailHasStart.add(id);
    }
    const preservedStarts = head.filter(({ event }) => {
      const id = typeof event?.runId === 'string' ? event.runId.trim() : '';
      if (!id || event?.event !== 'start') return false;
      return !finishedRunIds.has(id) || (tailRunIds.has(id) && !tailHasStart.has(id));
    });
    const kept = preservedStarts.length ? [...preservedStarts, ...tail] : tail;
    try {
      fs.writeFileSync(logPath, `${kept.map(({ line }) => line).join('\n')}\n`, 'utf8');
      pruneActivityRunDocuments(path.join(path.dirname(logPath), 'runs'), kept);
    } catch {
      // Trimming is opportunistic and must not prevent reading the board.
    }
    return { entries: kept, trimmed };
  }
  return { entries, trimmed: false };
}

function pruneActivityRunDocuments(runsDir, kept) {
  if (!fs.lstatSync(runsDir, { throwIfNoEntry: false })?.isDirectory()) return;
  const keptRunIds = new Set(kept.map(({ event }) => trimmedString(event?.runId)));
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    const match = /^(.+)-(?:prompt|output)\.md$/.exec(entry.name);
    if (!entry.isFile() || !match || keptRunIds.has(match[1])) continue;
    try {
      fs.unlinkSync(path.join(runsDir, entry.name));
    } catch {
      // Another process may be using or have already removed this document.
    }
  }
}

function trimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function documentPath(value) {
  return trimmedString(value) && !value.includes('\0') ? value : null;
}

function toFileUri(filePath) {
  if (!documentPath(filePath)) return null;
  try {
    return pathToFileURL(path.resolve(filePath)).href;
  } catch {
    return null;
  }
}

function normalizeWorkDir(value) {
  if (typeof value !== 'string') return '';
  return value;
}

function workDirKey(value) {
  let key = normalizeWorkDir(value).trim();
  if (!/^[A-Za-z]:[\\/]+$/.test(key)) {
    key = key.replace(/[\\/]+$/, '');
  }
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

function resolveProjectDir(workDir) {
  const value = trimmedString(workDir);
  if (!value) return '';
  let projectDir = value;
  try {
    projectDir = path.resolve(value);
    let dir = projectDir;
    for (let depth = 0; depth <= 6; depth += 1) {
      if (fs.existsSync(path.join(dir, '.git'))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Use the work directory when repository discovery fails.
  }
  return projectDir;
}

function positivePid(value) {
  if (Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function eventTimeMs(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function positiveTimeoutSec(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

function isCalibrationFinish(event) {
  return event?.event === 'finish' && ['process_exited', 'stale_timeout'].includes(event.abortedReason);
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null);
}

function activityRunMetadata(entries) {
  let conversationId = '';
  let promptFile = null;
  let outputFile = null;
  for (const { event } of entries) {
    if (event.event !== 'start') continue;
    conversationId ||= trimmedString(event.conversationId);
    promptFile ??= documentPath(event.promptFile);
    outputFile ??= documentPath(event.outputFile);
  }
  let finishedOutputFile = null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const { event } = entries[index];
    if (event.event !== 'finish') continue;
    conversationId ||= trimmedString(event.conversationId);
    promptFile ??= documentPath(event.promptFile);
    finishedOutputFile ??= documentPath(event.outputFile);
  }
  return { conversationId, promptFile, outputFile: finishedOutputFile ?? outputFile };
}

function aggregateActivityRuns(entries) {
  const grouped = new Map();
  for (const entry of entries) {
    const event = entry.event;
    if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
    const runId = typeof event.runId === 'string' ? event.runId.trim() : '';
    if (!runId) continue;
    let group = grouped.get(runId);
    if (!group) {
      group = { runId, events: [], heartbeats: [], start: null, finish: null };
      grouped.set(runId, group);
    }
    if (event.event === 'heartbeat') {
      const tsMs = eventTimeMs(event.ts);
      if (tsMs !== null) group.heartbeats.push({ event, tsMs, lineIndex: entry.lineIndex });
      continue;
    }
    group.events.push(entry);
    if (event.event === 'start' && !group.start) group.start = event;
    if (event.event === 'finish' && (
      !isCalibrationFinish(event) || !group.finish || isCalibrationFinish(group.finish)
    )) group.finish = event;
  }

  const agentLabels = {
    copilot: 'Copilot',
    dsh: 'DSH',
    codex: 'Codex',
  };
  const runs = [];
  const projectByWorkDir = new Map();
  for (const group of grouped.values()) {
    const { events, heartbeats, start, finish } = group;
    if (!events.length) continue;
    const first = events[0].event;
    const latest = finish && !isCalibrationFinish(finish)
      ? events.findLast(({ event }) => !isCalibrationFinish(event)).event
      : events[events.length - 1].event;
    heartbeats.sort((left, right) => right.tsMs - left.tsMs || right.lineIndex - left.lineIndex);
    const heartbeat = heartbeats[0]?.event;
    const heartbeatOutput = heartbeats.find(({ event }) => eventTimeMs(event.lastOutputAt) !== null)?.event.lastOutputAt;
    const heartbeatDetail = heartbeats.find(({ event }) => typeof event.livenessDetail === 'string')?.event.livenessDetail;
    const agent = normalizeActivityAgent(firstDefined(
      start?.agent,
      finish?.agent,
      latest?.agent,
      start?.to,
      finish?.to,
      latest?.to,
    ));
    const onlyDisabled = !start && events.every(({ event }) => event.event === 'disabled');
    const disabled = events.some(({ event }) => event.event === 'disabled');
    const startedAt = firstDefined(start?.ts, first?.ts, null);
    let finishedAt = firstDefined(finish?.ts, null);
    let status = finish?.status;
    if (typeof status !== 'string' || !status.trim()) {
      status = finish ? 'completed' : (disabled && !start ? 'disabled' : 'running');
    } else {
      status = status.trim();
    }
    if (!finishedAt && status !== 'running' && disabled) {
      finishedAt = latest?.ts ?? null;
    }
    const model = firstDefined(start?.model, finish?.model, latest?.model, null);
    const mode = firstDefined(start?.mode, finish?.mode, latest?.mode, null);
    const workDir = normalizeWorkDir(firstDefined(start?.workDir, finish?.workDir, latest?.workDir, ''));
    if (!projectByWorkDir.has(workDir)) projectByWorkDir.set(workDir, resolveProjectDir(workDir));
    const pid = firstDefined(
      positivePid(start?.pid),
      positivePid(finish?.pid),
      ...events.map(({ event }) => positivePid(event.pid)),
      null,
    );
    const latestMs = eventTimeMs(finishedAt) ?? eventTimeMs(startedAt);
    const lastHeartbeatAt = heartbeat?.ts ?? null;
    const lastActiveAt = lastHeartbeatAt && heartbeats[0].tsMs > (latestMs ?? -Infinity)
      ? lastHeartbeatAt
      : finishedAt ?? startedAt ?? null;
    runs.push({
      runId: group.runId,
      agent,
      from: typeof (start?.from ?? latest?.from) === 'string'
        ? (start?.from ?? latest?.from).trim() || '主控'
        : '主控',
      to: agentLabels[agent],
      model: typeof model === 'string' ? model : null,
      mode: typeof mode === 'string' ? mode : null,
      workDir,
      projectDir: projectByWorkDir.get(workDir),
      ...activityRunMetadata(events),
      pid,
      startedAt,
      processStartedAt: eventTimeMs(start?.processStartedAt) !== null ? start.processStartedAt : null,
      idleTimeoutSec: positiveTimeoutSec(start?.idleTimeoutSec),
      maxTotalTimeoutSec: positiveTimeoutSec(start?.maxTotalTimeoutSec),
      finishedAt,
      lastActiveAt,
      lastHeartbeatAt,
      lastOutputAt: finish?.lastOutputAt !== undefined ? finish.lastOutputAt : heartbeatOutput ?? null,
      livenessState: ['active', 'observing', 'grace_active'].includes(heartbeat?.livenessState)
        ? heartbeat.livenessState : null,
      livenessDetail: finish?.livenessDetail !== undefined ? finish.livenessDetail : heartbeatDetail ?? null,
      staleSuspected: false,
      timeoutReason: finish?.timeoutReason ?? null,
      killOk: finish?.killOk ?? null,
      promptSummary: firstDefined(start?.promptSummary, latest?.promptSummary, '') || '',
      outputSummary: firstDefined(finish?.outputSummary, latest?.outputSummary, '') || '',
      status,
      exitCode: finish?.abortedReason ? finish.exitCode : firstDefined(finish?.exitCode, latest?.exitCode, null),
      durationMs: finish?.abortedReason ? finish.durationMs : firstDefined(finish?.durationMs, latest?.durationMs, null),
      usage: firstDefined(finish?.usage, start?.usage, latest?.usage, null),
      hasStart: Boolean(start),
      onlyDisabled,
      latestMs: latestMs ?? events[events.length - 1].lineIndex,
    });
  }
  return runs;
}

function localDateKey(ms) {
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function activityStatusFallback(status) {
  const fallbacks = {
    completed: '任务已完成',
    success: '任务已完成',
    failed: '任务执行失败',
    timeout: '任务运行超时',
    aborted: '任务已终止',
    disabled: '代理已停用',
  };
  return fallbacks[status] || `任务状态：${status || '未知'}`;
}

function staleRunThresholdMs(settings, run, overrideMs) {
  if (run.maxTotalTimeoutSec !== null) return (run.maxTotalTimeoutSec + 60) * 1000;
  if (Number.isFinite(overrideMs)) return overrideMs;
  let timeoutSec;
  if (run.agent === 'copilot') timeoutSec = settings?.copilot?.maxTotalTimeoutSec;
  else if (run.agent === 'dsh') timeoutSec = settings?.dsh?.maxTotalTimeoutSec;
  else timeoutSec = settings?.maxTotalTimeoutSec;
  return Number.isFinite(timeoutSec)
    ? (timeoutSec + 60) * 1000
    : 2 * 60 * 60 * 1000;
}

function hasRecentHeartbeat(run, nowMs) {
  const heartbeatMs = eventTimeMs(run.lastHeartbeatAt);
  return heartbeatMs !== null && nowMs - heartbeatMs <= 90_000;
}

function activeRunSummary({
  runId, pid, model, mode, workDir, startedAt, processStartedAt, promptSummary,
  lastActiveAt, lastHeartbeatAt, lastOutputAt, livenessState, livenessDetail,
  idleTimeoutSec, maxTotalTimeoutSec, staleSuspected,
}) {
  return {
    runId, pid: pid ?? null, model, mode, workDir, startedAt, processStartedAt, promptSummary,
    lastActiveAt, lastHeartbeatAt, lastOutputAt, livenessState, livenessDetail,
    idleTimeoutSec, maxTotalTimeoutSec, staleSuspected,
  };
}

function byLatest(left, right) {
  return right.latestMs - left.latestMs;
}

function activityBoardFilters(runs, options) {
  const conversations = new Map();
  const projects = new Map();
  for (const run of [...runs].sort(byLatest)) {
    const { conversationId, workDir, projectDir } = run;
    const lastAt = run.finishedAt ?? run.startedAt ?? null;
    if (conversationId) {
      const shortId = conversationId.slice(0, 8);
      if (!conversations.has(conversationId)) {
        conversations.set(conversationId, {
          id: conversationId, shortId, label: `对话 ${shortId}`, lastAt, workDir, projectDir, runCount: 0,
        });
      }
      conversations.get(conversationId).runCount += 1;
    }
    if (projectDir) {
      const key = workDirKey(projectDir);
      if (!projects.has(key)) {
        projects.set(key, { path: projectDir, name: path.basename(projectDir) || projectDir, lastAt, runCount: 0 });
      }
      projects.get(key).runCount += 1;
    }
  }

  const projectList = [...projects.values()];
  const conversationList = [...conversations.values()];
  const workDir = trimmedString(options.workDir);
  const legacyScope = workDir && workDir !== 'all' && workDir !== '*' ? 'workDir' : 'all';
  const scope = options.scope ?? legacyScope;
  let scopeFallback = null;
  let selectedConversationId = '';
  let selectedProject = '';
  let filteredRuns = runs;
  if (scope === 'conversation') {
    selectedConversationId = trimmedString(options.conversationId) || conversationList[0]?.id || '';
    if (conversationList.length) {
      filteredRuns = runs.filter((run) => run.conversationId === selectedConversationId);
    } else {
      selectedProject = projectList[0]?.path || '';
      scopeFallback = selectedProject ? 'recent-project' : 'all';
    }
  } else if (scope === 'project') {
    selectedProject = resolveProjectDir(trimmedString(options.project) || workDir) || projectList[0]?.path || '';
  } else if (scope === 'workDir') {
    filteredRuns = runs.filter((run) => workDirKey(run.workDir) === workDirKey(workDir));
  }
  if (selectedProject) {
    const key = workDirKey(selectedProject);
    filteredRuns = runs.filter((run) => workDirKey(run.projectDir) === key);
  }

  return {
    filteredRuns,
    scope,
    scopeFallback,
    selectedConversationId,
    selectedProject,
    conversations: conversationList,
    projects: projectList,
  };
}

export function readActivityBoard(dataDir, options = {}) {
  const {
    workDir = '',
    nowMs = Date.now(),
    isPidAlive = isProcessAlive,
    maxRunningMs,
    persistZombie = true,
  } = options;
  const { entries, trimmed } = parseActivityEntries(dataDir);
  const eventEntries = entries.filter(({ event }) => event && typeof event === 'object' && !Array.isArray(event));
  const seenWorkDirs = new Map();
  for (const entry of eventEntries) {
    if (entry.event.event === 'heartbeat') continue;
    const display = normalizeWorkDir(entry.event.workDir);
    const key = workDirKey(display);
    if (!key) continue;
    const tsMs = eventTimeMs(entry.event.ts);
    const order = tsMs ?? entry.lineIndex;
    const current = seenWorkDirs.get(key);
    if (!current || order >= current.order) {
      seenWorkDirs.set(key, { workDir: display, order });
    }
  }
  const workDirs = [...seenWorkDirs.values()]
    .sort((left, right) => right.order - left.order)
    .map(({ workDir: value }) => value);

  const settings = readSettings(dataDir);
  const runs = aggregateActivityRuns(eventEntries);
  for (const run of runs) {
    if (run.status !== 'running') continue;
    const pidAlive = positivePid(run.pid) ? Boolean(isPidAlive(run.pid)) : false;
    const startedAtMs = eventTimeMs(run.processStartedAt ?? run.startedAt);
    const staleAfterMs = staleRunThresholdMs(settings, run, maxRunningMs);
    const expired = Number.isFinite(startedAtMs) && (nowMs - startedAtMs) > staleAfterMs;
    if (pidAlive && expired && hasRecentHeartbeat(run, nowMs)) {
      run.livenessState = 'overdue';
      run.staleSuspected = true;
      continue;
    }
    if (!pidAlive || expired) {
      const calibratedMs = expired
        ? startedAtMs + staleAfterMs
        : Math.max(nowMs, startedAtMs ?? nowMs);
      run.status = 'aborted';
      run.abortedReason = !pidAlive ? 'process_exited' : 'stale_timeout';
      run.finishedAt = new Date(calibratedMs).toISOString();
      run.exitCode = null;
      run.durationMs = Number.isFinite(startedAtMs) ? Math.max(0, calibratedMs - startedAtMs) : null;
      run.outputSummary = run.outputSummary || (
        !pidAlive ? '进程已异常退出（自动校准为已终止）' : '超过最大运行上限（自动校准为已终止）'
      );
      run.latestMs = calibratedMs;
      if ((eventTimeMs(run.lastActiveAt) ?? -Infinity) < calibratedMs) run.lastActiveAt = run.finishedAt;
      if (persistZombie !== false) {
        try {
          appendActivityEvent(dataDir, {
            runId: run.runId,
            ts: run.finishedAt,
            event: 'finish',
            agent: run.agent,
            from: run.from || '主控',
            to: run.to,
            model: run.model,
            mode: run.mode,
            workDir: run.workDir,
            pid: run.pid ?? null,
            status: run.status,
            abortedReason: run.abortedReason,
            exitCode: run.exitCode,
            durationMs: run.durationMs,
            outputSummary: run.outputSummary,
          });
        } catch {
          // Calibration still applies to this read if the log cannot be written.
        }
      }
    }
  }

  const selectedWorkDir = typeof workDir === 'string' ? workDir : '';
  const { filteredRuns, ...filters } = activityBoardFilters(runs, options);
  const todayKey = localDateKey(nowMs);
  const isToday = (value) => localDateKey(eventTimeMs(value)) === todayKey;
  const isDone = (run) => run.status !== 'running';
  const memberDefinitions = [
    { id: 'master', label: '@主控', name: '主控', role: '主控调度' },
    { id: 'copilot', label: '@Copilot', name: 'Copilot', role: '主力编码' },
    { id: 'dsh', label: '@DSH', name: 'DSH', role: '并发副手' },
    { id: 'codex', label: '@Codex', name: 'Codex', role: '复核兜底' },
  ];
  const membersById = {};
  for (const definition of memberDefinitions) {
    if (definition.id === 'master') continue;
    const memberRuns = filteredRuns.filter((run) => run.agent === definition.id).sort(byLatest);
    const activeRuns = memberRuns
      .filter((run) => run.status === 'running')
      .map(activeRunSummary);
    const latest = memberRuns[0];
    const latestMs = latest ? eventTimeMs(latest.finishedAt) ?? eventTimeMs(latest.startedAt) : null;
    const recentError = latest
      && ['failed', 'timeout', 'aborted'].includes(latest.status)
      && Number.isFinite(latestMs)
      && (nowMs - latestMs) <= 30 * 60 * 1000;
    membersById[definition.id] = {
      ...definition,
      status: activeRuns.length > 0 ? 'working' : (recentError ? 'error' : 'idle'),
      activeCount: activeRuns.length,
      activeRuns,
      lastModel: latest?.model ?? null,
      lastActiveAt: latest?.lastActiveAt ?? null,
      totalCount: memberRuns.length,
      todayCount: memberRuns.filter((run) => isToday(run.startedAt)).length,
      todayDoneCount: memberRuns.filter(
        (run) => isDone(run) && isToday(run.finishedAt || run.startedAt),
      ).length,
      failedCount: memberRuns.filter(
        (run) => ['failed', 'timeout', 'aborted'].includes(run.status),
      ).length,
    };
  }
  const allActiveRuns = filteredRuns
    .filter((run) => run.status === 'running')
    .sort(byLatest)
    .map(activeRunSummary);
  const latestRun = [...filteredRuns].sort(byLatest)[0];
  membersById.master = {
    ...memberDefinitions[0],
    status: allActiveRuns.length > 0 ? 'working' : 'idle',
    activeCount: allActiveRuns.length,
    activeRuns: allActiveRuns,
    lastModel: latestRun?.model ?? null,
    lastActiveAt: latestRun?.lastActiveAt ?? null,
    totalCount: filteredRuns.length,
    todayCount: filteredRuns.filter((run) => isToday(run.startedAt)).length,
    todayDoneCount: filteredRuns.filter(
      (run) => isDone(run) && isToday(run.finishedAt || run.startedAt),
    ).length,
    failedCount: filteredRuns.filter(
      (run) => ['failed', 'timeout', 'aborted'].includes(run.status),
    ).length,
  };
  const members = memberDefinitions.map(({ id }) => membersById[id]);

  const messages = [];
  for (const run of filteredRuns) {
    const { conversationId, projectDir, promptFile, outputFile } = run;
    const metadata = {
      conversationId,
      projectDir,
      promptFile,
      promptFileUri: toFileUri(promptFile),
      outputFile,
      outputFileUri: toFileUri(outputFile),
      hasPromptDoc: Boolean(promptFile && fs.existsSync(promptFile)),
      hasOutputDoc: Boolean(outputFile && fs.existsSync(outputFile)),
    };
    if (run.hasStart || !run.onlyDisabled) {
      const ts = run.startedAt;
      messages.push({
        id: `${run.runId}:dispatch`,
        runId: run.runId,
        kind: 'dispatch',
        ts,
        tsMs: eventTimeMs(ts) ?? 0,
        from: '@主控',
        to: `@${run.to}`,
        agent: run.agent,
        model: run.model,
        mode: run.mode,
        workDir: run.workDir,
        ...metadata,
        status: run.status,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        summary: run.promptSummary || '(无摘要)',
        usage: run.usage ?? null,
        pid: run.pid ?? null,
        ...(run.status === 'running' && {
          livenessState: run.livenessState,
          livenessDetail: run.livenessDetail,
          staleSuspected: run.staleSuspected,
        }),
      });
    }
    if (run.status !== 'running') {
      const ts = run.finishedAt || run.startedAt;
      messages.push({
        id: `${run.runId}:reply`,
        runId: run.runId,
        kind: 'reply',
        ts,
        tsMs: eventTimeMs(ts) ?? 0,
        from: `@${run.to}`,
        to: '@主控',
        agent: run.agent,
        model: run.model,
        mode: run.mode,
        workDir: run.workDir,
        ...metadata,
        status: run.status,
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        summary: run.outputSummary || activityStatusFallback(run.status),
        usage: run.usage ?? null,
        pid: run.pid ?? null,
        timeoutReason: run.timeoutReason,
        killOk: run.killOk,
        lastOutputAt: run.lastOutputAt,
        livenessDetail: run.livenessDetail,
      });
    }
  }
  messages.sort((left, right) => (
    right.tsMs - left.tsMs
    || (left.kind === right.kind ? left.id.localeCompare(right.id) : (left.kind === 'reply' ? -1 : 1))
  ));

  const graph = {
    nodes: members.map(({
      id, label, name, role, status, activeCount, totalCount, lastModel,
    }) => ({ id, label, name, role, status, activeCount, totalCount, lastModel })),
    edges: memberDefinitions.slice(1).map((definition) => {
      const agentRuns = filteredRuns.filter((run) => run.agent === definition.id);
      const dispatchCount = agentRuns.filter((run) => run.hasStart || !run.onlyDisabled).length;
      const replyCount = agentRuns.filter((run) => run.status !== 'running').length;
      const activeCount = agentRuns.filter((run) => run.status === 'running').length;
      const latest = [...agentRuns].sort(byLatest)[0];
      return {
        id: `master->${definition.id}`,
        from: 'master',
        to: definition.id,
        fromLabel: '@主控',
        toLabel: `@${definition.name}`,
        dispatchCount,
        replyCount,
        totalCount: dispatchCount + replyCount,
        activeCount,
        active: activeCount > 0,
        lastAt: latest?.finishedAt ?? latest?.startedAt ?? null,
        lastStatus: latest?.status ?? null,
      };
    }),
  };

  return {
    generatedAt: new Date(nowMs).toISOString(),
    workDir: selectedWorkDir,
    workDirs,
    theme: settings.theme,
    agentPriority: [...settings.agentPriority],
    ...filters,
    activeCount: filteredRuns.filter((run) => run.status === 'running').length,
    activeRuns: allActiveRuns,
    totalRuns: filteredRuns.length,
    todayDoneCount: filteredRuns.filter(
      (run) => isDone(run) && isToday(run.finishedAt || run.startedAt),
    ).length,
    trimmed,
    members,
    messages,
    graph,
  };
}

export function readActivityRunDocument(dataDir, runId, kind) {
  if (kind !== 'prompt' && kind !== 'output') {
    return { ok: false, code: 'INVALID_KIND', message: '无效的文档类型' };
  }
  const normalizedRunId = trimmedString(runId);
  const { entries } = parseActivityEntries(dataDir, { trim: false });
  const matching = entries.filter(({ event }) => normalizedRunId && trimmedString(event?.runId) === normalizedRunId);
  if (!matching.length) {
    return { ok: false, code: 'NOT_FOUND', message: '未找到任务记录' };
  }

  const { promptFile, outputFile } = activityRunMetadata(matching);
  const filePath = kind === 'prompt' ? promptFile : outputFile;
  const missing = { ok: false, code: 'DOC_NOT_FOUND', message: '未找到任务文档' };
  if (!filePath) return missing;

  let fd;
  try {
    if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) return missing;
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return missing;
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_RUN_DOC_BYTES));
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    const truncated = stat.size > MAX_RUN_DOC_BYTES;
    const bytes = buffer.subarray(0, length);
    const content = truncated ? new StringDecoder('utf8').write(bytes) : bytes.toString('utf8');
    return { ok: true, runId: normalizedRunId, kind, filePath, fileUri: toFileUri(filePath), content, truncated };
  } catch {
    return missing;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function clearActivityBoard(dataDir, options = {}) {
  fs.writeFileSync(getActivityLogPath(dataDir), '', 'utf8');
  return {
    cleared: true,
    board: readActivityBoard(dataDir, options),
  };
}

export function stopActivityRun(dataDir, runId, options = {}) {
  const normalizedRunId = typeof runId === 'string' ? runId.trim() : '';
  if (!normalizedRunId) {
    return { ok: false, code: 'INVALID_RUN_ID', message: '无效的 runId' };
  }
  const { entries } = parseActivityEntries(dataDir, { trim: false });
  const matchingEntries = entries.filter(({ event }) => (
    event
    && typeof event === 'object'
    && !Array.isArray(event)
    && typeof event.runId === 'string'
    && event.runId.trim() === normalizedRunId
  ));
  const record = aggregateActivityRuns(matchingEntries)[0];
  if (!record) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `未找到任务记录：${normalizedRunId}`,
      runId: normalizedRunId,
    };
  }
  const lastFinishEntry = [...matchingEntries]
    .reverse()
    .find(({ event }) => event.event === 'finish');
  if (lastFinishEntry && record.status !== 'running') {
    return {
      ok: false,
      code: 'NOT_RUNNING',
      message: `任务已结束，无需终止：${normalizedRunId}`,
      runId: normalizedRunId,
      status: record.status,
    };
  }
  const requestedWorkDir = normalizeWorkDir(options.workDir).trim();
  if (
    requestedWorkDir
    && requestedWorkDir !== 'all'
    && requestedWorkDir !== '*'
    && record.workDir
    && workDirKey(record.workDir) !== workDirKey(requestedWorkDir)
  ) {
    return {
      ok: false,
      code: 'WORKDIR_MISMATCH',
      message: `任务不属于当前筛选工作区，已拒绝跨目录终止：${normalizedRunId}`,
      runId: normalizedRunId,
    };
  }
  const pid = positivePid(record.pid);
  if (!pid) {
    return {
      ok: false,
      code: 'INVALID_PID',
      message: `任务缺少有效进程 PID：${normalizedRunId}`,
      runId: normalizedRunId,
    };
  }
  const nowMs = options.nowMs ?? Date.now();
  const isPidAlive = options.isPidAlive ?? isProcessAlive;
  const killPid = options.killPid ?? killProcessTree;
  const startedAtMs = eventTimeMs(record.processStartedAt ?? record.startedAt);
  const staleAfterMs = staleRunThresholdMs(readSettings(dataDir), record, options.maxRunningMs);
  const isStale = Number.isFinite(startedAtMs) && (nowMs - startedAtMs) > staleAfterMs;
  const pidAlive = Boolean(isPidAlive(pid));
  if (pidAlive && isStale && !hasRecentHeartbeat(record, nowMs)) {
    return { ok: false, code: 'STALE_RUN', message: `任务已超出运行上限且无近期心跳，未执行强杀 (PID ${pid})` };
  }
  let alreadyExited = !pidAlive;
  if (pidAlive) {
    const result = killPid(pid);
    if (result?.ok === false) {
      if (isPidAlive(pid)) {
        return { ok: false, error: 'KILL_FAILED', message: '停止子代理失败，进程仍在运行' };
      }
      alreadyExited = true;
    }
  }
  appendActivityEvent(dataDir, {
    runId: normalizedRunId,
    ts: new Date(nowMs).toISOString(),
    event: 'finish',
    agent: record.agent,
    from: record.from || '主控',
    to: record.to,
    model: record.model,
    mode: record.mode,
    workDir: record.workDir,
    pid,
    status: 'aborted',
    exitCode: 137,
    durationMs: Number.isFinite(startedAtMs) ? Math.max(0, nowMs - startedAtMs) : null,
    outputSummary: alreadyExited ? '进程已退出，已标记为终止' : '已由协作看板手动终止',
  });
  return {
    ok: true,
    runId: normalizedRunId,
    pid,
    alreadyExited,
    message: alreadyExited ? `进程 ${pid} 已退出，已标记为已终止` : `已终止 ${record.to} 实例 (PID ${pid})`,
    board: readActivityBoard(dataDir, {
      workDir: options.workDir || '',
      nowMs,
      isPidAlive,
    }),
  };
}

function mergeDshSettings(current, patch, strict = false) {
  const next = { ...current };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    if (strict) throw new Error('dsh 必须为配置对象');
    return next;
  }
  for (const [key, [isValid, message]] of Object.entries(DSH_SETTING_VALIDATORS)) {
    const value = patch[key];
    if (value === undefined) continue;
    if (isValid(value)) {
      next[key] = typeof value === 'string' ? value.trim() : value;
    } else if (strict) {
      throw new Error(`dsh.${key} ${message}`);
    }
  }
  next.maxTotalTimeoutSec = Math.max(next.maxTotalTimeoutSec, next.timeoutSec);
  return next;
}

function mergeCopilotSettings(current, patch, strict = false) {
  const next = { ...current };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    if (strict) throw new Error('copilot 必须为配置对象');
    return next;
  }
  for (const [key, [isValid, message]] of Object.entries(COPILOT_SETTING_VALIDATORS)) {
    const value = patch[key];
    if (value === undefined) continue;
    if (isValid(value)) {
      next[key] = typeof value === 'string' ? value.trim() : value;
    } else if (strict) {
      throw new Error(`copilot.${key} ${message}`);
    }
  }
  next.maxTotalTimeoutSec = Math.max(next.maxTotalTimeoutSec, next.timeoutSec);
  return next;
}

function normalizeAgentPriority(value) {
  if (!Array.isArray(value) || value.length !== ALLOWED_PRIORITY_AGENTS.length) return null;
  const priority = Array.from(value, (agent) => trimmedString(agent).toLowerCase());
  return ALLOWED_PRIORITY_AGENTS.every((agent) => priority.includes(agent)) ? priority : null;
}

function validateCodexMode(mode) {
  const [isValid, message] = MODE_VALIDATOR;
  if (!isValid(mode)) throw new Error(`mode ${message}`);
}

function sanitizeSettings(raw = {}) {
  const saved = raw && typeof raw === 'object' ? raw : {};
  const merged = { ...DEFAULT_SETTINGS, ...saved };
  const { mode } = merged;
  validateCodexMode(mode);
  const enabled = typeof merged.enabled === 'boolean' ? merged.enabled : DEFAULT_SETTINGS.enabled;
  const model =
    typeof merged.model === 'string' && merged.model.trim()
      ? merged.model.trim()
      : DEFAULT_SETTINGS.model;
  const reasoningEffort =
    typeof merged.reasoningEffort === 'string' && ALLOWED_EFFORTS.has(merged.reasoningEffort.trim())
      ? merged.reasoningEffort.trim()
      : DEFAULT_SETTINGS.reasoningEffort;
  const timeoutSec = TIMEOUT_VALIDATORS.timeoutSec[0](merged.timeoutSec)
    ? merged.timeoutSec
    : DEFAULT_SETTINGS.timeoutSec;
  const configuredTotalTimeout = TIMEOUT_VALIDATORS.maxTotalTimeoutSec[0](merged.maxTotalTimeoutSec)
    ? merged.maxTotalTimeoutSec
    : DEFAULT_SETTINGS.maxTotalTimeoutSec;
  const maxTotalTimeoutSec = Math.max(timeoutSec, configuredTotalTimeout);
  const fastMode = typeof merged.fastMode === 'boolean' ? merged.fastMode : DEFAULT_SETTINGS.fastMode;
  const disableNodeRepl =
    typeof merged.disableNodeRepl === 'boolean'
      ? merged.disableNodeRepl
      : DEFAULT_SETTINGS.disableNodeRepl;
  const theme = ALLOWED_THEMES.has(merged.theme) ? merged.theme : DEFAULT_SETTINGS.theme;
  const agentPriority = normalizeAgentPriority(merged.agentPriority) ?? [...DEFAULT_AGENT_PRIORITY];

  const dsh = mergeDshSettings(DEFAULT_DSH_SETTINGS, merged.dsh);
  const copilot = mergeCopilotSettings(DEFAULT_COPILOT_SETTINGS, merged.copilot);
  const settings = {
    enabled, model, reasoningEffort, mode, fastMode, timeoutSec, maxTotalTimeoutSec, disableNodeRepl,
    dsh, copilot,
  };
  if (Object.hasOwn(saved, 'theme') || Object.hasOwn(saved, 'agentPriority')) {
    return { ...settings, theme, agentPriority };
  }
  // Legacy callers can read the defaults without changing their enumerable settings shape.
  return Object.defineProperties(settings, {
    theme: { value: theme, writable: true, configurable: true },
    agentPriority: { value: agentPriority, writable: true, configurable: true },
  });
}

export function readSettings(dataDir) {
  const dir = ensureDataDir(dataDir);
  const filePath = path.join(dir, 'settings.json');
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return sanitizeSettings();
  }
  return sanitizeSettings(parsed);
}

export function updateSettings(dataDir, patch = {}) {
  if (!patch || typeof patch !== 'object') {
    throw new Error('无效的配置参数');
  }
  const dir = ensureDataDir(dataDir);
  const current = readSettings(dir);
  const next = { ...current };

  if ('enabled' in patch && patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') {
      throw new Error('enabled 必须为布尔值');
    }
    next.enabled = patch.enabled;
  }

  if ('model' in patch && patch.model !== undefined) {
    if (typeof patch.model !== 'string' || !patch.model.trim()) {
      throw new Error('model 必须为非空字符串');
    }
    next.model = patch.model.trim();
  }

  if ('reasoningEffort' in patch && patch.reasoningEffort !== undefined) {
    if (typeof patch.reasoningEffort !== 'string' || !ALLOWED_EFFORTS.has(patch.reasoningEffort.trim())) {
      throw new Error(`不支持的推理强度：${patch.reasoningEffort}`);
    }
    next.reasoningEffort = patch.reasoningEffort.trim();
  }

  if (patch.mode !== undefined) {
    validateCodexMode(patch.mode);
    next.mode = patch.mode;
  }

  if (patch.fastMode !== undefined) {
    if (typeof patch.fastMode !== 'boolean') throw new Error('fastMode 必须为布尔值');
    next.fastMode = patch.fastMode;
  }

  for (const [key, [isValid, message]] of Object.entries(TIMEOUT_VALIDATORS)) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!isValid(value)) throw new Error(`${key} ${message}`);
    next[key] = value;
  }
  next.maxTotalTimeoutSec = Math.max(next.maxTotalTimeoutSec, next.timeoutSec);

  if ('disableNodeRepl' in patch && patch.disableNodeRepl !== undefined) {
    if (typeof patch.disableNodeRepl !== 'boolean') {
      throw new Error('disableNodeRepl 必须为布尔值');
    }
    next.disableNodeRepl = patch.disableNodeRepl;
  }

  if (patch.theme !== undefined) {
    if (!ALLOWED_THEMES.has(patch.theme)) throw new Error('theme 必须为 fuling、hanazuki 或 ink');
    next.theme = patch.theme;
  }

  if (patch.agentPriority !== undefined) {
    const priority = normalizeAgentPriority(patch.agentPriority);
    if (!priority) throw new Error('agentPriority 必须包含 copilot、codex、dsh 各一次');
    next.agentPriority = priority;
  }

  if (patch.dsh !== undefined) {
    next.dsh = mergeDshSettings(current.dsh, patch.dsh, true);
  }

  if (patch.copilot !== undefined) {
    next.copilot = mergeCopilotSettings(current.copilot, patch.copilot, true);
  }

  const updated = sanitizeSettings(next);
  writeAtomicJson(path.join(dir, 'settings.json'), updated);
  return updated;
}

export function syncAgentsPriorityRule(pluginRoot, priority) {
  const order = normalizeAgentPriority(priority);
  if (!order) return;
  try {
    const filePath = path.join(pluginRoot || PLUGIN_ROOT, 'rules', 'AGENTS.md');
    const content = fs.readFileSync(filePath, 'utf8');
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const names = { copilot: 'GitHub Copilot CLI', codex: 'Codex', dsh: 'DSH' };
    const ranks = ['①', '②', '③'];
    const label = '当前子代理优先顺位（由协作看板实时同步）：';
    const block = [
      `<!-- AGENT_PRIORITY: ${order.join(',')} -->`,
      `> ${label}${order.map((agent, index) => `${ranks[index]} **${names[agent]}**`).join(' → ')}`,
    ].join(eol);
    const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
    const rules = content.slice(bom.length).replace(
      /^<!--[ \t]*AGENT_PRIORITY:[^\r\n]*?-->[ \t]*(?:\r?\n|$)(?:>[ \t]*当前子代理优先顺位（由协作看板实时同步）：[^\r\n]*(?:\r?\n|$))?/gm,
      '',
    );
    const heading = rules.match(/^#[ \t]+[^\r\n]*(?:\r?\n|$)(?:[ \t]*\r?\n)?/m);
    const index = heading ? heading.index + heading[0].length : 0;
    const before = rules.slice(0, index);
    const after = rules.slice(index);
    const separator = !heading || /\r?\n[ \t]*\r?\n$/.test(heading[0]) ? '' : (before.endsWith('\n') ? eol : eol + eol);
    const next = `${bom}${before}${separator}${block}${eol}${after && !/^[ \t]*\r?\n/.test(after) ? eol : ''}${after}`;
    if (next !== content) writeAtomicText(filePath, next);
  } catch {
    // Settings remain saved when the local rules file is absent or unavailable.
  }
}

function resolveDshHome(dshHome) {
  return path.resolve(dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
}

const DSH_LEDGER_FILE = '.dshw-usage.json';

function readDshLedger(dshHome) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dshHome, DSH_LEDGER_FILE), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function dshModelEvents(ledger) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  return events.map((event) => ({
    model: typeof event?.model === 'string' ? event.model.trim() : '',
    provider: typeof event?.provider === 'string' ? event.provider.trim() : '',
  }));
}

function yamlScalar(value = '') {
  if (value.startsWith('"')) {
    const quoted = value.match(/^"(?:\\.|[^"\\])*"/)?.[0];
    if (!quoted) return '';
    try {
      return JSON.parse(quoted);
    } catch {
      return quoted.slice(1, -1);
    }
  }
  if (value.startsWith("'")) {
    return value.match(/^'((?:''|[^'])*)'/)?.[1].replaceAll("''", "'") ?? '';
  }
  return value.replace(/(?:^|\s+)#.*$/, '').trim();
}

// Split block-style YAML into sibling entries at the current indentation.
function yamlBlocks(lines, sequence = false) {
  if (!lines.length) return [];
  const indent = Math.min(...lines.map((line) => line.indent));
  const blocks = [];
  for (const line of lines) {
    if (line.indent === indent && line.sequence === sequence) blocks.push([]);
    blocks.at(-1)?.push(line);
  }
  return blocks;
}

function yamlMap(lines) {
  return new Map(yamlBlocks(lines).map(([line, ...children]) => [line.key, { ...line, children }]));
}

function yamlSequence(lines) {
  return yamlBlocks(lines, true).map(([line, ...children]) => yamlMap(
    line.key ? [{ ...line, indent: line.keyIndent, sequence: false }, ...children] : children,
  ));
}

function readYamlLines(filePath) {
  try {
    return parseYamlLines(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
}

function parseYamlLines(content) {
  const lines = [];
  const sourceLines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const [sourceIndex, sourceLine] of sourceLines.entries()) {
    const match = sourceLine.match(/^( *)(-[ \t]+)?("(?:\\.|[^"])*"|'(?:''|[^'])*'|[^#:\s][^:]*?):(?:[ \t]+(.*)|$)/);
    if (match) {
      const [, padding, dash, rawKey, rawValue] = match;
      lines.push({
        sourceIndex,
        indent: padding.length,
        keyIndent: padding.length + (dash?.length || 0),
        sequence: Boolean(dash),
        key: yamlScalar(rawKey.trim()),
        value: yamlScalar(rawValue),
        rawValue,
      });
    } else {
      const dash = sourceLine.match(/^( *)-(?:[ \t]+#.*)?[ \t]*$/);
      if (dash) lines.push({ sourceIndex, indent: dash[1].length, sequence: true });
    }
  }
  return lines;
}

function readDshDesktop(dshHome) {
  return yamlSequence(readYamlLines(path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')));
}

const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'];

function dshDesktopProviders(desktop) {
  const config = desktop.find((item) => item.get('id')?.value === 'llm-pi-ai')?.get('config');
  return yamlMap(yamlMap(config?.children ?? []).get('providers')?.children ?? []);
}

function yamlFlowMap(value = '') {
  if (!value.startsWith('{')) return null;
  const entries = new Map();
  let depth = 0;
  let start = 1;
  for (const { 0: token, index } of value.matchAll(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[{}\[\],]/g)) {
    if (depth === 1 && (token === ',' || token === '}')) {
      const entry = value.slice(start, index).trimEnd();
      const key = entry.match(/^(\s*)("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[\w-]+)\s*(?::|$)/);
      if (key) {
        const [, padding, name] = key;
        entries.set(yamlScalar(name), { start: start + padding.length + name.length, end: start + entry.length });
      }
      if (token === '}') return /^\s*(?:#.*)?$/.test(value.slice(index + 1)) ? { entries, end: index } : null;
      start = index + 1;
    }
    if (token === '{' || token === '[') depth += 1;
    if (token === '}' || token === ']') depth -= 1;
  }
  return null;
}

function dshDeclaredEfforts(model) {
  const node = model?.get('reasoningEfforts');
  if (!node) return [];
  const entries = node.value ? (yamlFlowMap(node.rawValue)?.entries ?? new Map()) : yamlMap(node.children);
  return DSH_EFFORT_ORDER.filter((key) => entries.has(key));
}

function dshReasoningDisabled(model) {
  return /^false(?:[ \t]+#.*)?[ \t]*$/i.test(model?.get('reasoningEfforts')?.rawValue ?? '');
}

function findDshOverlayModel(llmYaml, providerId, modelId) {
  const providers = dshDesktopProviders(yamlSequence(parseYamlLines(llmYaml)));
  const provider = yamlMap(providers.get(providerId)?.children ?? []);
  const models = yamlSequence(provider.get('models')?.children ?? []);
  return { provider, model: models.find((model) => model.get('id')?.value === modelId) };
}

export function readDshDeclaredEfforts(llmYaml, providerId, modelId) {
  return dshDeclaredEfforts(findDshOverlayModel(llmYaml, providerId, modelId).model);
}

function dshThinkingFormat(provider, model, baseURL) {
  if (/qwen|dashscope|qianwen/i.test(`${provider} ${baseURL}`)) return 'qwen';
  if (/glm|zai|zhipu/i.test(`${provider} ${model}`)) return 'zai';
  if (/deepseek/i.test(model)) return 'deepseek';
  return 'qwen-chat-template';
}

function fillDshModelMaps(llmYaml, model, effort, thinkingFormat, newline) {
  // Keep the channel text intact outside the target model, including comments and environment references.
  const lines = llmYaml.match(/[^\n]*\n|[^\n]+$/g);
  const id = model.get('id');
  const newBlocks = [];
  const addAfter = (index, indent, fields) => {
    if (!lines[index].endsWith('\n')) lines[index] += newline;
    lines[index] += fields.map((field) => ' '.repeat(indent) + field + newline).join('');
  };

  const setScalar = (node, value) => {
    const rawValue = node.rawValue ?? '';
    const line = lines[node.sourceIndex].replace(/\r?\n$/, '');
    const prefix = line.slice(0, line.length - rawValue.length).trimEnd();
    const suffix = rawValue.replace(/^(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^#].*?(?=[ \t]+#|$))/, '');
    lines[node.sourceIndex] = prefix + (value ? ' ' + value : '') + (suffix.startsWith('#') ? ' ' : '') + suffix + newline;
    lines.fill('', node.sourceIndex + 1, (node.children.at(-1)?.sourceIndex ?? node.sourceIndex) + 1);
  };

  const enabledEffort = effort === 'off' ? 'low' : effort;
  for (const [key, fields] of [
    ['reasoningEfforts', { off: 'null', [enabledEffort]: enabledEffort }],
    ['compat', { supportsDeveloperRole: 'false', thinkingFormat }],
  ]) {
    const node = model.get(key);
    if (!node) {
      newBlocks.push(`${key}:`, ...Object.entries(fields).map(([name, value]) => `  ${name}: ${value}`));
      continue;
    }

    const flow = node.value ? yamlFlowMap(node.rawValue) : null;
    const children = yamlMap(node.children);
    if (node.value ? !flow : node.children.length > 0 && !children.size) {
      setScalar(node, '');
      addAfter(node.sourceIndex, node.indent + 2,
        Object.entries(fields).map(([name, value]) => `${name}: ${value}`));
      continue;
    }
    const missing = Object.entries(fields)
      .filter(([name]) => !(flow?.entries ?? children).has(name))
      .map(([name, value]) => `${name}: ${value}`);
    if (flow) {
      let line = lines[node.sourceIndex];
      const valueOffset = line.replace(/\r?\n$/, '').length - node.rawValue.length;
      if (missing.length) {
        const prefix = node.rawValue.slice(0, flow.end).trimEnd();
        const offset = valueOffset + prefix.length;
        const separator = /[{,]$/.test(prefix) ? '' : ',';
        const spacing = prefix.length === flow.end ? ' ' : '';
        line = line.slice(0, offset) + separator + ' ' + missing.join(', ') + spacing + line.slice(offset);
      }
      const off = key === 'reasoningEfforts' && flow.entries.get('off');
      if (off && !/^:\s*null$/i.test(node.rawValue.slice(off.start, off.end))) {
        line = line.slice(0, valueOffset + off.start) + ': null' + line.slice(valueOffset + off.end);
      }
      lines[node.sourceIndex] = line;
    } else {
      const off = key === 'reasoningEfforts' && children.get('off');
      if (off && !/^null(?:[ \t]+#.*)?[ \t]*$/i.test(off.rawValue ?? '')) setScalar(off, 'null');
      if (missing.length) addAfter(node.sourceIndex, children.values().next().value?.indent ?? node.indent + 2, missing);
    }
  }

  if (newBlocks.length) addAfter(id.sourceIndex, id.keyIndent, newBlocks);
  return lines.join('');
}

export function buildDshOverlayYaml({ llmYaml = '', provider, model, reasoningEffort = 'off' }) {
  const official = DSH_OFFICIAL_PROVIDERS.has(provider);
  const allowed = official ? DSH_OFFICIAL_EFFORTS : DSH_EFFORT_ORDER;
  const candidate = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
  let effectiveEffort = allowed.includes(candidate) ? candidate : 'off';
  const newline = llmYaml.match(/\r?\n/)?.[0] ?? '\n';
  const patches = [];

  if (llmYaml.trim()) patches.push(llmYaml);
  if (official) {
    const thinking = effectiveEffort === 'off' ? 'disabled' : 'enabled';
    for (const [id, plugin] of [
      ['llm-deepseek', 'dsh-llm-deepseek-api-key'],
      ['llm-deepseek-account', 'dsh-llm-deepseek-account'],
    ]) {
      patches.push([
        `- id: ${id}`,
        `  name: "@deepseek-ai/${plugin}"`,
        '  config:',
        `    thinking: ${thinking}`,
        `    reasoningEffort: ${effectiveEffort}`,
      ].join(newline));
    }
  } else {
    const target = findDshOverlayModel(llmYaml, provider, model);
    if (dshReasoningDisabled(target.model)) {
      effectiveEffort = '';
    } else if (target.model) {
      const format = dshThinkingFormat(provider, model, target.provider.get('baseURL')?.value ?? '');
      patches[0] = fillDshModelMaps(llmYaml, target.model, effectiveEffort, format, newline);
    }
  }

  const agent = [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    `    provider: ${JSON.stringify(provider)}`,
    `    model: ${JSON.stringify(model)}`,
  ];
  if (effectiveEffort) agent.push(`    reasoningEffort: ${JSON.stringify(effectiveEffort)}`);
  patches.push(agent.join(newline));
  return patches.map((patch) => patch.endsWith('\n') ? patch : patch + newline).join('');
}

function dshCatalogModel(provider, id, name = id, model) {
  const official = DSH_OFFICIAL_PROVIDERS.has(provider);
  if (!official && dshReasoningDisabled(model)) {
    return { id, name, reasoningSupported: false, efforts: [], defaultEffort: null };
  }

  const declared = official ? [] : dshDeclaredEfforts(model);
  const efforts = declared.length ? [...new Set(['off', ...declared])] : [...DSH_OFFICIAL_EFFORTS];
  return {
    id, name, reasoningSupported: true, efforts,
    defaultEffort: efforts.includes('high') ? 'high' : declared[0],
  };
}

export function readDshCatalog(dshHome) {
  const home = resolveDshHome(dshHome);
  const desktop = readDshDesktop(home);
  const byId = new Map();
  function getProvider(id, displayName) {
    if (!byId.has(id)) byId.set(id, { id, displayName, models: new Map() });
    return byId.get(id);
  }

  const deepseek = getProvider('deepseek-official', 'DeepSeek 官方');
  for (const id of DEEPSEEK_MODELS) deepseek.models.set(id, dshCatalogModel(deepseek.id, id));

  for (const [id, entry] of dshDesktopProviders(desktop)) {
    const providerConfig = yamlMap(entry.children);
    const provider = getProvider(id, providerConfig.get('displayName')?.value || id);
    for (const model of yamlSequence(providerConfig.get('models')?.children ?? [])) {
      const modelId = model.get('id')?.value;
      if (modelId) provider.models.set(modelId, dshCatalogModel(id, modelId, model.get('name')?.value || modelId, model));
    }
  }

  const defaultConfig = desktop.find((item) => item.get('id')?.value === 'agent-default-model')?.get('config');
  const desktopConfig = yamlMap(defaultConfig?.children ?? []);
  const provider = desktopConfig.get('provider')?.value;
  const model = desktopConfig.get('model')?.value;
  const reasoningEffort = desktopConfig.get('reasoningEffort')?.value;

  const addDiscoveredModel = (providerId, modelId) => {
    const displayName = providerId === 'qwen' ? 'Qwen（千问 / 兼容渠道）' : providerId;
    const entry = getProvider(providerId, displayName);
    if (!entry.models.has(modelId)) entry.models.set(modelId, dshCatalogModel(providerId, modelId));
  };
  if (model && DSH_OFFICIAL_PROVIDERS.has(provider)) addDiscoveredModel(provider, model);
  for (const event of dshModelEvents(readDshLedger(home))) {
    const providerId = event.provider || (/qwen/i.test(event.model) ? 'qwen' :
      DEEPSEEK_MODELS.includes(event.model) ? deepseek.id : '');
    if (providerId && event.model) addDiscoveredModel(providerId, event.model);
  }

  return {
    dshHome: home,
    installed: fs.statSync(home, { throwIfNoEntry: false })?.isDirectory() ?? false,
    desktopDefault: provider && model ? { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) } : null,
    providers: [...byId.values()].map((entry) => ({ ...entry, models: [...entry.models.values()] })),
  };
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PEAK_WINDOWS = [[9, 12], [14, 18]];
const OFFICIAL_HOLIDAY_RANGES_BY_YEAR = {
  2026: [
    ['2026-01-01', '2026-01-03'],
    ['2026-02-15', '2026-02-23'],
    ['2026-04-04', '2026-04-06'],
    ['2026-05-01', '2026-05-05'],
    ['2026-06-19', '2026-06-21'],
    ['2026-09-25', '2026-09-27'],
    ['2026-10-01', '2026-10-07'],
  ],
  2027: [
    ['2027-01-01', '2027-01-03'],
    ['2027-02-05', '2027-02-13'],
    ['2027-04-03', '2027-04-05'],
    ['2027-05-01', '2027-05-05'],
    ['2027-06-09', '2027-06-09'],
    ['2027-09-15', '2027-09-15'],
    ['2027-10-01', '2027-10-07'],
  ],
};
const VERIFIED_LUNAR_FESTIVALS = {
  2028: { spring: '2028-01-26', dragonBoat: '2028-05-28', midAutumn: '2028-10-03' },
  2029: { spring: '2029-02-13', dragonBoat: '2029-06-16', midAutumn: '2029-09-22' },
  2030: { spring: '2030-02-03', dragonBoat: '2030-06-05', midAutumn: '2030-09-12' },
  2031: { spring: '2031-01-23', dragonBoat: '2031-06-24', midAutumn: '2031-10-01' },
  2032: { spring: '2032-02-11', dragonBoat: '2032-06-12', midAutumn: '2032-09-19' },
  2033: { spring: '2033-01-31', dragonBoat: '2033-06-01', midAutumn: '2033-09-08' },
  2034: { spring: '2034-02-19', dragonBoat: '2034-06-20', midAutumn: '2034-09-27' },
  2035: { spring: '2035-02-08', dragonBoat: '2035-06-10', midAutumn: '2035-09-16' },
};
const chineseCalendar = new Intl.DateTimeFormat('en-u-ca-chinese', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
});
const estimatedLunarFestivalsByYear = new Map();
const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDay(day) {
  if (typeof day !== 'string' || !ISO_DAY_PATTERN.test(day)) return false;
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function normalizeHolidayRanges(entries) {
  if (!Array.isArray(entries)) return [];
  const ranges = [];
  for (const entry of entries) {
    const range = typeof entry === 'string' ? [entry, entry] : entry;
    if (!Array.isArray(range) || range.length !== 2) continue;
    const [start, end] = range;
    if (isIsoDay(start) && isIsoDay(end) && start <= end) ranges.push([start, end]);
  }
  return ranges;
}

function readCustomHolidayRanges(dataDir) {
  if (!dataDir) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'holidays.json'), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return Object.fromEntries(Object.entries(parsed)
      .filter(([year]) => /^\d{4}$/.test(year))
      .map(([year, entries]) => [year, normalizeHolidayRanges(entries)])
      .filter(([, ranges]) => ranges.length > 0));
  } catch {
    return null;
  }
}

function formatIsoYear(year) {
  if (year >= 0 && year <= 9999) return String(year).padStart(4, '0');
  return `${year < 0 ? '-' : '+'}${String(Math.abs(year)).padStart(6, '0')}`;
}

function shiftIsoDay(day, offset) {
  const millis = Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS;
  return new Date(millis).toISOString().split('T')[0];
}

function getQingmingDate(year) {
  const y = year % 100;
  const day = year >= 2000 && year <= 2099
    ? Math.floor(y * 0.2422 + 4.81) - Math.floor(y / 4)
    : 5;
  return `${formatIsoYear(year)}-04-${String(day).padStart(2, '0')}`;
}

function findLunarFestival(year, start, end, lunarMonth, lunarDay) {
  const startMs = Date.parse(`${year}-${start}T00:00:00Z`);
  const endMs = Date.parse(`${year}-${end}T00:00:00Z`);
  for (let millis = startMs; millis <= endMs; millis += DAY_MS) {
    const date = new Date(millis);
    const parts = chineseCalendar.formatToParts(date);
    const month = parts.find(({ type }) => type === 'month')?.value;
    const day = parts.find(({ type }) => type === 'day')?.value;
    // Leap months have a "bis" suffix and do not match the regular month.
    if (month === lunarMonth && day === lunarDay) return date.toISOString().split('T')[0];
  }
  return null;
}

function estimateLunarFestivals(year) {
  if (!estimatedLunarFestivalsByYear.has(year)) {
    estimatedLunarFestivalsByYear.set(year, {
      spring: findLunarFestival(year, '01-15', '02-25', '1', '1'),
      dragonBoat: findLunarFestival(year, '05-20', '06-30', '5', '5'),
      midAutumn: findLunarFestival(year, '09-01', '10-15', '8', '15'),
    });
  }
  return estimatedLunarFestivalsByYear.get(year);
}

export function getChineseHolidaySchedule(year, customHolidays) {
  const yearNumber = Number(year);
  const isoYear = formatIsoYear(yearNumber);
  const customRanges = normalizeHolidayRanges(customHolidays?.[isoYear]);
  if (customRanges.length > 0) return { ranges: customRanges, source: 'custom' };

  const officialRanges = OFFICIAL_HOLIDAY_RANGES_BY_YEAR[isoYear];
  if (officialRanges) return { ranges: officialRanges.map(([start, end]) => [start, end]), source: 'official' };

  const { spring, dragonBoat, midAutumn } = VERIFIED_LUNAR_FESTIVALS[isoYear] ?? estimateLunarFestivals(isoYear);
  const qingming = getQingmingDate(yearNumber);
  const ranges = [[`${isoYear}-01-01`, `${isoYear}-01-01`]];
  if (spring) ranges.push([shiftIsoDay(spring, -1), shiftIsoDay(spring, 6)]);
  ranges.push([qingming, qingming], [`${isoYear}-05-01`, `${isoYear}-05-05`]);
  if (dragonBoat) ranges.push([dragonBoat, dragonBoat]);
  if (midAutumn) ranges.push([midAutumn, midAutumn]);
  ranges.push([`${isoYear}-10-01`, `${isoYear}-10-07`]);
  return { ranges, source: 'estimated' };
}

function valleyDayReason(date, customHolidays) {
  const day = date.toISOString().split('T')[0];
  const { ranges, source } = getChineseHolidaySchedule(date.getUTCFullYear(), customHolidays);
  if (ranges.some(([start, end]) => day >= start && day <= end)) {
    return source === 'estimated' ? '法定节假日全天谷价（历法推算）' : '法定节假日全天谷价';
  }
  return [0, 6].includes(date.getUTCDay()) ? '周末全天谷价' : null;
}

export function getDeepSeekPricingTier(nowMs = Date.now(), { customHolidays } = {}) {
  // Shift to Beijing wall-clock time, then use UTC getters to avoid the host time zone.
  const beijingTime = new Date(nowMs + BEIJING_OFFSET_MS);
  const hour = beijingTime.getUTCHours();
  let dayStart = Math.floor(beijingTime.getTime() / DAY_MS) * DAY_MS;
  const dayReason = Number.isFinite(dayStart) ? valleyDayReason(beijingTime, customHolidays) : null;
  const window = dayReason ? undefined : PEAK_WINDOWS.find(([start, end]) => hour >= start && hour < end);
  const isPeak = Boolean(window);
  let nextHour = window?.[1] ?? (dayReason ? undefined : PEAK_WINDOWS.find(([start]) => start > hour)?.[0]);
  let daysAhead = 0;
  while (nextHour === undefined && Number.isFinite(dayStart) && daysAhead < 60) {
    dayStart += DAY_MS;
    daysAhead += 1;
    const nextDay = new Date(dayStart);
    if (!Number.isFinite(nextDay.getTime())) break;
    if (!valleyDayReason(nextDay, customHolidays)) nextHour = PEAK_WINDOWS[0][0];
  }
  const nextChange = new Date(dayStart + nextHour * 60 * 60 * 1000 - BEIJING_OFFSET_MS);
  return {
    tier: isPeak ? 'peak' : 'valley',
    isPeak,
    label: isPeak ? '峰价' : '谷价',
    multiplier: isPeak ? 2 : 1,
    reason: isPeak ? '工作日高峰 (09:00-12:00 / 14:00-18:00)' : dayReason ?? '空闲时段',
    nextChangeAt: Number.isFinite(nextChange.getTime()) ? nextChange.toISOString() : null,
    nextTier: isPeak ? 'valley' : 'peak',
    nextLabel: isPeak ? '谷价' : '峰价',
  };
}

function dshUsageDataDir(value) {
  const dataDir = typeof value === 'string' ? value : value?.dataDir;
  return documentPath(dataDir);
}

export function readDshUsage(dshHome, dataDir) {
  const home = resolveDshHome(dshHome);
  const ledger = readDshLedger(home);
  const dir = dshUsageDataDir(dataDir);
  const accounting = ledger?.accounting;
  const currency = accounting?.books?.[accounting.active]?.currency;
  const balance = Number.isFinite(ledger?.lastBalance) ? ledger.lastBalance : null;
  const todayUsage = Number.isFinite(ledger?.todayUsage) ? ledger.todayUsage : null;
  const local = {
    available: balance !== null || todayUsage !== null,
    currency: typeof currency === 'string' && currency.trim() ? currency.trim() : 'CNY',
    balance,
    todayUsage,
    date: typeof ledger?.date === 'string' && ledger.date.trim() ? ledger.date.trim() : null,
    recentModels: [...new Set(dshModelEvents(ledger).slice(-10).reverse().map(({ model }) => model).filter(Boolean))],
    pricingTier: getDeepSeekPricingTier(Date.now(), { customHolidays: readCustomHolidayRanges(dir) }),
    source: 'local-ledger',
    warning: null,
  };
  if (!dir) return local;
  try {
    const cache = JSON.parse(fs.readFileSync(path.join(dir, DSH_USAGE_CACHE_FILE), 'utf8'));
    const cacheUpdatedMs = eventTimeMs(cache?.updatedAt);
    if (!Number.isFinite(cache?.balance) || cacheUpdatedMs === null) return local;
    if (balance !== null) {
      const ledgerUpdatedMs = eventTimeMs(ledger?.updatedAt)
        ?? fs.statSync(path.join(home, DSH_LEDGER_FILE), { throwIfNoEntry: false })?.mtimeMs;
      if (cacheUpdatedMs <= ledgerUpdatedMs) return local;
    }
    return {
      ...local,
      available: true,
      balance: cache.balance,
      rechargeBalance: Number.isFinite(cache.rechargeBalance) ? cache.rechargeBalance : null,
      bonusBalance: Number.isFinite(cache.bonusBalance) ? cache.bonusBalance : null,
      currency: trimmedString(cache.currency) || local.currency,
      ledgerCurrency: local.currency,
      source: 'cached-live',
      updatedAt: cache.updatedAt,
      balanceUpdatedAt: cache.updatedAt,
    };
  } catch {
    return local;
  }
}

const dshRefreshByHome = new Map();
const DSH_REFRESH_COOLDOWN_MS = 15_000;
const DSH_ERROR_COOLDOWN_MS = 3_000;

function readDshCredentials(home) {
  const root = yamlMap(readYamlLines(path.join(home, '.credentials.yaml')));
  const records = yamlMap(root.get('records')?.children ?? []);
  const account = yamlMap(records.get('deepseek-account-platform/default')?.children ?? []);
  const payload = yamlMap(account.get('payload')?.children ?? []);
  const refs = yamlMap(root.get('refs')?.children ?? []);
  return {
    token: payload.get('token')?.value,
    issuer: payload.get('issuer')?.value || 'https://platform.deepseek.com',
    apiKey: refs.get('DEEPSEEK_API_KEY')?.value || process.env.DEEPSEEK_API_KEY,
  };
}

async function fetchDshBalanceJson(url, headers) {
  const response = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  });
  return response.ok ? response.json() : null;
}

function walletAmount(value) {
  if (typeof value === 'string' && /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    value = Number(value);
  }
  return Number.isFinite(value) ? value : null;
}

function preferredCurrency(rows) {
  const currencies = rows.map((row) => row?.currency).filter((currency) => currency === 'CNY' || currency === 'USD');
  return currencies.includes('CNY') ? 'CNY' : currencies[0];
}

async function readDshAccountBalance({ token, issuer }) {
  const base = new URL(issuer);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null;
  const url = `${base.href.replace(/\/+$/, '')}/api/v0/users/get_user_summary`;
  const result = await fetchDshBalanceJson(url, { 'x-dsh-auth-token': token });
  const data = result?.code === 0 && result.data?.biz_code === 0 ? result.data.biz_data : null;
  const normal = data?.normal_wallets;
  const bonus = data?.bonus_wallets;
  if (!Array.isArray(normal) || !Array.isArray(bonus)) return null;
  const currency = preferredCurrency([...normal, ...bonus]);
  if (!currency && (normal.length || bonus.length)) return null;

  const sumWallets = (wallets) => wallets
    .filter((wallet) => wallet?.currency === currency)
    .reduce((sum, wallet) => sum + (walletAmount(wallet.balance) ?? NaN), 0);
  const rechargeBalance = sumWallets(normal);
  const bonusBalance = sumWallets(bonus);
  const balance = Number((rechargeBalance + bonusBalance).toFixed(6));
  if (!Number.isFinite(balance)) return null;
  return { balance, rechargeBalance, bonusBalance, currency: currency ?? 'CNY', source: 'live-account' };
}

async function readDshApiBalance(apiKey) {
  const result = await fetchDshBalanceJson('https://api.deepseek.com/user/balance', { Authorization: `Bearer ${apiKey}` });
  if (!Array.isArray(result?.balance_infos)) return null;
  const currency = preferredCurrency(result.balance_infos);
  const entry = result.balance_infos.find((row) => row?.currency === currency);
  const balance = walletAmount(entry?.total_balance);
  const rechargeBalance = walletAmount(entry?.topped_up_balance);
  const bonusBalance = walletAmount(entry?.granted_balance);
  if (balance === null || rechargeBalance === null || bonusBalance === null) return null;
  return { balance, rechargeBalance, bonusBalance, currency, source: 'live-api' };
}

export async function refreshDshUsage(dshHome, dataDir) {
  const home = resolveDshHome(dshHome);
  const previous = dshRefreshByHome.get(home);
  const now = Date.now();
  if (previous?.inFlight || previous?.retryAt > now) {
    const usage = readDshUsage(home, dataDir);
    const sourceLabel = usage.source === 'cached-live' ? '上次实时余额' : '本地账本';
    const warning = previous.inFlight
      ? '余额正在刷新'
      : `请在 ${Math.ceil((previous.retryAt - now) / 1000)} 秒后刷新`;
    return { ...usage, warning: `${warning}，暂显示${sourceLabel}。` };
  }

  dshRefreshByHome.set(home, { inFlight: true });
  let live = null;
  try {
    const credentials = readDshCredentials(home);
    if (credentials.token) live = await readDshAccountBalance(credentials).catch(() => null);
    if (!live && credentials.apiKey) live = await readDshApiBalance(credentials.apiKey).catch(() => null);

    const local = readDshUsage(home, dataDir);
    if (live) {
      const updatedAt = new Date().toISOString();
      const dir = dshUsageDataDir(dataDir);
      if (dir) {
        try {
          writeAtomicJson(path.join(ensureDataDir(dir), DSH_USAGE_CACHE_FILE), { ...live, updatedAt });
        } catch {
          // The fresh balance can still be shown if the cache is unavailable.
        }
      }
      return { ...local, ...live, ledgerCurrency: local.ledgerCurrency ?? local.currency, available: true, updatedAt, balanceUpdatedAt: updatedAt };
    }
    const sourceLabel = local.source === 'cached-live' ? '上次实时余额' : '本地账本';
    const warning = credentials.token || credentials.apiKey
      ? `实时余额刷新失败，登录态可能已过期或网络不可用。已显示${sourceLabel}。`
      : `未配置 DeepSeek 登录态或 API Key，已显示${sourceLabel}。`;
    return { ...local, warning };
  } finally {
    const cooldown = live ? DSH_REFRESH_COOLDOWN_MS : DSH_ERROR_COOLDOWN_MS;
    dshRefreshByHome.set(home, { retryAt: Date.now() + cooldown });
  }
}

function formatSlug(slug) {
  return String(slug)
    .split('-')
    .map((part) => (part.toLowerCase() === 'gpt' ? 'GPT' : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

export function readModelsCatalog(codexHome) {
  const home = resolveCodexHome(codexHome);
  const cachePath = path.join(home, 'models_cache.json');
  let rawModels = [];

  try {
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      rawModels = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
    }
  } catch {
    rawModels = [];
  }

  const normalized = [];
  const seen = new Set();

  for (const item of rawModels) {
    if (!item || typeof item !== 'object' || !item.slug) continue;
    const slug = String(item.slug).trim();
    if (!slug || seen.has(slug)) continue;
    if (item.visibility === 'hide' || item.hidden === true) continue;
    seen.add(slug);

    const rawEfforts = Array.isArray(item.supported_reasoning_levels)
      ? item.supported_reasoning_levels
      : [];
    const efforts = rawEfforts
      .map((entry) => {
        if (typeof entry === 'string') return { effort: entry, description: '' };
        if (entry && typeof entry === 'object' && entry.effort) {
          return { effort: String(entry.effort), description: String(entry.description || '') };
        }
        return null;
      })
      .filter((x) => x && ALLOWED_EFFORTS.has(x.effort));

    const priorityTier = Array.isArray(item.service_tiers)
      ? item.service_tiers.find((tier) => tier?.id === 'priority')
      : null;
    normalized.push({
      slug,
      displayName: item.display_name ? String(item.display_name) : formatSlug(slug),
      description: item.description ? String(item.description) : '',
      supportsFast: Boolean(priorityTier) || (Array.isArray(item.additional_speed_tiers) && item.additional_speed_tiers.includes('fast')),
      fastTierDescription: typeof priorityTier?.description === 'string' ? priorityTier.description : null,
      defaultEffort:
        typeof item.default_reasoning_level === 'string' && ALLOWED_EFFORTS.has(item.default_reasoning_level)
          ? item.default_reasoning_level
          : efforts[0]?.effort || 'medium',
      efforts: efforts.length ? efforts : [...FALLBACK_EFFORTS],
    });
  }

  if (!normalized.length) {
    return [
      {
        slug: 'gpt-6.2-sol',
        displayName: 'GPT-6.2 Sol',
        description: 'Default Codex reasoning model',
        supportsFast: false,
        fastTierDescription: null,
        defaultEffort: 'low',
        efforts: [...FALLBACK_EFFORTS],
      },
      {
        slug: 'gpt-6.2-astra',
        displayName: 'GPT-6.2 Astra',
        description: 'High-capacity Codex model',
        supportsFast: false,
        fastTierDescription: null,
        defaultEffort: 'medium',
        efforts: [...FALLBACK_EFFORTS],
      },
    ];
  }

  normalized.sort((a, b) => {
    const ia = PRIORITY_MODELS.indexOf(a.slug);
    const ib = PRIORITY_MODELS.indexOf(b.slug);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return a.slug.localeCompare(b.slug);
  });

  return normalized;
}

function splitTopLevelToml(content) {
  const topLines = [];
  let start = 0;
  let depth = 0;
  // Consume quoted strings and comments as single tokens. Newlines inside
  // a multiline string or array cannot start a top-level key or table.
  const tokens = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''(?:'(?!'')|[^'])*'{3,5}|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*|[\[\]{}]|\r?\n/g;
  for (const { 0: token, index } of content.matchAll(tokens)) {
    if (token === '[' && depth === 0 && /^[ \t\uFEFF]*$/.test(content.slice(start, index))) {
      return { topLines, rest: content.slice(start) };
    }
    if (token === '[' || token === '{') depth++;
    if (token === ']' || token === '}') depth--;
    if (token.endsWith('\n') && depth === 0) {
      const end = index + token.length;
      topLines.push(content.slice(start, end));
      start = end;
    }
  }
  if (start < content.length) topLines.push(content.slice(start));
  return { topLines, rest: '' };
}

function matchGlobalConfigEntry(line) {
  // Capture indentation, key spelling, inline comment, and line ending for edits.
  return line.match(/^([ \t\uFEFF]*(["']?)(model|model_reasoning_effort|service_tier)\2[ \t]*=[ \t]*)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^#\s]+)([ \t]*(?:#[^\r\n]*)?(?:\r?\n)?)$/);
}

export function readGlobalConfig(codexHome) {
  const home = resolveCodexHome(codexHome);
  const configPath = path.join(home, 'config.toml');
  if (!fs.existsSync(configPath)) {
    return { path: configPath, exists: false, model: null, reasoningEffort: null, serviceTier: null, fastMode: false };
  }
  const content = fs.readFileSync(configPath, 'utf8');
  const { topLines } = splitTopLevelToml(content);
  const values = new Map();

  for (const line of topLines) {
    const entry = matchGlobalConfigEntry(line);
    if (!entry) continue;
    const [, , , key, value] = entry;
    values.set(key, value.replace(/^(['"])(.*)\1$/, '$2'));
  }

  const serviceTier = values.get('service_tier') ?? null;
  return {
    path: configPath,
    exists: true,
    model: values.get('model') ?? null,
    reasoningEffort: values.get('model_reasoning_effort') ?? null,
    serviceTier,
    fastMode: serviceTier === 'priority' || serviceTier === 'fast',
  };
}

export function syncGlobalConfig(codexHome, { model, reasoningEffort, fastMode }) {
  if (!model || typeof model !== 'string' || !model.trim()) {
    throw new Error('同步失败：model 不能为空');
  }
  if (!reasoningEffort || !ALLOWED_EFFORTS.has(reasoningEffort)) {
    throw new Error(`同步失败：不支持的推理强度 ${reasoningEffort}`);
  }
  if (fastMode !== undefined && typeof fastMode !== 'boolean') {
    throw new Error('同步失败：fastMode 必须为布尔值');
  }

  const home = resolveCodexHome(codexHome);
  fs.mkdirSync(home, { recursive: true });
  const configPath = path.join(home, 'config.toml');
  const backupPath = path.join(home, 'config.toml.codex-desk.bak');

  let content = '';
  if (fs.existsSync(configPath)) {
    content = fs.readFileSync(configPath, 'utf8');
    fs.writeFileSync(backupPath, content, 'utf8');
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const { topLines, rest } = splitTopLevelToml(content.slice(bom.length));
  const updates = new Map([
    ['model', JSON.stringify(model.trim())],
    ['model_reasoning_effort', JSON.stringify(reasoningEffort)],
  ]);
  if (fastMode !== undefined) updates.set('service_tier', fastMode ? '"priority"' : '"default"');
  const replaced = new Set();
  const updatedTop = topLines.map((line) => {
    const entry = matchGlobalConfigEntry(line);
    if (!entry) return line;
    const [, prefix, , key, , suffix] = entry;
    if (!updates.has(key)) return line;
    replaced.add(key);
    return prefix + updates.get(key) + suffix;
  });

  // Insert missing keys right after existing non-empty top-level lines
  let insertAt = updatedTop.length;
  while (insertAt > 0 && updatedTop[insertAt - 1].trim() === '') {
    insertAt -= 1;
  }
  const toInsert = [...updates]
    .filter(([key]) => !replaced.has(key))
    .map(([key, value]) => key + ' = ' + value + eol);
  if (toInsert.length) {
    if (insertAt > 0 && !updatedTop[insertAt - 1].endsWith('\n')) updatedTop[insertAt - 1] += eol;
    updatedTop.splice(insertAt, 0, ...toInsert);
  }

  const nextContent = bom + updatedTop.join('') + rest;
  fs.writeFileSync(configPath, nextContent, 'utf8');

  return {
    synced: true,
    backupPath: fs.existsSync(backupPath) ? backupPath : null,
    globalConfig: readGlobalConfig(home),
  };
}

function collectJsonlFiles(rootDir, out = []) {
  if (!fs.existsSync(rootDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      collectJsonlFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const stat = fs.statSync(full);
        out.push({ path: full, mtimeMs: stat.mtimeMs });
      } catch {
        // ignore unreadable file
      }
    }
  }
  return out;
}

function findLocalRateLimitSnapshot(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const rateLimits = [obj.rate_limits, obj.rateLimits].find((value) => value && typeof value === 'object');
  if (rateLimits) {
    return { rateLimits, rateLimitResetCredits: obj.rateLimitResetCredits ?? obj.rate_limit_reset_credits };
  }
  return findLocalRateLimitSnapshot(obj.payload) ?? findLocalRateLimitSnapshot(obj.info);
}

function normalizeWindow(win) {
  if (!win || typeof win !== 'object') return null;
  const rawUsed =
    win.used_percent ?? win.usedPercent ?? (win.remaining_percent != null ? 100 - Number(win.remaining_percent) : null);
  if (rawUsed == null || !Number.isFinite(Number(rawUsed))) return null;
  const usedPercent = Math.max(0, Math.min(100, Number(Number(rawUsed).toFixed(1))));
  const remainingPercent = Math.max(0, Math.min(100, Number((100 - usedPercent).toFixed(1))));
  const windowMinutes = Number(win.window_minutes ?? win.windowDurationMins ?? win.windowMinutes ?? 0) || null;
  const rawResets = win.resets_at ?? win.resetsAt ?? null;
  let resetsAt = null;
  if (rawResets != null) {
    const num = Number(rawResets);
    if (Number.isFinite(num) && num > 0) {
      resetsAt = num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
    }
  }
  const expired = Boolean(resetsAt && resetsAt * 1000 <= Date.now());
  return { usedPercent, remainingPercent, windowMinutes, resetsAt, expired };
}

function normalizeResetCredits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const credits = (Array.isArray(raw.credits) ? raw.credits : [])
    .filter((credit) => credit && typeof credit === 'object' && !Array.isArray(credit))
    .map((credit) => {
      const expiresAt = credit.expiresAt ?? credit.expires_at ?? credit.expiration;
      return {
        id: typeof credit.id === 'string' ? credit.id : null,
        type: typeof credit.type === 'string' ? credit.type : null,
        label: typeof credit.label === 'string' ? credit.label : null,
        expiresAt: typeof expiresAt === 'string' || Number.isFinite(expiresAt) ? expiresAt : null,
      };
    });
  const rawCount = raw.availableCount ?? raw.available_count;
  const count = typeof rawCount === 'number' || typeof rawCount === 'string' ? Number(rawCount) : NaN;
  return {
    availableCount: Number.isSafeInteger(count) && count >= 0 ? count : credits.length,
    credits,
  };
}

function normalizeExtraCredits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    hasCredits: (raw.hasCredits ?? raw.has_credits) === true,
    unlimited: raw.unlimited === true,
    balance: typeof raw.balance === 'string' || Number.isFinite(raw.balance) ? String(raw.balance) : null,
  };
}

function buildQuotaPayload(rateLimits, { source, updatedAt, warning = null, rateLimitResetCredits }) {
  const primary = normalizeWindow(rateLimits?.primary);
  const secondary = normalizeWindow(rateLimits?.secondary);

  let fiveHour = primary;
  let weekly = secondary;
  if (primary?.windowMinutes && secondary?.windowMinutes && primary.windowMinutes > secondary.windowMinutes) {
    fiveHour = secondary;
    weekly = primary;
  }

  return {
    available: Boolean(fiveHour || weekly),
    source,
    updatedAt: updatedAt || (rateLimits && typeof rateLimits === 'object' ? new Date().toISOString() : null),
    planType: rateLimits?.plan_type || rateLimits?.planType || null,
    fiveHour,
    weekly,
    resetCredits: normalizeResetCredits(rateLimitResetCredits ?? rateLimits?.rateLimitResetCredits
      ?? rateLimits?.rate_limit_reset_credits),
    extraCredits: normalizeExtraCredits(rateLimits?.credits),
    warning,
  };
}

export function readLocalSessionQuota(codexHome) {
  const home = resolveCodexHome(codexHome);
  const files = [
    ...collectJsonlFiles(path.join(home, 'sessions')),
    ...collectJsonlFiles(path.join(home, 'archived_sessions')),
  ].sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const file of files.slice(0, 15)) {
    let text;
    try {
      text = fs.readFileSync(file.path, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line || (!line.includes('rate_limits') && !line.includes('rateLimits'))) continue;
      try {
        const obj = JSON.parse(line);
        const snapshot = findLocalRateLimitSnapshot(obj);
        const rl = snapshot?.rateLimits;
        if (rl && (rl.primary || rl.secondary)) {
          return buildQuotaPayload(rl, {
            source: 'local-session',
            updatedAt: obj.timestamp || new Date(file.mtimeMs).toISOString(),
            warning: null,
            rateLimitResetCredits: snapshot.rateLimitResetCredits ?? obj.rateLimitResetCredits ?? obj.rate_limit_reset_credits,
          });
        }
      } catch {
        // skip malformed jsonl line
      }
    }
  }

  return buildQuotaPayload(null, {
    source: 'local-session',
    updatedAt: null,
    warning: '尚未在本地 Codex 会话中找到额度快照，运行一次 Codex 后会自动出现。',
  });
}

const CLI_PROBE_TIMEOUT_MS = 5000;
const CLI_MISS_CACHE_MS = 30_000;
const CLI_PROBE_OPTIONS = { encoding: 'utf8', windowsHide: true, timeout: CLI_PROBE_TIMEOUT_MS };
const WIN_CLI_EXTS = ['.exe', '.com', '.cmd', '.bat'];

let cachedCodexBinary = null;
let cachedDshBinary = null;
let cachedCopilotBinary = null;
let lastCodexBinOverride;
let codexLastMissingAt = -Infinity;
let dshLastMissingAt = -Infinity;
let copilotLastMissingAt = -Infinity;

function isRegularFile(file) {
  try {
    return Boolean(file && fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  } catch {
    return false;
  }
}

function isWindowsBatch(file) {
  return process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(String(file || ''));
}

function isWindowsExe(file) {
  return process.platform === 'win32' && /\.exe$/i.test(String(file || ''));
}

function isCliFile(file, platform = process.platform) {
  return typeof file === 'string' && isRegularFile(file) &&
    (platform !== 'win32' || WIN_CLI_EXTS.includes(path.extname(file).toLowerCase()));
}

export function resolveCliCandidate(file, platform = process.platform) {
  if (isCliFile(file, platform)) return file;
  if (platform !== 'win32' || typeof file !== 'string' || !file) return null;

  const ext = path.extname(file);
  if (WIN_CLI_EXTS.includes(ext.toLowerCase())) return null;
  const stem = file.slice(0, file.length - ext.length);
  return WIN_CLI_EXTS.map((suffix) => stem + suffix)
    .find((candidate) => isCliFile(candidate, platform)) ?? null;
}

export function pickCliCandidate(candidates, platform = process.platform) {
  const matches = candidates.filter((file) => isCliFile(file, platform));
  if (platform !== 'win32') return matches[0] ?? null;

  const priority = (file) => WIN_CLI_EXTS.indexOf(path.extname(file).toLowerCase());
  return matches.sort((a, b) => priority(a) - priority(b))[0] ?? null;
}

function findCliCandidatesOnPath(name) {
  const command = process.platform === 'win32' ? 'where.exe' : 'which';
  const result = spawnSync(command, [name], CLI_PROBE_OPTIONS);
  if (result.status !== 0) return [];
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter((file) => isCliFile(file));
}

function findCliOnPath(name) {
  return pickCliCandidate(findCliCandidatesOnPath(name));
}

function findWindowsCodexAppxExe() {
  if (process.platform !== 'win32') return null;
  const psRes = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
    ],
    CLI_PROBE_OPTIONS,
  );
  if (psRes.status === 0 && psRes.stdout) {
    const installDir = psRes.stdout.trim();
    if (installDir) {
      const exe = path.join(installDir, 'app', 'resources', 'codex.exe');
      if (isCliFile(exe)) return exe;
    }
  }

  const programFiles = process.env.ProgramW6432 || process.env.ProgramFiles;
  const winAppsRoot = programFiles && path.join(programFiles, 'WindowsApps');
  try {
    if (winAppsRoot && fs.existsSync(winAppsRoot)) {
      const pkgs = fs
        .readdirSync(winAppsRoot)
        .filter((name) => name.startsWith('OpenAI.Codex_'))
        .sort()
        .reverse();
      for (const pkg of pkgs) {
        const exe = path.join(winAppsRoot, pkg, 'app', 'resources', 'codex.exe');
        if (isCliFile(exe)) return exe;
      }
    }
  } catch {
    // WindowsApps listing is normally restricted for non-SYSTEM accounts
  }
  return null;
}

export function pickPreferredCodexCandidate(candidates = []) {
  return pickCliCandidate(candidates);
}

export function findCodexBinary() {
  const override = process.env.CODEX_BIN;
  if (override !== lastCodexBinOverride) {
    lastCodexBinOverride = override;
    cachedCodexBinary = null;
    codexLastMissingAt = -Infinity;
  }
  const overrideBinary = resolveCliCandidate(override);
  if (overrideBinary) {
    codexLastMissingAt = -Infinity;
    return overrideBinary;
  }
  if (isCliFile(cachedCodexBinary)) return cachedCodexBinary;
  if (Date.now() - codexLastMissingAt < CLI_MISS_CACHE_MS) return null;

  const pathCandidate = pickPreferredCodexCandidate(findCliCandidatesOnPath('codex'));
  if (process.platform === 'win32' && !isWindowsExe(pathCandidate)) {
    cachedCodexBinary = findWindowsCodexAppxExe() ?? pathCandidate;
  } else {
    cachedCodexBinary = pathCandidate;
  }
  if (!cachedCodexBinary && process.env.APPDATA) {
    const npmName = process.platform === 'win32' ? 'codex' : 'codex.cmd';
    cachedCodexBinary = resolveCliCandidate(path.join(process.env.APPDATA, 'npm', npmName));
  }
  if (!cachedCodexBinary) codexLastMissingAt = Date.now();
  return cachedCodexBinary;
}

export function resolveCopilotHome(explicitHome) {
  return path.resolve(explicitHome || process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'));
}

export function findCopilotBinary() {
  if (isCliFile(process.env.COPILOT_BIN)) return process.env.COPILOT_BIN;
  if (isCliFile(cachedCopilotBinary)) return cachedCopilotBinary;
  if (Date.now() - copilotLastMissingAt < CLI_MISS_CACHE_MS) return null;

  const pathCandidates = findCliCandidatesOnPath('copilot');
  cachedCopilotBinary = pathCandidates.find(isWindowsExe) ?? pathCandidates[0] ?? null;
  if (!cachedCopilotBinary && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const candidate = path.join(process.env.LOCALAPPDATA, 'GitHubCopilotCLI', 'copilot.exe');
    if (isCliFile(candidate)) cachedCopilotBinary = candidate;
  }
  if (!cachedCopilotBinary) copilotLastMissingAt = Date.now();
  return cachedCopilotBinary;
}

function findWindowsDshBinary() {
  const cliPath = path.join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
  const query = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "$keys = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', " +
      "'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', " +
      "'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
    '$installs = Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | ' +
      'Where-Object { $_.DisplayName -like "*DeepSeek*" }',
    'foreach ($install in $installs) {',
    '  $location = [Environment]::ExpandEnvironmentVariables(([string]$install.InstallLocation).Trim().Trim([char]34))',
    "  $icon = ([string]$install.DisplayIcon).Trim() -replace ',\\s*-?\\d+\\s*$', ''",
    '  $iconPath = [Environment]::ExpandEnvironmentVariables($icon.Trim().Trim([char]34))',
    '  $iconDir = if ($iconPath) { try { [IO.Path]::GetDirectoryName($iconPath) } catch {} }',
    '  foreach ($dir in @($location, $iconDir)) {',
    '    if (!$dir) { continue }',
    "    $candidate = Join-Path $dir 'resources\\runtime\\cli\\bin\\dsh.cmd' -ErrorAction SilentlyContinue",
    '    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { $candidate; exit 0 }',
    '  }',
    '}',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], CLI_PROBE_OPTIONS);
  if (result.status === 0 && isCliFile(result.stdout.trim())) return result.stdout.trim();

  const { LOCALAPPDATA, ProgramFiles, ProgramW6432 } = process.env;
  const programs = LOCALAPPDATA && path.join(LOCALAPPDATA, 'Programs');
  return [programs, ProgramFiles, ProgramW6432].filter(Boolean)
    .map((root) => path.join(root, 'DeepSeek Harness', cliPath))
    .find((file) => isCliFile(file)) ?? null;
}

function findDshBinary() {
  const overrideBinary = resolveCliCandidate(process.env.DSH_CLI_PATH);
  if (overrideBinary) return overrideBinary;
  if (isCliFile(cachedDshBinary)) return cachedDshBinary;
  if (Date.now() - dshLastMissingAt < CLI_MISS_CACHE_MS) return null;

  cachedDshBinary = findCliOnPath('dsh');
  if (!cachedDshBinary && process.platform === 'win32') cachedDshBinary = findWindowsDshBinary();
  if (!cachedDshBinary) dshLastMissingAt = Date.now();
  return cachedDshBinary;
}

export function detectAgentAvailability({
  codexHome, dshHome, copilotHome, codexInstalled, dshInstalled, copilotInstalled,
} = {}) {
  const codexDir = resolveCodexHome(codexHome);
  const dshDir = resolveDshHome(dshHome);
  const copilotDir = resolveCopilotHome(copilotHome);
  return {
    codex: {
      installed: typeof codexInstalled === 'boolean' ? codexInstalled : Boolean(findCodexBinary()),
      hasLocalData: ['config.toml', 'models_cache.json', 'sessions']
        .some((name) => fs.existsSync(path.join(codexDir, name))),
    },
    dsh: {
      installed: typeof dshInstalled === 'boolean' ? dshInstalled : Boolean(findDshBinary()),
      hasLocalData: ['.credentials.yaml', path.join('profiles', 'desktop', 'cordis.patch.yml'), '.dshw-usage.json']
        .some((name) => fs.existsSync(path.join(dshDir, name))),
    },
    copilot: {
      installed: typeof copilotInstalled === 'boolean' ? copilotInstalled : Boolean(findCopilotBinary()),
      hasLocalData: ['config.json', 'mcp-config.json', 'permissions-config.json']
        .some((name) => fs.existsSync(path.join(copilotDir, name))),
    },
  };
}

function killChildProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch {
    // ignore
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore
  }
}

function normalizeProxyUrl(raw, fallbackScheme = 'http') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  return `${fallbackScheme}://${trimmed}`;
}

function resolveWindowsProxyEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  if (
    process.platform !== 'win32' ||
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    env.ALL_PROXY ||
    env.all_proxy
  ) {
    return env;
  }

  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enableRes = spawnSync('reg.exe', ['query', key, '/v', 'ProxyEnable'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000,
    });
    if (enableRes.status !== 0 || !/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enableRes.stdout || '')) {
      return env;
    }

    const serverRes = spawnSync('reg.exe', ['query', key, '/v', 'ProxyServer'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000,
    });
    const match = (serverRes.stdout || '').match(/ProxyServer\s+REG_SZ\s+(.+)/i);
    const rawServer = match ? match[1].trim() : '';
    if (!rawServer) return env;

    let httpProxy = null;
    let httpsProxy = null;
    let socksProxy = null;

    if (rawServer.includes('=')) {
      for (const part of rawServer.split(';')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx <= 0) continue;
        const proto = part.slice(0, eqIdx).trim().toLowerCase();
        const addr = part.slice(eqIdx + 1).trim();
        if (proto === 'http') httpProxy = normalizeProxyUrl(addr, 'http');
        else if (proto === 'https') httpsProxy = normalizeProxyUrl(addr, 'http');
        else if (proto === 'socks' || proto === 'socks5') socksProxy = normalizeProxyUrl(addr, 'socks5');
      }
    } else {
      const unified = normalizeProxyUrl(rawServer, 'http');
      httpProxy = unified;
      httpsProxy = unified;
    }

    const effectiveHttps = httpsProxy || httpProxy || socksProxy;
    const effectiveHttp = httpProxy || httpsProxy || socksProxy;
    if (effectiveHttp) {
      env.HTTP_PROXY = effectiveHttp;
    }
    if (effectiveHttps) {
      env.HTTPS_PROXY = effectiveHttps;
    }
    if (!env.NO_PROXY && !env.no_proxy) {
      env.NO_PROXY = 'localhost,127.0.0.1,::1';
    }
  } catch {
    // ignore registry read errors and fall back to direct connection
  }
  return env;
}

function spawnCliProcess(exe, args, options = {}) {
  const { env, ...rest } = options;
  if (isWindowsBatch(exe)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const quotedArgs = args.map((arg) => `"${String(arg).replace(/"/g, '""')}"`).join(' ');
    return spawn(comspec, ['/d', '/v:off', '/s', '/c', `""%AGENT_DESK_BATCH_CMD%" ${quotedArgs}"`], {
      ...rest,
      windowsVerbatimArguments: true,
      env: { ...env, AGENT_DESK_BATCH_CMD: exe },
    });
  }
  return spawn(exe, args, { ...rest, env });
}

export function resolveCodexAppServerSpawn(
  exe,
  baseEnv = process.env,
  { platform = process.platform, execPath = process.execPath } = {},
) {
  const ext = path.extname(exe).toLowerCase();
  if (platform !== 'win32' || (ext !== '.cmd' && ext !== '.bat')) {
    return {
      command: exe,
      args: ['app-server'],
      env: { ...baseEnv },
      windowsVerbatimArguments: false,
      mode: 'direct',
    };
  }

  const codexJs = path.join(path.dirname(exe), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (isRegularFile(codexJs)) {
    return {
      command: execPath,
      args: [codexJs, 'app-server'],
      env: { ...baseEnv },
      windowsVerbatimArguments: false,
      mode: 'node-script',
    };
  }

  if (/[\r\n\0"]/.test(exe)) {
    throw new Error('Codex 批处理文件路径包含无效字符');
  }

  // Expand the batch path inside quotes while keeping the command text fixed.
  return {
    command: baseEnv.ComSpec || baseEnv.COMSPEC || 'cmd.exe',
    args: ['/d', '/v:off', '/s', '/c', '""%AGENT_DESK_CODEX_BIN%" app-server"'],
    env: { ...baseEnv, AGENT_DESK_CODEX_BIN: exe },
    windowsVerbatimArguments: true,
    mode: 'cmd-wrapper',
  };
}

async function queryCodexQuotaViaAppServer(codexHome) {
  const exe = findCodexBinary();
  if (!exe) {
    throw new Error('未找到本机 Codex CLI');
  }

  const launch = resolveCodexAppServerSpawn(exe, { ...resolveWindowsProxyEnv(process.env), CODEX_HOME: codexHome });
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      env: launch.env,
    });

    let settled = false;
    let buffer = '';
    let retryTimer = null;
    let currentReadId = 2;
    let attempts = 0;
    const maxAttempts = 2;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      killChildProcessTree(child);
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error(`实时查询超时（${LIVE_RPC_TIMEOUT_MS / 1000}s）`));
    }, LIVE_RPC_TIMEOUT_MS);

    child.on('error', (err) => finish(err));
    child.stdin.on('error', (err) => finish(err));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`codex app-server 提前退出（code=${code}）`));
    });

    const send = (msg) => {
      if (child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      }
    };

    const requestRateLimits = () => {
      attempts += 1;
      currentReadId = 1 + attempts;
      send({ jsonrpc: '2.0', id: currentReadId, method: 'account/rateLimits/read', params: {} });
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish(new Error(msg.error.message || 'initialize 失败'));
            return;
          }
          send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
          requestRateLimits();
        } else if (msg.id === currentReadId) {
          if (msg.error) {
            const errMsg = msg.error.message || 'account/rateLimits/read 失败';
            const isTransientNetErr = /error sending request|timed out|connection|reset|eof|dns/i.test(errMsg);
            if (isTransientNetErr && attempts < maxAttempts && !settled) {
              retryTimer = setTimeout(() => {
                if (!settled) requestRateLimits();
              }, 600);
              return;
            }
            finish(new Error(errMsg));
            return;
          }
          finish(null, msg.result);
          return;
        }
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'antigravity-agent-desk', version: '1.4.1' },
        capabilities: {},
      },
    });
  });
}

function fillCodexQuotaMeta(local, dataDir) {
  if (!dataDir || (local.resetCredits && local.extraCredits)) return local;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dataDir, CODEX_QUOTA_META_FILE), 'utf8'));
    const resetCredits = local.resetCredits ?? normalizeResetCredits(meta?.resetCredits);
    const extraCredits = local.extraCredits ?? normalizeExtraCredits(meta?.extraCredits);
    if (resetCredits !== local.resetCredits || extraCredits !== local.extraCredits) {
      return { ...local, resetCredits, extraCredits, resetCreditsUpdatedAt: meta.updatedAt ?? null };
    }
  } catch {
    // A missing or unreadable cache leaves the local session snapshot usable.
  }
  return local;
}

function buildCodexQuotaSnapshotWindow(window) {
  if (!Number.isFinite(window?.remainingPercent)) return null;
  const { remainingPercent, usedPercent, resetsAt, windowMinutes } = window;
  return {
    remainingPercent,
    usedPercent: Number.isFinite(usedPercent) ? usedPercent : 100 - remainingPercent,
    resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    windowMinutes: Number.isFinite(windowMinutes) ? windowMinutes : null,
  };
}

export function buildCodexQuotaSnapshot(quota) {
  const fiveHour = buildCodexQuotaSnapshotWindow(quota?.fiveHour);
  const weekly = buildCodexQuotaSnapshotWindow(quota?.weekly);
  const available = Boolean(fiveHour || weekly);
  const timestamp = typeof quota?.updatedAt === 'string' ? Date.parse(quota.updatedAt) : NaN;
  const source = quota?.source === 'local-session' ? 'session-log' : quota?.source;
  const error = quota?.error || quota?.warning;
  return {
    version: 1,
    updatedAt: new Date(Number.isFinite(timestamp) ? timestamp : Date.now()).toISOString(),
    source: available ? (['live-rpc', 'session-log'].includes(source) ? source : 'snapshot') : 'unavailable',
    available,
    planType: typeof quota?.planType === 'string' ? quota.planType : null,
    fiveHour,
    weekly,
    error: !available && typeof error === 'string' ? error : null,
  };
}

export function writeCodexQuotaSnapshot(dataDir, quota) {
  const snapshot = buildCodexQuotaSnapshot(quota);
  writeAtomicJson(path.join(ensureDataDir(dataDir), CODEX_QUOTA_SNAPSHOT_FILE), snapshot);
  return snapshot;
}

export function readCodexQuotaSnapshot(dataDir) {
  try {
    const filePath = path.resolve(dataDir || path.join(PLUGIN_ROOT, 'data'), CODEX_QUOTA_SNAPSHOT_FILE);
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed?.version !== 1 || typeof parsed.updatedAt !== 'string' || !Number.isFinite(Date.parse(parsed.updatedAt))) {
      return null;
    }
    const snapshot = buildCodexQuotaSnapshot(parsed);
    if (parsed.available !== snapshot.available || parsed.source !== snapshot.source) return null;
    if ((parsed.fiveHour !== null && !snapshot.fiveHour) || (parsed.weekly !== null && !snapshot.weekly)) return null;
    return snapshot;
  } catch {
    return null;
  }
}

export async function readCodexQuota(codexHome, options = {}) {
  const quota = await loadCodexQuota(codexHome, options);
  const { dataDir } = options;
  if (dataDir && (Number.isFinite(quota.fiveHour?.remainingPercent) || Number.isFinite(quota.weekly?.remainingPercent))) {
    try {
      const snapshot = buildCodexQuotaSnapshot(quota);
      const current = readCodexQuotaSnapshot(dataDir);
      if (!current?.available || snapshot.updatedAt > current.updatedAt ||
          (snapshot.updatedAt === current.updatedAt && snapshot.source === 'live-rpc')) {
        writeCodexQuotaSnapshot(dataDir, snapshot);
      }
    } catch {
      // Snapshot persistence is best-effort.
    }
  }
  return quota;
}

async function loadCodexQuota(codexHome, { refreshLive = false, dataDir } = {}) {
  const home = resolveCodexHome(codexHome);
  const local = fillCodexQuotaMeta(readLocalSessionQuota(home), dataDir);

  if (!refreshLive) {
    return local;
  }

  const now = Date.now();
  const cooldownMs = lastLiveRefreshFailed ? LIVE_ERROR_COOLDOWN_MS : LIVE_REFRESH_COOLDOWN_MS;
  const elapsed = now - lastLiveRefreshAt;
  if (lastLiveRefreshAt > 0 && elapsed < cooldownMs) {
    const waitSec = Math.ceil((cooldownMs - elapsed) / 1000);
    return {
      ...local,
      warning: `为防频繁请求触发风控，实时刷新冷却中（${waitSec} 秒后可再次刷新），当前展示本地最新快照。`,
    };
  }

  lastLiveRefreshAt = now;
  try {
    const result = await queryCodexQuotaViaAppServer(home);
    const liveLimits = result?.rateLimits || result?.rate_limits || result;
    const livePayload = buildQuotaPayload(liveLimits, {
      source: 'live-rpc',
      updatedAt: new Date().toISOString(),
      warning: null,
      rateLimitResetCredits: result?.rateLimitResetCredits ?? result?.rate_limit_reset_credits,
    });
    const { updatedAt, resetCredits, extraCredits } = livePayload;
    if (dataDir && (resetCredits || extraCredits)) {
      try {
        writeAtomicJson(path.join(ensureDataDir(dataDir), CODEX_QUOTA_META_FILE), {
          updatedAt, resetCredits, extraCredits,
        });
      } catch {
        // A cache write failure does not invalidate the live quota.
      }
    }
    if (livePayload.available) {
      lastLiveRefreshFailed = false;
      return livePayload;
    }
    lastLiveRefreshFailed = true;
    return {
      ...local,
      ...(resetCredits || extraCredits ? {
        resetCredits: resetCredits ?? local.resetCredits,
        extraCredits: extraCredits ?? local.extraCredits,
        resetCreditsUpdatedAt: updatedAt,
      } : {}),
      warning: '实时接口未返回有效额度窗口，已自动回退至本地会话快照。',
    };
  } catch (err) {
    lastLiveRefreshFailed = true;
    return {
      ...local,
      warning: `实时拉取未成功（${err.message}），已自动回退至本地会话快照。`,
    };
  }
}

const EMPTY_CODEX_RESET_NOTICE = Object.freeze({
  active: false,
  expired: false,
  resetAt: null,
  label: '',
  note: '',
  updatedAt: null,
});

export function readCodexResetNotice(dataDir, { nowMs = Date.now() } = {}) {
  try {
    const filePath = path.resolve(dataDir || path.join(PLUGIN_ROOT, 'data'), CODEX_RESET_NOTICE_FILE);
    const notice = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const resetAtMs = typeof notice?.resetAt === 'string' ? Date.parse(notice.resetAt) : NaN;
    if (Number.isFinite(resetAtMs)) {
      const updatedAtMs = typeof notice.updatedAt === 'string' ? Date.parse(notice.updatedAt) : NaN;
      return {
        active: resetAtMs > nowMs,
        expired: resetAtMs <= nowMs,
        resetAt: new Date(resetAtMs).toISOString(),
        label: typeof notice.label === 'string' ? notice.label : '',
        note: typeof notice.note === 'string' ? notice.note : '',
        updatedAt: Number.isFinite(updatedAtMs) ? new Date(updatedAtMs).toISOString() : null,
      };
    }
  } catch {
    // A missing or unreadable notice is treated as empty.
  }
  return { ...EMPTY_CODEX_RESET_NOTICE };
}

export function saveCodexResetNotice(dataDir, payload, { nowMs = Date.now() } = {}) {
  const filePath = path.resolve(dataDir || path.join(PLUGIN_ROOT, 'data'), CODEX_RESET_NOTICE_FILE);
  if (payload?.clear === true || !payload?.resetAt) {
    fs.rmSync(filePath, { force: true });
    return { ...EMPTY_CODEX_RESET_NOTICE };
  }

  const resetAtMs = typeof payload.resetAt === 'string' ? Date.parse(payload.resetAt) : NaN;
  if (!Number.isFinite(resetAtMs)) throw new TypeError('resetAt 必须为有效的时间字符串');
  const label = typeof payload.label === 'string' ? payload.label.trim() : '';
  const note = typeof payload.note === 'string' ? payload.note.trim() : '';
  ensureDataDir(dataDir);
  writeAtomicJson(filePath, {
    resetAt: new Date(resetAtMs).toISOString(),
    label: (label || '官方全局重置').slice(0, 80),
    note: note.slice(0, 200),
    updatedAt: new Date(nowMs).toISOString(),
  });
  return readCodexResetNotice(dataDir, { nowMs });
}

function clearBannerFiles(dir, keepExt) {
  for (const ext of BANNER_EXTS) {
    if (ext === keepExt) continue;
    const file = path.join(dir, `custom-banner.${ext}`);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }
}

function findBannerExtension(dir) {
  return BANNER_EXTS.find((ext) => fs.existsSync(path.join(dir, `custom-banner.${ext}`)));
}

export function readBannerDataUrl(dataDir) {
  const dir = ensureDataDir(dataDir);
  const ext = findBannerExtension(dir);
  if (!ext) return null;
  const buf = fs.readFileSync(path.join(dir, `custom-banner.${ext}`));
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function normalizeBannerPosition(position) {
  const { x, y, scale = 1 } = position ?? {};
  if (!Number.isFinite(x) || x < 0 || x > 100 || !Number.isFinite(y) || y < 0 || y > 100) {
    throw new Error('横幅位置 x 和 y 必须为 0 到 100 之间的数字');
  }
  if (!Number.isFinite(scale) || scale < 1 || scale > 2.5) {
    throw new Error('横幅缩放 scale 必须为 1 到 2.5 之间的数字');
  }
  const round = (value) => Math.round(value * 100) / 100;
  return { x: round(x), y: round(y), scale: round(scale) };
}

export function readBannerPosition(dataDir) {
  const dir = ensureDataDir(dataDir);
  try {
    return normalizeBannerPosition(JSON.parse(fs.readFileSync(path.join(dir, BANNER_META_FILE), 'utf8')));
  } catch (err) {
    if (err.code && err.code !== 'ENOENT') throw err;
    return findBannerExtension(dir) ? CUSTOM_BANNER_POSITION : DEFAULT_BANNER_POSITION;
  }
}

function writeBannerFile(filePath, data) {
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, data);
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

export function saveBannerPosition(dataDir, position) {
  const normalized = normalizeBannerPosition(position);
  const dir = ensureDataDir(dataDir);
  writeBannerFile(path.join(dir, BANNER_META_FILE), `${JSON.stringify(normalized)}\n`);
  return normalized;
}

export function saveBannerDataUrl(dataDir, dataUrl, position = CUSTOM_BANNER_POSITION) {
  const dir = ensureDataDir(dataDir);
  if (dataUrl === null || dataUrl === '') {
    clearBannerFiles(dir);
    saveBannerPosition(dir, DEFAULT_BANNER_POSITION);
    return null;
  }
  if (typeof dataUrl !== 'string') {
    throw new Error('横幅图片数据无效');
  }
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw new Error('仅支持 PNG / JPEG / WebP / GIF 格式图片');
  }
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0 || buffer.length > MAX_BANNER_BYTES) {
    throw new Error('图片体积需在 2.5 MB 以内');
  }
  const normalized = normalizeBannerPosition(position);
  writeBannerFile(path.join(dir, `custom-banner.${ext}`), buffer);
  clearBannerFiles(dir, ext);
  saveBannerPosition(dir, normalized);
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

const COPILOT_MODELS_CACHE_FILE = 'copilot-models-cache.json';
const COPILOT_USAGE_LEDGER_FILE = 'copilot-usage.json';
const COPILOT_REFRESH_COOLDOWN_MS = 15_000;
const COPILOT_ERROR_COOLDOWN_MS = 3_000;
const NANO_AIU_PER_CREDIT = 1_000_000_000;
export const COPILOT_AI_CREDIT_USD = 0.01;
export const COPILOT_PRICING_DOCS_URL = 'https://docs.github.com/zh/copilot/reference/copilot-billing/models-and-pricing';
const copilotRefreshByDir = new Map();

// GitHub Copilot 官方模型定价参考表（来源：docs.github.com/zh/copilot/reference/copilot-billing/models-and-pricing）
// 单位：AI Credits / 1M tokens（1 AI credit = $0.01 USD），仅在 RPC 未返回 tokenPrices 时作兜底参考
const COPILOT_DOCS_REFERENCE_PRICING = Object.freeze({
  'gpt-5.3-codex': { inputPrice: 175, cacheReadPrice: 17.5, cacheWritePrice: 0, outputPrice: 1400 },
  'gpt-5.4-nano': { inputPrice: 20, cacheReadPrice: 2, cacheWritePrice: 0, outputPrice: 125 },
  'gpt-5.6-luna': { inputPrice: 20, cacheReadPrice: 2, cacheWritePrice: 25, outputPrice: 120, maxPromptTokens: 200000, longContext: { inputPrice: 40, cacheReadPrice: 4, cacheWritePrice: 50, outputPrice: 180 } },
  'gpt-5.6-sol': { inputPrice: 400, cacheReadPrice: 40, cacheWritePrice: 500, outputPrice: 2000, maxPromptTokens: 272000, longContext: { inputPrice: 800, cacheReadPrice: 80, cacheWritePrice: 1000, outputPrice: 3000 } },
  'gpt-6-luna': { inputPrice: 10, cacheReadPrice: 1, cacheWritePrice: 12.5, outputPrice: 50, maxPromptTokens: 272000, longContext: { inputPrice: 20, cacheReadPrice: 2, cacheWritePrice: 25, outputPrice: 75 } },
  'gpt-6-sol': { inputPrice: 200, cacheReadPrice: 20, cacheWritePrice: 250, outputPrice: 1000, maxPromptTokens: 272000, longContext: { inputPrice: 400, cacheReadPrice: 40, cacheWritePrice: 500, outputPrice: 1500 } },
  'gpt-6-astra': { inputPrice: 1000, cacheReadPrice: 100, cacheWritePrice: 1250, outputPrice: 5000, maxPromptTokens: 272000, longContext: { inputPrice: 2000, cacheReadPrice: 200, cacheWritePrice: 2500, outputPrice: 7500 } },
  'gpt-6.1-terra': { inputPrice: 100, cacheReadPrice: 5, cacheWritePrice: 125, outputPrice: 500, maxPromptTokens: 272000, longContext: { inputPrice: 200, cacheReadPrice: 10, cacheWritePrice: 250, outputPrice: 750 } },
  'gpt-6.1-sol': { inputPrice: 200, cacheReadPrice: 10, cacheWritePrice: 250, outputPrice: 1000, maxPromptTokens: 272000, longContext: { inputPrice: 400, cacheReadPrice: 20, cacheWritePrice: 500, outputPrice: 1500 } },
  'gpt-6.2-sol': { inputPrice: 200, cacheReadPrice: 10, cacheWritePrice: 250, outputPrice: 1000, maxPromptTokens: 272000, longContext: { inputPrice: 400, cacheReadPrice: 20, cacheWritePrice: 500, outputPrice: 1500 } },
  'gpt-6.2-astra': { inputPrice: 800, cacheReadPrice: 40, cacheWritePrice: 1000, outputPrice: 4000, maxPromptTokens: 272000, longContext: { inputPrice: 1600, cacheReadPrice: 80, cacheWritePrice: 2000, outputPrice: 6000 } },
  'claude-haiku-4.5': { inputPrice: 100, cacheReadPrice: 10, cacheWritePrice: 125, outputPrice: 500 },
  'claude-haiku-5.5': { inputPrice: 10, cacheReadPrice: 1, cacheWritePrice: 12.5, outputPrice: 50, maxPromptTokens: 100000, longContext: { inputPrice: 50, cacheReadPrice: 5, cacheWritePrice: 62.5, outputPrice: 250 } },
  'claude-sonnet-4': { inputPrice: 300, cacheReadPrice: 30, cacheWritePrice: 375, outputPrice: 1500 },
  'claude-sonnet-4.6': { inputPrice: 300, cacheReadPrice: 30, cacheWritePrice: 375, outputPrice: 1500 },
  'claude-sonnet-5': { inputPrice: 200, cacheReadPrice: 20, cacheWritePrice: 250, outputPrice: 1000 },
  'claude-sonnet-5.5': { inputPrice: 200, cacheReadPrice: 10, cacheWritePrice: 250, outputPrice: 1000 },
  'claude-opus-4.8': { inputPrice: 500, cacheReadPrice: 50, cacheWritePrice: 625, outputPrice: 2500 },
  'claude-opus-5.5': { inputPrice: 400, cacheReadPrice: 20, cacheWritePrice: 500, outputPrice: 2000 },
  'gemini-3.8-flash': { inputPrice: 75, cacheReadPrice: 7.5, cacheWritePrice: 0, outputPrice: 375 },
  'gemini-4-hydrogen': { inputPrice: 150, cacheReadPrice: 7.5, cacheWritePrice: 0, outputPrice: 750 },
  'gemini-4-argon': { inputPrice: 200, cacheReadPrice: 10, cacheWritePrice: 0, outputPrice: 1000 },
  'gemini-4-carbon': { inputPrice: 200, cacheReadPrice: 10, cacheWritePrice: 0, outputPrice: 1000 },
  'gemini-4-neon': { inputPrice: 300, cacheReadPrice: 15, cacheWritePrice: 0, outputPrice: 1500 },
  'mai-code-1.1-flash': { inputPrice: 20, cacheReadPrice: 2, cacheWritePrice: 25, outputPrice: 120 },
  'mai-code-2': { inputPrice: 100, cacheReadPrice: 5, cacheWritePrice: 0, outputPrice: 500 },
  'mai-code-2-flash': { inputPrice: 10, cacheReadPrice: 1, cacheWritePrice: 0, outputPrice: 50 },
  'grok-4.5': { inputPrice: 200, cacheReadPrice: 50, cacheWritePrice: 0, outputPrice: 600, maxPromptTokens: 200000, longContext: { inputPrice: 400, cacheReadPrice: 100, cacheWritePrice: 0, outputPrice: 1200 } },
  'grok-4.6': { inputPrice: 200, cacheReadPrice: 50, cacheWritePrice: 0, outputPrice: 600, maxPromptTokens: 200000, longContext: { inputPrice: 400, cacheReadPrice: 100, cacheWritePrice: 0, outputPrice: 1200 } },
  'grok-4.7': { inputPrice: 200, cacheReadPrice: 50, cacheWritePrice: 0, outputPrice: 600, maxPromptTokens: 200000, longContext: { inputPrice: 400, cacheReadPrice: 100, cacheWritePrice: 0, outputPrice: 1200 } },
  'kimi-k3': { inputPrice: 300, cacheReadPrice: 30, cacheWritePrice: 0, outputPrice: 1500 },
});

function finiteNumberOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeTokenPriceTier(tp) {
  if (!tp || typeof tp !== 'object') return null;
  const inputPrice = finiteNumberOrNull(tp.inputPrice);
  const outputPrice = finiteNumberOrNull(tp.outputPrice);
  const cacheReadPrice = finiteNumberOrNull(tp.cacheReadPrice);
  const cacheWritePrice = finiteNumberOrNull(tp.cacheWritePrice);
  if (inputPrice === null && outputPrice === null && cacheReadPrice === null && cacheWritePrice === null) {
    return null;
  }
  const tier = { inputPrice, outputPrice, cacheReadPrice, cacheWritePrice };
  const maxPromptTokens = finiteNumberOrNull(tp.maxPromptTokens);
  if (maxPromptTokens && maxPromptTokens > 0) tier.maxPromptTokens = Math.round(maxPromptTokens);
  const batchSize = finiteNumberOrNull(tp.batchSize);
  if (batchSize && batchSize > 0) tier.batchSize = Math.round(batchSize);
  return tier;
}

function normalizeCopilotTokenPrices(tp) {
  const base = normalizeTokenPriceTier(tp);
  if (!base) return null;
  const lc = normalizeTokenPriceTier(tp?.longContext);
  if (lc) {
    const differs =
      lc.inputPrice !== base.inputPrice ||
      lc.outputPrice !== base.outputPrice ||
      lc.cacheReadPrice !== base.cacheReadPrice ||
      lc.cacheWritePrice !== base.cacheWritePrice;
    if (differs) {
      base.longContext = lc;
    }
  }
  return base;
}

function normalizeCopilotPromo(promo) {
  if (!promo || typeof promo !== 'object') return null;
  const discountPercent = finiteNumberOrNull(promo.discountPercent);
  if (!discountPercent || discountPercent <= 0 || discountPercent > 100) return null;
  return {
    discountPercent,
    endsAt: typeof promo.endsAt === 'string' && promo.endsAt.trim() ? promo.endsAt.trim() : null,
    message: typeof promo.message === 'string' && promo.message.trim() ? promo.message.trim() : null,
  };
}

export function resolveCopilotModelPricing(model, nowMs = Date.now()) {
  if (!model || typeof model !== 'object') return null;
  const id = String(model.id || '').trim().toLowerCase();
  if (id === 'auto') {
    return {
      kind: 'auto',
      source: 'docs-reference',
      docsUrl: COPILOT_PRICING_DOCS_URL,
      creditUsd: COPILOT_AI_CREDIT_USD,
    };
  }

  const rpcPrices = normalizeCopilotTokenPrices(model.billing?.tokenPrices);
  const refPrices = COPILOT_DOCS_REFERENCE_PRICING[id]
    ? normalizeCopilotTokenPrices(COPILOT_DOCS_REFERENCE_PRICING[id])
    : null;
  const tokenPrices = rpcPrices || refPrices;
  const source = rpcPrices ? 'rpc' : (refPrices ? 'docs-reference' : 'unknown');

  const rawPromo = normalizeCopilotPromo(model.billing?.promo);
  const promoActive = Boolean(
    rawPromo && (!rawPromo.endsAt || !Number.isFinite(Date.parse(rawPromo.endsAt)) || Date.parse(rawPromo.endsAt) > nowMs),
  );
  const promo = promoActive ? rawPromo : null;
  const discountFactor = promo ? (100 - promo.discountPercent) / 100 : 1;

  const formatRate = (aic) => {
    if (aic === null || aic === undefined) return null;
    const effectiveAic = Number((aic * discountFactor).toFixed(4));
    const baseUsd = Number((aic * COPILOT_AI_CREDIT_USD).toFixed(6));
    const effectiveUsd = Number((effectiveAic * COPILOT_AI_CREDIT_USD).toFixed(6));
    return { aic: effectiveAic, baseAic: aic, usd: effectiveUsd, baseUsd };
  };

  if (tokenPrices) {
    const standard = {
      input: formatRate(tokenPrices.inputPrice),
      cacheRead: formatRate(tokenPrices.cacheReadPrice),
      cacheWrite: tokenPrices.cacheWritePrice > 0 ? formatRate(tokenPrices.cacheWritePrice) : null,
      output: formatRate(tokenPrices.outputPrice),
      maxPromptTokens: tokenPrices.maxPromptTokens ?? null,
    };
    const longContext = tokenPrices.longContext
      ? {
          input: formatRate(tokenPrices.longContext.inputPrice),
          cacheRead: formatRate(tokenPrices.longContext.cacheReadPrice),
          cacheWrite: tokenPrices.longContext.cacheWritePrice > 0 ? formatRate(tokenPrices.longContext.cacheWritePrice) : null,
          output: formatRate(tokenPrices.longContext.outputPrice),
          thresholdTokens: tokenPrices.maxPromptTokens ?? null,
          maxPromptTokens: tokenPrices.longContext.maxPromptTokens ?? null,
        }
      : null;

    const isFree =
      (standard.input?.aic ?? 0) === 0 &&
      (standard.output?.aic ?? 0) === 0 &&
      (standard.cacheRead?.aic ?? 0) === 0 &&
      (standard.cacheWrite?.aic ?? 0) === 0;

    return {
      kind: isFree ? 'free' : 'token',
      source,
      docsUrl: COPILOT_PRICING_DOCS_URL,
      creditUsd: COPILOT_AI_CREDIT_USD,
      batchSize: tokenPrices.batchSize ?? 1_000_000,
      promo,
      standard,
      longContext,
    };
  }

  if (Number.isFinite(model.billing?.multiplier)) {
    return {
      kind: 'multiplier',
      source: 'rpc',
      docsUrl: COPILOT_PRICING_DOCS_URL,
      creditUsd: COPILOT_AI_CREDIT_USD,
      multiplier: Number(model.billing.multiplier),
    };
  }

  return {
    kind: 'unknown',
    source: 'unknown',
    docsUrl: COPILOT_PRICING_DOCS_URL,
    creditUsd: COPILOT_AI_CREDIT_USD,
  };
}

function writeAtomicJson(filePath, data) {
  writeAtomicText(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function writeAtomicText(filePath, content) {
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

function formatLocalDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function encodeLspMessage(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
  return Buffer.concat([header, body]);
}

export function parseLspFrames(buffer) {
  const messages = [];
  let buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  while (buf.length > 0) {
    let sepIdx = buf.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (sepIdx === -1) {
      sepIdx = buf.indexOf('\n\n');
      sepLen = 2;
    }
    if (sepIdx === -1) break;
    const headerText = buf.subarray(0, sepIdx).toString('ascii');
    const match = headerText.match(/Content-Length:\s*(\d+)/i);
    if (!match) {
      // 跳过异常头部，继续尝试对齐下一帧
      buf = buf.subarray(sepIdx + sepLen);
      continue;
    }
    const contentLength = Number(match[1]);
    if (!Number.isInteger(contentLength) || contentLength < 0) {
      buf = buf.subarray(sepIdx + sepLen);
      continue;
    }
    const bodyStart = sepIdx + sepLen;
    if (buf.length < bodyStart + contentLength) break;
    const bodyText = buf.subarray(bodyStart, bodyStart + contentLength).toString('utf8');
    buf = buf.subarray(bodyStart + contentLength);
    try {
      messages.push(JSON.parse(bodyText));
    } catch {
      // 忽略损坏的 JSON 帧
    }
  }
  return { messages, remainder: buf };
}

export function normalizeCopilotModels(rawModels) {
  const list = Array.isArray(rawModels)
    ? rawModels
    : Array.isArray(rawModels?.models)
      ? rawModels.models
      : [];
  const normalized = [];
  const seen = new Set();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    if (item.policy?.state && item.policy.state !== 'enabled') continue;
    seen.add(id);

    const rawEfforts = Array.isArray(item.supportedReasoningEfforts)
      ? item.supportedReasoningEfforts
      : Array.isArray(item.capabilities?.supports?.reasoning_effort)
        ? item.capabilities.supports.reasoning_effort
        : [];
    const effortSet = new Set(
      rawEfforts
        .map((e) => (typeof e === 'string' ? e.trim().toLowerCase() : ''))
        .filter((e) => COPILOT_ALLOWED_EFFORTS.has(e)),
    );
    const supportedReasoningEfforts = COPILOT_EFFORT_ORDER.filter((level) => effortSet.has(level));
    const rawDefault = typeof item.defaultReasoningEffort === 'string'
      ? item.defaultReasoningEffort.trim().toLowerCase()
      : '';
    const defaultReasoningEffort = supportedReasoningEfforts.includes(rawDefault)
      ? rawDefault
      : (supportedReasoningEfforts[0] ?? null);

    const vendor = id === 'auto'
      ? 'GitHub Copilot'
      : (typeof item.vendor === 'string' && item.vendor.trim())
        ? item.vendor.trim()
        : (typeof item.provider?.label === 'string' && item.provider.label.trim())
          ? item.provider.label.trim()
          : 'Other';

    const billing = {};
    if (Number.isFinite(Number(item.billing?.multiplier))) {
      billing.multiplier = Number(item.billing.multiplier);
    }
    if (typeof item.billing?.is_premium === 'boolean') {
      billing.isPremium = item.billing.is_premium;
    }
    if (typeof item.modelPickerPriceCategory === 'string' && item.modelPickerPriceCategory.trim()) {
      billing.priceCategory = item.modelPickerPriceCategory.trim();
    }
    if (item.billing?.tokenPrices && typeof item.billing.tokenPrices === 'object') {
      const normalizedPrices = normalizeCopilotTokenPrices(item.billing.tokenPrices);
      if (normalizedPrices) billing.tokenPrices = normalizedPrices;
    }
    const normalizedPromo = normalizeCopilotPromo(item.billing?.promo);
    if (normalizedPromo) billing.promo = normalizedPromo;

    normalized.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      vendor,
      category: typeof item.modelPickerCategory === 'string' ? item.modelPickerCategory.trim() : null,
      reasoningSupported: supportedReasoningEfforts.length > 0,
      supportedReasoningEfforts,
      defaultReasoningEffort,
      billing,
    });
  }

  return normalized;
}

export function normalizeCopilotAuth(rawAuth) {
  if (!rawAuth || typeof rawAuth !== 'object') return null;
  const login = typeof rawAuth.login === 'string' && rawAuth.login.trim()
    ? rawAuth.login.trim()
    : (typeof rawAuth.statusMessage === 'string' && rawAuth.statusMessage.trim() ? rawAuth.statusMessage.trim() : null);
  return {
    isAuthenticated: Boolean(rawAuth.isAuthenticated ?? login),
    login,
    authType: typeof rawAuth.authType === 'string' ? rawAuth.authType.trim() : null,
    host: typeof rawAuth.host === 'string' ? rawAuth.host.trim() : 'https://github.com',
  };
}

export function normalizeCopilotQuota(rawQuota) {
  const rawSnapshots = rawQuota?.quotaSnapshots && typeof rawQuota.quotaSnapshots === 'object'
    ? rawQuota.quotaSnapshots
    : (rawQuota && typeof rawQuota === 'object' && (rawQuota.chat || rawQuota.completions || rawQuota.premium_interactions))
      ? rawQuota
      : null;
  if (!rawSnapshots) return null;

  const snapshots = {};
  for (const [key, item] of Object.entries(rawSnapshots)) {
    if (!item || typeof item !== 'object') continue;
    const rawRemain = item.remainingPercentage ?? item.remaining_percentage;
    const remainingPercentage = rawRemain != null && Number.isFinite(Number(rawRemain))
      ? Math.max(0, Math.min(100, Number(Number(rawRemain).toFixed(1))))
      : null;
    snapshots[key] = {
      isUnlimited: Boolean(item.isUnlimitedEntitlement ?? item.isUnlimited),
      tokenBasedBilling: Boolean(item.tokenBasedBilling),
      hasQuota: item.hasQuota !== false,
      remainingPercentage,
      usedRequests: Number.isFinite(Number(item.usedRequests)) ? Number(item.usedRequests) : 0,
      entitlementRequests: Number.isFinite(Number(item.entitlementRequests)) ? Number(item.entitlementRequests) : 0,
      overage: Number.isFinite(Number(item.overage)) ? Number(item.overage) : 0,
      resetDate: typeof item.resetDate === 'string' && item.resetDate.trim() ? item.resetDate.trim() : null,
    };
  }
  return Object.keys(snapshots).length ? snapshots : null;
}

function readCopilotLocalConfig(copilotHome) {
  const home = resolveCopilotHome(copilotHome);
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
    const user = parsed?.lastLoggedInUser || (Array.isArray(parsed?.loggedInUsers) ? parsed.loggedInUsers[0] : null);
    const login = typeof user?.login === 'string' && user.login.trim() ? user.login.trim() : null;
    const host = typeof user?.host === 'string' && user.host.trim() ? user.host.trim() : 'https://github.com';
    return {
      copilotHome: home,
      configExists: true,
      auth: login ? { isAuthenticated: true, login, authType: 'local-config', host } : null,
    };
  } catch {
    return { copilotHome: home, configExists: false, auth: null };
  }
}

export function readCopilotCache(dataDir) {
  const dir = ensureDataDir(dataDir);
  const cachePath = path.join(dir, COPILOT_MODELS_CACHE_FILE);
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      auth: normalizeCopilotAuth(parsed.auth),
      quotaSnapshots: normalizeCopilotQuota(parsed.quotaSnapshots),
      models: normalizeCopilotModels(parsed.models),
    };
  } catch {
    return null;
  }
}

export function writeCopilotCache(dataDir, payload = {}) {
  const dir = ensureDataDir(dataDir);
  const normalized = {
    updatedAt: payload.updatedAt || new Date().toISOString(),
    auth: normalizeCopilotAuth(payload.auth),
    quotaSnapshots: normalizeCopilotQuota(payload.quotaSnapshots),
    models: normalizeCopilotModels(payload.models),
  };
  writeAtomicJson(path.join(dir, COPILOT_MODELS_CACHE_FILE), normalized);
  return normalized;
}

const FALLBACK_COPILOT_MODELS = Object.freeze([
  Object.freeze({
    id: 'auto',
    name: 'Auto',
    vendor: 'GitHub Copilot',
    category: 'auto',
    reasoningSupported: false,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: null,
    billing: {},
  }),
]);

export function readCopilotCatalog(dataDir, copilotHome) {
  const localCfg = readCopilotLocalConfig(copilotHome);
  const cache = readCopilotCache(dataDir);
  const rawModels = cache?.models?.length ? cache.models : [...FALLBACK_COPILOT_MODELS];
  const nowMs = Date.now();
  const models = rawModels.map((model) => ({
    ...model,
    pricing: resolveCopilotModelPricing(model, nowMs),
  }));
  return {
    copilotHome: localCfg.copilotHome,
    cached: Boolean(cache?.models?.length),
    updatedAt: cache?.updatedAt || null,
    pricingDocsUrl: COPILOT_PRICING_DOCS_URL,
    models,
  };
}

function emptyTokenTotals() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
}

export function parseCopilotUsagePayload(raw, { fallbackModel = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const nanoAiu = Number.isFinite(Number(raw.totalNanoAiu)) ? Math.max(0, Number(raw.totalNanoAiu)) : 0;
  const aiCredits = Number((nanoAiu / NANO_AIU_PER_CREDIT).toFixed(6));
  const premiumRequests = Number.isFinite(Number(raw.totalPremiumRequestCost))
    ? Math.max(0, Number(raw.totalPremiumRequestCost))
    : 0;

  const tokens = emptyTokenTotals();
  const modelsUsed = [];
  if (raw.modelMetrics && typeof raw.modelMetrics === 'object' && !Array.isArray(raw.modelMetrics)) {
    for (const [modelId, entry] of Object.entries(raw.modelMetrics)) {
      if (modelId && !modelsUsed.includes(modelId)) modelsUsed.push(modelId);
      const usage = entry?.usage;
      if (usage && typeof usage === 'object') {
        tokens.input += Number.isFinite(Number(usage.inputTokens)) ? Number(usage.inputTokens) : 0;
        tokens.output += Number.isFinite(Number(usage.outputTokens)) ? Number(usage.outputTokens) : 0;
        tokens.cacheRead += Number.isFinite(Number(usage.cacheReadTokens)) ? Number(usage.cacheReadTokens) : 0;
        tokens.cacheWrite += Number.isFinite(Number(usage.cacheWriteTokens)) ? Number(usage.cacheWriteTokens) : 0;
        tokens.reasoning += Number.isFinite(Number(usage.reasoningTokens)) ? Number(usage.reasoningTokens) : 0;
      }
    }
  }

  const currentModel = typeof raw.currentModel === 'string' && raw.currentModel.trim()
    ? raw.currentModel.trim()
    : (modelsUsed[0] || (typeof fallbackModel === 'string' && fallbackModel.trim() ? fallbackModel.trim() : null));
  if (currentModel && !modelsUsed.includes(currentModel)) {
    modelsUsed.unshift(currentModel);
  }

  return {
    nanoAiu,
    aiCredits,
    premiumRequests,
    currentModel,
    modelsUsed,
    tokens,
    timestamp: typeof raw.sessionStartTime === 'string' && raw.sessionStartTime.trim()
      ? raw.sessionStartTime.trim()
      : new Date().toISOString(),
  };
}

function readRawCopilotLedger(dataDir) {
  const dir = ensureDataDir(dataDir);
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, COPILOT_USAGE_LEDGER_FILE), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

export function recordCopilotUsage(dataDir, rawUsage, { fallbackModel = null, now = new Date() } = {}) {
  const parsed = parseCopilotUsagePayload(rawUsage, { fallbackModel });
  if (!parsed) return null;

  const dir = ensureDataDir(dataDir);
  const today = formatLocalDate(now);
  const existing = readRawCopilotLedger(dir);
  const sameDay = existing?.date === today;

  const prevNanoAiu = sameDay && Number.isFinite(Number(existing?.todayNanoAiu)) ? Number(existing.todayNanoAiu) : 0;
  const prevPremium = sameDay && Number.isFinite(Number(existing?.todayPremiumRequests))
    ? Number(existing.todayPremiumRequests)
    : 0;
  const prevRuns = sameDay && Number.isFinite(Number(existing?.todayRuns)) ? Number(existing.todayRuns) : 0;
  const prevTokens = sameDay && existing?.todayTokens && typeof existing.todayTokens === 'object'
    ? existing.todayTokens
    : emptyTokenTotals();

  const todayNanoAiu = prevNanoAiu + parsed.nanoAiu;
  const todayAiCredits = Number((todayNanoAiu / NANO_AIU_PER_CREDIT).toFixed(6));
  const todayPremiumRequests = Number((prevPremium + parsed.premiumRequests).toFixed(4));
  const todayRuns = prevRuns + 1;
  const todayTokens = {
    input: (Number(prevTokens.input) || 0) + parsed.tokens.input,
    output: (Number(prevTokens.output) || 0) + parsed.tokens.output,
    cacheRead: (Number(prevTokens.cacheRead) || 0) + parsed.tokens.cacheRead,
    cacheWrite: (Number(prevTokens.cacheWrite) || 0) + parsed.tokens.cacheWrite,
    reasoning: (Number(prevTokens.reasoning) || 0) + parsed.tokens.reasoning,
  };

  const prevRecent = Array.isArray(existing?.recentModels) ? existing.recentModels.filter((m) => typeof m === 'string' && m.trim()) : [];
  const recentModels = [...new Set([...parsed.modelsUsed, ...prevRecent])].slice(0, 10);
  const prevEvents = Array.isArray(existing?.events) ? existing.events : [];
  const event = {
    timestamp: parsed.timestamp,
    date: today,
    model: parsed.currentModel,
    nanoAiu: parsed.nanoAiu,
    aiCredits: parsed.aiCredits,
    premiumRequests: parsed.premiumRequests,
    tokens: parsed.tokens,
  };
  const events = [...prevEvents, event].slice(-50);

  const ledger = {
    date: today,
    updatedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    todayNanoAiu,
    todayAiCredits,
    todayPremiumRequests,
    todayRuns,
    todayTokens,
    recentModels,
    events,
  };
  writeAtomicJson(path.join(dir, COPILOT_USAGE_LEDGER_FILE), ledger);
  return ledger;
}

export function recordCopilotUsageFromFile(dataDir, usageFilePath, options = {}) {
  if (!usageFilePath || !fs.existsSync(usageFilePath)) return null;
  const raw = JSON.parse(fs.readFileSync(usageFilePath, 'utf8').replace(/^\uFEFF/, ''));
  return recordCopilotUsage(dataDir, raw, options);
}

export function readCopilotUsage(dataDir, { copilotHome, now = new Date() } = {}) {
  const dir = ensureDataDir(dataDir);
  const localCfg = readCopilotLocalConfig(copilotHome);
  const cache = readCopilotCache(dir);
  const ledger = readRawCopilotLedger(dir);
  const today = formatLocalDate(now);
  const sameDay = ledger?.date === today;

  const todayNanoAiu = sameDay && Number.isFinite(Number(ledger?.todayNanoAiu)) ? Number(ledger.todayNanoAiu) : 0;
  const todayAiCredits = sameDay && Number.isFinite(Number(ledger?.todayAiCredits))
    ? Number(ledger.todayAiCredits)
    : Number((todayNanoAiu / NANO_AIU_PER_CREDIT).toFixed(6));
  const todayPremiumRequests = sameDay && Number.isFinite(Number(ledger?.todayPremiumRequests))
    ? Number(ledger.todayPremiumRequests)
    : 0;
  const todayRuns = sameDay && Number.isFinite(Number(ledger?.todayRuns)) ? Number(ledger.todayRuns) : 0;
  const todayTokens = sameDay && ledger?.todayTokens && typeof ledger.todayTokens === 'object'
    ? {
        input: Number(ledger.todayTokens.input) || 0,
        output: Number(ledger.todayTokens.output) || 0,
        cacheRead: Number(ledger.todayTokens.cacheRead) || 0,
        cacheWrite: Number(ledger.todayTokens.cacheWrite) || 0,
        reasoning: Number(ledger.todayTokens.reasoning) || 0,
      }
    : emptyTokenTotals();
  const recentModels = Array.isArray(ledger?.recentModels)
    ? ledger.recentModels.filter((m) => typeof m === 'string' && m.trim()).slice(0, 10)
    : [];

  return {
    available: Boolean(cache?.quotaSnapshots || ledger || localCfg.auth),
    source: cache?.quotaSnapshots ? 'local-cache' : 'local-ledger',
    updatedAt: cache?.updatedAt || ledger?.updatedAt || null,
    auth: cache?.auth || localCfg.auth || null,
    quotaSnapshots: cache?.quotaSnapshots || null,
    ledgerDate: typeof ledger?.date === 'string' ? ledger.date : null,
    todayNanoAiu,
    todayAiCredits,
    todayPremiumRequests,
    todayRuns,
    todayTokens,
    recentModels,
    warning: null,
  };
}

export async function queryCopilotLiveViaRpc({ copilotBin, copilotHome, timeoutMs = LIVE_RPC_TIMEOUT_MS } = {}) {
  const exe = copilotBin || findCopilotBinary();
  if (!exe || !isCliFile(exe)) {
    throw new Error('未找到本机 copilot.exe');
  }

  return new Promise((resolve, reject) => {
    const env = resolveWindowsProxyEnv(process.env);
    if (copilotHome) env.COPILOT_HOME = resolveCopilotHome(copilotHome);

    const child = spawnCliProcess(exe, ['--headless', '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });

    let settled = false;
    let rawBuf = Buffer.alloc(0);
    const pending = new Map();

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const { reject: rej } of pending.values()) {
        rej(err || new Error('RPC 连接已关闭'));
      }
      pending.clear();
      killChildProcessTree(child);
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error(`Copilot 实时查询超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.on('error', (err) => finish(err));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`copilot --headless 提前退出（code=${code}）`));
    });

    child.stdout.on('data', (chunk) => {
      rawBuf = Buffer.concat([rawBuf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      const { messages, remainder } = parseLspFrames(rawBuf);
      rawBuf = remainder;
      for (const msg of messages) {
        if (msg && msg.id != null && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || `RPC 错误 (${msg.error.code ?? 'unknown'})`));
          else entry.resolve(msg.result);
        }
      }
    });

    const request = (id, method, params = {}) => new Promise((res, rej) => {
      if (settled || !child.stdin.writable) {
        rej(new Error('Copilot RPC 通道不可写'));
        return;
      }
      pending.set(id, { resolve: res, reject: rej });
      child.stdin.write(encodeLspMessage({ jsonrpc: '2.0', id, method, params }));
    });

    (async () => {
      try {
        const [authRes, quotaRes, modelsRes] = await Promise.allSettled([
          request(1, 'auth.getStatus', {}),
          request(2, 'account.getQuota', {}),
          request(3, 'models.list', {}),
        ]);
        const auth = authRes.status === 'fulfilled' ? authRes.value : null;
        const quota = quotaRes.status === 'fulfilled' ? quotaRes.value : null;
        const models = modelsRes.status === 'fulfilled' ? modelsRes.value : null;
        if (!auth && !quota && !models) {
          const reason = authRes.reason || quotaRes.reason || modelsRes.reason;
          finish(reason instanceof Error ? reason : new Error('Copilot RPC 未返回有效数据'));
          return;
        }
        finish(null, { auth, quota, models });
      } catch (err) {
        finish(err);
      }
    })();
  });
}

export async function refreshCopilotState(dataDir, { copilotHome, copilotBin, timeoutMs } = {}) {
  const dir = ensureDataDir(dataDir);
  const previous = copilotRefreshByDir.get(dir);
  if (previous?.inFlight) {
    return {
      catalog: readCopilotCatalog(dir, copilotHome),
      usage: { ...readCopilotUsage(dir, { copilotHome }), warning: 'Copilot 模型与额度正在刷新，暂显示本地缓存。' },
    };
  }
  const now = Date.now();
  if (previous?.retryAt > now) {
    const seconds = Math.ceil((previous.retryAt - now) / 1000);
    return {
      catalog: readCopilotCatalog(dir, copilotHome),
      usage: { ...readCopilotUsage(dir, { copilotHome }), warning: `实时刷新冷却中（${seconds} 秒后可再次刷新），当前展示本地缓存。` },
    };
  }

  copilotRefreshByDir.set(dir, { inFlight: true });
  let succeeded = false;
  try {
    const raw = await queryCopilotLiveViaRpc({ copilotBin, copilotHome, timeoutMs });
    const prevCache = readCopilotCache(dir);
    const models = normalizeCopilotModels(raw.models);
    const auth = normalizeCopilotAuth(raw.auth) || prevCache?.auth || null;
    const quotaSnapshots = normalizeCopilotQuota(raw.quota) || prevCache?.quotaSnapshots || null;
    const updatedAt = new Date().toISOString();

    writeCopilotCache(dir, {
      updatedAt,
      auth,
      quotaSnapshots,
      models: models.length ? models : (prevCache?.models || []),
    });
    succeeded = true;

    return {
      catalog: readCopilotCatalog(dir, copilotHome),
      usage: {
        ...readCopilotUsage(dir, { copilotHome }),
        source: 'live-rpc',
        updatedAt,
        warning: null,
      },
    };
  } catch (err) {
    return {
      catalog: readCopilotCatalog(dir, copilotHome),
      usage: {
        ...readCopilotUsage(dir, { copilotHome }),
        warning: `Copilot 实时刷新失败（${err.message}），已回退至本地缓存与账本。`,
      },
    };
  } finally {
    const cooldown = succeeded ? COPILOT_REFRESH_COOLDOWN_MS : COPILOT_ERROR_COOLDOWN_MS;
    copilotRefreshByDir.set(dir, { retryAt: Date.now() + cooldown });
  }
}

function readOrInitializeSettings(dataDir, availability) {
  const file = path.join(dataDir, 'settings.json');
  const codexInstalled = Boolean(availability?.codex?.installed);
  const dshInstalled = Boolean(availability?.dsh?.installed);
  const hasCopilotFlag = typeof availability?.copilot?.installed === 'boolean';
  const copilotInstalled = hasCopilotFlag ? availability.copilot.installed : true;
  const states = hasCopilotFlag ? [codexInstalled, dshInstalled, copilotInstalled] : [codexInstalled, dshInstalled];
  const mixed = states.some(Boolean) && states.some((v) => !v);
  if (mixed && !fs.existsSync(file)) {
    const settings = sanitizeSettings({
      enabled: codexInstalled,
      dsh: { enabled: dshInstalled },
      ...(hasCopilotFlag ? { copilot: { enabled: copilotInstalled } } : {}),
      theme: DEFAULT_SETTINGS.theme,
      agentPriority: DEFAULT_AGENT_PRIORITY,
    });
    try {
      fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' });
      return settings;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return readSettings(dataDir);
}

export async function getDashboardState(dataDir, {
  refreshQuota = false, refreshDshBalance = false, refreshCopilot = false, codexHome, dshHome, copilotHome, availability,
} = {}) {
  const resolvedDataDir = ensureDataDir(dataDir);
  const resolvedCodexHome = resolveCodexHome(codexHome);
  const resolvedAvailability = availability || detectAgentAvailability({
    codexHome: resolvedCodexHome,
    dshHome,
    copilotHome,
  });
  const settings = readOrInitializeSettings(resolvedDataDir, resolvedAvailability);
  const models = readModelsCatalog(resolvedCodexHome);
  const globalRaw = readGlobalConfig(resolvedCodexHome);
  const globalConfig = {
    ...globalRaw,
    inSync:
      globalRaw.exists &&
      globalRaw.model === settings.model &&
      globalRaw.reasoningEffort === settings.reasoningEffort &&
      (globalRaw.serviceTier === null || globalRaw.fastMode === settings.fastMode),
  };
  const [quota, liveDshUsage, liveCopilot] = await Promise.all([
    readCodexQuota(resolvedCodexHome, { refreshLive: refreshQuota, dataDir: resolvedDataDir }),
    refreshDshBalance ? refreshDshUsage(dshHome, resolvedDataDir) : null,
    refreshCopilot ? refreshCopilotState(resolvedDataDir, { copilotHome }) : null,
  ]);
  const bannerDataUrl = readBannerDataUrl(resolvedDataDir);

  return {
    settings: { ...settings, theme: settings.theme, agentPriority: settings.agentPriority },
    availability: resolvedAvailability,
    dshCatalog: readDshCatalog(dshHome),
    dshUsage: liveDshUsage ?? readDshUsage(dshHome, resolvedDataDir),
    copilotCatalog: liveCopilot?.catalog ?? readCopilotCatalog(resolvedDataDir, copilotHome),
    copilotUsage: liveCopilot?.usage ?? readCopilotUsage(resolvedDataDir, { copilotHome }),
    globalConfig,
    models,
    quota,
    codexResetNotice: readCodexResetNotice(resolvedDataDir),
    bannerDataUrl,
    bannerPosition: readBannerPosition(resolvedDataDir),
    codexHome: resolvedCodexHome,
    dataDir: resolvedDataDir,
    serverTime: new Date().toISOString(),
  };
}
