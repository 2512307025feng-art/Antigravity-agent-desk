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
    [string]$ConversationId = "",
    [ValidateRange(-1, 2147483647)]
    [int]$MaxThinkingSec = -1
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
}

function Update-DshThinking {
    param(
        [hashtable]$Round,
        [double]$Elapsed,
        [string]$Chunk,
        [bool]$IsStdout,
        [object]$Event
    )

    if ($null -ne $Round.started -and $Elapsed - $Round.lastActivity -gt $Round.grace) {
        $Round.started = $null
    }
    if ($null -ne $Event) {
        if ($Event.type -ceq "thinking") {
            if ($null -eq $Event.PSObject.Properties["text"] -or
                ($Event.text -is [string] -and -not [string]::IsNullOrWhiteSpace($Event.text))) {
                if ($null -eq $Round.started) { $Round.started = $Elapsed }
                $Round.lastActivity = $Elapsed
            }
        } elseif ($Event.type -cin @("tool_call", "tool_start", "tool_use", "tool_result", "text", "final", "result", "error") -or
            ($Event.type -ceq "status" -and $Event.phase -cin @("turn_start", "step_start", "step_end", "turn_end"))) {
            $Round.started = $null
        }
        return
    }

    if ($IsStdout) {
        $Round.started = $null
        return
    }
    $lines = ($Round.carry + $Chunk) -split "\r?\n"
    $Round.carry = $lines[-1]
    # Ignore unfinished lines that cannot be a reasoning header.
    if (-not ($Round.carry.StartsWith("dsh:") -or "dsh:".StartsWith($Round.carry))) {
        $Round.carry = " "
    }
    for ($i = 0; $i -lt $lines.Length - 1; $i++) {
        if ($lines[$i] -cmatch '^dsh:\s*reasoning:\s*$') {
            $Round.started = $Elapsed
            $Round.lastActivity = $Elapsed
        }
    }
    if ($null -ne $Round.started -and -not [string]::IsNullOrWhiteSpace($Chunk)) {
        $Round.lastActivity = $Elapsed
    }
}

function Write-DshStreamChunk {
    param([hashtable]$Stream, [string]$Chunk, [int]$CaptureLimit, [switch]$ConsoleNewline)

    if ($null -ne $Stream.text -and $Stream.text.Length -lt $CaptureLimit) {
        [void]$Stream.text.Append($Chunk, 0, [Math]::Min($Chunk.Length, $CaptureLimit - $Stream.text.Length))
    }
    if ($null -ne $Stream.full) { [void]$Stream.full.Append($Chunk) }
    try {
        $Stream.console.Write($Chunk)
        if ($ConsoleNewline -and -not $Chunk.EndsWith("`n")) { $Stream.console.Write("`n") }
    } catch {}
}

# DSH handles reasoning events alongside the shared process and session probes.
function Invoke-DshProcessMonitor {
    param(
        [System.Diagnostics.Process]$Process,
        [string]$Agent,
        [string]$SessionId,
        [datetime]$StartTimeUtc = [datetime]::MinValue,
        [string]$SessionProbeHintPath = $env:ANTIGRAVITY_DESK_SESSION_PROBE_FILE,
        [int]$IdleTimeoutSec,
        [int]$MaxTotalTimeoutSec,
        [System.Diagnostics.Stopwatch]$TotalSw,
        [byte[]]$PromptBytes,
        [System.Text.StringBuilder]$Stdout,
        [System.Text.StringBuilder]$Stderr,
        [System.Text.StringBuilder]$OutputText,
        [scriptblock]$OnHeartbeat,
        [int]$MaxThinkingSec,
        [switch]$Json
    )

    $drainGrace = 5000
    if ($hasLivenessMonitor) {
        $interval = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_PROBE_INTERVAL_MS' 5000 200
        $observeGrace = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_OBSERVE_GRACE_SEC' `
            ([Math]::Min(60, [Math]::Max(15, [int][Math]::Round($IdleTimeoutSec * 0.25))))
        $maxIdleGrace = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_MAX_IDLE_GRACE_SEC' ([Math]::Min($IdleTimeoutSec, 600))
        $drainGrace = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_DRAIN_GRACE_MS' $drainGrace
        $baselineAt = $IdleTimeoutSec - [Math]::Min(15.0, $IdleTimeoutSec * 0.2)
        $idleLimit = [double]$IdleTimeoutSec + $maxIdleGrace
        if ($SessionProbeHintPath) {
            try { $SessionProbeHintPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($SessionProbeHintPath) } catch {}
        }
    } else {
        $drainOverride = 0
        if ([int]::TryParse($env:ANTIGRAVITY_DESK_DRAIN_GRACE_MS, [ref]$drainOverride)) {
            $drainGrace = [Math]::Max(0, $drainOverride)
        }
    }
    $captureLimit = 256KB
    $round = @{ carry = ""; started = $null; lastActivity = -1; grace = [Math]::Min(8.0, [Math]::Max(1.5, $MaxThinkingSec * 0.5)) }
    $currentSessionId = $SessionId
    $jsonLineBuffer = ''
    $jsonStreamDetected = $false
    $currentStep = $currentTurn = $null
    $lastProgressAt = [double]::NegativeInfinity
    $lastProgressKey = $lastProgressStep = ''
    $assistantTextParts = [System.Collections.Generic.List[string]]::new()
    $hasFinal = $reportedJsonError = $false
    $finalText = $resultText = $lastJsonError = ''

    $streams = @(
        @{ isStdout = $false; reader = $Process.StandardError; console = [Console]::Error; text = $Stderr; buffer = [char[]]::new(4096) }
        @{ isStdout = $true; reader = $Process.StandardOutput; console = [Console]::Out; text = $Stdout; full = $OutputText; buffer = [char[]]::new(4096) }
    )
    foreach ($stream in $streams) { $stream.read = $stream.reader.ReadAsync($stream.buffer, 0, $stream.buffer.Length) }
    $stdin = $Process.StandardInput.BaseStream
    $write = if ($null -ne $PromptBytes) { $stdin.WriteAsync($PromptBytes, 0, $PromptBytes.Length) }
    if (-not $write) { $stdin.Close() }

    $state = 'active'
    $detail = ''
    $lastOutput = ''
    $lastOutputElapsed = 0.0
    $heartbeatElapsed = 0.0
    $heartbeatState = 'active'
    $observingSince = $null
    $noEvidenceSince = $null
    $misses = 0
    $errorsInRow = 0
    $baselineTaken = $false
    $previousTree = $previousSession = $probe = $null
    $knownDescendants = @{}
    $probeAt = 0.0
    $exitCode = $null
    $exitElapsed = 0.0
    $timeoutReason = ''
    $killOk = $null

    while ($true) {
        $drainStarted = $TotalSw.Elapsed.TotalSeconds
        # Alternate streams and bound each drain so flooding cannot starve deadlines.
        for ($pass = 0; $pass -lt 64; $pass++) {
            $ready = $false
            foreach ($stream in $streams) {
                if ($null -eq $stream.read -or -not $stream.read.IsCompleted) { continue }
                $ready = $true
                try { $n = $stream.read.GetAwaiter().GetResult() }
                catch { $stream.read = $null; continue }
                if ($n -eq 0) {
                    $stream.read = $null
                    if (-not $stream.isStdout -or -not $jsonLineBuffer) { continue }
                    # Parse a final event without a newline.
                } else {
                    $lastOutputElapsed = $TotalSw.Elapsed.TotalSeconds
                    $lastOutput = [datetime]::UtcNow.ToString('o')
                    $state = 'active'
                    $detail = 'output'
                    $observingSince = $noEvidenceSince = $null
                    $misses = $errorsInRow = 0
                    $baselineTaken = $false
                    $previousTree = $previousSession = $probe = $null

                    $chunk = [string]::new($stream.buffer, 0, $n)
                    $stream.read = $stream.reader.ReadAsync($stream.buffer, 0, $stream.buffer.Length)
                    if ($Json -or -not $stream.isStdout) { Write-DshStreamChunk $stream $chunk $captureLimit }
                    if (-not $stream.isStdout) {
                        if ($MaxThinkingSec -gt 0 -and -not $Json -and -not $jsonStreamDetected) {
                            Update-DshThinking -Round $round -Elapsed $lastOutputElapsed -Chunk $chunk -IsStdout $false
                        }
                        continue
                    }
                    $jsonLineBuffer += $chunk
                }

                while ($jsonLineBuffer.Length -gt 0) {
                    $newline = $jsonLineBuffer.IndexOf("`n")
                    if ($newline -lt 0 -and $n -gt 0) {
                        $lineStart = $jsonLineBuffer.TrimStart()
                        if (-not $lineStart -or $lineStart.StartsWith('{')) { break }
                    }
                    $lineLength = if ($newline -ge 0) { $newline + 1 } else { $jsonLineBuffer.Length }
                    $line = $jsonLineBuffer.Substring(0, $lineLength)
                    $jsonLineBuffer = $jsonLineBuffer.Substring($lineLength)

                    $evt = $null
                    if ($line.TrimStart().StartsWith('{')) {
                        try { $evt = ConvertFrom-Json -InputObject $line -ErrorAction Stop } catch {}
                    }
                    if ($evt.type -isnot [string] -or [string]::IsNullOrWhiteSpace($evt.type)) {
                        if (-not $Json -and -not $jsonStreamDetected) {
                            Write-DshStreamChunk $stream $line $captureLimit
                            if ($MaxThinkingSec -gt 0) {
                                Update-DshThinking -Round $round -Elapsed $lastOutputElapsed -IsStdout $true
                            }
                        }
                        continue
                    }

                    if (-not $jsonStreamDetected) {
                        $jsonStreamDetected = $true
                        $round.started = $null
                        if (-not $Json) {
                            if ($null -ne $Stdout) { [void]$Stdout.Clear() }
                            if ($null -ne $OutputText) { [void]$OutputText.Clear() }
                        }
                    }
                    $validSession = $evt.type -ceq 'session' -and $evt.sessionId -is [string] -and $evt.sessionId -cmatch '^[A-Za-z0-9_-]+$'
                    if ($validSession) {
                        $currentSessionId = $evt.sessionId
                    }
                    if ($MaxThinkingSec -gt 0) {
                        Update-DshThinking -Round $round -Elapsed $lastOutputElapsed -Event $evt
                    }
                    if ($Json) { continue }

                    $progress = $progressStep = $jsonError = ''
                    $progressInterval = 0
                    $progressAt = $TotalSw.Elapsed.TotalSeconds
                    $stepKey = "$($currentTurn):$currentStep"
                    $stepLabel = if ($null -ne $currentStep) { "step ${currentStep}: " } else { '' }
                    switch -CaseSensitive ($evt.type) {
                        'session' {
                            if ($validSession) {
                                $progress = "session=$currentSessionId"
                            }
                        }
                        'status' {
                            if ($evt.turn -is [int] -or $evt.turn -is [long]) { $currentTurn = $evt.turn }
                            switch -CaseSensitive ($evt.phase) {
                                'turn_start' { $currentStep = $null }
                                'step_start' {
                                    if ($evt.step -is [int] -or $evt.step -is [long]) { $currentStep = $evt.step }
                                }
                                'step_end' {
                                    $step = if ($evt.step -is [int] -or $evt.step -is [long]) { $evt.step } else { $currentStep }
                                    $progressStep = "$($currentTurn):$step"
                                    if ($null -ne $step -and ($progressStep -ne $lastProgressStep -or $progressAt - $lastProgressAt -ge 2)) {
                                        $progress = "step $step done"
                                    }
                                }
                                'turn_end' {
                                    if ($evt.reason.kind -ceq 'error') { $jsonError = $evt.reason.error.message }
                                }
                            }
                        }
                        'thinking' {
                            $progress = "${stepLabel}thinking"
                            $progressStep = $stepKey
                            $progressInterval = 2
                        }
                        { $_ -cin @('tool_call', 'tool_start', 'tool_use') } {
                            $toolName = foreach ($name in @($evt.tool, $evt.name, $evt.toolName)) {
                                if ($name -is [string] -and -not [string]::IsNullOrWhiteSpace($name)) { $name; break }
                            }
                            if ($toolName) {
                                $progress = "${stepLabel}tool=$toolName"
                                $progressStep = $stepKey
                                $progressInterval = 1
                            }
                        }
                        'tool_result' {
                            if ($evt.status -and ($evt.status -notin @('completed', 'ok', 'success') -or $progressAt - $lastProgressAt -ge 2)) {
                                $progress = "${stepLabel}tool_result=$($evt.status)"
                                $progressStep = $stepKey
                            }
                        }
                        'text' {
                            if ($evt.text -is [string] -and $evt.text.Length -gt 0) { $assistantTextParts.Add($evt.text) }
                        }
                        'final' {
                            $hasFinal = $true
                            $finalText = if ($null -ne $evt.text) { [string]$evt.text } else { '' }
                        }
                        'result' {
                            foreach ($part in @($evt.text, $evt.result, $evt.content)) {
                                if ($part -is [string]) { $resultText = $part; break }
                            }
                        }
                        'error' { $jsonError = $evt.message }
                    }
                    if ($jsonError -is [string] -and -not [string]::IsNullOrWhiteSpace($jsonError) -and
                        (-not $reportedJsonError -or $jsonError -cne $lastJsonError)) {
                        $lastJsonError = $jsonError
                        $progress = "error: $jsonError"
                        if ($null -ne $Stderr -and $Stderr.Length -lt $captureLimit) {
                            [void]$Stderr.AppendLine($jsonError.Substring(0, [Math]::Min($jsonError.Length, $captureLimit - $Stderr.Length)))
                        }
                    }
                    $progressKey = "$progressStep/$progress"
                    if ($progress -and ($progressKey -cne $lastProgressKey -or $progressAt - $lastProgressAt -ge $progressInterval)) {
                        try {
                            [Console]::Error.WriteLine('[dsh] ' + ($progress -replace '[\r\n]+', ' '))
                            $lastProgressAt = $TotalSw.Elapsed.TotalSeconds
                            $lastProgressKey = $progressKey
                            if ($progressStep) { $lastProgressStep = $progressStep }
                            if ($jsonError) { $reportedJsonError = $true }
                        } catch {}
                    }
                }
            }
            if (-not $ready) { break }
        }

        $elapsed = $TotalSw.Elapsed.TotalSeconds
        if ($Process.HasExited) {
            if ($null -eq $exitCode) {
                $exitCode = $Process.ExitCode
                $exitElapsed = $elapsed
            }
            if ($null -eq $streams[0].read -and $null -eq $streams[1].read) { break }
            if (($elapsed - $exitElapsed) * 1000 -ge $drainGrace) {
                $detail = 'pipe_drain_expired'
                if ($hasLivenessMonitor) {
                    $orphanTree = Get-DeskProcessTreeSnapshot -RootPid $Process.Id -RootStartTimeUtc $StartTimeUtc `
                        -RootExitedAtUtc $Process.ExitTime.ToUniversalTime()
                    foreach ($key in $orphanTree.descendantKeys.Keys) { $knownDescendants[$key] = $orphanTree.descendantKeys[$key] }
                    $stopped = Stop-DeskProcessTree -Process $Process -Descendants $knownDescendants
                    $detail += '; ' + $stopped.detail
                }
                break
            }
            Start-Sleep -Milliseconds 20
            continue
        }

        $quiet = $elapsed - $lastOutputElapsed
        if ($elapsed -ge $MaxTotalTimeoutSec) {
            $timeoutReason = 'total_timeout'
        } elseif ($MaxThinkingSec -gt 0 -and $null -ne $round.started -and $round.lastActivity -ge $drainStarted -and
            $round.lastActivity - $round.started -ge $MaxThinkingSec) {
            # A fresh thinking event confirms the round is still active.
            $timeoutReason = 'thinking_timeout'
        } elseif (-not $hasLivenessMonitor) {
            if ($quiet -ge $IdleTimeoutSec) { $timeoutReason = 'idle_timeout' }
        } else {
            if ($null -ne $probe) {
                if ($probe.baseline) {
                    $baselineTaken = $true
                } else {
                    $treeDelta = Measure-DeskTreeDelta -Previous $previousTree -Current $probe.tree
                    $sessionActive = Test-DeskSessionActivity $Agent $previousSession $probe.session $StartTimeUtc
                    $detail = 'session_active={0}; {1}' -f $sessionActive, $treeDelta.detail
                    if ($treeDelta.treeActive -or $sessionActive) {
                        $state = 'grace_active'
                        $misses = $errorsInRow = 0
                        $noEvidenceSince = $elapsed
                    } else {
                        $state = 'observing'
                        if (-not $probe.tree.ok -or -not $probe.session.ok) {
                            $errorsInRow++
                            $detail = 'probe_error; ' + $detail
                        } else {
                            $errorsInRow = 0
                        }
                        if ($errorsInRow -eq 0 -or $errorsInRow -gt 2) { $misses++ }
                        if (($misses -ge 3 -and $elapsed - $observingSince -ge $observeGrace) -or
                            ($misses -ge 2 -and $elapsed - $noEvidenceSince -ge $observeGrace)) {
                            $timeoutReason = 'idle_timeout'
                        }
                    }
                }
                if ($probe.tree.ok) { $previousTree = $probe.tree }
                if ($probe.session.ok) { $previousSession = $probe.session }
                $probe = $null
            }

            if ($quiet -ge $IdleTimeoutSec -and $null -eq $observingSince) {
                $observingSince = $noEvidenceSince = $elapsed
                $state = 'observing'
                $detail = 'idle_threshold_reached'
                $probeAt = $elapsed
            }
            if ($state -eq 'grace_active' -and $quiet -ge $idleLimit) {
                $timeoutReason = 'idle_grace_exhausted'
            }
        }

        if ($timeoutReason) {
            if ($Process.HasExited) { $timeoutReason = ''; continue }
            $stopArgs = @{ Process = $Process }
            if ($hasLivenessMonitor) { $stopArgs.Descendants = $knownDescendants }
            $stopped = Stop-DeskProcessTree @stopArgs
            $killOk = $stopped.killOk
            $detail = (@($detail, $stopped.detail) | Where-Object { $_ }) -join '; '
            $exitCode = if ($timeoutReason -eq 'thinking_timeout') { 125 } else { 124 }
            break
        }

        if ($write -and $write.IsCompleted) {
            try { $stdin.Close() } catch {}
            $write = $null
        }
        $heartbeatInterval = if ($state -eq 'active') { 30 } else { 25 }
        if ($OnHeartbeat -and ($state -ne $heartbeatState -or
            (($state -ne 'active' -or $lastOutput) -and $elapsed - $heartbeatElapsed -ge $heartbeatInterval))) {
            try { $null = & $OnHeartbeat $state $detail $lastOutput } catch {}
            $heartbeatState = $state
            $heartbeatElapsed = $elapsed
        }
        if ($hasLivenessMonitor -and (($quiet -ge $baselineAt -and -not $baselineTaken) -or
            ($null -ne $observingSince -and $elapsed -ge $probeAt))) {
            $tree = Get-DeskProcessTreeSnapshot -RootPid $Process.Id -RootStartTimeUtc $StartTimeUtc
            foreach ($key in $tree.descendantKeys.Keys) { $knownDescendants[$key] = $tree.descendantKeys[$key] }
            $probe = @{
                baseline = -not $baselineTaken
                tree = $tree
                session = Get-DeskSessionSnapshot -Agent $Agent -SessionId $currentSessionId -StartTimeUtc $StartTimeUtc `
                    -SessionProbeHintPath $SessionProbeHintPath -Previous $previousSession
            }
            if ($baselineTaken) { $probeAt = $TotalSw.Elapsed.TotalSeconds + $interval / 1000.0 }
            # Give output and root exit priority over the newly sampled evidence.
            continue
        }
        Start-Sleep -Milliseconds 25
    }

    $jsonTextMode = -not $Json -and $jsonStreamDetected
    if ($jsonTextMode -and $exitCode -notin @(124, 125)) {
        $answer = if ($hasFinal -and -not [string]::IsNullOrEmpty($finalText)) {
            $finalText
        } elseif (-not [string]::IsNullOrEmpty($resultText)) {
            $resultText
        } else {
            $assistantTextParts -join ''
        }
        if (-not [string]::IsNullOrEmpty($answer)) {
            Write-DshStreamChunk $streams[1] $answer $captureLimit -ConsoleNewline
        } elseif ($lastJsonError -and -not $reportedJsonError) {
            try { [Console]::Error.WriteLine('[dsh] error: ' + ($lastJsonError -replace '[\r\n]+', ' ')) } catch {}
        }
    } elseif (-not $Json -and -not $jsonStreamDetected -and $jsonLineBuffer) {
        Write-DshStreamChunk $streams[1] $jsonLineBuffer $captureLimit
    }

    return @{
        exitCode = $exitCode; timeoutReason = $timeoutReason; killOk = $killOk
        lastOutputAt = $lastOutput; detail = $detail; jsonTextMode = $jsonTextMode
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
$allowedEfforts = if ($isOfficial) { $officialEfforts } else { @("off", "minimal", "low", "medium", "high", "xhigh", "max") }
$emitReasoningEffort = "off"
$hasEffortOverride = $PSBoundParameters.ContainsKey("ReasoningEffort")
if ($hasEffortOverride) {
    $emitReasoningEffort = $ReasoningEffort.ToLowerInvariant()
    if ($emitReasoningEffort -cnotin $allowedEfforts) {
        throw "DeepSeek 官方渠道的推理强度仅支持 off、low、high、max，收到：$ReasoningEffort。"
    }
} elseif ($desk.reasoningEffort -is [string] -and $desk.reasoningEffort.Trim() -cin $allowedEfforts) {
    $emitReasoningEffort = $desk.reasoningEffort.Trim()
}

$effectiveMaxThinkingSec = 60
if ($MaxThinkingSec -ge 0) {
    $effectiveMaxThinkingSec = $MaxThinkingSec
} elseif (($desk.maxThinkingSec -is [int] -or $desk.maxThinkingSec -is [long] -or $desk.maxThinkingSec -is [double]) -and
    ($desk.maxThinkingSec -eq 0 -or ($desk.maxThinkingSec -ge 15 -and $desk.maxThinkingSec -le 600)) -and
    $desk.maxThinkingSec -eq [Math]::Truncate($desk.maxThinkingSec)) {
    $effectiveMaxThinkingSec = $desk.maxThinkingSec
}

function Write-DshOverlay([string]$FilePath, [string]$LlmYaml) {
    $backendPath = Join-Path (Split-Path -Parent $PSScriptRoot) "src\backend.mjs"
    if (-not (Test-Path -LiteralPath $backendPath -PathType Leaf)) {
        # A standalone launcher still supports built-in channels and preserves the desktop item.
        $items = @()
        if ($LlmYaml.Trim()) { $items += $LlmYaml.TrimEnd() }
        if ($isOfficial) {
            $thinking = if ($emitReasoningEffort -eq "off") { "disabled" } else { "enabled" }
            foreach ($plugin in @("llm-deepseek", "llm-deepseek-account")) {
                $name = if ($plugin -eq "llm-deepseek") { "dsh-llm-deepseek-api-key" } else { "dsh-llm-deepseek-account" }
                $items += @(
                    "- id: $plugin"
                    ('  name: "@deepseek-ai/{0}"' -f $name)
                    "  config:"
                    "    thinking: $thinking"
                    "    reasoningEffort: $emitReasoningEffort"
                )
            }
        }
        $items += @(
            "- id: agent-default-model"
            '  name: "@deepseek-ai/dsh-agent-default-model"'
            "  config:"
            "    provider: $(ConvertTo-Json -InputObject $effectiveProvider -Compress)"
            "    model: $(ConvertTo-Json -InputObject $effectiveModel -Compress)"
        )
        if ($isOfficial -or $hasEffortOverride) {
            $items += "    reasoningEffort: $(ConvertTo-Json -InputObject $emitReasoningEffort -Compress)"
        }
        [System.IO.File]::WriteAllText($FilePath, (($items -join [Environment]::NewLine) + [Environment]::NewLine), $utf8NoBom)
        return
    }
    $inputJson = ConvertTo-Json -InputObject @{
        llmYaml = $LlmYaml
        provider = $effectiveProvider
        model = $effectiveModel
        reasoningEffort = $emitReasoningEffort
    } -Compress
    $base64 = [Convert]::ToBase64String($utf8NoBom.GetBytes($inputJson))
    $base64 | & node --input-type=module -e '
        import fs from ''node:fs'';
        import { pathToFileURL } from ''node:url'';
        const [backendPath, overlayPath] = process.argv.slice(1);
        const { buildDshOverlayYaml } = await import(pathToFileURL(backendPath));
        const input = Buffer.from(fs.readFileSync(0, ''utf8''), ''base64'').toString(''utf8'');
        fs.writeFileSync(overlayPath, buildDshOverlayYaml(JSON.parse(input)), ''utf8'');
    ' -- $backendPath $FilePath
    if ($LASTEXITCODE -ne 0) { throw "生成 DSH 临时配置失败。" }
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
$llmYaml = ""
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
                $llmYaml = $normalized
                break
            }
        }
    }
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

function Remove-StaleDshOverlayFiles {
    param([string]$DataDir, [double]$MaxAgeSec)

    $nowUtc = [datetime]::UtcNow
    if ($MaxAgeSec -ge ($nowUtc - [datetime]::MinValue).TotalSeconds) { return }
    $cutoffUtc = $nowUtc.AddSeconds(-$MaxAgeSec)
    foreach ($item in (Get-ChildItem -LiteralPath $DataDir -Filter 'tmp-dsh-patch-*.yml' -File -Force -ErrorAction SilentlyContinue)) {
        if ($item.Name -like 'tmp-dsh-patch-*.yml' -and $item.LastWriteTimeUtc -lt $cutoffUtc) {
            try { Remove-Item -LiteralPath $item.FullName -Force -ErrorAction Stop } catch {}
        }
    }
}

$dataDir = Join-Path (Split-Path -Parent $PSScriptRoot) "data"
[void][System.IO.Directory]::CreateDirectory($dataDir)
$overlayMaxAgeSec = 0L
if (-not [long]::TryParse($env:ANTIGRAVITY_DESK_OVERLAY_MAX_AGE_SEC, [ref]$overlayMaxAgeSec) -or $overlayMaxAgeSec -le 0) {
    $overlayMaxAgeSec = [Math]::Max(86400.0, $effectiveTotalTimeout * 2.0)
}
Remove-StaleDshOverlayFiles -DataDir $dataDir -MaxAgeSec $overlayMaxAgeSec
$overlayPath = Join-Path $dataDir "tmp-dsh-patch-$([Guid]::NewGuid().ToString('N')).yml"
$resolvedOutputFile = if ($OutputFile) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile) }
if ($resolvedOutputFile -and $resolvedOutputFile -eq $desktopPatch) {
    throw "输出文件不能是 DSH 桌面配置文件。"
}

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$flags = @("--json")
if ($SessionId) { $flags += @("--session-id", (Format-WinArg $SessionId)) }
$fixedArgs = ($flags + "-") -join " "
if ([System.IO.Path]::GetExtension($resolvedDshPath) -in @(".cmd", ".bat")) {
    # Use one cmd.exe expansion pass with quoted arguments and delayed expansion disabled.
    if ($SessionId -match '["\x00-\x1f]') { throw "会话 ID 不能包含引号或控制字符。" }
    $psi.FileName = $env:ComSpec
    $psi.EnvironmentVariables["AGENT_DESK_DSH_COMMAND"] = $resolvedDshPath
    $psi.EnvironmentVariables["AGENT_DESK_DSH_PATCH"] = $overlayPath
    $cmdFlags = " --json"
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
    Write-DshOverlay $overlayPath $llmYaml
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
    $monitorResult = Invoke-DshProcessMonitor @monitorArgs -MaxThinkingSec $effectiveMaxThinkingSec -Json:$Json
    $exitCode = $monitorResult.exitCode
    $timedOut = [bool]$monitorResult.timeoutReason
    if ($timedOut) {
        $activityErrorMessage = switch ($monitorResult.timeoutReason) {
            "thinking_timeout" {
                $elapsed = '{0:F1}' -f $activityStopwatch.Elapsed.TotalSeconds
                "DSH 触发思考超时熔断（阈值 $($effectiveMaxThinkingSec) 秒，已运行 $elapsed 秒），已执行进程树清理。请切回 off 或拆小任务后重试。"
            }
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
    $activityFinalExit = if ($null -ne $exitCode) { [int]$exitCode } else { 1 }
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
        if ($activityFinalExit -ne 0 -and (-not $monitorResult.jsonTextMode -or [string]::IsNullOrWhiteSpace($activityOutText))) {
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
