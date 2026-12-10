# Shared process supervision for Windows PowerShell 5.1 and PowerShell 7.

function Get-DeskProcessTreeSnapshot {
    param(
        [int]$RootPid,
        [datetime]$RootStartTimeUtc = [datetime]::MinValue,
        [datetime]$RootExitedAtUtc = [datetime]::MaxValue
    )
    try {
        $children = @{}
        $root = $null
        foreach ($process in (Get-CimInstance Win32_Process -OperationTimeoutSec 2 -ErrorAction Stop)) {
            if ($process.ProcessId -eq $RootPid) { $root = $process }
            $parentPid = [int]$process.ParentProcessId
            if (-not $children.ContainsKey($parentPid)) {
                $children[$parentPid] = [System.Collections.Generic.List[object]]::new()
            }
            $children[$parentPid].Add($process)
        }

        if ($root) {
            $rootTicks = $root.CreationDate.ToUniversalTime().Ticks
            if ($RootStartTimeUtc -ne [datetime]::MinValue -and
                [Math]::Abs($rootTicks - $RootStartTimeUtc.Ticks) -ge 10) {
                return @{ ok = $false; error = 'root_pid_reused' }
            }
        } elseif ($RootExitedAtUtc -eq [datetime]::MaxValue) {
            return @{ ok = $false; error = 'root_missing' }
        }

        $cpuMs = 0.0
        $ioBytes = 0.0
        $descendantKeys = @{}
        $queue = [System.Collections.Generic.Queue[object]]::new()
        if ($root) { $queue.Enqueue($root) }
        # During pipe drain, the root can be gone while its children still exist.
        if (-not $root -and $RootStartTimeUtc -ne [datetime]::MinValue) {
            foreach ($child in $children[$RootPid]) {
                $created = $child.CreationDate.ToUniversalTime()
                if ($created -ge $RootStartTimeUtc.AddTicks(-9) -and
                    $created -le $RootExitedAtUtc) { $queue.Enqueue($child) }
            }
        }
        while ($queue.Count -gt 0) {
            $process = $queue.Dequeue()
            $processId = [int]$process.ProcessId
            $creationTicks = $process.CreationDate.ToUniversalTime().Ticks
            if ($processId -ne $RootPid) {
                $key = '{0}:{1}' -f $processId, $creationTicks
                if ($descendantKeys.ContainsKey($key)) { continue }
                $descendantKeys[$key] = @{ pid = $processId; creationTicks = $creationTicks }
            }
            $cpuMs += ([double]$process.KernelModeTime + [double]$process.UserModeTime) / 10000.0
            $ioBytes += [double]$process.ReadTransferCount + [double]$process.WriteTransferCount
            foreach ($child in $children[$processId]) {
                if ($child.ProcessId -ne $RootPid -and $child.CreationDate.ToUniversalTime().Ticks -ge $creationTicks) {
                    $queue.Enqueue($child)
                }
            }
        }
        return @{ ok = $true; descendantKeys = $descendantKeys; cpuMs = $cpuMs; ioBytes = $ioBytes }
    } catch {
        return @{ ok = $false; error = $_.Exception.Message }
    }
}

function Measure-DeskTreeDelta {
    param([hashtable]$Previous, [hashtable]$Current)
    if (-not $Previous.ok -or -not $Current.ok) {
        return @{ treeActive = $false; detail = 'tree_baseline_unavailable' }
    }
    $changed = $Previous.descendantKeys.Count -ne $Current.descendantKeys.Count
    if (-not $changed) {
        foreach ($key in $Current.descendantKeys.Keys) {
            if (-not $Previous.descendantKeys.ContainsKey($key)) { $changed = $true; break }
        }
    }
    $cpu = $Current.cpuMs - $Previous.cpuMs
    $io = $Current.ioBytes - $Previous.ioBytes
    return @{
        treeActive = $changed -or $cpu -ge 50 -or $io -ge 4096
        detail = 'descendants_changed={0}, cpu_delta_ms={1:F0}, io_delta_bytes={2:F0}' -f $changed, $cpu, $io
    }
}

function Get-DeskSessionSnapshot {
    param(
        [string]$Agent,
        [string]$SessionId,
        [datetime]$StartTimeUtc,
        [string]$SessionProbeHintPath,
        [hashtable]$Previous
    )
    try {
        $path = $null
        if ([System.IO.File]::Exists($SessionProbeHintPath)) {
            $path = $SessionProbeHintPath
        } elseif ($Agent -eq 'dsh' -and $SessionId -cmatch '^[A-Za-z0-9_-]+$') {
            $dshHome = if (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
            $candidateIds = @($SessionId)
            if ($SessionId.StartsWith('session-', [StringComparison]::Ordinal)) {
                if ($SessionId.Length -gt 8) { $candidateIds += $SessionId.Substring(8) }
            } else {
                $candidateIds += "session-$SessionId"
            }

            $candidates = [System.Collections.Generic.List[string]]::new()
            if ($Previous.sessionId -eq $SessionId -and [System.IO.File]::Exists($Previous.path)) {
                $candidates.Add($Previous.path)
            }
            $sessions = Join-Path $dshHome 'sessions'
            $projects = if ([System.IO.Directory]::Exists($sessions)) { [System.IO.Directory]::GetDirectories($sessions) }
            foreach ($candidateId in $candidateIds) {
                foreach ($project in $projects) {
                    $candidates.Add((Join-Path $project "$candidateId/session.v4.jsonl.zstd"))
                }
                $candidates.Add((Join-Path $dshHome "storages/session_projcache/sessions/$candidateId.json"))
            }

            $seen = @{}
            $primaryPath = $null
            $totalLength = 0L
            $maxWriteUtc = [datetime]::MinValue
            foreach ($candidate in $candidates) {
                $file = [System.IO.FileInfo]::new($candidate)
                if ($seen.ContainsKey($file.FullName) -or -not $file.Exists) { continue }
                $seen[$file.FullName] = $true
                $totalLength += $file.Length
                if ($file.LastWriteTimeUtc -gt $maxWriteUtc) { $maxWriteUtc = $file.LastWriteTimeUtc }
                if (-not $primaryPath -or ($file.Name -eq 'session.v4.jsonl.zstd' -and
                    [System.IO.Path]::GetFileName($primaryPath) -ne 'session.v4.jsonl.zstd')) {
                    $primaryPath = $file.FullName
                }
            }
            if ($primaryPath) {
                return @{
                    ok = $true; sessionId = $SessionId; path = $primaryPath
                    length = $totalLength; lastWriteUtc = $maxWriteUtc
                }
            }
        } elseif ($SessionId -match '^[A-Za-z0-9_-]+$') {
            if ($Previous.sessionId -eq $SessionId -and [System.IO.File]::Exists($Previous.path)) {
                $path = $Previous.path
            } elseif ($Agent -eq 'codex') {
                $cliHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
                $sessions = Join-Path $cliHome 'sessions'
                $pattern = "rollout-*$SessionId*.jsonl"
                $exactId = '(?<![A-Za-z0-9])' + [regex]::Escape($SessionId) + '(?![A-Za-z0-9])'
                $dateFolders = @($StartTimeUtc, $StartTimeUtc.ToLocalTime(), [datetime]::UtcNow, [datetime]::Now) |
                    ForEach-Object { $_.ToString('yyyy/MM/dd', [System.Globalization.CultureInfo]::InvariantCulture) } |
                    Select-Object -Unique
                if (Test-Path -LiteralPath $sessions -PathType Container) {
                    $file = foreach ($dateFolder in $dateFolders) {
                        $day = Join-Path $sessions $dateFolder
                        if (Test-Path -LiteralPath $day -PathType Container) {
                            $match = Get-ChildItem -LiteralPath $day -Filter $pattern -File -ErrorAction Stop |
                                Where-Object { $_.BaseName -match $exactId } |
                                Select-Object -First 1
                            if ($match) { $match; break }
                        }
                    }
                    if (-not $file) {
                        $file = Get-ChildItem -LiteralPath $sessions -Filter $pattern -Recurse -File -ErrorAction Stop |
                            Where-Object { $_.BaseName -match $exactId } |
                            Select-Object -First 1
                    }
                    if ($file) { $path = $file.FullName }
                }
            } elseif ($Agent -eq 'copilot') {
                $cliHome = if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $HOME '.copilot' }
                $candidate = Join-Path $cliHome "session-state/$SessionId/events.jsonl"
                if ([System.IO.File]::Exists($candidate)) { $path = $candidate }
            }
        }
        if (-not $path) { return @{ ok = $true; sessionId = $SessionId } }
        $file = [System.IO.FileInfo]::new($path)
        return @{
            ok = $true; sessionId = $SessionId; path = $file.FullName
            length = $file.Length; lastWriteUtc = $file.LastWriteTimeUtc
        }
    } catch {
        return @{ ok = $false; error = $_.Exception.Message }
    }
}

function Test-DeskSessionActivity {
    param([string]$Agent, [hashtable]$Previous, [hashtable]$Current, [datetime]$StartTimeUtc)

    if (-not ($Previous.ok -and $Current.ok -and $Current.path -and $Previous.sessionId -eq $Current.sessionId)) {
        return $false
    }
    $grew = $Current.length -gt $Previous.length -or $Current.lastWriteUtc -gt $Previous.lastWriteUtc
    if ($Previous.path -eq $Current.path) { return $grew }
    if ($Agent -eq 'dsh') {
        if ($Previous.path -and $grew) { return $true }
        $freshSince = if ($StartTimeUtc -gt [datetime]::MinValue.AddSeconds(2)) { $StartTimeUtc.AddSeconds(-2) } else { $StartTimeUtc }
        try { return [System.IO.File]::GetLastWriteTimeUtc($Current.path) -ge $freshSince } catch { return $false }
    }
    return -not $Previous.path -and $Current.lastWriteUtc -ge $StartTimeUtc
}

function Stop-DeskProcessTree {
    param([System.Diagnostics.Process]$Process, [hashtable]$Descendants, [switch]$SkipTreeProbe)

    if ($null -eq $Descendants) { $Descendants = @{} }
    $taskkillOk = $false
    $rootExited = $false
    $cleanupProbeFailed = $false
    try {
        if (-not $Process.HasExited) {
            try {
                & taskkill.exe /T /F /PID $Process.Id 2>&1 | Out-Null
                $taskkillOk = $LASTEXITCODE -eq 0
            } catch {}
            if (-not $taskkillOk -and -not $SkipTreeProbe) {
                # Discover any live children before terminating the root by handle.
                try {
                    $treeArgs = @{ RootPid = $Process.Id; RootStartTimeUtc = $Process.StartTime.ToUniversalTime() }
                    if ($Process.HasExited) { $treeArgs.RootExitedAtUtc = $Process.ExitTime.ToUniversalTime() }
                    $tree = Get-DeskProcessTreeSnapshot @treeArgs
                    $cleanupProbeFailed = -not $tree.ok
                    foreach ($key in $tree.descendantKeys.Keys) { $Descendants[$key] = $tree.descendantKeys[$key] }
                } catch { $cleanupProbeFailed = $true }
            }
            if (-not $Process.HasExited) { $Process.Kill() }
        }
        $rootExited = $Process.WaitForExit(1000)
    } catch {
        try { $rootExited = $Process.HasExited } catch {}
    }
    $descendantsExited = $true
    foreach ($entry in $Descendants.Values) {
        $child = $null
        try {
            $child = [System.Diagnostics.Process]::GetProcessById($entry.pid)
            # CIM timestamps are truncated to microseconds.
            if (-not $child.HasExited -and [Math]::Abs($child.StartTime.ToUniversalTime().Ticks - $entry.creationTicks) -lt 10) {
                $stopped = Stop-DeskProcessTree -Process $child -SkipTreeProbe
                if (-not $stopped.killOk) { $descendantsExited = $false }
            }
        } catch [System.ArgumentException] {
            # The PID is no longer present.
        } catch {
            $descendantsExited = $false
        } finally {
            if ($child) { $child.Dispose() }
        }
    }
    return @{
        killOk = $rootExited -and $descendantsExited
        detail = 'taskkill_ok={0}, root_exited={1}, known_descendants_exited={2}, cleanup_probe_failed={3}' -f `
            $taskkillOk, $rootExited, $descendantsExited, $cleanupProbeFailed
    }
}

function Get-DeskLivenessSetting {
    param([string]$Name, [int]$Default, [int]$Minimum = 0)
    $value = 0
    if ([int]::TryParse([Environment]::GetEnvironmentVariable($Name), [ref]$value)) {
        return [Math]::Max($Minimum, $value)
    }
    return $Default
}

function Invoke-DeskProcessMonitor {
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
        [scriptblock]$OnHeartbeat
    )

    $interval = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_PROBE_INTERVAL_MS' 5000 200
    $observeGrace = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_OBSERVE_GRACE_SEC' `
        ([Math]::Min(60, [Math]::Max(15, [int][Math]::Round($IdleTimeoutSec * 0.25))))
    $maxIdleGrace = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_MAX_IDLE_GRACE_SEC' ([Math]::Min($IdleTimeoutSec, 600))
    $drainGrace = Get-DeskLivenessSetting 'ANTIGRAVITY_DESK_DRAIN_GRACE_MS' 5000
    $baselineAt = $IdleTimeoutSec - [Math]::Min(15.0, $IdleTimeoutSec * 0.2)
    $idleLimit = [double]$IdleTimeoutSec + $maxIdleGrace
    $captureLimit = 256KB
    $sessionPattern = switch ($Agent) {
        'codex' { '(?i)session id:\s*([0-9a-f-]+)(?=[^0-9a-f-])|"thread_id"\s*:\s*"([^"]+)"' }
        'copilot' { '"sessionId"\s*:\s*"([^"]+)"' }
        'dsh' { '"sessionId"\s*:\s*"([A-Za-z0-9_-]+)"' }
    }
    $currentSessionId = $SessionId
    if ($SessionProbeHintPath) {
        try { $SessionProbeHintPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($SessionProbeHintPath) } catch {}
    }

    $streams = @(
        @{ isStdout = $true; reader = $Process.StandardOutput; console = [Console]::Out; text = $Stdout; full = $OutputText; tail = ''; buffer = [char[]]::new(4096) }
        @{ reader = $Process.StandardError; console = [Console]::Error; text = $Stderr; tail = ''; buffer = [char[]]::new(4096) }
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
        # Alternate streams and bound each drain so flooding cannot starve deadlines.
        for ($pass = 0; $pass -lt 64; $pass++) {
            $ready = $false
            foreach ($stream in $streams) {
                if ($null -eq $stream.read -or -not $stream.read.IsCompleted) { continue }
                $ready = $true
                try { $n = $stream.read.GetAwaiter().GetResult() }
                catch { $stream.read = $null; continue }
                if ($n -eq 0) { $stream.read = $null; continue }
                $lastOutputElapsed = $TotalSw.Elapsed.TotalSeconds
                $lastOutput = [datetime]::UtcNow.ToString('o')
                $state = 'active'
                $detail = 'output'
                $observingSince = $noEvidenceSince = $null
                $misses = $errorsInRow = 0
                $baselineTaken = $false
                $previousTree = $previousSession = $probe = $null

                $chunk = [string]::new($stream.buffer, 0, $n)
                if ($sessionPattern -and ($Agent -ne 'dsh' -or $stream.isStdout)) {
                    $tail = $stream.tail + $chunk
                    $matchesFound = [regex]::Matches($tail, $sessionPattern)
                    if ($matchesFound.Count -gt 0) {
                        $match = $matchesFound[$matchesFound.Count - 1]
                        $id = $match.Groups[1].Value
                        if (-not $id) { $id = $match.Groups[2].Value }
                        if ($id -match '^[A-Za-z0-9_-]+$') { $currentSessionId = $id }
                        $tail = $tail.Substring($match.Index + $match.Length)
                    }
                    $stream.tail = $tail.Substring([Math]::Max(0, $tail.Length - 1024))
                }
                if ($null -ne $stream.text -and $stream.text.Length -lt $captureLimit) {
                    [void]$stream.text.Append($chunk, 0, [Math]::Min($n, $captureLimit - $stream.text.Length))
                }
                if ($null -ne $stream.full) { [void]$stream.full.Append($chunk) }
                try { $stream.console.Write($chunk) } catch {}
                $stream.read = $stream.reader.ReadAsync($stream.buffer, 0, $stream.buffer.Length)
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
                $orphanTree = Get-DeskProcessTreeSnapshot -RootPid $Process.Id -RootStartTimeUtc $StartTimeUtc `
                    -RootExitedAtUtc $Process.ExitTime.ToUniversalTime()
                foreach ($key in $orphanTree.descendantKeys.Keys) { $knownDescendants[$key] = $orphanTree.descendantKeys[$key] }
                $stopped = Stop-DeskProcessTree -Process $Process -Descendants $knownDescendants
                $detail = 'pipe_drain_expired; ' + $stopped.detail
                break
            }
            Start-Sleep -Milliseconds 20
            continue
        }

        $quiet = $elapsed - $lastOutputElapsed
        if ($elapsed -ge $MaxTotalTimeoutSec) {
            $timeoutReason = 'total_timeout'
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
            $stopped = Stop-DeskProcessTree -Process $Process -Descendants $knownDescendants
            $killOk = $stopped.killOk
            $detail = (@($detail, $stopped.detail) | Where-Object { $_ }) -join '; '
            $exitCode = 124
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
        if (($quiet -ge $baselineAt -and -not $baselineTaken) -or
            ($null -ne $observingSince -and $elapsed -ge $probeAt)) {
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

    return @{ exitCode = $exitCode; timeoutReason = $timeoutReason; killOk = $killOk; lastOutputAt = $lastOutput; detail = $detail }
}
