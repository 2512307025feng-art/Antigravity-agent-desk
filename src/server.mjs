import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  ALLOWED_PRIORITY_AGENTS,
  ALLOWED_THEMES,
  DSH_OFFICIAL_PROVIDERS,
  PLUGIN_ROOT,
  clearActivityBoard,
  ensureDataDir,
  getDashboardState,
  readActivityBoard,
  readActivityRunDocument,
  readBannerDataUrl,
  readBannerPosition,
  readSettings,
  saveBannerDataUrl,
  saveBannerPosition,
  saveCodexResetNotice,
  stopActivityRun,
  syncAgentsPriorityRule,
  syncGlobalConfig,
  updateSettings,
} from './backend.mjs';
import { DEFAULT_SIDEBAR_QUOTA_PORT, startSidebarQuotaServer } from './sidebar-quota-server.mjs';

const APP_URI = 'ui://antigravity-agent-desk/app.html';
const BOARD_URI = 'ui://antigravity-agent-desk/board.html';
const APP_MIME = 'text/html;profile=mcp-app';
const boardFiltersSchema = {
  scope: z.enum(['conversation', 'project', 'all']).optional(),
  conversationId: z.string().optional(),
  project: z.string().optional(),
  workDir: z.string().optional(),
};
const themeSchema = z.enum([...ALLOWED_THEMES]);
const agentPrioritySchema = z.array(z.enum(ALLOWED_PRIORITY_AGENTS)).length(3)
  .refine((priority) => new Set(priority).size === 3, '优先顺位必须包含三个不同的子代理');

function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return process.env.AGENT_DESK_DATA_DIR || path.join(PLUGIN_ROOT, 'data');
}

function loadAppHtml() {
  const htmlPath = process.env.AGENT_DESK_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:sans-serif;padding:24px;"><h2>子代理控制台 UI 尚未构建</h2><p>请运行 <code>npm run build:ui</code> 生成 dist/app.html。</p></body></html>';
}

function loadBoardHtml() {
  const htmlPath = process.env.AGENT_DESK_BOARD_HTML || path.join(PLUGIN_ROOT, 'dist', 'board.html');
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:sans-serif;padding:24px;"><h2>协作看板 UI 尚未构建</h2><p>请配置 AGENT_DESK_BOARD_HTML 或生成 dist/board.html。</p></body></html>';
}

function summarizeActivityBoard(board) {
  return `协作看板已打开｜运行中：${board.activeCount}｜今日完成：${board.todayDoneCount}｜总任务：${board.totalRuns}`;
}

function summarizeState(state) {
  const { settings, quota, dshCatalog, dshUsage, copilotCatalog, copilotUsage } = state;
  const { dsh, copilot } = settings;
  const switchLabel = settings.enabled ? '开启' : '已停用';
  const fiveH =
    quota?.fiveHour?.remainingPercent != null
      ? `${quota.fiveHour.remainingPercent}% 剩余`
      : '暂无数据';
  const weekly =
    quota?.weekly?.remainingPercent != null
      ? `${quota.weekly.remainingPercent}% 剩余`
      : '暂无数据';
  const dshStatus = dsh.enabled ? '开启' : '已停用';
  const dshBalance = dshUsage.balance === null
    ? '暂无数据'
    : `${dshUsage.currency === 'CNY' ? '¥' : `${dshUsage.currency} `}${dshUsage.balance.toFixed(2)}`;
  const codexTimeouts = `静默 ${settings.timeoutSec}s / 兜底 ${settings.maxTotalTimeoutSec}s`;
  const codexSpeed = settings.fastMode ? ' · ⚡极速' : '';
  const thinkingLimit = dsh.maxThinkingSec === 0 ? '关闭' : `${dsh.maxThinkingSec}s`;
  const dshTimeouts = `静默 ${dsh.timeoutSec}s / 兜底 ${dsh.maxTotalTimeoutSec}s / 思考熔断 ${thinkingLimit}`;
  const dshModel = dshCatalog?.providers.find(({ id }) => id === dsh.provider)?.models.find(({ id }) => id === dsh.model);
  const dshEffort = DSH_OFFICIAL_PROVIDERS.has(dsh.provider) || dshModel?.reasoningSupported !== false
    ? dsh.reasoningEffort : '不支持思考';

  const copilotStatus = copilot.enabled ? '开启' : '已停用';
  const copilotTimeouts = `静默 ${copilot.timeoutSec}s / 兜底 ${copilot.maxTotalTimeoutSec}s`;
  const copilotModelObj = copilotCatalog?.models?.find(({ id }) => id === copilot.model);
  const copilotEffort = copilotModelObj?.reasoningSupported ? `${copilot.reasoningEffort} · ` : '';
  const copilotToday = Number.isFinite(copilotUsage?.todayAiCredits)
    ? `${copilotUsage.todayAiCredits.toFixed(3)} AIC`
    : '0 AIC';
  return `子代理控制台已打开｜Codex：${switchLabel} (${settings.model} · ${settings.reasoningEffort}${codexSpeed} · ${codexTimeouts})｜5h 余额：${fiveH}｜一周余额：${weekly}｜DSH：${dshStatus} (${dsh.provider}/${dsh.model} · ${dshEffort} · ${dshTimeouts})｜余额：${dshBalance}｜Copilot：${copilotStatus} (${copilot.model} · ${copilotEffort}${copilotTimeouts})｜今日：${copilotToday}`;
}

const dataDir = ensureDataDir(parseDataDirArg(process.argv.slice(2)));

const server = new McpServer({
  name: 'antigravity-agent-desk',
  version: '1.4.1',
});

server.registerResource(
  'antigravity-agent-desk-ui',
  APP_URI,
  {
    title: '子代理控制台 · 风绫面板',
    description: 'Antigravity 内置子代理（Codex / DSH / Copilot）设置与额度看板 UI',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: loadAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

server.registerTool(
  'open_agent_desk',
  {
    title: '子代理控制台',
    description: '打开子代理控制台（风绫面板）：查看 Codex 5 小时与一周剩余额度、DeepSeek 本地余额、GitHub Copilot 额度与今日用量，独立控制 Codex、DSH（DeepSeek / Qwen）与 Copilot 子代理开关、模型、推理强度与自定义顶部横幅。',
    inputSchema: {
      refreshQuota: z.boolean().optional().describe('是否尝试通过官方本地 RPC 实时刷新 Codex 额度（默认仅读取本地会话快照）'),
      refreshDshBalance: z.boolean().optional().describe('是否实时刷新 DeepSeek 余额（默认读取余额缓存和本地账本）'),
      refreshCopilot: z.boolean().optional().describe('是否通过本地 JSON-RPC 实时刷新 GitHub Copilot 模型列表与额度快照（默认纯本地读取）'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '子代理控制台' },
          { type: 'global', title: '子代理控制台' },
        ],
      },
    },
  },
  async (args = {}) => {
    const state = await getDashboardState(dataDir, args);
    return {
      content: [{ type: 'text', text: summarizeState(state) }],
      structuredContent: state,
    };
  },
);

server.registerResource(
  'antigravity-agent-desk-board',
  BOARD_URI,
  {
    title: '子代理协作看板',
    description: 'Antigravity 独立副窗口协作看板 UI（实时成员状态、@提及关系图与消息流）',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: BOARD_URI,
        mimeType: APP_MIME,
        text: loadBoardHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

server.registerTool(
  'open_collab_board',
  {
    title: '协作看板',
    description: '打开子代理协作看板（独立副窗口）：实时查看当前工作区/近期子代理成员状态、@提及关系图、任务派发与回报消息流，支持一键终止运行中实例与清空看板。',
    inputSchema: boardFiltersSchema,
    _meta: {
      ui: {
        resourceUri: BOARD_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '协作看板' },
        ],
      },
    },
  },
  async (args = {}) => {
    const options = args.scope === undefined && args.workDir === undefined
      ? { ...args, scope: 'conversation' }
      : args;
    const board = readActivityBoard(dataDir, options);
    return {
      content: [{ type: 'text', text: summarizeActivityBoard(board) }],
      structuredContent: board,
    };
  },
);

server.registerTool(
  'desk_get_state',
  {
    title: '读取子代理控制台状态',
    description: '获取最新设置、模型列表、三代理额度与横幅数据（仅面板内部调用）',
    inputSchema: {
      refreshQuota: z.boolean().optional(),
      refreshDshBalance: z.boolean().optional(),
      refreshCopilot: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const state = await getDashboardState(dataDir, args);
    return {
      content: [{ type: 'text', text: summarizeState(state) }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'desk_get_activity',
  {
    title: '读取协作看板活动',
    description: '读取聚合后的协作成员状态、任务关系与消息流（仅面板内部调用）',
    inputSchema: boardFiltersSchema,
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const board = readActivityBoard(dataDir, args);
    return {
      content: [{ type: 'text', text: summarizeActivityBoard(board) }],
      structuredContent: board,
    };
  },
);

server.registerTool(
  'desk_clear_activity',
  {
    title: '清空协作看板活动',
    description: '清空协作看板活动记录并返回更新后的聚合数据（仅面板内部调用）',
    inputSchema: {
      workDir: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const result = clearActivityBoard(dataDir, { workDir: args?.workDir });
    return {
      content: [{ type: 'text', text: '协作看板已清空' }],
      structuredContent: { ...result.board, cleared: true },
    };
  },
);

server.registerTool(
  'desk_stop_run',
  {
    title: '终止协作任务',
    description: '终止协作看板中登记的运行实例（仅面板内部调用）',
    inputSchema: {
      runId: z.string().min(1),
      workDir: z.string().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const result = stopActivityRun(dataDir, args.runId, { workDir: args?.workDir });
    return {
      content: [{ type: 'text', text: result.message || (result.ok ? '已终止' : '终止失败') }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  'desk_update_settings',
  {
    title: '更新子代理控制台设置',
    description: '持久化保存 Codex、DSH 与 GitHub Copilot 的开关、模型及执行设置（仅面板内部调用）',
    inputSchema: {
      enabled: z.boolean().optional(),
      model: z.string().min(1).optional(),
      reasoningEffort: z.string().min(1).optional(),
      mode: z.enum(['read-only', 'workspace-write']).optional(),
      fastMode: z.boolean().optional(),
      timeoutSec: z.number().int().min(30).max(1800).optional(),
      maxTotalTimeoutSec: z.number().int().min(60).max(7200).optional(),
      disableNodeRepl: z.boolean().optional(),
      theme: themeSchema.optional(),
      agentPriority: agentPrioritySchema.optional(),
      dsh: z.object({
        enabled: z.boolean().optional(),
        provider: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        reasoningEffort: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
        mode: z.enum(['read-only', 'workspace-write']).optional(),
        timeoutSec: z.number().int().min(30).max(1800).optional(),
        maxTotalTimeoutSec: z.number().int().min(60).max(7200).optional(),
        maxThinkingSec: z.number().int().refine((value) => value === 0 || (value >= 15 && value <= 600),
          '必须为 0 或 15 到 600 之间的整数').optional(),
      }).optional(),
      copilot: z.object({
        enabled: z.boolean().optional(),
        model: z.string().min(1).optional(),
        reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
        mode: z.enum(['read-only', 'workspace-write']).optional(),
        timeoutSec: z.number().int().min(30).max(1800).optional(),
        maxTotalTimeoutSec: z.number().int().min(60).max(7200).optional(),
      }).optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const updated = updateSettings(dataDir, args);
    if (args.agentPriority !== undefined) syncAgentsPriorityRule(PLUGIN_ROOT, updated.agentPriority);
    const state = await getDashboardState(dataDir, { refreshQuota: false });
    return {
      content: [{ type: 'text', text: '设置已保存' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'desk_set_theme',
  {
    title: '设置面板主题',
    description: '保存控制台和协作看板共用的主题（仅面板内部调用）',
    inputSchema: { theme: themeSchema },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ theme }) => {
    const settings = updateSettings(dataDir, { theme });
    return {
      content: [{ type: 'text', text: '主题已保存' }],
      structuredContent: { theme: settings.theme },
    };
  },
);

server.registerTool(
  'desk_set_agent_priority',
  {
    title: '设置子代理优先顺位',
    description: '保存并同步子代理优先顺位，返回当前筛选下的协作看板（仅面板内部调用）',
    inputSchema: { priority: agentPrioritySchema, ...boardFiltersSchema },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ priority, ...options }) => {
    const { agentPriority } = updateSettings(dataDir, { agentPriority: priority });
    syncAgentsPriorityRule(PLUGIN_ROOT, agentPriority);
    return {
      content: [{ type: 'text', text: '优先顺位已保存' }],
      structuredContent: { ok: true, agentPriority, board: readActivityBoard(dataDir, options) },
    };
  },
);

server.registerTool(
  'desk_read_run_doc',
  {
    title: '读取协作任务文档',
    description: '按任务 ID 读取活动日志中登记的任务单或回执（仅面板内部调用）',
    inputSchema: { runId: z.string().min(1), kind: z.enum(['prompt', 'output']) },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ runId, kind }) => {
    const result = readActivityRunDocument(dataDir, runId, kind);
    return {
      content: [{ type: 'text', text: result.ok ? '任务文档已读取' : result.message }],
      structuredContent: result,
    };
  },
);

server.registerTool(
  'desk_set_codex_reset_notice',
  {
    title: '设置 Codex 官方全局重置预告',
    description: '保存或清除控制台显示的 Codex 官方全局额度重置预告（仅面板内部调用）',
    inputSchema: {
      resetAt: z.string().nullable().optional(),
      label: z.string().max(80).optional(),
      note: z.string().max(200).optional(),
      clear: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const notice = saveCodexResetNotice(dataDir, args);
    const state = await getDashboardState(dataDir, { refreshQuota: false });
    return {
      content: [{ type: 'text', text: notice.resetAt ? '重置预告已保存' : '重置预告已清除' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'desk_sync_global_config',
  {
    title: '同步设置到全局 config.toml',
    description: '将面板中的模型、推理强度与极速模式同步至 Codex 全局 config.toml（仅面板内部调用）',
    inputSchema: {},
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async () => {
    const current = readSettings(dataDir);
    syncGlobalConfig(undefined, {
      model: current.model,
      reasoningEffort: current.reasoningEffort,
      fastMode: current.fastMode,
    });
    const state = await getDashboardState(dataDir, { refreshQuota: false });
    return {
      content: [{ type: 'text', text: `已将 ${current.model} (${current.reasoningEffort}) 同步到全局 config.toml` }],
      structuredContent: { ...state, synced: true },
    };
  },
);

server.registerTool(
  'desk_set_banner',
  {
    title: '设置顶部横幅与构图',
    description: '保存自定义横幅或构图位置，也可恢复默认横幅（仅面板内部调用）',
    inputSchema: {
      dataUrl: z.string().nullable().optional(),
      position: z.object({
        x: z.number().min(0).max(100),
        y: z.number().min(0).max(100),
        scale: z.number().min(1).max(2.5).optional(),
      }).optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ dataUrl, position } = {}) => {
    let message = '已读取顶部横幅';
    let bannerDataUrl;
    if (dataUrl === undefined) {
      if (position !== undefined) {
        saveBannerPosition(dataDir, position);
        message = '横幅构图已保存';
      }
      bannerDataUrl = readBannerDataUrl(dataDir);
    } else {
      bannerDataUrl = saveBannerDataUrl(dataDir, dataUrl, position);
      message = bannerDataUrl ? '顶部横幅已更新' : '已恢复默认横幅';
    }
    return {
      content: [{ type: 'text', text: message }],
      structuredContent: { bannerDataUrl, bannerPosition: readBannerPosition(dataDir) },
    };
  },
);

const transport = new StdioServerTransport();
if (process.env.ANTIGRAVITY_DESK_DISABLE_QUOTA_HTTP !== '1') {
  const quotaServer = startSidebarQuotaServer({
    dataDir,
    port: Number(process.env.ANTIGRAVITY_DESK_QUOTA_PORT) || DEFAULT_SIDEBAR_QUOTA_PORT,
  }).catch((error) => {
    process.stderr.write(`Codex quota HTTP startup failed (${error.message})\n`);
  });

  const closeQuotaServer = async () => {
    const instance = await quotaServer;
    await instance?.close();
  };
  process.stdin.once('end', closeQuotaServer);
  for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(signal, async () => {
      process.exitCode = exitCode;
      await Promise.all([closeQuotaServer(), server.close()]);
    });
  }
}
await server.connect(transport);
