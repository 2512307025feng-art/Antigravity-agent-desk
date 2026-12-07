[CmdletBinding()]
param(
    [string]$PromptFile,
    [string]$Prompt,
    [string]$WorkDir = (Get-Location).Path,
    [ValidateSet("", "read-only", "workspace-write")]
    [string]$Mode = "",
    [string]$Model,
    [ValidateSet("", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")]
    [string]$ReasoningEffort = "",
    [ValidateRange(0, 2147483647)]
    [int]$TimeoutSec = 0,
    [string]$OutputFile,
    [switch]$ResumeLast,
    [string]$SessionId,
    [switch]$Json,
    [switch]$SkipGitRepoCheck,
    [switch]$EnableNodeRepl,
    [string]$CodexPath,
    [string]$SettingsPath = "",
    [ValidateRange(0, 2147483647)]
    [int]$MaxTotalTimeoutSec = 0,
    [switch]$FastMode,
    [switch]$StandardSpeed,
    [string]$ConversationId = ""
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($SettingsPath)) {
    $SettingsPath = Join-Path (Split-Path -Parent $PSScriptRoot) "data\settings.json"
}

# Ensure UTF-8 (no BOM) when piping Chinese/Unicode text to codex on Windows PowerShell 5.1+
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
            agent = "codex"
            from = "主控"
            to = "Codex"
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

# Load persisted settings from Codex Sol Desk panel if present
$deskEnabled = $true
$deskModel = "gpt-6.2-sol"
$deskEffort = ""
$deskMode = "workspace-write"
$deskTimeout = 300
$deskTotalTimeout = 1800
$deskDisableNodeRepl = $true
$deskFastMode = $false
$allowedEfforts = @("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")

if (-not [string]::IsNullOrWhiteSpace($SettingsPath) -and (Test-Path -LiteralPath $SettingsPath -PathType Leaf)) {
    try {
        $rawCfg = [System.IO.File]::ReadAllText($SettingsPath, $utf8NoBom) | ConvertFrom-Json
        if ($null -ne $rawCfg.enabled) { $deskEnabled = [bool]$rawCfg.enabled }
        if (-not [string]::IsNullOrWhiteSpace([string]$rawCfg.model)) { $deskModel = [string]$rawCfg.model }
        $configuredEffort = ([string]$rawCfg.reasoningEffort).Trim()
        if ($configuredEffort -cin $allowedEfforts) { $deskEffort = $configuredEffort }
        if ($rawCfg.mode -cin @("read-only", "workspace-write")) { $deskMode = $rawCfg.mode }
        if (($rawCfg.timeoutSec -is [int] -or $rawCfg.timeoutSec -is [long] -or $rawCfg.timeoutSec -is [double]) -and
            $rawCfg.timeoutSec -ge 30 -and $rawCfg.timeoutSec -le 1800 -and $rawCfg.timeoutSec -eq [Math]::Truncate($rawCfg.timeoutSec)) {
            $deskTimeout = $rawCfg.timeoutSec
        }
        if (($rawCfg.maxTotalTimeoutSec -is [int] -or $rawCfg.maxTotalTimeoutSec -is [long] -or $rawCfg.maxTotalTimeoutSec -is [double]) -and
            $rawCfg.maxTotalTimeoutSec -ge 60 -and $rawCfg.maxTotalTimeoutSec -le 7200 -and $rawCfg.maxTotalTimeoutSec -eq [Math]::Truncate($rawCfg.maxTotalTimeoutSec)) {
            $deskTotalTimeout = $rawCfg.maxTotalTimeoutSec
        }
        if ($null -ne $rawCfg.disableNodeRepl) { $deskDisableNodeRepl = [bool]$rawCfg.disableNodeRepl }
        if ($rawCfg.fastMode -is [bool]) { $deskFastMode = $rawCfg.fastMode }
    } catch {
        Write-Warning "读取子代理控制台配置失败，使用默认参数。"
    }
}

$effectiveModel = if ([string]::IsNullOrWhiteSpace($Model)) { $deskModel } else { $Model }
$effectiveMode = if ($Mode) { $Mode.ToLowerInvariant() } else { $deskMode }
$activityModel = [string]$effectiveModel
$activityMode = $effectiveMode

if (-not $deskEnabled) {
    $activityDisabledMessage = "Codex 子代理已在子代理控制台中关闭（enabled=false）。请重新开启后再调用。"
    [Console]::Error.WriteLine($activityDisabledMessage)
    Write-DeskActivityFinishEvent -Status "disabled" -ExitCode 42 -OutputSummary (Format-DeskActivitySummary -Text $activityDisabledMessage -MaxLength 160) -Stderr $activityDisabledMessage
    exit 42
}

$effectiveEffort = if ([string]::IsNullOrWhiteSpace($ReasoningEffort)) { $deskEffort } else { $ReasoningEffort }
$effectiveTimeout = if ($TimeoutSec -gt 0) { $TimeoutSec } else { $deskTimeout }
$effectiveTotalTimeout = if ($MaxTotalTimeoutSec -gt 0) { $MaxTotalTimeoutSec } else { $deskTotalTimeout }
$effectiveDisableNodeRepl = if ($EnableNodeRepl) { $false } else { $deskDisableNodeRepl }
$effectiveFastMode = if ($StandardSpeed) { $false } elseif ($FastMode) { $true } else { $deskFastMode }

# Resolve Codex from an explicit override, environment, PATH, MSIX, or npm.
$codexExe = $null
foreach ($candidate in @($CodexPath, $env:CODEX_BIN)) {
    if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
        $codexExe = (Resolve-Path -LiteralPath $candidate).ProviderPath
        break
    }
}

if (-not $codexExe) {
    $cmd = Get-Command codex -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { $codexExe = $cmd.Source }
}

if (-not $codexExe) {
    try {
        $pkg = Get-AppxPackage -Name "OpenAI.Codex" -ErrorAction SilentlyContinue |
            Sort-Object Version -Descending |
            Select-Object -First 1
        if ($pkg -and $pkg.InstallLocation) {
            $candidate = Join-Path $pkg.InstallLocation "app\resources\codex.exe"
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                $codexExe = $candidate
            }
        }
    } catch {}
}

if (-not $codexExe -and $env:APPDATA) {
    $candidate = Join-Path (Join-Path $env:APPDATA "npm") "codex.cmd"
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $codexExe = $candidate
    }
}

if (-not $codexExe) {
    $activityMissingMessage = "未找到 Codex CLI。请通过 -CodexPath 或 CODEX_BIN 指定路径，或安装 Codex CLI。"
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

if ($ResumeLast -and -not [string]::IsNullOrWhiteSpace($SessionId)) {
    Write-Error "请只提供 -ResumeLast 或 -SessionId 其中一个。"
    exit 2
}

$resolvedWorkDir = [System.IO.Path]::GetFullPath($WorkDir)
if (-not (Test-Path -LiteralPath $resolvedWorkDir -PathType Container)) {
    Write-Error "工作目录不存在: $resolvedWorkDir"
    exit 2
}
$activityWorkDir = $resolvedWorkDir

$promptText = $Prompt
if (-not [string]::IsNullOrWhiteSpace($PromptFile)) {
    $resolvedPromptFile = [System.IO.Path]::GetFullPath($PromptFile)
    if (-not (Test-Path -LiteralPath $resolvedPromptFile -PathType Leaf)) {
        Write-Error "Prompt 文件不存在: $resolvedPromptFile"
        exit 2
    }
    $promptText = [System.IO.File]::ReadAllText($resolvedPromptFile, $utf8NoBom)
}
if ($null -ne $promptText) {
    $activityPromptSummary = Format-DeskActivitySummary -Text ([string]$promptText) -MaxLength 120
}

$resolvedOutputFile = $null
if (-not [string]::IsNullOrWhiteSpace($OutputFile)) {
    $resolvedOutputFile = [System.IO.Path]::GetFullPath($OutputFile)
    $outParent = Split-Path -Parent $resolvedOutputFile
    if ($outParent -and -not (Test-Path -LiteralPath $outParent)) {
        New-Item -ItemType Directory -Path $outParent -Force | Out-Null
    }
}

function Get-CodexOutputFileStamp([string]$Path) {
    try {
        if ([System.IO.File]::Exists($Path)) {
            $file = [System.IO.FileInfo]::new($Path)
            return '{0}:{1}:{2}' -f $file.CreationTimeUtc.Ticks, $file.LastWriteTimeUtc.Ticks, $file.Length
        }
    } catch {}
    return ""
}

# Auto-detect whether WorkDir is inside a git repo
$inGitRepo = $false
$probeDir = $resolvedWorkDir
while ($probeDir) {
    if (Test-Path -LiteralPath (Join-Path $probeDir ".git")) {
        $inGitRepo = $true
        break
    }
    $parentDir = Split-Path -Parent $probeDir
    if (-not $parentDir -or $parentDir -eq $probeDir) { break }
    $probeDir = $parentDir
}

$codexArgs = @("exec")
if ($ResumeLast -or -not [string]::IsNullOrWhiteSpace($SessionId)) {
    $codexArgs += "resume"
    if ($ResumeLast) {
        $codexArgs += "--last"
    } else {
        $codexArgs += $SessionId
    }
    if (-not [string]::IsNullOrWhiteSpace($effectiveEffort)) {
        $codexArgs += @("-c", "model_reasoning_effort=`"$effectiveEffort`"")
    }
    if ($effectiveDisableNodeRepl) {
        $codexArgs += @("-c", "mcp_servers.node_repl.enabled=false")
    }
    $codexArgs += @("-c", 'windows.sandbox="unelevated"')
    if ($SkipGitRepoCheck -or -not $inGitRepo) {
        $codexArgs += "--skip-git-repo-check"
    }
    if ($Json) {
        $codexArgs += "--json"
    }
    if ($resolvedOutputFile) {
        $codexArgs += @("-o", $resolvedOutputFile)
    }
} else {
    $codexArgs += @(
        "-m", $effectiveModel,
        "-s", $effectiveMode,
        "-C", $resolvedWorkDir
    )
    if (-not [string]::IsNullOrWhiteSpace($effectiveEffort)) {
        $codexArgs += @("-c", "model_reasoning_effort=`"$effectiveEffort`"")
    }
    if ($effectiveDisableNodeRepl) {
        $codexArgs += @("-c", "mcp_servers.node_repl.enabled=false")
    }
    $codexArgs += @("-c", 'windows.sandbox="unelevated"')
    if ($SkipGitRepoCheck -or -not $inGitRepo) {
        $codexArgs += "--skip-git-repo-check"
    }
    if ($Json) {
        $codexArgs += "--json"
    }
    if ($resolvedOutputFile) {
        $codexArgs += @("-o", $resolvedOutputFile)
    }
}

$serviceTier = if ($effectiveFastMode) { 'service_tier="priority"' } else { 'service_tier="default"' }
$codexArgs += @("-c", $serviceTier, "-")

function Format-WinArg([string]$arg) {
    $escaped = $arg -replace '(\\*)"', '$1$1\"'
    $escaped = $escaped -replace '(\\+)$', '$1$1'
    return "`"$escaped`""
}

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$argumentLine = ($codexArgs | ForEach-Object { Format-WinArg $_ }) -join " "
if ([System.IO.Path]::GetExtension($codexExe) -in @(".cmd", ".bat")) {
    # CMD does not treat backslashes as quote escapes. Keep user-supplied values
    # inside quoted arguments and expand the command line once with /v:off.
    foreach ($value in @($effectiveModel, $SessionId)) {
        if ($value -match '["\x00-\x1f]') {
            throw "使用 Codex 批处理启动器时，模型和会话 ID 不能包含引号或控制字符。"
        }
    }
    $psi.FileName = $env:ComSpec
    $psi.EnvironmentVariables["CODEX_SOL_COMMAND"] = $codexExe
    $psi.EnvironmentVariables["CODEX_SOL_ARGUMENTS"] = $argumentLine
    $psi.Arguments = '/d /v:off /s /c ""%CODEX_SOL_COMMAND%" %CODEX_SOL_ARGUMENTS%"'
} else {
    $psi.FileName = $codexExe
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

# Inherit Windows system proxy for Rust reqwest when explicit proxy env vars are absent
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
$originalOutputStamp = Get-CodexOutputFileStamp $resolvedOutputFile
try {
    $started = $proc.Start()
    if (-not $started) { throw "无法启动 Codex CLI。" }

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
        agent = "codex"
        from = "主控"
        to = "Codex"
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
    $monitorArgs.PromptBytes = $utf8NoBom.GetBytes($promptText)
    if ($hasLivenessMonitor) {
        $monitorArgs.Agent = "codex"
        $monitorArgs.SessionId = $SessionId
        $monitorArgs.StartTimeUtc = $processStartUtc
        if (Get-Command Write-DeskActivityHeartbeat -ErrorAction SilentlyContinue) {
            $monitorArgs.OnHeartbeat = {
                param($state, $detail, $lastOutput)
                Write-DeskActivityHeartbeat -DataDir $activityDataDir -RunId $activityRunId -Agent "codex" `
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
            "total_timeout" { "Codex 触发总时长兜底超时（上限 $($effectiveTotalTimeout)s）。" }
            "idle_grace_exhausted" { "Codex 触发无输出静默超时（静默宽限已用尽，静默阈值 $($effectiveTimeout)s）。" }
            default { "Codex 触发无输出静默超时（静默阈值 $($effectiveTimeout)s）。" }
        }
        try { [Console]::Error.WriteLine($activityErrorMessage) } catch {}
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
    if ($started -and $resolvedOutputFile) {
        $outputStamp = Get-CodexOutputFileStamp $resolvedOutputFile
        $activityAllowOutputFileArchive = [bool]($outputStamp -and $outputStamp -ne $originalOutputStamp)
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

    Write-DeskActivityFinishEvent -Status $activityFinalStatus -ExitCode $activityFinalExit -OutputSummary $activityOutSummary -Stdout $activityOutText -Stderr $activityErrorText

    $proc.Dispose()
}
