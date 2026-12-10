# Antigravity-agent-desk

> 本项目衍生自开源项目 [Antigravity-codex-dsh-desk](https://github.com/nianuo/Antigravity-codex-dsh-desk)（MIT 协议），特此致谢原作者的架构设计与界面基础。

**Antigravity-agent-desk** 是一个面向 Antigravity 的三合一子代理控制台与协作看板插件（插件 ID：`antigravity-agent-desk`），用于在本地统一管理 **Codex CLI**、**GitHub Copilot CLI** 和 **DSH（DeepSeek / Qwen）** 三个外部子代理的配置、额度、调度优先级与实时运行状态。

## 功能一览

### 1. 子代理控制台（`open_agent_desk`）
- **三代理自动探测**：自动检测本机已安装的 Codex、Copilot、DSH CLI，支持单代理、双代理或三代理环境。
- **统一执行控制**：集中配置各代理的开关、默认模型、推理强度、权限模式（`read-only` / `workspace-write`）与双超时阈值。
- **额度与计费视图**：
  - **Codex**：查看 5 小时 / 周窗口剩余额度、重置倒计时与额外重置机会，兼容 Windows 原生 `.exe` 与 npm 全局安装的 `.cmd` shim。
  - **GitHub Copilot CLI**：离线读取本地模型与用量账本，支持手动实时刷新模型列表、支持推理档位及 AI Credits / Premium Requests 消耗。
  - **DSH（DeepSeek / Qwen）**：支持官方与第三方渠道模型及推理档位，查看实时余额、单轮思考熔断阈值（默认 60 秒）以及北京时间峰谷价切换倒计时（支持 `data/holidays.json` 自定义节假日覆盖）。
- **个性化外观**：内置「风绫 / 花月 / 墨月」三套持久化主题，支持自定义顶部横幅与拖拽缩放构图。

### 2. 实时协作看板（`open_collab_board`）
- **独立副窗口视图**：纯本地读取 `data/activity.jsonl`，零额外模型 Token 消耗。
- **多维度筛选与分页**：支持按「当前对话 / 当前项目 / 全部工作区」筛选；消息流按每页 10 条分页，点击消息可直接打开对应的派发任务单与回执文档。
- **可视调度优先级**：原生 SVG 展示 `@提及` 协作关系图，可直接手动调整三个子代理的优先顺位并自动同步至 `rules/AGENTS.md`。
- **运行状态与干预**：实时展示主控与三代理的在线状态、探针宽限状态与耗时，支持一键终止进程树与清空看板。

### 3. 侧边栏 Codex 限额卡片（可选，配合 `theme-patch`）
- 安装时自动以标记块方式无侵入同步至 `~/.gemini/antigravity/theme-patch/user/`，不影响已有自定义样式与其他插件卡片。
- 自动停靠在侧边栏系统设置入口或其他卡片上方，完整展示 `周限额` / `5h限额` 进度条与重置倒计时，支持窄侧边栏双环折叠。
- 支持静息褪色（自动跟随侧边栏卡片褪色开关）、鼠标悬停棱镜扫光点亮与按压回弹，点击卡片即可旋转图标手动强制刷新实时额度。

### 4. 多信号防误杀运行监控
- **双超时 + 活性宽限**：结合「无输出静默超时」与「总时长兜底」，在静默临界点通过进程树 CPU/I/O 增量及三代理本地会话文件增长进行活性探测，避免长耗时任务被误判卡死。
- **DSH 流式进度与自动清理**：默认模式下内部流式消费 NDJSON 事件，在 `stderr` 输出节流后的可读步骤进度（`stdout` 与 `-OutputFile` 保持纯文本结果），保留思考超时熔断，并在启动前自动清理过期孤儿临时补丁文件。
- **统一退出码规范**：代理关闭返回 `42`，未找到 CLI 返回 `127`，静默或总时长超时清理进程树后返回 `124`，DSH 单轮持续思考超限熔断返回 `125`。

## 安装与升级

### 环境要求
- Node.js 22+
- Windows PowerShell（5.1 或 PowerShell 7）
- 支持 MCP Apps 的 Antigravity，以及至少一个已配置的本地 CLI（Codex / Copilot / DSH）

### 一键安装 / 无损升级

直接从 GitHub 安装：

```powershell
npx -y github:2512307025feng-art/Antigravity-agent-desk
```

或克隆本仓库后在根目录执行：

```powershell
node .\bin\install.mjs
```

默认安装到 `~/.gemini/config/plugins/antigravity-agent-desk`，自动安装依赖、构建界面并同步侧边栏卡片。重复执行即可无损升级，`data/` 下的个人设置、用量账本、缓存和横幅构图会完整保留。

安装完成后，在 Antigravity 中启用插件，重启应用或在 MCP Servers 设置中刷新 `antigravity-agent-desk_desk` 即可使用。

### 安装器常用参数

| 参数 | 说明 |
| --- | --- |
| `--dir <路径>` | 指定目标安装目录（优先于 `ANTIGRAVITY_PLUGIN_DIR`）。 |
| `--theme-patch-user-dir <路径>` | 指定 `theme-patch/user` 目录以同步侧边栏 Codex 限额卡片。 |
| `--skip-theme-patch` | 跳过同步侧边栏 Codex 限额卡片。 |
| `--dry-run` | 仅预览安装/升级步骤，不修改磁盘。 |
| `--skip-npm` | 仅复制文件，跳过依赖安装与界面构建。 |
| `--uninstall` | 卸载插件代码与构建产物，保留 `data/`。 |
| `--uninstall --purge-data` | 连同 `data/` 一并删除。 |
| `-h` / `--help` | 查看帮助。 |

## 日常使用

### MCP 视图入口

| 工具名 | 展示位置 | 用途 |
| --- | --- | --- |
| `open_agent_desk` | 侧栏全局 / 副窗口 | 打开「子代理控制台」，管理三代理设置、额度与横幅。 |
| `open_collab_board` | 副窗口 | 打开「协作看板」，查看运行状态、消息流与调度优先级。 |

### 手动调用调度脚本

```powershell
.\scripts\run-codex-sol.ps1 -Prompt '检查当前目录的项目结构' -Mode read-only
.\scripts\run-copilot-agent.ps1 -Prompt '检查当前目录的项目结构' -Mode read-only
.\scripts\run-dsh-agent.ps1 -Prompt '总结当前目录的 README' -Mode read-only
```

## 常用环境变量与本地数据

| 环境变量 | 说明 | 默认值 |
| --- | --- | --- |
| `ANTIGRAVITY_PLUGIN_DIR` | 插件安装/升级目标目录 | `~/.gemini/config/plugins/antigravity-agent-desk` |
| `AGENT_DESK_DATA_DIR` | 数据目录（`--data-dir` 优先） | 插件目录内的 `data/` |
| `CODEX_HOME` / `CODEX_BIN` | Codex 配置目录 / 可执行文件路径 | `~/.codex` / 自动探测 |
| `COPILOT_HOME` / `COPILOT_BIN` | Copilot 配置目录 / 可执行文件路径 | `~/.copilot` / 自动探测 |
| `DSH_HOME` / `DSH_CLI_PATH` | DSH 配置目录 / 可执行文件路径 | `~/.dsh` / 自动探测 |
| `ANTIGRAVITY_DESK_QUOTA_PORT` | 侧边栏本地回环额度服务端口 | `18765` |
| `ANTIGRAVITY_DESK_DISABLE_QUOTA_HTTP` | 设为 `1` 关闭侧边栏回环额度服务 | 未关闭 |

所有运行数据均保存在插件目录的 `data/` 下，无损升级时自动保留：

- `settings.json`：三代理配置、主题、优先级与超时参数。
- `activity.jsonl`：协作看板活动日志（自动滚动裁剪）。
- `codex-quota-snapshot.json`：侧边栏卡片读取的 Codex 额度本地快照。
- `copilot-models-cache.json` / `copilot-usage.json`：Copilot 模型缓存与本地用量账本。
- `holidays.json`（可选）：自定义 DeepSeek 峰谷价节假日覆盖表，如 `{"2028":[["2028-01-01","2028-01-03"]]}`。

## 本地开发与测试

```powershell
npm run build:ui
npm test
```

- `npm run build:ui`：构建 `dist/app.html`（控制台）与 `dist/board.html`（协作看板）。
- `npm test`：离线运行后端、安装器、侧边栏服务、`theme-patch` 同步、看板活性与监控脚本全部单元测试。

## 许可证

[MIT License](LICENSE)
