# Codex Sol Desk

Codex Sol Desk 是 Antigravity 的本地 MCP Apps 控制台。它集中管理 Codex 和 DSH（DeepSeek Harness）子代理，显示 Codex 5 小时与一周额度、DeepSeek 余额及当日用量。

## 核心特性

- **双代理控制**可独立启停 Codex 与 DSH，分别设置模型、权限和超时。DSH 读取桌面配置，可在 DeepSeek 官方、Qwen 等已配置渠道之间切换。
- **三套主题**包括「风绫 / 花月 / 墨月」。风绫默认横幅是原创 SVG 插画，也可以上传自己的图片，拖动调整构图、微调缩放并保存。
- **Codex 极速推理**为支持的模型启用 `service_tier="priority"`，适用模型的速度约为 1.5× 或 2×，具体取决于模型。面板也可将模型、推理强度和速度档位同步到 Codex 全局 `config.toml`。
- **双保险超时**同时监控无输出时长与任务总时长。关闭代理时启动脚本返回 `42`，触发超时后终止进程树并返回 `124`。
- **DeepSeek 实时余额与峰谷价**可手动刷新余额，失败后回退到本地账本。面板按北京时间显示 DeepSeek 官方渠道下一次峰谷价切换的倒计时，内置 2026 年节假日表。

## 安装与构建

准备 Node.js 22 或以上版本及支持 MCP Apps 的 Antigravity。Windows 上运行代理脚本需要 PowerShell，以及对应的 Codex CLI 或 DeepSeek Harness。以下命令中的 `OWNER` 请替换为仓库所有者。

```powershell
$checkout = Join-Path $HOME '.gemini/config/plugins/codex-sol-desk'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $checkout) | Out-Null
git clone https://github.com/OWNER/codex-sol-desk.git $checkout
Set-Location $checkout
npm install
npm run build:ui
```

在 Antigravity 中启用插件后，从侧栏打开「子代理控制台」，也可以调用 `open_codex_desk`。插件的 MCP 入口在 [mcp_config.json](mcp_config.json) 中。两个启动脚本都位于 `scripts/`，默认读取插件目录下的 `data/settings.json`。

## 环境变量

请在启动 Antigravity 或调用脚本之前设置需要覆盖的变量。通常只需要填写未被自动发现的目录或程序路径。

| 变量 | 用途 | 默认行为 |
| --- | --- | --- |
| `CODEX_HOME` | Codex 配置、模型缓存与会话目录 | 使用 `~/.codex` |
| `CODEX_BIN` | Codex CLI 的完整路径。面板的实时额度 RPC 使用可直接执行的二进制。 | 启动脚本在 `PATH`、Windows 应用包及 npm 全局目录中检测 |
| `DSH_HOME` | DSH 桌面配置、账本与凭据目录 | 使用 `~/.dsh` |
| `DSH_CLI_PATH` | DSH CLI 的完整路径 | 启动脚本依次检查 `PATH`、Windows 卸载注册表和 DeepSeek Harness 常见安装目录 |

运行脚本时，可通过 `-CodexPath` 或 `-DshPath` 指定本次调用使用的 CLI，也可通过 `-SettingsPath` 指定面板设置文件。

## 安全与隐私

面板、MCP 服务和设置文件均在本地运行，默认从磁盘读取额度与余额，后台零网络轮询。峰谷价倒计时在面板内更新。

插件不上传或打印密钥和凭据。手动查询实时额度或余额时，Codex 或 DeepSeek 使用现有登录态或 API 凭据完成相应服务的认证。代理任务由相应 CLI 与所选服务通信。个人设置、自定义横幅与构图保存在 `data/`，该目录默认由 Git 忽略。

## 本地开发与测试

```sh
npm run build:ui
npm test
```

构建产物位于 `dist/app.html`。安装依赖后，可以在全新检出的目录中离线运行测试。测试使用临时目录模拟 Codex 会话、模型缓存、DSH 渠道和账本，模拟实时余额接口，并启动本地 MCP stdio 进程验证工具与 UI 资源。

## 许可证

项目采用 [MIT 许可证](LICENSE)。
