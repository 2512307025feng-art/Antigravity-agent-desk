---
name: antigravity-agent-desk
description: 打开三合一子代理控制台（GitHub Copilot CLI + DSH DeepSeek/Qwen + Codex），查看 Copilot 额度/今日账本、DeepSeek 余额与 Codex 5h/一周余额，切换各自开关、模型、推理强度、权限与双超时，或按默认优先级委派三代理执行任务；另有独立副窗口「协作看板」（`open_collab_board`），实时查看工作区成员状态、`@提及` 关系图与派发/回报消息流。
---

# 子代理控制台（GitHub Copilot CLI + DSH + Codex）

## 1. 打开控制台面板

当用户要求打开 GitHub Copilot / DeepSeek / Qwen / Codex 设置、查看余额/额度、切换总开关或模型参数时，直接调用 `antigravity-agent-desk_desk` 服务器的 MCP 工具 `open_agent_desk`。用户也可从左侧边栏或右侧栏 `+` 菜单点击 **「子代理控制台」** 打开。

## 2. 打开协作看板（独立副窗口）

当用户想实时查看当前工作区/近期子代理运行状态、`@提及` 协作关系图、任务派发与回报消息流，或一键终止运行中实例时，调用 `antigravity-agent-desk_desk` 服务器的 MCP 工具 `open_collab_board`。支持可选 `workDir` 参数按工作目录筛选，也可空参数直接打开（汇总全部工作区）。该工具固定以 `aux_pane` 独立副窗口打开，标题为「协作看板」。

协作看板为纯本地设计：只读取插件目录下的 `data/activity.jsonl`，零外部依赖、零网络轮询、零模型 Token 消耗；它与原「子代理控制台」（`open_agent_desk`）相互独立，不会改动控制台的面板状态。看板内提供主控与三代理共 4 名成员的实时状态卡与运行计时、原生 SVG 绘制的 `@提及` 关系图、群聊式派发/回报消息流，以及僵尸进程自动校准、白名单校验的一键终止（`desk_stop_run`）与清空看板。

## 3. 委派给 GitHub Copilot CLI 子代理（日常连续主力）

作为日常连续主力（默认模型 `mai-code-2`），当面板中 `copilot.enabled` 为开启状态时，使用 `~/.gemini/config/plugins/antigravity-agent-desk/scripts/run-copilot-agent.ps1` 承担强耦合主干开发、多文件工程实现、前端页面与交互重构、长上下文连续迭代及 GitHub 生态相关任务；当 Codex 5h/周额度偏紧时无缝承接全部重型编码与测试任务。脚本自动读取面板的模型、推理强度、权限和双超时设置，并将本次 AI Credits / Premium Requests / Token 消耗自动聚合写入 `data/copilot-usage.json`。

```powershell
powershell -ExecutionPolicy Bypass -File (Join-Path $HOME ".gemini/config/plugins/antigravity-agent-desk/scripts/run-copilot-agent.ps1") `
  -WorkDir "<项目根目录>" `
  -PromptFile "<任务文件.md>" `
  -OutputFile "<输出文件.md>"
```

常用覆盖参数：
- `-Model mai-code-2` / `-Model claude-sonnet-5.5` / `-Model gpt-6.2-sol` / `-Model auto` 等
- `-ReasoningEffort none|minimal|low|medium|high|xhigh|max`（不传时按本地模型缓存中该模型的 `supportedReasoningEfforts` 自动决定是否传递）
- `-Mode read-only`（禁用 `write` 与 `shell`，不开启 `--allow-all-tools`）或 `-Mode workspace-write`（开启 `--allow-all-tools` 并默认禁止 `shell(git push)`，严守工作区边界）
- `-TimeoutSec 240` / `-MaxTotalTimeoutSec 1800`
- `-SessionId <id>`（续聊或指定会话 ID）
- `-Json`（输出 JSONL 格式）

## 4. 委派给 Codex 子代理（ChatGPT Plus 高价值主力 · 优先吃满 5h/周窗）

ChatGPT Plus 额度按 5 小时与每周滑动重置、过期清零。当面板开关（`enabled`）已开启且额度充裕时，主动调用 `~/.gemini/config/plugins/antigravity-agent-desk/scripts/run-codex-sol.ps1` 承担后端核心模块、复杂算法与契约实现、疑难 Bug 排查、核心单测生成，以及对 Copilot 产出的独立第二视角安全/并发审查，可与 Copilot 按文件隔离并行提速；5h 或周额偏低时自动收缩为仅做高价值复核。脚本自动读取面板的模型、推理强度、极速模式和双超时设置。

```powershell
powershell -ExecutionPolicy Bypass -File (Join-Path $HOME ".gemini/config/plugins/antigravity-agent-desk/scripts/run-codex-sol.ps1") `
  -WorkDir "<项目根目录>" `
  -PromptFile "<任务文件.md>" `
  -Mode workspace-write
```

## 5. 委派给 DSH（DeepSeek / Qwen）子代理（简单重复并发副手 · 峰谷弹性分流）

当需要处理简单、独立、可并发的重复性任务（或用户指定 DeepSeek / DSH / 千问），且面板中 `dsh.enabled` 为开启状态时，使用 `~/.gemini/config/plugins/antigravity-agent-desk/scripts/run-dsh-agent.ps1`。脚本读取面板的渠道、模型、推理强度、权限、双超时和思考熔断设置，并通过 `--patch` 注入 `desktop/cordis.patch.yml` 中配置的自定义渠道；默认保持 2–4 路短生命周期并发、即用即消。北京时间谷价半价时段（工作日 `12:00–14:00`、`18:00–次日 09:00` 及周末/法定节假日全天）可积极分流批量简单重复活、常规文档与轻量单测；峰价时段（工作日 `09:00–12:00`、`14:00–18:00`）克制调用，仅用于短平快只读摸底。

日常独立任务默认使用 `off`。由主控完成分析、拆解和决策，任务书给出明确可执行的动作。Codex 额度不足且 DSH 需要接手推理任务时，先拆成 2–4 个小步骤，再使用 `low`。显式传入 `-ReasoningEffort` 优先于面板档位，临时配置将所选档位应用到 DeepSeek 官方 API Key、账号渠道和 Qwen、GLM 等支持思考的模型。

单轮持续思考超限时，脚本会终止进程树并返回 `125`。面板默认阈值为 60 秒，设为 `0` 可关闭熔断。收到 `125` 后，将任务拆小并用 `-ReasoningEffort off` 重新委派。

```powershell
powershell -ExecutionPolicy Bypass -File (Join-Path $HOME ".gemini/config/plugins/antigravity-agent-desk/scripts/run-dsh-agent.ps1") `
  -WorkDir "<项目根目录>" `
  -PromptFile "<任务文件.md>" `
  -OutputFile "<输出文件.md>"
```

常用覆盖参数：
- `-Provider deepseek-official` 或 `-Provider qwen`
- `-Model deepseek-flash` / `-Model qwen3.8-flash` / `-Model qwen3.7-plus` 等
- `-Mode read-only` 或 `-Mode workspace-write`
- `-ReasoningEffort off|low|high|max`
- `-MaxThinkingSec 60`（单轮思考熔断阈值，`0` 关闭）
- `-TimeoutSec 240` / `-MaxTotalTimeoutSec 1800`
- `-SessionId <id>`（续聊）

## 6. 三代理协同分工建议（双主力 + 峰谷弹性阵型）

1. **GitHub Copilot CLI（日常连续主力，默认模型 `mai-code-2`）**：承担强耦合主干开发、多文件工程实现、前端页面与交互重构、长上下文连续迭代及 GitHub 生态任务；Codex 额度偏紧时无缝承接全部重活。
2. **Codex CLI（ChatGPT Plus 高价值主力 · 优先吃满 5h/周窗）**：额度充裕时主动高频派发，承担后端核心模块、复杂算法与契约、疑难 Bug 排查、核心单测及独立第二视角审查，与 Copilot 错位并行；5h 或周额偏低时退回只做关键复核。
3. **DSH（DeepSeek / Qwen · 简单重复并发副手，峰谷弹性分流）**：专注简单、独立、可并发的重复任务（只读摸底、信息抽取、多目标核对、文档/小脚本与模板化机械改动），保持 2–4 路即用即消并发；谷价半价时段（工作日 `12:00–14:00`、`18:00–09:00` 及周末节假日全天）积极分流，峰价时段（工作日 `09:00–12:00`、`14:00–18:00`）克制调用。
4. **并发写隔离**：任意多代理并发运行时，只读任务统一传 `-Mode read-only`；写任务严禁同时修改同一文件，必须划分独立目录或独立输出路径后再由主代理汇总验收。
