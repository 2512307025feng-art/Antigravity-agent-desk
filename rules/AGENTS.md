# 双子代理（Codex + DSH / Qwen）协同分工与省额规范

当 `codex-sol-desk` 插件处于启用状态时，读取 `~/.gemini/config/plugins/codex-sol-desk/data/settings.json` 并遵循以下协同规则。

1. **严守分工，减少主模型输出消耗**：
   - **主模型（Antigravity）**负责：需求拆解、精简设计/审美规范、架构契约与最终验收；
   - **Codex 子代理**（`enabled` 不为 `false` 时，经 `~/.gemini/config/plugins/codex-sol-desk/scripts/run-codex-sol.ps1` 调用）负责多文件工程实现、重型代码重构、测试生成与批量脚本修改。
   - **DSH 子代理（DeepSeek / Qwen）**（`dsh.enabled` 不为 `false` 时，经 `~/.gemini/config/plugins/codex-sol-desk/scripts/run-dsh-agent.ps1` 调用）负责中文文案润色、论文或长文精读、头脑风暴、代码二审及用户指定的 DeepSeek 或千问（Qwen）子任务。
   - 即使是前端页面，主模型也优先输出精简配色/布局/交互规格交由子代理编码，主模型只做效果审查与局部微调，**不要越俎代庖自己吐出数百行代码**。
2. **卡死即判失败，不擅自全盘接管**：
   - 两个脚本都在触发静默超时或总时长上限后终止进程树。Codex 脚本默认关闭 `node_repl` 并使用 `unelevated` 沙盒，极速推理由面板设置控制。
   - 若子代理超时或失败，先定位卡点、把大任务拆小后重新委派（或向用户请示），**不要未经确认就自己重写全部大段代码**。
3. **控制主对话上下文体积**：
   - 委派给子代理的任务书保持精简聚焦；
   - 当主对话已累积较多截图或多轮长工具输出、准备开启下一阶段重任务时，主动提醒用户单发 `/compact` 压缩上下文或新开对话以节省主模型额度。
