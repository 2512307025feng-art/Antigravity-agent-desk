---
name: antigravity-codex-dsh-desk
description: 打开子代理控制台（Codex + DSH DeepSeek/Qwen），查看 Codex 5h/一周余额与 DeepSeek 本地余额，切换各自插件开关、模型（含 Qwen）、推理强度、权限与卡死超时阈值，或调用 DSH 子代理执行任务。
---

# 子代理控制台（Codex + DSH / Qwen）

## 1. 打开控制台面板
当用户要求打开 Codex / DeepSeek / Qwen 设置、查看余额/额度、切换总开关或模型参数时，直接调用 `antigravity-codex-dsh-desk_desk` 服务器的 MCP 工具 `open_agent_desk`。用户也可从左侧边栏或右侧栏 `+` 菜单点击 **「子代理控制台」** 打开。

## 2. 委派给 Codex 子代理

当用户要求调用 Codex 且面板开关已开启时，使用 `~/.gemini/config/plugins/antigravity-codex-dsh-desk/scripts/run-codex-sol.ps1`。脚本读取面板的模型、推理强度、极速模式和超时设置。

## 3. 委派给 DSH（DeepSeek / Qwen）子代理

当用户要求调用 DeepSeek、DSH 或千问（Qwen）作为子代理，且面板中 `dsh.enabled` 为开启状态时，使用 `~/.gemini/config/plugins/antigravity-codex-dsh-desk/scripts/run-dsh-agent.ps1`。脚本读取面板的渠道、模型、权限和超时设置，并为本次调用通过 `--patch` 注入 `desktop/cordis.patch.yml` 中配置的自定义渠道。

```powershell
powershell -ExecutionPolicy Bypass -File (Join-Path $HOME ".gemini/config/plugins/antigravity-codex-dsh-desk/scripts/run-dsh-agent.ps1") `
  -WorkDir "<项目根目录>" `
  -PromptFile "<任务文件.md>" `
  -OutputFile "<输出文件.md>"
```

以下参数可覆盖本次调用的设置。

- `-Provider deepseek-official` 或 `-Provider qwen`
- `-Model deepseek-flash` / `-Model qwen3.8-flash` / `-Model qwen3.7-plus` 等
- `-Mode read-only` 或 `-Mode workspace-write`
- `-TimeoutSec 240`
- `-SessionId <id>`（续聊）
