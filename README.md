# Antigravity-agent-desk

基于开源项目 `Antigravity-codex-dsh-desk`（MIT 协议）改造的三合一 Antigravity 子代理控制台插件，统一管理 **Codex**、**DSH（DeepSeek / Qwen）** 与 **GitHub Copilot CLI**。

插件 ID 为 `antigravity-agent-desk`（独立于原版 `antigravity-codex-dsh-desk`，避免被上游 `npx` 升级覆盖）。

## 安装与更新

准备 Node.js 22 或以上版本、PowerShell 及支持 MCP Apps 的 Antigravity，以及本机对应的 Codex CLI、DeepSeek Harness 或 GitHub Copilot CLI。

Windows 上的 Codex 实时额度刷新兼容 Microsoft Store 版 `codex.exe` 和 `npm i -g @openai/codex` 安装的 CLI。控制台会自动识别 npm 生成的 `codex.cmd`，无需手动指定 `.exe`。

### 本地仓库一键安装 / 无损升级

在仓库根目录执行：

```powershell
node .\bin\install.mjs
```

命令默认安装到 `~/.gemini/config/plugins/antigravity-agent-desk`，自动安装依赖并构建界面。重复执行即可无损升级，原有 `data/` 里的个人设置、用量账本、模型缓存、自定义壁纸和构图坐标会完整保留。

如果同级目录存在旧版 `antigravity-codex-dsh-desk/data` 或 `codex-sol-desk/data` 且新目录尚无 `data/`，安装器会自动复制迁移。

| 参数 | 作用 |
| --- | --- |
| `--dir <path>` | 指定目标目录，优先于 `ANTIGRAVITY_PLUGIN_DIR`。含空格的路径请加引号。 |
| `--dry-run` | 预览文件和操作步骤。 |
| `--skip-npm` | 仅复制插件文件，跳过依赖安装和 UI 构建。 |
| `--uninstall` | 移除插件代码和构建产物，保留 `data/`。 |
| `--uninstall --purge-data` | 连同 `data/` 一起删除安装目录。 |
| `--help` 或 `-h` | 查看命令行帮助。 |

安装后，在 Antigravity 中启用插件，从侧栏打开「子代理控制台」，或调用 `open_agent_desk`；需要查看实时协作状态时调用 `open_collab_board`。若 Antigravity 已开启，重启应用或在 MCP Servers 设置中刷新 `antigravity-agent-desk_desk`。

## 核心特性

- **三代理自动探测**：自动探测本机 Codex、DSH 与 GitHub Copilot CLI，支持单代理、双代理和三代理环境。首次初始化仅启用已安装的代理，已有 `data/settings.json` 时沿用用户设置。
- **Codex 控制与 Windows 兼容优化**：管理 Codex 开关、模型、推理强度、极速推理（`service_tier="priority"`）、禁用 `node_repl` 与双超时，并同步全局 `config.toml`；后端优先探测原生 `codex.exe` 并兼容 `.cmd`，避免 Windows 下 `spawn EINVAL`。
- **DSH（DeepSeek / Qwen）控制**：支持官方与第三方兼容渠道模型探测、动态推理档位、实时余额刷新（失败时优先显示上次实时余额，其次显示本地账本）及北京时间峰谷价倒计时。
- **GitHub Copilot CLI 集成**：
  - 集成 `copilot.exe --headless --stdio` 原生 LSP 风格 JSON-RPC（`auth.getStatus`、`account.getQuota`、`models.list`），带超时、进程树清理与 15s 刷新冷却；
  - 默认打开面板**纯本地离线读取** `data/copilot-models-cache.json` 与 `data/copilot-usage.json`（零后台轮询），仅手动点击「实时刷新」时触发 RPC；
  - 面板按 vendor 分组展示模型，根据 `supportedReasoningEfforts` 动态启用/置灰推理强度胶囊，展示无限额/百分比/AI Credits 额度快照及本地账本今日消耗；
  - 调度脚本 `scripts/run-copilot-agent.ps1` 自动附带 `--usage-output-file`，执行结束后将 `totalNanoAiu`（`10^9 nano AIU = 1 AI credit`）、`totalPremiumRequestCost` 与 Token 统计聚合写入 `data/copilot-usage.json`。
- **协作看板（第二 MCP App 视图）**：`open_collab_board` 加载 `ui://antigravity-agent-desk/board.html`，仅注册 `aux_pane` 副窗口入口，标题「协作看板」，不改动原「子代理控制台」（`open_agent_desk`）。
  - 支持工作区筛选，展示主控与三代理共 4 名成员的实时状态卡与运行计时；
  - 原生 SVG 绘制 `@提及` 协作关系图，群聊式展示任务派发与回报消息流；
  - 僵尸进程自动校准（PID 失活或超时自动标记为已终止），`runId` 白名单校验的一键终止（`desk_stop_run`）与清空看板；
  - 纯本地读取 `data/activity.jsonl`，零外部依赖、零网络轮询、零模型 Token 消耗。
- **三套主题与自定义横幅**：完整沿用「风绫 / 花月 / 墨月」三套主题与可拖拽缩放横幅，零外部 CDN 依赖。
- **双保险超时与进程树清理**：三个脚本统一规范——开关关闭返回 `42`，未找到 CLI 返回 `127`，静默超时或总时长超限通过 `taskkill /T /F` 终止进程树并返回 `124`。
- **DSH 推理档位**默认使用 `off`（关闭思考）。在 Codex 额度不足、需要 DSH 替补且任务需要推理时，推荐使用 `low`。DeepSeek 官方渠道支持 `off` / `low` / `high` / `max`。Qwen、GLM 等第三方兼容渠道使用 DSH 桌面版 `cordis.patch.yml` 中声明的档位，未声明时提供标准档位，显式禁用思考的模型会禁用档位选择。
- **DSH 单轮思考超时熔断**默认阈值为 60 秒。单轮持续思考达到阈值时终止进程树并返回退出码 `125`，可在面板中调整，也可将 `dsh.maxThinkingSec` 设为 15–600 秒或设为 `0` 关闭熔断。
- **DeepSeek 实时余额与峰谷价**可手动刷新余额。面板按北京时间显示 DeepSeek 官方渠道下一次峰谷价切换的倒计时，内置 2026–2027 年国务院官方节假日表，2028 年及以后按农历和节气规则离线推算。周末（含调休补班）均按全天谷价计算。可在 `data/holidays.json` 中覆盖指定年份的放假安排，例如 `{"2028":[["2028-01-01","2028-01-03"],"2028-06-09"]}`。日期区间包含起止两天，只有包含有效条目的年份才会覆盖内置或推算安排。

## MCP 工具与视图

| 工具 | 视图与入口 | 用途 |
| --- | --- | --- |
| `open_agent_desk` | `ui://antigravity-agent-desk/app.html`；`aux_pane` 与 `global` | 打开「子代理控制台」，管理三代理开关、模型、额度与横幅。 |
| `open_collab_board` | `ui://antigravity-agent-desk/board.html`；仅 `aux_pane`（标题「协作看板」） | 打开协作看板；可选 `workDir` 按工作区筛选，空参数汇总全部工作区。 |

协作看板与子代理控制台相互独立：看板只读取本地活动日志，不会改动控制台的面板状态；控制台也不依赖看板即可正常使用。

## 常用命令与默认分工优先级

当前默认三代理分工阵型（详见 `rules/AGENTS.md` 与 `skills/antigravity-agent-desk/SKILL.md`）：

1. **GitHub Copilot CLI（日常连续主力，默认推荐 `mai-code-2`）**：负责强耦合主干开发、多文件工程实现、前端页面与交互重构、长上下文连续迭代与 GitHub 生态任务；Codex 额度偏紧时无缝承接全部重活；
2. **Codex CLI（ChatGPT Plus 高价值主力 · 优先吃满 5h/周窗）**：额度充裕时主动高频派发，承担后端核心模块、复杂算法与契约、疑难 Bug 排查、核心单测与第二视角审查，可与 Copilot 错位并行；额度偏低时收缩为仅做关键复核；
3. **DSH（DeepSeek / Qwen · 简单重复并发副手，峰谷弹性分流）**：承担简单、独立、可并发的重复任务（只读摸底、信息抽取、多目标核对、文档/小脚本生成），保持 2–4 路即用即消并发；北京时间谷价半价时段（工作日 `12:00–14:00`、`18:00–09:00` 及周末节假日全天）积极分流，峰价时段克制调用。

```powershell
.\scripts\run-copilot-agent.ps1 -Prompt '检查当前目录的项目结构' -Mode read-only
.\scripts\run-dsh-agent.ps1 -Prompt '总结当前目录的 README' -Mode read-only
.\scripts\run-codex-sol.ps1 -Prompt '检查当前目录的项目结构' -Mode read-only
```

## 环境变量

| 变量 | 用途 | 默认行为 |
| --- | --- | --- |
| `ANTIGRAVITY_PLUGIN_DIR` | 安装、升级或卸载的目标目录 | `~/.gemini/config/plugins/antigravity-agent-desk` |
| `AGENT_DESK_DATA_DIR` | MCP 服务的数据目录，`--data-dir` 优先 | 插件内的 `data/` |
| `AGENT_DESK_APP_HTML` | MCP 服务加载的界面文件 | 插件内的 `dist/app.html` |
| `CODEX_HOME` | Codex 配置、模型缓存与会话目录 | `~/.codex` |
| `CODEX_BIN` | Codex CLI 的路径。Windows 上的控制台支持原生程序、批处理 shim 和可自动补全后缀的路径 | 在 `PATH`、Windows 应用包及 npm 全局目录中检测 |
| `DSH_HOME` | DSH 桌面配置、账本与凭据目录 | `~/.dsh` |
| `DSH_CLI_PATH` | DSH CLI 的完整路径 | 探测 `PATH`、卸载注册表与常见安装目录 |
| `COPILOT_HOME` | Copilot CLI 本地配置目录 | `~/.copilot` |
| `COPILOT_BIN` | Copilot CLI 的完整路径 | 探测 `PATH` 与 `%LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe` |

## 本地数据文件

所有运行数据都保存在插件目录的 `data/` 下，安装器无损升级时会完整保留：

| 文件 | 说明 |
| --- | --- |
| `data/settings.json` | 三代理开关、模型、推理强度、权限、双超时及 DSH 思考熔断设置。 |
| `data/holidays.json` | 可选的 DeepSeek 峰谷价节假日覆盖表。 |
| `data/copilot-usage.json` | Copilot 调度脚本聚合写入的 AI Credits / Premium Requests / Token 账本。 |
| `data/copilot-models-cache.json` | Copilot 模型与额度快照缓存，供面板离线读取。 |
| `data/activity.jsonl` | 协作看板的活动日志，由三个调度脚本自动追加写入；超过 300 行时自动裁剪并保留最近 200 行，无损升级保留。 |

## 本地开发与测试

```sh
npm run build:ui
npm test
```

构建产物位于 `dist/app.html`。安装依赖后，可离线运行测试。后端测试使用临时目录模拟 Codex 会话、模型缓存、DSH 渠道和账本，模拟实时余额接口，并启动本地 MCP stdio 进程验证工具与 UI 资源。安装器测试覆盖预览、全新安装、保留个人配置的升级和卸载。

## 更新日志

### v1.4.1

- DeepSeek 峰谷价新增 2027 年国务院官方放假表，2028 年及以后按农历和节气规则离线推算。支持通过 `data/holidays.json` 覆盖指定年份的放假安排。
- 融合上游 Windows Codex npm shim 兼容修复和 DSH 思考熔断，保留三代理控制台与协作看板。

### v1.4.0

- 修复 Windows 上通过 `npm i -g @openai/codex` 安装时的实时额度刷新。跳过无后缀 POSIX shim，优先通过当前 Node 直接启动 `codex.js`，缺失时回退到 `cmd.exe` 包装。
- DSH 推理档位默认设为 `off`，支持全渠道可控档位。新增 DSH 单轮思考超时熔断，默认 60 秒，退出码 `125`。

### 上游 v1.3.0

- 插件更名为 `antigravity-codex-dsh-desk`，支持单代理自动探测，并自动迁移旧目录 `codex-sol-desk/data/`。
- DSH 面板更名为 DeepSeek Harness，新增推理强度配置。

### 上游 v1.2.0

- 新增 `npx -y github:nianuo/Antigravity-codex-dsh-desk` 一键安装和无损升级，提供卸载器，并补齐离线单元测试。

### 上游 v1.1.0

- 首发双子代理控制台（Codex + DSH），提供风绫、花月、墨月三套主题及可拖拽横幅。
- 支持 Codex 极速推理与实时额度刷新、DeepSeek 实时余额与峰谷价倒计时，以及双保险超时控制。

## 许可证

项目采用 [MIT 许可证](LICENSE)，衍生自 [Antigravity-codex-dsh-desk](https://github.com/nianuo/Antigravity-codex-dsh-desk)。
