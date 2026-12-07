import { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const app = new App({ name: 'antigravity-agent-desk-board', version: '1.4.0' }, {});
const POLL_INTERVAL_MS = 2000;
const PAGE_SIZE = 10;
const SVG_NS = 'http://www.w3.org/2000/svg';
const THEMES = new Set(['fuling', 'hanazuki', 'ink']);
const SCOPE_LABELS = { conversation: '当前对话', project: '按项目', all: '全部工作区' };
const AGENT_NAMES = { copilot: 'Copilot', codex: 'Codex', dsh: 'DSH' };
const DEFAULT_AGENT_PRIORITY = ['copilot', 'codex', 'dsh'];
const RANK_NUMBERS = ['①', '②', '③'];
const RANK_LABELS = ['① 主力', '② 次选', '③ 辅助'];
const DOC_LABELS = { prompt: '任务单', output: '回执' };
const auxPaneResultSchema = z.object({ isError: z.boolean().optional() }).passthrough();
const ERROR_STATUSES = new Set(['failed', 'timeout', 'aborted']);
const STATUS_LABELS = {
  running: '运行中',
  done: '完成',
  failed: '失败',
  timeout: '已超时',
  aborted: '已终止',
  disabled: '已停用',
};
const TIMEOUT_LABELS = new Map([
  ['idle_timeout', '静默超时'],
  ['idle_grace_exhausted', '宽限耗尽'],
  ['total_timeout', '总时长超时'],
]);
const MEMBER_AVATARS = {
  master: '主',
  copilot: 'CP',
  dsh: 'DS',
  codex: 'CX',
};

let board = null;
let connected = false;
let inFlight = false;
let queuedRefresh = false;
let queuedRefreshNotify = false;
let pollTimer = null;
let elapsedTimer = null;
let clearResetTimer = null;
let toastTimer = null;
let savedTheme = null;
let hostTheme = 'fuling';
let pendingTheme = null;
let savedPriority = DEFAULT_AGENT_PRIORITY;
let pendingPriority = null;
let settingsWrites = Promise.resolve();
let draggedAgentId = '';
let boardRevision = 0;
let scope = 'conversation';
let scopeLoading = false;
const scopeTargets = { conversation: '', project: '' };
let selectedMemberId = '';
let feedFilter = 'all';
let currentPage = 1;
let renderedFeed = '';
let documentRequestId = 0;
const expandedMessageIds = new Set();

const $ = (id) => document.getElementById(id);

function makeElement(tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function makeSvgElement(tagName, attributes = {}) {
  const node = document.createElementNS(SVG_NS, tagName);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, String(value));
  }
  return node;
}

function shortWorkDir(value) {
  const path = typeof value === 'string' ? value.trim() : '';
  if (!path) return '全部工作区';
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.slice(-2).join('/') || path;
}

function formatClock(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '--:--:--';
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function isToday(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  const now = new Date();
  return date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
}

function formatMessageTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '--:--:--';
  if (isToday(date)) return formatClock(date);
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatFullLocalDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${formatClock(date)}`;
}

function formatElapsed(startedAt) {
  const startMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startMs)) return '--:--';
  const totalSeconds = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs)) return '--';
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))}ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

function showToast(message) {
  const toast = $('toast');
  if (!toast || !message) return;
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add('is-visible');
  toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2600);
}

function toolErrorText(result) {
  const contentText = Array.isArray(result?.content)
    ? result.content.map((item) => item?.text).filter(Boolean).join(' ')
    : '';
  return result?.structuredContent?.message || contentText || '操作失败';
}

async function callTool(name, args = {}) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result?.isError) throw new Error(toolErrorText(result));
  return result?.structuredContent ?? null;
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme === 'ink' ? 'dark' : 'light';
  document.querySelectorAll('.theme-pill[data-theme-choice]').forEach((button) => {
    const active = button.dataset.themeChoice === theme;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function syncHostTheme(context) {
  if (!context?.theme) return;
  hostTheme = context.theme === 'dark' ? 'ink' : 'fuling';
  if (!savedTheme && !pendingTheme) setTheme(hostTheme);
}

function saveTheme(theme) {
  if (!THEMES.has(theme) || theme === (pendingTheme?.theme ?? savedTheme)) return;
  const change = { theme };
  pendingTheme = change;
  setTheme(theme);
  settingsWrites = settingsWrites.then(async () => {
    try {
      const result = await callTool('desk_set_theme', { theme });
      if (!THEMES.has(result?.theme)) throw new Error('服务端未确认主题');
      savedTheme = result.theme;
    } catch (error) {
      if (pendingTheme === change) showToast(`主题保存失败：${error.message}`);
    } finally {
      if (pendingTheme === change) {
        pendingTheme = null;
        boardRevision += 1;
        setTheme(savedTheme ?? hostTheme);
        void refreshBoard();
      }
    }
  });
}

function isBoardPayload(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && (Array.isArray(value.members) || Array.isArray(value.messages) || value.graph),
  );
}

function selectMember(memberId) {
  selectedMemberId = selectedMemberId === memberId ? '' : memberId;
  currentPage = 1;
  renderSelectionState();
  renderMessages();
}

function renderSelectionState() {
  document.querySelectorAll('.member-card[data-member-id]').forEach((card) => {
    card.classList.toggle('is-selected', card.dataset.memberId === selectedMemberId);
    card.setAttribute('aria-pressed', String(card.dataset.memberId === selectedMemberId));
  });
  document.querySelectorAll('.graph-node[data-member-id]').forEach((node) => {
    node.classList.toggle('is-selected', node.dataset.memberId === selectedMemberId);
    node.setAttribute('aria-pressed', String(node.dataset.memberId === selectedMemberId));
  });

  const member = board?.members?.find((item) => item.id === selectedMemberId);
  $('graphFilterHint').textContent = member ? `仅看 ${member.label}` : '全部协作关系';
  $('btnClearFilter').hidden = !selectedMemberId;
}

function boardFilters() {
  return {
    scope,
    conversationId: scope === 'conversation' ? scopeTargets.conversation : '',
    project: scope === 'project' ? scopeTargets.project : '',
  };
}

function projectLabel(project, projects) {
  const sameName = projects.filter((item) => item.name === project.name);
  if (sameName.length === 1) return project.name;
  const folders = project.path.split(/[\\/]+/).filter(Boolean);
  for (let depth = 2; depth <= folders.length; depth += 1) {
    const suffix = folders.slice(-depth).join('/');
    if (sameName.every((item) => item === project
      || item.path.split(/[\\/]+/).filter(Boolean).slice(-depth).join('/') !== suffix)) {
      return suffix;
    }
  }
  return project.path;
}

function renderScopeControls() {
  document.querySelectorAll('[data-scope]').forEach((button) => {
    const active = button.dataset.scope === scope;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  const select = $('scopeTargetSelect');
  const conversations = board?.conversations ?? [];
  const projects = board?.projects ?? [];
  select.hidden = scope === 'all' || (scope === 'conversation' && conversations.length <= 1);
  if (select.hidden) return;

  const choices = scope === 'conversation'
    ? conversations.map(({ id, shortId, runCount, workDir }) => ({
      value: id,
      label: `${id === scopeTargets.conversation ? '当前对话' : '对话'} · ${shortId || id.slice(0, 8)} (${runCount}条)`,
      title: workDir ? `${id} · ${workDir}` : id,
    }))
    : projects.map((project) => ({
      value: project.path, label: projectLabel(project, projects), title: project.path,
    }));
  if (!choices.length) choices.push({ value: '', label: '暂无项目', title: '' });

  const optionKey = JSON.stringify(choices);
  if (select.dataset.optionKey !== optionKey) {
    select.replaceChildren(...choices.map(({ value, label, title }) => {
      const option = makeElement('option', '', label);
      option.value = value;
      option.title = title;
      return option;
    }));
    select.dataset.optionKey = optionKey;
  }
  select.disabled = !choices[0].value;
  select.value = scopeTargets[scope] || choices[0].value;
  select.title = select.selectedOptions[0]?.title ?? '';
  select.setAttribute('aria-label', scope === 'conversation' ? '选择对话' : '选择项目');
}

function changeScope(nextScope, target = scopeTargets[nextScope]) {
  if (scope === nextScope && scopeTargets[scope] === target) return;
  scope = nextScope;
  if (scope !== 'all') scopeTargets[scope] = target;
  boardRevision += 1;
  scopeLoading = true;
  currentPage = 1;
  selectedMemberId = '';
  renderToolbar();
  renderSelectionState();
  renderMessages();
  void refreshBoard();
}

function renderToolbar() {
  const activeCount = Number(board?.activeCount) || 0;
  const badge = $('activeCountBadge');
  badge.classList.toggle('is-active', activeCount > 0);
  const dot = badge.querySelector('.status-dot');
  if (dot) dot.style.animationPlayState = activeCount > 0 ? 'running' : 'paused';
  const text = badge.querySelector('.active-count-text');
  if (text) text.textContent = `${activeCount} 个运行中`;

  renderScopeControls();
  const totalRuns = Number(board?.totalRuns) || 0;
  const syncedAt = board?.generatedAt ? formatClock(board.generatedAt) : '--:--:--';
  let scopeLabel = SCOPE_LABELS[scope];
  if (scope === 'project' && scopeTargets.project) {
    scopeLabel = `项目 · ${shortWorkDir(scopeTargets.project)}`;
  } else if (scope === 'conversation' && scopeTargets.conversation) {
    scopeLabel = `当前对话 · ${scopeTargets.conversation.slice(0, 8)}`;
  }
  const meta = $('boardMeta');
  meta.replaceChildren(
    makeElement('span', '', `最近同步 ${syncedAt}`),
    makeElement('span', '', '·'),
    makeElement('span', '', scopeLabel),
    makeElement('span', '', '·'),
    makeElement('span', '', scopeLoading ? '正在切换…' : `共 ${totalRuns} 项任务`),
  );
  if (!scopeLoading && scope === 'conversation' && board?.scopeFallback === 'recent-project') {
    meta.append(makeElement('span', 'scope-fallback', '当前对话暂无记录，暂显示最近项目'));
  } else if (!scopeLoading && scope === 'conversation' && board?.scopeFallback === 'all' && totalRuns > 0) {
    meta.append(makeElement('span', 'scope-fallback', '当前对话暂无记录，暂显示全部工作区'));
  }
  $('todayDoneSummary').textContent = `今日完成 ${Number(board?.todayDoneCount) || 0} 项`;
}

function masterModelLabel() {
  const activeCount = Number(board?.activeCount) || 0;
  if (activeCount > 0) return `调度中 · ${activeCount} 路并发`;
  const latestDispatch = (Array.isArray(board?.messages) ? board.messages : [])
    .find((message) => message.kind === 'dispatch');
  if (latestDispatch) return `最近派发 → ${latestDispatch.to || '子代理'}`;
  return '3 个子代理待命';
}

function createEmptyState(title, detail) {
  const empty = makeElement('div', 'empty-state');
  empty.append(makeElement('span', 'empty-state-icon', '◇'));
  const paragraph = makeElement('p', '', title);
  paragraph.setAttribute('aria-hidden', 'false');
  empty.append(paragraph);
  if (detail) empty.append(makeElement('span', '', detail));
  return empty;
}

function memberStatusLabel(status) {
  if (status === 'working') return '运行中';
  if (status === 'error') return '最近异常';
  return '待命';
}

function runningStatusBadge(run) {
  const state = run.staleSuspected ? 'overdue' : run.livenessState;
  let style = 'running';
  let label = STATUS_LABELS.running;
  if (state === 'observing') {
    style = 'observing';
    label = '静默观察中';
  } else if (state === 'grace_active') {
    style = 'grace-active';
    label = '探针活跃·宽限中';
  } else if (state === 'overdue') {
    style = 'overdue';
    label = '超期待确认';
  }
  const badge = makeElement('span', `status-badge status-${style}`, label);
  if (run.livenessDetail) badge.title = run.livenessDetail;
  return badge;
}

function agentPriority() {
  return pendingPriority ?? savedPriority;
}

function isAgentPriority(value) {
  return Array.isArray(value) && value.length === 3 && new Set(value).size === 3
    && value.every((agent) => Object.hasOwn(AGENT_NAMES, agent));
}

function orderedMembers(members) {
  const byId = new Map((members ?? []).map((member) => [member.id, member]));
  return ['master', ...agentPriority()].map((id) => byId.get(id)).filter(Boolean);
}

function renderMembers() {
  const grid = $('membersGrid');
  const members = orderedMembers(board?.members);
  if (members.length === 0) {
    grid.replaceChildren(createEmptyState('暂无成员运行记录'));
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const member of members) {
    const rank = agentPriority().indexOf(member.id);
    const card = makeElement('article', `member-card is-${member.status || 'idle'}`);
    card.dataset.memberId = member.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-pressed', 'false');
    card.setAttribute('aria-label', `${member.label || member.name}，${memberStatusLabel(member.status)}`);
    card.addEventListener('click', () => selectMember(member.id));
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectMember(member.id);
      }
    });

    const header = makeElement('div', 'member-header');
    const identity = makeElement('div', 'member-identity');
    identity.style.display = 'flex';
    identity.style.alignItems = 'center';
    identity.style.gap = '7px';
    const avatar = makeElement('span', 'member-avatar', MEMBER_AVATARS[member.id] || member.name?.slice(0, 1) || '?');
    const details = makeElement('div', 'member-details');
    details.append(
      makeElement('span', 'member-name', member.label || member.name || '未知成员'),
      makeElement('span', 'member-role', `${member.role || '成员'} · ${memberStatusLabel(member.status)}`),
    );
    identity.append(avatar, details);
    const statusDot = makeElement('span', 'member-status');
    statusDot.setAttribute('aria-label', memberStatusLabel(member.status));
    const indicators = makeElement('div', 'member-indicators');
    if (rank !== -1) {
      const badge = makeElement('span', `member-rank rank-${rank + 1}`, RANK_NUMBERS[rank]);
      badge.title = RANK_LABELS[rank];
      indicators.append(badge);
    }
    indicators.append(statusDot);
    header.append(identity, indicators);

    const modelText = member.id === 'master'
      ? masterModelLabel()
      : (member.lastModel || '未调用');
    const modelLine = makeElement('div', 'member-model member-path', modelText);
    modelLine.title = modelText;
    const footer = makeElement('div', 'member-footer');
    footer.append(
      makeElement('span', '', `今日 ${Number(member.todayDoneCount) || 0} 项`),
      makeElement('span', '', `总计 ${Number(member.totalCount) || 0} 次`),
    );
    card.append(header, modelLine, footer);

    const activeRuns = Array.isArray(member.activeRuns) ? member.activeRuns : [];
    if (member.id !== 'master' && activeRuns.length > 0) {
      const runs = makeElement('div', 'active-runs-list');
      runs.style.marginTop = '8px';
      runs.style.display = 'grid';
      runs.style.gap = '6px';
      for (const run of activeRuns) {
        const row = makeElement('div', 'member-active-run');
        row.style.minWidth = '0';
        row.style.paddingTop = '5px';
        row.style.borderTop = '1px solid var(--border-subtle)';

        const topLine = makeElement('div', 'member-footer');
        topLine.style.marginTop = '0';
        const model = makeElement('span', 'member-active-runs', run.model || '未指定模型');
        model.title = run.model || '未指定模型';
        const elapsed = makeElement('span', '', formatElapsed(run.startedAt));
        elapsed.dataset.startedAt = run.startedAt || '';
        elapsed.setAttribute('aria-label', '运行耗时');
        const stop = makeElement('button', 'run-stop-btn', '停止');
        stop.type = 'button';
        stop.dataset.runId = run.runId || '';
        stop.addEventListener('click', async (event) => {
          event.stopPropagation();
          await stopRun(stop, run);
        });
        stop.addEventListener('keydown', (event) => event.stopPropagation());
        topLine.append(model, elapsed, stop);

        const summary = makeElement('div', 'member-path', run.promptSummary || '处理中');
        summary.title = run.promptSummary || '';
        const detail = makeElement('div', 'member-run-detail');
        detail.append(runningStatusBadge(run), summary);
        row.append(topLine, detail);
        runs.append(row);
      }
      card.append(runs);
    }
    fragment.append(card);
  }
  grid.replaceChildren(fragment);
}

function edgeControlPoints(from, to) {
  const dx = to.x - from.x;
  return {
    start: { x: from.x, y: from.y + from.height / 2 },
    control: { x: from.x + dx * 0.5, y: 76 },
    end: { x: to.x, y: to.y - to.height / 2 },
  };
}

function quadraticMidpoint(points) {
  return {
    x: points.start.x * 0.25 + points.control.x * 0.5 + points.end.x * 0.25,
    y: points.start.y * 0.25 + points.control.y * 0.5 + points.end.y * 0.25,
  };
}

function renderGraph() {
  const svg = $('collabGraph');
  Array.from(svg.children)
    .filter((child) => child.tagName.toLowerCase() !== 'defs')
    .forEach((child) => child.remove());

  const graph = board?.graph && typeof board.graph === 'object' ? board.graph : {};
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  const nodes = orderedMembers(graph.nodes);
  const priority = agentPriority();
  const positions = {
    master: { x: 190, y: 26, width: 104, height: 30 },
    ...Object.fromEntries(priority.map((id, index) => [
      id, { x: 380 * (index + 0.5) / 3, y: 119, width: 96, height: 30 },
    ])),
  };
  const edgesLayer = makeSvgElement('g', { class: 'graph-edges' });
  const nodesLayer = makeSvgElement('g', { class: 'graph-nodes' });

  for (const edge of edges) {
    const from = positions[edge.from];
    const to = positions[edge.to];
    if (!from || !to) continue;
    const points = edgeControlPoints(from, to);
    const active = Boolean(edge.active);
    const path = makeSvgElement('path', {
      class: `edge-path${active ? ' is-active' : ''}`,
      d: `M ${points.start.x} ${points.start.y} Q ${points.control.x} ${points.control.y} ${points.end.x} ${points.end.y}`,
      'marker-end': 'url(#edgeArrow)',
    });
    edgesLayer.append(path);

    const midpoint = quadraticMidpoint(points);
    const label = String(Number(edge.totalCount) || 0);
    const width = Math.max(22, label.length * 6 + 10);
    const labelGroup = makeSvgElement('g', { 'aria-label': `协作次数 ${label}` });
    labelGroup.append(makeSvgElement('rect', {
      x: midpoint.x - width / 2,
      y: midpoint.y - 7,
      width,
      height: 14,
      rx: 7,
      fill: 'var(--bg-card)',
      stroke: 'var(--border-subtle)',
    }));
    const countText = makeSvgElement('text', {
      x: midpoint.x,
      y: midpoint.y + 3,
      'text-anchor': 'middle',
      fill: active ? 'var(--plum-700)' : 'var(--text-muted)',
      'font-size': 8,
    });
    countText.textContent = label;
    labelGroup.append(countText);
    edgesLayer.append(labelGroup);
  }

  for (const member of nodes) {
    const position = positions[member.id];
    const rank = priority.indexOf(member.id);
    const group = makeSvgElement('g', {
      class: `graph-node${rank === 0 ? ' is-primary' : ''}${Number(member.activeCount) > 0 ? ' is-running' : ''}`,
      transform: `translate(${position.x} ${position.y})`,
      tabindex: 0,
      role: 'button',
      'aria-label': [member.label || member.name, RANK_LABELS[rank], memberStatusLabel(member.status)].filter(Boolean).join('，'),
      'aria-pressed': 'false',
    });
    group.dataset.memberId = member.id;
    group.addEventListener('click', () => selectMember(member.id));
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectMember(member.id);
      }
    });
    const width = position.width;
    const height = position.height;
    group.append(makeSvgElement('rect', {
      class: 'node-capsule',
      x: -width / 2,
      y: -height / 2,
      width,
      height,
      rx: 14,
      ry: 14,
    }));

    const activeCount = Number(member.activeCount) || 0;
    if (activeCount > 0) {
      group.append(makeSvgElement('rect', {
        class: 'node-pulse',
        x: -width / 2,
        y: -height / 2,
        width,
        height,
        rx: 14,
        ry: 14,
      }));
    }

    const shortLabel = member.id === 'master'
      ? '@主控'
      : `@${(member.name || member.label || '?').replace('@', '')}`;
    const name = makeSvgElement('text', {
      class: 'node-label',
      x: activeCount > 0 ? 3 : 5,
      y: 3.5,
      'text-anchor': 'middle',
    });
    name.textContent = shortLabel;
    group.append(name);
    if (rank !== -1) {
      const rankText = makeSvgElement('text', {
        class: 'node-rank',
        x: 0,
        y: 29,
        'text-anchor': 'middle',
      });
      rankText.textContent = RANK_LABELS[rank];
      group.append(rankText);
    }

    const statusColor = member.status === 'working'
      ? 'var(--jade-500)'
      : (member.status === 'error' ? 'var(--rose-600)' : 'var(--text-muted)');
    const statusDot = makeSvgElement('circle', {
      class: 'node-status-dot',
      cx: -width / 2 + 13,
      cy: 0,
      r: 3.5,
    });
    statusDot.style.fill = statusColor;
    group.append(statusDot);

    if (activeCount > 0) {
      const badgeWidth = activeCount > 9 ? 24 : 19;
      group.append(makeSvgElement('rect', {
        class: 'node-concurrency-bg',
        x: width / 2 - badgeWidth + 2,
        y: -height / 2 - 5,
        width: badgeWidth,
        height: 14,
        rx: 7,
      }));
      const badgeText = makeSvgElement('text', {
        class: 'node-concurrency-text',
        x: width / 2 - badgeWidth / 2 + 2,
        y: -height / 2 + 5,
        'text-anchor': 'middle',
      });
      badgeText.textContent = `×${activeCount}`;
      group.append(badgeText);
    }
    nodesLayer.append(group);
  }

  svg.append(edgesLayer, nodesLayer);
  $('graphEmpty').hidden = nodes.length > 0 || edges.length > 0;
}

function renderAgentOrder() {
  renderMembers();
  renderGraph();
  renderPriorityOrder();
  renderSelectionState();
}

function savePriority(nextOrder) {
  const filters = boardFilters();
  pendingPriority = nextOrder;
  renderAgentOrder();
  settingsWrites = settingsWrites.then(async () => {
    try {
      const result = await callTool('desk_set_agent_priority', { priority: nextOrder, ...filters });
      if (!result?.ok || !isAgentPriority(result.agentPriority)) throw new Error('服务端未确认优先顺位');
      savedPriority = result.agentPriority;
      if (pendingPriority === nextOrder) {
        const summary = savedPriority.map((agent, index) => `${RANK_NUMBERS[index]} ${AGENT_NAMES[agent]}`).join(' → ');
        showToast(`已更新优先级：${summary}（已同步 AGENTS.md）`);
      }
    } catch (error) {
      if (pendingPriority === nextOrder) showToast(`优先顺位保存失败：${error.message}`);
    } finally {
      if (pendingPriority === nextOrder) {
        pendingPriority = null;
        boardRevision += 1;
        if (savedPriority.join() !== nextOrder.join()) renderAgentOrder();
        void refreshBoard();
      }
    }
  });
}

function moveAgent(agent, action) {
  const nextOrder = [...agentPriority()];
  const index = nextOrder.indexOf(agent);
  const target = action === 'top' ? 0 : index + (action === 'left' ? -1 : 1);
  if (index < 0 || target < 0 || target >= nextOrder.length || target === index) return;
  if (action === 'top') {
    nextOrder.splice(index, 1);
    nextOrder.unshift(agent);
  } else {
    [nextOrder[index], nextOrder[target]] = [nextOrder[target], nextOrder[index]];
  }
  savePriority(nextOrder);
  const chip = $('priorityOrder').querySelector(`[data-priority-agent="${agent}"]`);
  const button = chip.querySelector(`[data-move="${action}"]:enabled`) ?? chip.querySelector('button:enabled');
  button?.focus({ preventScroll: true });
}

function endPriorityDrag() {
  draggedAgentId = '';
  $('priorityOrder').querySelectorAll('.is-dragging, .is-drop-target').forEach((chip) => {
    chip.classList.remove('is-dragging', 'is-drop-target');
  });
}

function renderPriorityOrder() {
  const strip = $('priorityOrder');
  const priority = agentPriority();
  const orderKey = priority.join();
  if (draggedAgentId || strip.dataset.order === orderKey) return;
  strip.dataset.order = orderKey;
  strip.replaceChildren(...priority.map((agent, index) => {
    const name = AGENT_NAMES[agent];
    const chip = makeElement('div', `priority-chip rank-${index + 1}`);
    chip.dataset.priorityAgent = agent;
    chip.draggable = true;
    chip.title = `${name} · ${RANK_LABELS[index]}，可拖拽调整顺位`;
    chip.append(makeElement('span', 'priority-name', name));
    const actions = makeElement('div', 'priority-actions');
    const controls = [
      ['left', '←', '左移', index === 0],
      ['right', '→', '右移', index === priority.length - 1],
    ];
    if (index > 0) controls.push(['top', '★', '置顶', false]);
    for (const [action, symbol, label, disabled] of controls) {
      const button = makeElement('button', 'priority-btn', symbol);
      button.type = 'button';
      button.dataset.move = action;
      button.disabled = disabled;
      button.title = `${label} ${name}`;
      button.setAttribute('aria-label', button.title);
      button.addEventListener('click', () => moveAgent(agent, action));
      actions.append(button);
    }
    chip.append(actions);

    chip.addEventListener('dragstart', (event) => {
      if (!event.dataTransfer) return;
      draggedAgentId = agent;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', agent);
      chip.classList.add('is-dragging');
    });
    chip.addEventListener('dragover', (event) => {
      if (!draggedAgentId || draggedAgentId === agent) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      chip.classList.add('is-drop-target');
    });
    chip.addEventListener('dragleave', (event) => {
      if (!chip.contains(event.relatedTarget)) chip.classList.remove('is-drop-target');
    });
    chip.addEventListener('drop', (event) => {
      if (!draggedAgentId || draggedAgentId === agent) return;
      event.preventDefault();
      const nextOrder = [...agentPriority()];
      const target = nextOrder.indexOf(agent);
      nextOrder.splice(nextOrder.indexOf(draggedAgentId), 1);
      nextOrder.splice(target, 0, draggedAgentId);
      endPriorityDrag();
      savePriority(nextOrder);
    });
    chip.addEventListener('dragend', () => {
      endPriorityDrag();
      renderPriorityOrder();
    });
    return chip;
  }));
}

function filteredMessages() {
  const messages = Array.isArray(board?.messages) ? board.messages : [];
  return messages.filter((message) => {
    const memberMatch = !selectedMemberId || selectedMemberId === 'master'
      || message.agent === selectedMemberId;
    const statusMatch = feedFilter === 'all'
      || (feedFilter === 'running' && message.status === 'running')
      || (feedFilter === 'error' && ERROR_STATUSES.has(message.status));
    return memberMatch && statusMatch;
  });
}

function createMetaPill(text, className = '') {
  const pill = makeElement('span', `meta-pill${className ? ` ${className}` : ''}`, text);
  return pill;
}

function usageLabel(usage) {
  const credits = usage?.aiCredits;
  if (credits == null) return '';
  if (typeof credits === 'number' && Number.isFinite(credits)) return `${credits.toFixed(3)} AIC`;
  return String(credits);
}

function messageDocument(message, kind) {
  const isPrompt = kind === 'prompt';
  const uri = isPrompt ? message.promptFileUri : message.outputFileUri;
  const exists = isPrompt ? message.hasPromptDoc : message.hasOutputDoc;
  return { uri, available: exists ?? Boolean(uri) };
}

async function openMessageDocument(message, kind) {
  const requestId = ++documentRequestId;
  const label = DOC_LABELS[kind];
  const { uri, available } = messageDocument(message, kind);
  if (!available) {
    showToast('该历史记录生成于旧版本，未归档完整文档');
    return;
  }

  if (uri) {
    try {
      const result = await app.request({
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      }, auxPaneResultSchema);
      if (!result?.isError) {
        if (requestId === documentRequestId) showToast(`已在新副窗口打开${label}`);
        return;
      }
    } catch {
      // Hosts without the Antigravity file view can still use the document drawer.
    }
  }

  if (requestId !== documentRequestId) return;
  try {
    const result = await callTool('desk_read_run_doc', { runId: message.runId, kind });
    if (requestId !== documentRequestId) return;
    if (result?.code === 'DOC_NOT_FOUND' || result?.code === 'NOT_FOUND') {
      showToast('该历史记录生成于旧版本，未归档完整文档');
      return;
    }
    if (!result?.ok) throw new Error(result?.message || '服务端未返回文档');

    $('documentTitle').textContent = label;
    $('documentPath').textContent = result.filePath || '';
    $('documentContent').textContent = result.content ?? '';
    $('documentStatus').textContent = '';
    $('documentLimit').hidden = !result.truncated;
    $('btnCopyDocument').textContent = result.truncated ? '复制已读取内容' : '复制全文';
    const drawer = $('documentDrawer');
    if (!drawer.open) drawer.showModal();
    $('documentContent').scrollTop = 0;
  } catch (error) {
    if (requestId === documentRequestId) showToast(`读取${label}失败：${error.message}`);
  }
}

async function copyDocument() {
  const text = $('documentContent').textContent;
  const status = $('documentStatus');
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard permissions may be unavailable to an embedded app.
    const field = makeElement('textarea', 'sr-only');
    field.value = text;
    $('documentDrawer').append(field);
    field.select();
    try {
      if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
    } catch {
      status.textContent = '复制失败，可选择正文手动复制';
      return;
    } finally {
      field.remove();
      $('btnCopyDocument').focus();
    }
  }
  status.textContent = '已复制';
}

function renderMessage(message) {
  const kind = message.kind === 'reply' ? 'reply' : 'dispatch';
  const status = message.status || 'disabled';
  const card = makeElement('article', `msg-card kind-${kind}${kind === 'reply' ? ` reply-${status}` : ''}`);
  const header = makeElement('div', 'msg-header');
  const headerMain = makeElement('div', 'msg-header-main');
  if (kind === 'dispatch') headerMain.append(makeElement('span', 'kind-badge', '派发'));
  headerMain.append(makeElement('span', 'msg-author', `${message.from || '@主控'} → ${message.to || ''}`));
  const time = makeElement('time', 'msg-time', formatMessageTime(message.ts));
  if (message.ts) {
    time.dateTime = message.ts;
    time.title = formatFullLocalDate(message.ts);
  }
  header.append(headerMain, time);
  card.append(header);

  const summary = typeof message.summary === 'string' ? message.summary : '';
  const isExpanded = expandedMessageIds.has(message.id);
  const summaryNode = makeElement('p', `msg-summary${summary.length > 65 && !isExpanded ? ' clamped' : ''}`, summary);
  const primaryKind = kind === 'dispatch' ? 'prompt' : 'output';
  const secondaryKind = kind === 'dispatch' ? 'output' : 'prompt';
  card.classList.add('opens-document');
  summaryNode.title = `打开${DOC_LABELS[primaryKind]}`;
  if (!messageDocument(message, primaryKind).available) {
    summaryNode.tabIndex = 0;
    summaryNode.setAttribute('role', 'button');
    summaryNode.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void openMessageDocument(message, primaryKind);
      }
    });
  }
  card.addEventListener('click', (event) => {
    const selection = window.getSelection();
    if (event.target.closest('button') || (selection?.toString() && card.contains(selection.anchorNode))) return;
    void openMessageDocument(message, primaryKind);
  });
  card.append(summaryNode);

  const meta = makeElement('div', 'msg-meta');
  if (kind === 'dispatch') {
    if (status === 'running') {
      meta.append(runningStatusBadge(message));
    }
    if (message.model) meta.append(createMetaPill(message.model, 'msg-model'));
    if (message.mode) meta.append(createMetaPill(message.mode));
  } else {
    const statusLabel = status === 'timeout' ? TIMEOUT_LABELS.get(message.timeoutReason) : null;
    meta.append(makeElement('span', `status-badge status-${status}`, statusLabel || STATUS_LABELS[status] || status));
    meta.append(createMetaPill(formatDuration(message.durationMs)));
    const usage = usageLabel(message.usage);
    if (usage) meta.append(createMetaPill(usage));
    if (message.model) meta.append(createMetaPill(message.model, 'msg-model'));
  }
  if (message.workDir) {
    const workDirPill = createMetaPill(shortWorkDir(message.workDir), 'msg-workdir');
    workDirPill.title = message.workDir;
    meta.append(workDirPill);
  }
  card.append(meta);

  const actions = makeElement('div', 'msg-actions');
  for (const docKind of [primaryKind, secondaryKind]) {
    if (!messageDocument(message, docKind).available) continue;
    const icon = docKind === 'prompt' ? '📄' : '📋';
    const button = makeElement('button', `msg-doc-btn${docKind === primaryKind ? ' is-primary' : ''}`, `${icon} ${DOC_LABELS[docKind]}`);
    button.type = 'button';
    button.addEventListener('click', () => void openMessageDocument(message, docKind));
    actions.append(button);
  }
  if (summary.length > 65) {
    const expand = makeElement('button', 'msg-expand-btn', isExpanded ? '收起' : '展开');
    expand.type = 'button';
    expand.setAttribute('aria-expanded', String(isExpanded));
    expand.addEventListener('click', () => {
      if (expandedMessageIds.has(message.id)) expandedMessageIds.delete(message.id);
      else expandedMessageIds.add(message.id);
      const expanded = expandedMessageIds.has(message.id);
      summaryNode.classList.toggle('clamped', !expanded);
      expand.textContent = expanded ? '收起' : '展开';
      expand.setAttribute('aria-expanded', String(expanded));
    });
    actions.append(expand);
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

function renderMessages() {
  const messagesFeed = $('messagesFeed');
  const messages = scopeLoading ? [] : filteredMessages();
  const totalPages = Math.max(1, Math.ceil(messages.length / PAGE_SIZE));
  currentPage = Math.min(totalPages, Math.max(1, currentPage));
  $('feedPagination').hidden = messages.length === 0;
  $('btnPrevPage').disabled = currentPage === 1;
  $('btnNextPage').disabled = currentPage === totalPages;
  const summary = `第 ${currentPage} / ${totalPages} 页 · 共 ${messages.length} 条`;
  if ($('feedPageSummary').textContent !== summary) $('feedPageSummary').textContent = summary;

  const offset = (currentPage - 1) * PAGE_SIZE;
  const page = messages.slice(offset, offset + PAGE_SIZE);
  const feedKey = scopeLoading ? 'loading' : JSON.stringify(page);
  if (renderedFeed === feedKey) return;
  renderedFeed = feedKey;
  if (scopeLoading) {
    messagesFeed.replaceChildren(createEmptyState('正在加载协作消息'));
  } else if (messages.length === 0) {
    messagesFeed.replaceChildren(createEmptyState(
      '没有符合筛选条件的消息',
      '试试切换范围、成员或状态筛选',
    ));
  } else {
    messagesFeed.replaceChildren(...page.map(renderMessage));
  }
}

function changePage(offset) {
  currentPage += offset;
  renderMessages();
  const heading = $('feedHeading');
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({
    block: 'start',
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
}

function renderBoard(nextBoard) {
  if (!isBoardPayload(nextBoard)) return;
  if (!pendingTheme && THEMES.has(nextBoard.theme)) {
    savedTheme = nextBoard.theme;
    setTheme(savedTheme);
  }
  if (!pendingPriority && isAgentPriority(nextBoard.agentPriority)) {
    savedPriority = nextBoard.agentPriority;
  }
  if (scope === 'conversation') {
    const id = nextBoard.selectedConversationId;
    scopeTargets.conversation = nextBoard.conversations?.some((item) => item.id === id) ? id : '';
  } else if (scope === 'project') {
    const path = nextBoard.selectedProject;
    scopeTargets.project = nextBoard.projects?.some((item) => item.path === path) ? path : '';
  }
  board = nextBoard;
  scopeLoading = false;
  renderToolbar();
  renderAgentOrder();
  renderMessages();
  updateElapsedTimes();
}

async function refreshBoard({ notify = false } = {}) {
  if (!connected) return null;
  if (inFlight) {
    queuedRefresh = true;
    queuedRefreshNotify = queuedRefreshNotify || notify;
    return null;
  }
  inFlight = true;
  $('btnRefresh').classList.add('is-refreshing');
  const revision = boardRevision;
  try {
    const nextBoard = await callTool('desk_get_activity', boardFilters());
    if (revision === boardRevision) {
      renderBoard(nextBoard);
      if (notify) showToast('协作看板已刷新');
    }
    return nextBoard;
  } catch (error) {
    if (notify) showToast(error instanceof Error ? error.message : String(error));
    return null;
  } finally {
    inFlight = false;
    $('btnRefresh').classList.remove('is-refreshing');
    if (queuedRefresh) {
      const nextNotify = queuedRefreshNotify;
      queuedRefresh = false;
      queuedRefreshNotify = false;
      queueMicrotask(() => void refreshBoard({ notify: nextNotify }));
    }
  }
}

function startPolling() {
  window.clearInterval(pollTimer);
  pollTimer = null;
  if (!connected || document.visibilityState !== 'visible') return;
  void refreshBoard();
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && connected && !inFlight) {
      void refreshBoard();
    }
  }, POLL_INTERVAL_MS);
}

function stopPolling() {
  window.clearInterval(pollTimer);
  pollTimer = null;
}

function updateElapsedTimes() {
  if (document.visibilityState !== 'visible' || !Number(board?.activeCount)) return;
  document.querySelectorAll('[data-started-at]').forEach((node) => {
    node.textContent = formatElapsed(node.dataset.startedAt);
  });
}

function resetClearConfirmation() {
  const button = $('btnClearBoard');
  const label = button.querySelector('span:last-child');
  button.classList.remove('confirming');
  if (label) label.textContent = '清空看板';
  window.clearTimeout(clearResetTimer);
  clearResetTimer = null;
}

async function clearBoard() {
  const button = $('btnClearBoard');
  if (!button.classList.contains('confirming')) {
    button.classList.add('confirming');
    const label = button.querySelector('span:last-child');
    if (label) label.textContent = '确认清空？';
    window.clearTimeout(clearResetTimer);
    clearResetTimer = window.setTimeout(resetClearConfirmation, 3500);
    return;
  }

  resetClearConfirmation();
  button.disabled = true;
  try {
    const result = await callTool('desk_clear_activity');
    if (!result?.cleared) throw new Error('服务端未确认清空看板');
    boardRevision += 1;
    scopeTargets.conversation = '';
    scopeTargets.project = '';
    selectedMemberId = '';
    currentPage = 1;
    scopeLoading = true;
    renderToolbar();
    renderSelectionState();
    renderMessages();
    await refreshBoard();
    showToast('协作看板已清空');
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
  } finally {
    button.disabled = false;
  }
}

async function stopRun(button, run) {
  if (!run?.runId || button.disabled) return;
  button.disabled = true;
  try {
    const result = await callTool('desk_stop_run', {
      runId: run.runId,
      workDir: run.workDir || undefined,
    });
    if (!result?.ok) {
      showToast(result?.message || '停止子代理失败，未确认进程已退出');
      button.disabled = false;
      return;
    }
    boardRevision += 1;
    void refreshBoard();
    showToast(result.message || '运行实例已停止');
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
    button.disabled = false;
  }
}

function bindEvents() {
  document.querySelectorAll('.theme-pill[data-theme-choice]').forEach((button) => {
    button.addEventListener('click', () => saveTheme(button.dataset.themeChoice));
  });
  document.querySelectorAll('[data-scope]').forEach((button) => {
    button.addEventListener('click', () => changeScope(button.dataset.scope));
  });
  $('scopeTargetSelect').addEventListener('change', (event) => changeScope(scope, event.target.value));
  $('btnRefresh').addEventListener('click', () => void refreshBoard({ notify: true }));
  $('btnClearBoard').addEventListener('click', () => void clearBoard());
  $('btnClearFilter').addEventListener('click', () => selectMember(selectedMemberId));
  $('btnPrevPage').addEventListener('click', () => changePage(-1));
  $('btnNextPage').addEventListener('click', () => changePage(1));
  $('btnCloseDocument').addEventListener('click', () => $('documentDrawer').close());
  $('btnCopyDocument').addEventListener('click', () => void copyDocument());
  document.querySelectorAll('.feed-filter-pill[data-feed-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      if (feedFilter === button.dataset.feedFilter) return;
      feedFilter = button.dataset.feedFilter;
      currentPage = 1;
      document.querySelectorAll('.feed-filter-pill[data-feed-filter]').forEach((pill) => {
        const active = pill.dataset.feedFilter === feedFilter;
        pill.classList.toggle('is-active', active);
        pill.setAttribute('aria-pressed', String(active));
      });
      renderMessages();
    });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') startPolling();
    else stopPolling();
  });
}

app.ontoolresult = (result) => {
  const payload = result?.structuredContent;
  if (!board && !scopeLoading && payload?.scope === scope) renderBoard(payload);
};

app.onhostcontextchanged = syncHostTheme;

async function init() {
  document.documentElement.dataset.boardReady = 'true';
  bindEvents();
  setTheme('fuling');

  elapsedTimer = window.setInterval(updateElapsedTimes, 1000);
  try {
    await app.connect();
    connected = true;
    syncHostTheme(app.getHostContext());
    startPolling();
  } catch (error) {
    connected = false;
    showToast(`连接等待中：${error instanceof Error ? error.message : String(error)}`);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  void init();
});

window.addEventListener('pagehide', () => {
  stopPolling();
  window.clearInterval(elapsedTimer);
  elapsedTimer = null;
});
