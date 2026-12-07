[CmdletBinding()]
param(
    [string]$PromptFile,
    [string]$Prompt,
    [string]$WorkDir = (Get-Location).Path,
    [ValidateSet("", "read-only", "workspace-write")]
    [string]$Mode = "",
    [string]$Model = "",
    [ValidateSet("", "none", "minimal", "low", "medium", "high", "xhigh", "max")]
    [string]$ReasoningEffort = "",
    [ValidateRange(0, 2147483647)]
    [int]$TimeoutSec = 0,
    [ValidateRange(0, 2147483647)]
    [int]$MaxTotalTimeoutSec = 0,
    [string]$OutputFile,
    [string]$SessionId,
    [switch]$Json,
    [string]$CopilotPath,
    [string]$SettingsPath = "",
    [string]$ConversationId = ""
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($SettingsPath)) {
    $SettingsPath = Join-Path (Split-Path -Parent $PSScriptRoot) "data\settings.json"
}

# Windows PowerShell 5.1+ 默认编码非 UTF-8，强制无 BOM UTF-8 避免中文乱码
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = $utf8NoBom
try { [Console]::OutputEncoding = $utf8NoBom } catch {}

# ---- 活动采集：加载共享助手并准备本次运行上下文 ----
$activityLoggerPath = Join-Path $PSScriptRoot "activity-logger.ps1"
if (Test-Path -LiteralPath $activityLoggerPath -PathType Leaf) {
    try { . $activityLoggerPath } catch {}
}
if (-not (Get-Command -Name New-DeskActivityRunId -ErrorAction SilentlyContinue)) {
    function New-DeskActivityRunId { return [Guid]::NewGuid().ToString("N").Substring(0, 12) }
    function Format-DeskActivitySummary { param([string]$Text = "", [int]$MaxLength = 120) return "" }
}
if (-not (Get-Command -Name Resolve-DeskConversationId -ErrorAction SilentlyContinue)) {
    function Resolve-DeskConversationId { param([string]$ConversationId, [string]$PromptFile) return "" }
}
if (-not (Get-Command -Name Save-DeskRunDocument -ErrorAction SilentlyContinue)) {
    function Save-DeskRunDocument { param([string]$DataDir, [string]$RunId, [string]$Kind, [string]$Content) return "" }
}
if (-not (Get-Command -Name Write-DeskActivityStart -ErrorAction SilentlyContinue)) {
    function Write-DeskActivityStart {}
}
if (-not (Get-Command -Name Write-DeskActivityFinish -ErrorAction SilentlyContinue)) {
    function Write-DeskActivityFinish {}
}

# Keep a basic supervisor available when this launcher is copied on its own.
$livenessMonitorPath = Join-Path $PSScriptRoot "liveness-monitor.ps1"
if (Test-Path -LiteralPath $livenessMonitorPath -PathType Leaf) { . $livenessMonitorPath }
$hasLivenessMonitor = [bool](Get-Command Invoke-DeskProcessMonitor -ErrorAction SilentlyContinue)
if (-not $hasLivenessMonitor) {
    function Stop-DeskProcessTree {
        param([System.Diagnostics.Process]$Process)
        $taskkillOk = $false
        $exited = $false
        try {
            if (-not $Process.HasExited) {
                try {
                    & taskkill.exe /T /F /PID $Process.Id 2>&1 | Out-Null
                    $taskkillOk = $LASTEXITCODE -eq 0
                } catch {}
                if (-not $Process.HasExited) { $Process.Kill() }
            }
            $exited = $Process.WaitForExit(1000)
        } catch {
            try { $exited = $Process.HasExited } catch {}
        }
        return @{ killOk = $exited; detail = "taskkill_ok=$taskkillOk, root_exited=$exited" }
    }

    function Invoke-DeskProcessMonitor {
        param(
            [System.Diagnostics.Process]$Process,
            [int]$IdleTimeoutSec,
            [int]$MaxTotalTimeoutSec,
            [System.Diagnostics.Stopwatch]$TotalSw,
            [byte[]]$PromptBytes,
            [System.Text.StringBuilder]$Stdout,
            [System.Text.StringBuilder]$Stderr,
            [System.Text.StringBuilder]$OutputText
        )
        $drainGrace = 5000
        $drainOverride = 0
        if ([int]::TryParse($env:ANTIGRAVITY_DESK_DRAIN_GRACE_MS, [ref]$drainOverride)) {
            $drainGrace = [Math]::Max(0, $drainOverride)
        }
        $streams = @(
            @{ reader = $Process.StandardOutput; console = [Console]::Out; text = $Stdout; full = $OutputText; buffer = [char[]]::new(4096) }
            @{ reader = $Process.StandardError; console = [Console]::Error; text = $Stderr; buffer = [char[]]::new(4096) }
        )
        foreach ($stream in $streams) { $stream.read = $stream.reader.ReadAsync($stream.buffer, 0, $stream.buffer.Length) }
        $stdin = $Process.StandardInput.BaseStream
        $write = if ($null -ne $PromptBytes) { $stdin.WriteAsync($PromptBytes, 0, $PromptBytes.Length) }
        if (-not $write) { $stdin.Close() }
        $lastOutput = ""
        $lastOutputElapsed = 0.0
        $exitElapsed = $null
        while ($true) {
            for ($pass = 0; $pass -lt 64; $pass++) {
                $ready = $false
                foreach ($stream in $streams) {
                    if ($null -eq $stream.read -or -not $stream.read.IsCompleted) { continue }
                    $ready = $true
                    try { $n = $stream.read.GetAwaiter().GetResult() }
                    catch { $stream.read = $null; continue }
                    if ($n -eq 0) { $stream.read = $null; continue }
                    $lastOutputElapsed = $TotalSw.Elapsed.TotalSeconds
                    $lastOutput = [datetime]::UtcNow.ToString("o")
                    $chunk = [string]::new($stream.buffer, 0, $n)
                    if ($stream.text.Length -lt 256KB) {
                        [void]$stream.text.Append($chunk, 0, [Math]::Min($n, 256KB - $stream.text.Length))
                    }
                    if ($null -ne $stream.full) { [void]$stream.full.Append($chunk) }
                    try { $stream.console.Write($chunk) } catch {}
                    $stream.read = $stream.reader.ReadAsync($stream.buffer, 0, $stream.buffer.Length)
                }
                if (-not $ready) { break }
            }
            $elapsed = $TotalSw.Elapsed.TotalSeconds
            if ($Process.HasExited) {
                if ($null -eq $exitElapsed) { $exitElapsed = $elapsed }
                if ($null -eq $streams[0].read -and $null -eq $streams[1].read) {
                    return @{ exitCode = $Process.ExitCode; lastOutputAt = $lastOutput }
                }
                if (($elapsed - $exitElapsed) * 1000 -ge $drainGrace) {
                    return @{ exitCode = $Process.ExitCode; lastOutputAt = $lastOutput; detail = "pipe_drain_expired" }
                }
            } else {
                $reason = if ($elapsed -ge $MaxTotalTimeoutSec) { "total_timeout" }
                    elseif ($elapsed - $lastOutputElapsed -ge $IdleTimeoutSec) { "idle_timeout" }
                if ($reason) {
                    if ($Process.HasExited) { continue }
                    $stopped = Stop-DeskProcessTree -Process $Process
                    return @{ exitCode = 124; timeoutReason = $reason; killOk = $stopped.killOk; detail = $stopped.detail; lastOutputAt = $lastOutput }
                }
            }
            if ($write -and $write.IsCompleted) {
                try { $stdin.Close() } catch {}
                $write = $null
            }
            Start-Sleep -Milliseconds 25
        }
    }
}

$activityStopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$activityRunId = New-DeskActivityRunId
$activityFinishWritten = $false
$activityAllowOutputFileArchive = $false
$monitorResult = @{}
$activityPid = $null
$activityDataDir = ""
try { $activityDataDir = Split-Path -Parent ([System.IO.Path]::GetFullPath($SettingsPath)) } catch {}
if ([string]::IsNullOrWhiteSpace($activityDataDir)) {
    $activityDataDir = Join-Path (Split-Path -Parent $PSScriptRoot) "data"
}
$activityWorkDir = $WorkDir
try { $activityWorkDir = [System.IO.Path]::GetFullPath($WorkDir) } catch {}
$activityConversationId = Resolve-DeskConversationId -ConversationId $ConversationId -PromptFile $PromptFile
$activityPromptFile = ""
$activityPromptSummary = ""
try {
    if (-not [string]::IsNullOrWhiteSpace($PromptFile)) {
        $earlyPromptPath = [System.IO.Path]::GetFullPath($PromptFile)
        if (Test-Path -LiteralPath $earlyPromptPath -PathType Leaf) {
            $activityPromptFile = $earlyPromptPath
            $activityPromptSummary = Format-DeskActivitySummary -Text ([System.IO.File]::ReadAllText($earlyPromptPath, $utf8NoBom)) -MaxLength 120
        }
    } elseif (-not [string]::IsNullOrWhiteSpace($Prompt)) {
        $activityPromptFile = Save-DeskRunDocument -DataDir $activityDataDir -RunId $activityRunId -Kind "prompt" -Content $Prompt
        $activityPromptSummary = Format-DeskActivitySummary -Text $Prompt -MaxLength 120
    }
} catch {}

function Write-DeskActivityFinishEvent {
    param(
        [string]$Status,
        [int]$ExitCode,
        [string]$OutputSummary = "",
        [string]$Stdout = "",
        [string]$Stderr = "",
        [object]$Usage = $null
    )
    if ($script:activityFinishWritten) { return }
    $script:activityFinishWritten = $true
    try {
        $requestedOutputFile = $script:OutputFile
        if ($script:resolvedOutputFile) { $requestedOutputFile = $script:resolvedOutputFile }
        $event = @{
            runId = $script:activityRunId
            agent = "copilot"
            from = "主控"
            to = "Copilot"
            model = $script:activityModel
            mode = $script:activityMode
            workDir = $script:activityWorkDir
            pid = $script:activityPid
            conversationId = $script:activityConversationId
            promptSummary = $script:activityPromptSummary
            status = $Status
            exitCode = $ExitCode
            durationMs = [long]$script:activityStopwatch.ElapsedMilliseconds
            outputSummary = $OutputSummary
        }
        if ($script:activityPromptFile) { $event["promptFile"] = $script:activityPromptFile }
        if ($null -ne $Usage) { $event["usage"] = $Usage }
        Write-DeskActivityFinish -DataDir $script:activityDataDir -Event $event -OutputFile $requestedOutputFile `
            -Stdout $Stdout -Stderr $Stderr -AllowOutputFileArchive $script:activityAllowOutputFileArchive `
            -TimeoutReason $script:monitorResult.timeoutReason -KillOk $script:monitorResult.killOk `
            -LastOutputAt $script:monitorResult.lastOutputAt -LivenessDetail $script:monitorResult.detail
    } catch {}
}

# 读取子代理控制台持久化配置中的 copilot 配置块
$desk = $null
if (-not [string]::IsNullOrWhiteSpace($SettingsPath) -and (Test-Path -LiteralPath $SettingsPath -PathType Leaf)) {
    try {
        $rawCfg = [System.IO.File]::ReadAllText($SettingsPath, $utf8NoBom) | ConvertFrom-Json
        $desk = $rawCfg.copilot
    } catch {
        Write-Warning "读取子代理控制台配置失败，使用默认参数。"
    }
}

$allowedEfforts = @("none", "minimal", "low", "medium", "high", "xhigh", "max")
$effectiveModel = if (-not [string]::IsNullOrWhiteSpace($Model)) {
    $Model.Trim()
} elseif ($null -ne $desk -and $desk.model -is [string] -and -not [string]::IsNullOrWhiteSpace($desk.model)) {
    $desk.model.Trim()
} else {
    "auto"
}

$effectiveMode = if (-not [string]::IsNullOrWhiteSpace($Mode)) {
    $Mode.ToLowerInvariant()
} elseif ($null -ne $desk -and $desk.mode -cin @("read-only", "workspace-write")) {
    $desk.mode
} else {
    "workspace-write"
}

# 活动事件使用规范化后的模型/模式，便于停用路径也携带最终生效值
$activityModel = [string]$effectiveModel
$activityMode = ([string]$effectiveMode).ToLowerInvariant()

if ($null -ne $desk -and $desk.enabled -is [bool] -and -not $desk.enabled) {
    $activityDisabledMessage = "GitHub Copilot 子代理已在子代理控制台中关闭（copilot.enabled=false）。请重新开启后再调用。"
    [Console]::Error.WriteLine($activityDisabledMessage)
    Write-DeskActivityFinishEvent -Status "disabled" -ExitCode 42 -OutputSummary (Format-DeskActivitySummary -Text $activityDisabledMessage -MaxLength 160) -Stderr $activityDisabledMessage
    exit 42
}

$effectiveTimeout = 240
if ($TimeoutSec -gt 0) {
    $effectiveTimeout = $TimeoutSec
} elseif ($null -ne $desk -and
    ($desk.timeoutSec -is [int] -or $desk.timeoutSec -is [long] -or $desk.timeoutSec -is [double]) -and
    $desk.timeoutSec -ge 30 -and $desk.timeoutSec -le 1800 -and $desk.timeoutSec -eq [Math]::Truncate($desk.timeoutSec)) {
    $effectiveTimeout = [int]$desk.timeoutSec
}

$effectiveTotalTimeout = 1800
if ($MaxTotalTimeoutSec -gt 0) {
    $effectiveTotalTimeout = $MaxTotalTimeoutSec
} elseif ($null -ne $desk -and
    ($desk.maxTotalTimeoutSec -is [int] -or $desk.maxTotalTimeoutSec -is [long] -or $desk.maxTotalTimeoutSec -is [double]) -and
    $desk.maxTotalTimeoutSec -ge 60 -and $desk.maxTotalTimeoutSec -le 7200 -and $desk.maxTotalTimeoutSec -eq [Math]::Truncate($desk.maxTotalTimeoutSec)) {
    $effectiveTotalTimeout = [int]$desk.maxTotalTimeoutSec
}

# 计算数据目录（优先沿用 SettingsPath 所在目录，方便隔离测试）
$dataDir = if (-not [string]::IsNullOrWhiteSpace($SettingsPath)) {
    Split-Path -Parent ([System.IO.Path]::GetFullPath($SettingsPath))
} else {
    Join-Path (Split-Path -Parent $PSScriptRoot) "data"
}
[void][System.IO.Directory]::CreateDirectory($dataDir)

# 决定是否传递 --reasoning-effort：命令行显式指定则直接透传；否则根据模型缓存支持列表判断
$hasEffortOverride = -not [string]::IsNullOrWhiteSpace($ReasoningEffort)
$emitReasoningEffort = ""
if ($hasEffortOverride) {
    $emitReasoningEffort = $ReasoningEffort.Trim().ToLowerInvariant()
} elseif ($effectiveModel -cne "auto" -and $null -ne $desk -and $desk.reasoningEffort -is [string]) {
    $candidateEffort = $desk.reasoningEffort.Trim().ToLowerInvariant()
    if ($candidateEffort -cin $allowedEfforts) {
        $modelsCachePath = Join-Path $dataDir "copilot-models-cache.json"
        if (Test-Path -LiteralPath $modelsCachePath -PathType Leaf) {
            try {
                $cacheObj = [System.IO.File]::ReadAllText($modelsCachePath, $utf8NoBom) | ConvertFrom-Json
                $cachedModels = @($cacheObj.models)
                $matched = $cachedModels | Where-Object { $_.id -eq $effectiveModel } | Select-Object -First 1
                if ($null -ne $matched -and $null -ne $matched.supportedReasoningEfforts) {
                    $supported = @($matched.supportedReasoningEfforts | ForEach-Object { ([string]$_).Trim().ToLowerInvariant() })
                    if ($candidateEffort -cin $supported) {
                        $emitReasoningEffort = $candidateEffort
                    }
                }
            } catch {
                # 缓存解析失败时不强传推理强度，避免 CLI 报不支持参数
            }
        }
    }
}

# 自动探测 copilot.exe：-CopilotPath -> COPILOT_BIN -> PATH -> %LOCALAPPDATA%\GitHubCopilotCLI\copilot.exe
$copilotExe = $null
foreach ($candidate in @($CopilotPath, $env:COPILOT_BIN)) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        $copilotExe = (Resolve-Path -LiteralPath $candidate).ProviderPath
        break
    }
}

if (-not $copilotExe) {
    $cmds = @(Get-Command copilot -CommandType Application -All -ErrorAction SilentlyContinue)
    $exeCmd = $cmds | Where-Object { [System.IO.Path]::GetExtension($_.Source) -ieq ".exe" } | Select-Object -First 1
    if ($exeCmd) {
        $copilotExe = $exeCmd.Source
    } elseif ($cmds.Count -gt 0) {
        $copilotExe = $cmds[0].Source
    }
}

if (-not $copilotExe -and $env:LOCALAPPDATA) {
    $candidate = Join-Path $env:LOCALAPPDATA "GitHubCopilotCLI\copilot.exe"
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $copilotExe = $candidate
    }
}

if (-not $copilotExe) {
    $activityMissingMessage = "未找到 GitHub Copilot CLI。请通过 -CopilotPath 或 COPILOT_BIN 指定路径，或安装 GitHub Copilot CLI。"
    [Console]::Error.WriteLine($activityMissingMessage)
    Write-DeskActivityFinishEvent -Status "failed" -ExitCode 127 -OutputSummary (Format-DeskActivitySummary -Text $activityMissingMessage -MaxLength 160) -Stderr $activityMissingMessage
    exit 127
}

if ([string]::IsNullOrWhiteSpace($PromptFile) -and [string]::IsNullOrWhiteSpace($Prompt)) {
    Write-Error "必须提供 -PromptFile 或 -Prompt 参数之一。"
    exit 2
}

if (-not [string]::IsNullOrWhiteSpace($PromptFile) -and -not [string]::IsNullOrWhiteSpace($Prompt)) {
    Write-Error "请只提供 -PromptFile 或 -Prompt 其中一个，不要同时传入。"
    exit 2
}

$resolvedWorkDir = [System.IO.Path]::GetFullPath($WorkDir)
if (-not (Test-Path -LiteralPath $resolvedWorkDir -PathType Container)) {
    Write-Error "工作目录不存在: $resolvedWorkDir"
    exit 2
}
$activityWorkDir = $resolvedWorkDir

$promptText = $Prompt
$fromPromptFile = $false
if (-not [string]::IsNullOrWhiteSpace($PromptFile)) {
    $fromPromptFile = $true
    $resolvedPromptFile = [System.IO.Path]::GetFullPath($PromptFile)
    if (-not (Test-Path -LiteralPath $resolvedPromptFile -PathType Leaf)) {
        Write-Error "Prompt 文件不存在: $resolvedPromptFile"
        exit 2
    }
    $promptText = [System.IO.File]::ReadAllText($resolvedPromptFile, $utf8NoBom)
}

if ([string]::IsNullOrWhiteSpace($promptText)) {
    Write-Error "任务内容不能为空。"
    exit 2
}
$activityPromptSummary = Format-DeskActivitySummary -Text $promptText -MaxLength 120

$resolvedOutputFile = $null
if (-not [string]::IsNullOrWhiteSpace($OutputFile)) {
    $resolvedOutputFile = [System.IO.Path]::GetFullPath($OutputFile)
    $outParent = Split-Path -Parent $resolvedOutputFile
    if ($outParent -and -not (Test-Path -LiteralPath $outParent)) {
        New-Item -ItemType Directory -Path $outParent -Force | Out-Null
    }
}

function Format-WinArg([string]$arg) {
    $escaped = $arg -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return "`"$escaped`""
}

function Write-Utf8File([string]$FilePath, [string]$Content) {
    [System.IO.File]::WriteAllText($FilePath, $Content, $utf8NoBom)
}

$usageTempPath = Join-Path $dataDir ("tmp-copilot-usage-" + [Guid]::NewGuid().ToString("N") + ".json")

# 短单行 inline prompt 使用 -p；多行、超长或来自 -PromptFile 时走 UTF-8 stdin 管道避免命令行长度与转义问题
$useStdinPrompt = $fromPromptFile -or ($promptText.Length -gt 4000) -or ($promptText -match "[\r\n\x00]")

$copilotArgs = @()
if (-not $useStdinPrompt) {
    $copilotArgs += @("-p", $promptText)
}
$copilotArgs += @("--stream", "on", "--no-ask-user", "--trust-folder")

if ($Json) {
    $copilotArgs += @("--output-format", "json")
}

if (-not [string]::IsNullOrWhiteSpace($effectiveModel)) {
    $copilotArgs += @("--model", $effectiveModel)
}

if (-not [string]::IsNullOrWhiteSpace($emitReasoningEffort)) {
    $copilotArgs += @("--reasoning-effort", $emitReasoningEffort)
}

if ($effectiveMode -eq "read-only") {
    # 只读模式：禁止文件写入与 shell 执行，不启用 --allow-all-tools
    $copilotArgs += @("--deny-tool=write", "--deny-tool=shell")
} else {
    # 工作区写入模式：允许工具自动执行，默认阻止高危 git push，且不传 --allow-all-paths 守住工作区边界
    $copilotArgs += @("--allow-all-tools", "--deny-tool=shell(git push)")
}

if (-not [string]::IsNullOrWhiteSpace($SessionId)) {
    $copilotArgs += @("--session-id", $SessionId.Trim())
}

$copilotArgs += @("--usage-output-file", $usageTempPath)

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$argumentLine = ($copilotArgs | ForEach-Object { Format-WinArg $_ }) -join " "
if ([System.IO.Path]::GetExtension($copilotExe) -in @(".cmd", ".bat")) {
    foreach ($value in @($effectiveModel, $SessionId, $emitReasoningEffort)) {
        if ($value -match '["\x00-\x1f]') {
            throw "使用批处理启动器时，模型、推理强度和会话 ID 不能包含引号或控制字符。"
        }
    }
    $psi.FileName = $env:ComSpec
    $psi.EnvironmentVariables["AGENT_DESK_COPILOT_COMMAND"] = $copilotExe
    $psi.EnvironmentVariables["AGENT_DESK_COPILOT_ARGUMENTS"] = $argumentLine
    $psi.Arguments = '/d /v:off /s /c ""%AGENT_DESK_COPILOT_COMMAND%" %AGENT_DESK_COPILOT_ARGUMENTS%"'
} else {
    $psi.FileName = $copilotExe
    $psi.Arguments = $argumentLine
}

$psi.WorkingDirectory = $resolvedWorkDir
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = $utf8NoBom
$psi.StandardErrorEncoding = $utf8NoBom
$psi.CreateNoWindow = $true

# 无显式代理环境变量时，按需继承 Windows 系统代理
if ([string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["HTTPS_PROXY"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["https_proxy"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["HTTP_PROXY"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["http_proxy"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["ALL_PROXY"]) -and
    [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["all_proxy"])) {
    try {
        $inet = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
        if ($inet -and $inet.ProxyEnable -eq 1 -and -not [string]::IsNullOrWhiteSpace([string]$inet.ProxyServer)) {
            $rawProxy = ([string]$inet.ProxyServer).Trim()
            $httpProxy = $null
            $httpsProxy = $null
            if ($rawProxy.Contains("=")) {
                foreach ($seg in $rawProxy.Split(";")) {
                    $idx = $seg.IndexOf("=")
                    if ($idx -le 0) { continue }
                    $proto = $seg.Substring(0, $idx).Trim().ToLowerInvariant()
                    $addr = $seg.Substring($idx + 1).Trim()
                    if (-not $addr) { continue }
                    if ($proto -eq "http") { $httpProxy = if ($addr -match '^[a-zA-Z]+://') { $addr } else { "http://$addr" } }
                    elseif ($proto -eq "https") { $httpsProxy = if ($addr -match '^[a-zA-Z]+://') { $addr } else { "http://$addr" } }
                    elseif (($proto -eq "socks" -or $proto -eq "socks5") -and -not $httpsProxy) { $httpsProxy = if ($addr -match '^[a-zA-Z]+://') { $addr } else { "socks5://$addr" } }
                }
            } else {
                $unified = if ($rawProxy -match '^[a-zA-Z]+://') { $rawProxy } else { "http://$rawProxy" }
                $httpProxy = $unified
                $httpsProxy = $unified
            }
            if (-not $httpsProxy) { $httpsProxy = $httpProxy }
            if (-not $httpProxy) { $httpProxy = $httpsProxy }
            if ($httpProxy) {
                $psi.EnvironmentVariables["HTTP_PROXY"] = $httpProxy
                $psi.EnvironmentVariables["http_proxy"] = $httpProxy
            }
            if ($httpsProxy) {
                $psi.EnvironmentVariables["HTTPS_PROXY"] = $httpsProxy
                $psi.EnvironmentVariables["https_proxy"] = $httpsProxy
            }
            if ([string]::IsNullOrWhiteSpace($psi.EnvironmentVariables["NO_PROXY"])) {
                $psi.EnvironmentVariables["NO_PROXY"] = "localhost,127.0.0.1,::1"
                $psi.EnvironmentVariables["no_proxy"] = "localhost,127.0.0.1,::1"
            }
        }
    } catch {}
}

$proc = [System.Diagnostics.Process]::new()
$proc.StartInfo = $psi

$activityErrorMessage = ""
$activityStdout = [System.Text.StringBuilder]::new()
$activityStderr = [System.Text.StringBuilder]::new()

$started = $false
$timedOut = $false
$exitCode = $null
try {
    $started = $proc.Start()
    if (-not $started) { throw "无法启动 GitHub Copilot CLI。" }

    $activityPid = [int]$proc.Id
    $activityStopwatch.Restart()
    $processStartedAt = ""
    $processStartUtc = [datetime]::MinValue
    try {
        $processStartUtc = $proc.StartTime.ToUniversalTime()
        $processStartedAt = $processStartUtc.ToString("o")
    } catch {}
    $activityStartEvent = @{
        runId = $activityRunId
        agent = "copilot"
        from = "主控"
        to = "Copilot"
        model = $effectiveModel
        mode = $activityMode
        workDir = $resolvedWorkDir
        pid = $activityPid
        conversationId = $activityConversationId
        promptSummary = $activityPromptSummary
        status = "running"
    }
    if ($activityPromptFile) { $activityStartEvent["promptFile"] = $activityPromptFile }
    Write-DeskActivityStart -DataDir $activityDataDir -Event $activityStartEvent -IdleTimeoutSec $effectiveTimeout `
        -MaxTotalTimeoutSec $effectiveTotalTimeout -ProcessStartedAt $processStartedAt

    $monitorArgs = @{
        Process = $proc
        IdleTimeoutSec = $effectiveTimeout
        MaxTotalTimeoutSec = $effectiveTotalTimeout
        TotalSw = $activityStopwatch
        Stdout = $activityStdout
        Stderr = $activityStderr
    }
    if ($useStdinPrompt) { $monitorArgs.PromptBytes = $utf8NoBom.GetBytes($promptText) }
    if ($resolvedOutputFile) { $monitorArgs.OutputText = [System.Text.StringBuilder]::new() }
    if ($hasLivenessMonitor) {
        $monitorArgs.Agent = "copilot"
        $monitorArgs.SessionId = $SessionId
        $monitorArgs.StartTimeUtc = $processStartUtc
        if (Get-Command Write-DeskActivityHeartbeat -ErrorAction SilentlyContinue) {
            $monitorArgs.OnHeartbeat = {
                param($state, $detail, $lastOutput)
                Write-DeskActivityHeartbeat -DataDir $activityDataDir -RunId $activityRunId -Agent "copilot" `
                    -WorkDir $resolvedWorkDir -ConversationId $activityConversationId -PidValue $activityPid `
                    -LivenessState $state -LivenessDetail $detail -LastOutputAt $lastOutput
            }
        }
    }
    $monitorResult = Invoke-DeskProcessMonitor @monitorArgs
    $exitCode = $monitorResult.exitCode
    $timedOut = [bool]$monitorResult.timeoutReason
    if ($timedOut) {
        $activityErrorMessage = switch ($monitorResult.timeoutReason) {
            "total_timeout" { "Copilot 触发总时长兜底超时（上限 $($effectiveTotalTimeout)s）。" }
            "idle_grace_exhausted" { "Copilot 触发无输出静默超时（静默宽限已用尽，静默阈值 $($effectiveTimeout)s）。" }
            default { "Copilot 触发无输出静默超时（静默阈值 $($effectiveTimeout)s）。" }
        }
        try { [Console]::Error.WriteLine($activityErrorMessage) } catch {}
    }

    if ($resolvedOutputFile -and ($exitCode -eq 0 -or $monitorArgs.OutputText.Length -gt 0)) {
        try {
            Write-Utf8File $resolvedOutputFile $monitorArgs.OutputText.ToString()
            $activityAllowOutputFileArchive = $true
        } catch {
            if (-not $timedOut) { throw }
            try { [Console]::Error.WriteLine($_.Exception.Message) } catch {}
        }
    }
    exit $exitCode
} catch {
    $activityErrorMessage = $_.Exception.Message
    $exitCode = 1
    throw
} finally {
    if ($started -and -not $timedOut -and -not $proc.HasExited) {
        $stopped = Stop-DeskProcessTree -Process $proc
        $monitorResult.killOk = $stopped.killOk
        $monitorResult.detail = $stopped.detail
    }
    # 进程清理后只写一次 finish 事件。
    $activityFinalExit = if ($timedOut) { 124 } elseif ($null -ne $exitCode) { [int]$exitCode } else { 1 }
    $activityFinalStatus = if ($timedOut) { "timeout" } elseif ($activityFinalExit -eq 0) { "done" } else { "failed" }
    $activityOutText = $activityStdout.ToString()
    $activityErrorText = $activityStderr.ToString()
    if ($activityErrorMessage) {
        $activityErrorText = ($activityErrorText, $activityErrorMessage -ne "") -join [System.Environment]::NewLine
    }
    if ($timedOut) {
        $activityOutSummary = Format-DeskActivitySummary -Text $activityErrorMessage -MaxLength 160
    } else {
        $activityOutSummary = ""
        if ($activityFinalExit -ne 0) {
            foreach ($activityErrLine in ($activityErrorText -split "`r?`n")) {
                if (-not [string]::IsNullOrWhiteSpace($activityErrLine)) {
                    $activityOutSummary = Format-DeskActivitySummary -Text $activityErrLine -MaxLength 160
                    break
                }
            }
        }
        $activityStdoutSummary = Format-DeskActivitySummary -Text $activityOutText -MaxLength 160
        if (-not [string]::IsNullOrWhiteSpace($activityOutSummary) -and -not [string]::IsNullOrWhiteSpace($activityStdoutSummary)) {
            $activityOutSummary = Format-DeskActivitySummary -Text ($activityOutSummary + " " + $activityStdoutSummary) -MaxLength 160
        } elseif ([string]::IsNullOrWhiteSpace($activityOutSummary)) {
            $activityOutSummary = $activityStdoutSummary
        }
        if ([string]::IsNullOrWhiteSpace($activityOutSummary)) {
            $activityOutSummary = switch ($activityFinalStatus) {
                "done" { "任务已完成" }
                default { "任务执行失败" }
            }
        }
    }

    $activityUsage = $null
    try {
        if (Test-Path -LiteralPath $usageTempPath -PathType Leaf) {
            $rawUsage = [System.IO.File]::ReadAllText($usageTempPath, $utf8NoBom) | ConvertFrom-Json
            $nanoAiu = 0.0
            if ($null -ne $rawUsage.totalNanoAiu) { $nanoAiu = [double]$rawUsage.totalNanoAiu }
            if ($nanoAiu -lt 0) { $nanoAiu = 0 }
            $usageModel = [string]$effectiveModel
            if ($rawUsage.currentModel -is [string] -and -not [string]::IsNullOrWhiteSpace($rawUsage.currentModel)) {
                $usageModel = $rawUsage.currentModel.Trim()
            }
            $activityUsage = @{
                aiCredits = [Math]::Round($nanoAiu / 1000000000, 6)
                model = $usageModel
            }
        }
    } catch {}

    Write-DeskActivityFinishEvent -Status $activityFinalStatus -ExitCode $activityFinalExit -OutputSummary $activityOutSummary -Stdout $activityOutText -Stderr $activityErrorText -Usage $activityUsage

    $proc.Dispose()

    # 解析本次 --usage-output-file 并聚合追加到本地账本 data/copilot-usage.json
    if (Test-Path -LiteralPath $usageTempPath -PathType Leaf) {
        try {
            $backendPath = Join-Path (Split-Path -Parent $PSScriptRoot) "src\backend.mjs"
            if (Test-Path -LiteralPath $backendPath -PathType Leaf) {
                $null = & node --input-type=module -e '
                    import { pathToFileURL } from ''node:url'';
                    const { recordCopilotUsageFromFile } = await import(pathToFileURL(process.argv[1]));
                    recordCopilotUsageFromFile(process.argv[2], process.argv[3], { fallbackModel: process.argv[4] });
                ' -- $backendPath $dataDir $usageTempPath $effectiveModel 2>$null
            }
        } catch {
            Write-Warning "写入 Copilot 本地用量账本失败：$($_.Exception.Message)"
        } finally {
            Remove-Item -LiteralPath $usageTempPath -Force -ErrorAction SilentlyContinue
        }
    }
}
