[CmdletBinding(DefaultParameterSetName = "Inline")]
param(
    [Parameter(Mandatory = $true, ParameterSetName = "File")]
    [string]$PromptFile,
    [Parameter(Mandatory = $true, ParameterSetName = "Inline")]
    [string]$Prompt,
    [string]$WorkDir = (Get-Location).Path,
    [ValidateSet("read-only", "workspace-write")]
    [string]$Mode,
    [ValidateNotNullOrEmpty()]
    [string]$Provider,
    [ValidateNotNullOrEmpty()]
    [string]$Model,
    [ValidateSet("off", "minimal", "low", "medium", "high", "xhigh", "max")]
    [string]$ReasoningEffort,
    [ValidateRange(1, 2147483647)]
    [int]$TimeoutSec,
    [string]$SessionId,
    [switch]$Json,
    [string]$OutputFile,
    [string]$SettingsPath = "",
    [string]$DshPath,
    [ValidateRange(0, 2147483647)]
    [int]$MaxTotalTimeoutSec = 0,
    [string]$ConversationId = ""
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($SettingsPath)) {
    $SettingsPath = Join-Path (Split-Path -Parent $PSScriptRoot) "data\settings.json"
}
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
        $earlyPromptPath = [System.IO.Path]::GetFullPath((Resolve-Path -LiteralPath $PromptFile).ProviderPath)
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
            agent = "dsh"
            from = "主控"
            to = "DSH"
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

$desk = $null
if ($SettingsPath -and (Test-Path -LiteralPath $SettingsPath -PathType Leaf)) {
    try {
        $desk = (Get-Content -LiteralPath $SettingsPath -Raw -Encoding UTF8 | ConvertFrom-Json).dsh
    } catch {
        Write-Warning "读取子代理控制台配置失败，使用默认参数。"
    }
}

$effectiveProvider = if ($PSBoundParameters.ContainsKey("Provider")) { $Provider } elseif ($desk.provider -is [string] -and $desk.provider.Trim()) { $desk.provider } else { "deepseek-official" }
$effectiveModel = if ($PSBoundParameters.ContainsKey("Model")) { $Model } elseif ($desk.model -is [string] -and $desk.model.Trim()) { $desk.model } else { "deepseek-flash" }
$effectiveMode = if ($Mode) { $Mode.ToLowerInvariant() } elseif ($desk.mode -cin @("read-only", "workspace-write")) { $desk.mode } else { "workspace-write" }
$activityModel = [string]$effectiveModel
$activityMode = ([string]$effectiveMode).ToLowerInvariant()

if ($desk.enabled -is [bool] -and -not $desk.enabled) {
    $activityDisabledMessage = "DSH（DeepSeek / Qwen）子代理已在子代理控制台中关闭（dsh.enabled=false）。"
    [Console]::Error.WriteLine($activityDisabledMessage)
    Write-DeskActivityFinishEvent -Status "disabled" -ExitCode 42 -OutputSummary (Format-DeskActivitySummary -Text $activityDisabledMessage -MaxLength 160) -Stderr $activityDisabledMessage
    exit 42
}
$effectiveTimeout = 240
if ($TimeoutSec) {
    $effectiveTimeout = $TimeoutSec
} elseif (($desk.timeoutSec -is [int] -or $desk.timeoutSec -is [long] -or $desk.timeoutSec -is [double]) -and
    $desk.timeoutSec -ge 30 -and $desk.timeoutSec -le 1800 -and $desk.timeoutSec -eq [Math]::Truncate($desk.timeoutSec)) {
    $effectiveTimeout = $desk.timeoutSec
}
$effectiveTotalTimeout = 1800
if ($MaxTotalTimeoutSec) {
    $effectiveTotalTimeout = $MaxTotalTimeoutSec
} elseif (($desk.maxTotalTimeoutSec -is [int] -or $desk.maxTotalTimeoutSec -is [long] -or $desk.maxTotalTimeoutSec -is [double]) -and
    $desk.maxTotalTimeoutSec -ge 60 -and $desk.maxTotalTimeoutSec -le 7200 -and $desk.maxTotalTimeoutSec -eq [Math]::Truncate($desk.maxTotalTimeoutSec)) {
    $effectiveTotalTimeout = $desk.maxTotalTimeoutSec
}
if (-not $effectiveProvider.Trim() -or -not $effectiveModel.Trim()) {
    throw "DSH 渠道和模型必须为非空字符串。"
}
$effectiveProvider = $effectiveProvider.Trim()
$effectiveModel = $effectiveModel.Trim()

$officialProviders = @("deepseek-official", "deepseek-account")
$officialEfforts = @("off", "low", "high", "max")
$isOfficial = $effectiveProvider -cin $officialProviders
$hasEffortOverride = $PSBoundParameters.ContainsKey("ReasoningEffort")
$candidateEffort = if ($desk.reasoningEffort -is [string]) { $desk.reasoningEffort.Trim() } else { "" }
$emitReasoningEffort = ""
if ($hasEffortOverride) {
    $emitReasoningEffort = $ReasoningEffort.ToLowerInvariant()
    if ($isOfficial -and $emitReasoningEffort -cnotin $officialEfforts) {
        throw "DeepSeek 官方渠道的推理强度仅支持 off、low、high、max，收到：$ReasoningEffort。"
    }
} elseif ($isOfficial) {
    $emitReasoningEffort = if ($candidateEffort -cin $officialEfforts) { $candidateEffort } else { "high" }
}

function Get-DshDeclaredEfforts([string]$LlmYaml, [string]$ProviderId, [string]$ModelId) {
    $inputJson = ConvertTo-Json -InputObject @($LlmYaml, $ProviderId, $ModelId) -Compress
    $base64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($inputJson))
    $backendPath = Join-Path (Split-Path -Parent $PSScriptRoot) "src\backend.mjs"
    $efforts = $base64 | & node --input-type=module -e '
        import fs from ''node:fs'';
        import { pathToFileURL } from ''node:url'';
        const { readDshDeclaredEfforts } = await import(pathToFileURL(process.argv[1]));
        const input = Buffer.from(fs.readFileSync(0, ''utf8''), ''base64'').toString(''utf8'');
        const efforts = readDshDeclaredEfforts(...JSON.parse(input));
        for (const effort of efforts) console.log(effort);
    ' -- $backendPath
    if ($LASTEXITCODE -ne 0) { throw "读取 DSH 第三方模型推理档位失败。" }
    return $efforts
}

function Find-DshCli {
    if ($env:DSH_CLI_PATH -and (Test-Path -LiteralPath $env:DSH_CLI_PATH -PathType Leaf -ErrorAction SilentlyContinue)) {
        return $env:DSH_CLI_PATH
    }

    $command = Get-Command dsh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Source }

    $uninstallPaths = @(
        "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
        "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*"
        "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
    )
    $cliPath = "resources\runtime\cli\bin\dsh.cmd"
    $installs = Get-ItemProperty -Path $uninstallPaths -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like "*DeepSeek*" }
    foreach ($install in $installs) {
        $location = [Environment]::ExpandEnvironmentVariables(([string]$install.InstallLocation).Trim().Trim('"'))
        # DisplayIcon may be a quoted path followed by an icon index.
        $icon = ([string]$install.DisplayIcon).Trim() -replace ',\s*-?\d+\s*$', ''
        $iconPath = [Environment]::ExpandEnvironmentVariables($icon.Trim().Trim('"'))
        $iconDir = if ($iconPath) {
            try { [System.IO.Path]::GetDirectoryName($iconPath) } catch { $null }
        }
        foreach ($dir in @($location, $iconDir)) {
            if (-not $dir) { continue }
            $candidate = Join-Path $dir $cliPath -ErrorAction SilentlyContinue
            if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf -ErrorAction SilentlyContinue)) {
                return $candidate
            }
        }
    }

    $defaultRoots = @(
        if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Programs" }
        if ($env:ProgramFiles) { $env:ProgramFiles }
        if ($env:ProgramW6432 -and $env:ProgramW6432 -ne $env:ProgramFiles) { $env:ProgramW6432 }
    )
    foreach ($dir in $defaultRoots) {
        $candidate = Join-Path (Join-Path $dir "DeepSeek Harness") $cliPath
        if (Test-Path -LiteralPath $candidate -PathType Leaf -ErrorAction SilentlyContinue) {
            return $candidate
        }
    }
}

if ([string]::IsNullOrWhiteSpace($DshPath)) { $DshPath = Find-DshCli }
if (-not $DshPath -or -not (Test-Path -LiteralPath $DshPath -PathType Leaf -ErrorAction SilentlyContinue)) {
    $activityMissingMessage = "未找到 DSH CLI。请通过 -DshPath 或 DSH_CLI_PATH 指定路径，或安装 DeepSeek Harness。"
    [Console]::Error.WriteLine($activityMissingMessage)
    Write-DeskActivityFinishEvent -Status "failed" -ExitCode 127 -OutputSummary (Format-DeskActivitySummary -Text $activityMissingMessage -MaxLength 160) -Stderr $activityMissingMessage
    exit 127
}
$resolvedDshPath = (Resolve-Path -LiteralPath $DshPath).ProviderPath
$resolvedWorkDir = (Resolve-Path -LiteralPath $WorkDir).ProviderPath
if (-not (Test-Path -LiteralPath $resolvedWorkDir -PathType Container)) {
    throw "工作目录不存在：$resolvedWorkDir"
}
$activityWorkDir = $resolvedWorkDir
$promptText = if ($PSCmdlet.ParameterSetName -eq "File") {
    [System.IO.File]::ReadAllText((Resolve-Path -LiteralPath $PromptFile).ProviderPath, $utf8NoBom)
} else { $Prompt }
if ([string]::IsNullOrWhiteSpace($promptText)) {
    throw "任务内容不能为空。"
}
$activityPromptSummary = Format-DeskActivitySummary -Text $promptText -MaxLength 120

$dshHomePath = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path ([Environment]::GetFolderPath("UserProfile")) ".dsh" }
$desktopPatch = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath((Join-Path $dshHomePath "profiles\desktop\cordis.patch.yml"))

# Preserve the complete desktop item, including provider configuration and environment references.
$overlayItems = @()
if (Test-Path -LiteralPath $desktopPatch -PathType Leaf) {
    $desktopYaml = [System.IO.File]::ReadAllText($desktopPatch, $utf8NoBom)
    $topLevel = [regex]::Match($desktopYaml, '(?m)^(?<indent> *)-(?:[ \t]|\r?$)')
    if ($topLevel.Success) {
        $indent = $topLevel.Groups["indent"].Value
        $items = [regex]::Split($desktopYaml, "(?m)(?=^$indent-(?:[ \t]|\r?$))")
        foreach ($item in $items) {
            $normalized = $item -replace "(?m)^$indent", ""
            $normalized = $normalized -replace '(?ms)^ *(?:---|\.\.\.)[ \t]*(?:\r?\n|$).*', ''
            if ($normalized -match '(?m)^-[ \t]+id:[ \t]+(?:llm-pi-ai|"llm-pi-ai"|''llm-pi-ai'')[ \t]*(?:#.*)?\r?$') {
                $overlayItems += $normalized.TrimEnd()
                if (-not $isOfficial -and -not $hasEffortOverride -and $candidateEffort) {
                    $declaredEfforts = @(Get-DshDeclaredEfforts $normalized $effectiveProvider $effectiveModel)
                    if ($candidateEffort -cin $declaredEfforts) { $emitReasoningEffort = $candidateEffort }
                }
                break
            }
        }
    }
}
$overlayItems += @(
    "- id: agent-default-model"
    '  name: "@deepseek-ai/dsh-agent-default-model"'
    "  config:"
    "    provider: $(ConvertTo-Json -InputObject $effectiveProvider -Compress)"
    "    model: $(ConvertTo-Json -InputObject $effectiveModel -Compress)"
)
if (-not [string]::IsNullOrWhiteSpace($emitReasoningEffort)) {
    $overlayItems += "    reasoningEffort: $(ConvertTo-Json -InputObject $emitReasoningEffort -Compress)"
}

function Write-Utf8File([string]$FilePath, [string]$Content) {
    $base64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($Content))
    $base64 | & node -e 'const fs = require(''node:fs''); fs.writeFileSync(process.argv[1], Buffer.from(fs.readFileSync(0, ''utf8''), ''base64''));' -- $FilePath
    if ($LASTEXITCODE -ne 0) { throw "写入文件失败：$FilePath" }
}

function Format-WinArg([string]$Argument) {
    $escaped = $Argument -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

$dataDir = Join-Path (Split-Path -Parent $PSScriptRoot) "data"
[void][System.IO.Directory]::CreateDirectory($dataDir)
$overlayPath = Join-Path $dataDir "tmp-dsh-patch-$([Guid]::NewGuid().ToString('N')).yml"
$resolvedOutputFile = if ($OutputFile) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile) }
if ($resolvedOutputFile -and $resolvedOutputFile -eq $desktopPatch) {
    throw "输出文件不能是 DSH 桌面配置文件。"
}

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$flags = @()
if ($Json) { $flags += "--json" }
if ($SessionId) { $flags += @("--session-id", (Format-WinArg $SessionId)) }
$fixedArgs = ($flags + "-") -join " "
if ([System.IO.Path]::GetExtension($resolvedDshPath) -in @(".cmd", ".bat")) {
    # Use one cmd.exe expansion pass with quoted arguments and delayed expansion disabled.
    if ($SessionId -match '["\x00-\x1f]') { throw "会话 ID 不能包含引号或控制字符。" }
    $psi.FileName = $env:ComSpec
    $psi.EnvironmentVariables["AGENT_DESK_DSH_COMMAND"] = $resolvedDshPath
    $psi.EnvironmentVariables["AGENT_DESK_DSH_PATCH"] = $overlayPath
    $cmdFlags = if ($Json) { " --json" } else { "" }
    if ($SessionId) {
        $psi.EnvironmentVariables["AGENT_DESK_DSH_SESSION"] = Format-WinArg $SessionId
        $cmdFlags += ' --session-id %AGENT_DESK_DSH_SESSION%'
    }
    $psi.Arguments = '/d /v:off /s /c ""%AGENT_DESK_DSH_COMMAND%" --profile headless --patch "%AGENT_DESK_DSH_PATCH%"' + $cmdFlags + ' -"'
} else {
    $psi.FileName = $resolvedDshPath
    $psi.Arguments = "--profile headless --patch $(Format-WinArg $overlayPath) $fixedArgs"
}
$psi.WorkingDirectory = $resolvedWorkDir
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = $utf8NoBom
$psi.StandardErrorEncoding = $utf8NoBom
$psi.CreateNoWindow = $true
$psi.EnvironmentVariables["DSH_PERMISSION_MODE"] = $effectiveMode

# Silently inject credential refs (e.g. QWEN_API_KEY) from ~/.dsh/.credentials.yaml for headless profile
$dshHomeRoot = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE ".dsh" }
$credFile = Join-Path $dshHomeRoot ".credentials.yaml"
if (Test-Path -LiteralPath $credFile -PathType Leaf) {
    $inRefs = $false
    foreach ($line in [System.IO.File]::ReadAllLines($credFile, $utf8NoBom)) {
        if ($line -match '^refs:\s*$') { $inRefs = $true; continue }
        if ($inRefs) {
            if ($line -match '^\S') { break }
            if ($line -match '^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?)\s*$') {
                $k = $Matches[1]
                $v = $Matches[2].Trim()
                if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
                    $v = $v.Substring(1, $v.Length - 2)
                }
                if (-not [string]::IsNullOrWhiteSpace($v) -and [string]::IsNullOrWhiteSpace($psi.EnvironmentVariables[$k])) {
                    $psi.EnvironmentVariables[$k] = $v
                }
            }
        }
    }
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
    Write-Utf8File $overlayPath (($overlayItems -join [Environment]::NewLine) + [Environment]::NewLine)
    $started = $proc.Start()
    if (-not $started) { throw "无法启动 DSH CLI。" }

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
        agent = "dsh"
        from = "主控"
        to = "DSH"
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
    if ($resolvedOutputFile) { $monitorArgs.OutputText = [System.Text.StringBuilder]::new() }
    if ($hasLivenessMonitor) {
        $monitorArgs.Agent = "dsh"
        $monitorArgs.SessionId = $SessionId
        $monitorArgs.StartTimeUtc = $processStartUtc
        if (Get-Command Write-DeskActivityHeartbeat -ErrorAction SilentlyContinue) {
            $monitorArgs.OnHeartbeat = {
                param($state, $detail, $lastOutput)
                Write-DeskActivityHeartbeat -DataDir $activityDataDir -RunId $activityRunId -Agent "dsh" `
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
            "total_timeout" { "DSH 触发总时长兜底超时（上限 $($effectiveTotalTimeout)s）。" }
            "idle_grace_exhausted" { "DSH 触发无输出静默超时（静默宽限已用尽，静默阈值 $($effectiveTimeout)s）。" }
            default { "DSH 触发无输出静默超时（静默阈值 $($effectiveTimeout)s）。" }
        }
        try { [Console]::Error.WriteLine($activityErrorMessage) } catch {}
    }

    if ($resolvedOutputFile -and ($exitCode -eq 0 -or $monitorArgs.OutputText.Length -gt 0)) {
        try {
            [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $resolvedOutputFile))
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

    Write-DeskActivityFinishEvent -Status $activityFinalStatus -ExitCode $activityFinalExit -OutputSummary $activityOutSummary -Stdout $activityOutText -Stderr $activityErrorText

    $proc.Dispose()
    if (Test-Path -LiteralPath $overlayPath -PathType Leaf) {
        Remove-Item -LiteralPath $overlayPath -Force
    }
}
