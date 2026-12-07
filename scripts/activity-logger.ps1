# Shared activity logging helpers for Windows PowerShell 5.1 and PowerShell 7+.
# Dot-source these helpers. Logging failures must never interrupt the runner.

function New-DeskActivityRunId {
    try {
        return [Guid]::NewGuid().ToString("N").Substring(0, 12)
    } catch {
        return ""
    }
}

function Format-DeskActivitySummary {
    param(
        [string]$Text,
        [int]$MaxLength = 120
    )
    if ($MaxLength -le 0) { return "" }
    if ($null -eq $Text) { return "" }
    try {
        # Strip ANSI sequences and collapse whitespace.
        $clean = [regex]::Replace($Text, '\x1b\[[0-9;]*[A-Za-z]', '')
        $clean = [regex]::Replace($clean, '\s+', ' ').Trim()
        if ($clean.Length -gt $MaxLength) {
            $ellipsis = [string][char]0x2026
            if ($MaxLength -le 1) { return $ellipsis }
            return $clean.Substring(0, $MaxLength - 1) + $ellipsis
        }
        return $clean
    } catch {
        return ""
    }
}

function Resolve-DeskConversationId {
    param(
        [string]$ConversationId,
        [string]$PromptFile
    )
    try {
        foreach ($candidate in @($ConversationId, $env:ANTIGRAVITY_CONVERSATION_ID, $env:AGY_CONVERSATION_ID)) {
            if (-not [string]::IsNullOrWhiteSpace($candidate)) { return $candidate }
        }
        $match = [regex]::Match($PromptFile, '[/\\]brain[/\\]([0-9a-fA-F-]{8,})[/\\]', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
        if ($match.Success) { return $match.Groups[1].Value }
    } catch {}
    return ""
}

function Save-DeskRunDocument {
    param(
        [string]$DataDir,
        [string]$RunId,
        [string]$Kind,
        [string]$Content
    )
    if ([string]::IsNullOrWhiteSpace($Content) -or [string]::IsNullOrWhiteSpace($DataDir) -or
        [string]::IsNullOrWhiteSpace($RunId) -or $Kind -notin @("prompt", "output")) { return "" }
    try {
        $runsDir = [System.IO.Path]::GetFullPath((Join-Path $DataDir "runs" -ErrorAction Stop))
        $path = Join-Path $runsDir "$RunId-$Kind.md" -ErrorAction Stop
        [void][System.IO.Directory]::CreateDirectory($runsDir)
        [System.IO.File]::WriteAllText($path, $Content, [System.Text.UTF8Encoding]::new($false))
        return $path
    } catch {}
    return ""
}

function Resolve-DeskRunOutputFile {
    param(
        [string]$DataDir,
        [string]$RunId,
        [string]$OutputFile,
        [string]$Stdout,
        [string]$Stderr,
        [bool]$AllowOutputFileArchive = $true
    )
    try {
        if ($AllowOutputFileArchive -and [System.IO.File]::Exists($OutputFile)) {
            return [System.IO.Path]::GetFullPath($OutputFile)
        }
        # Strip CSI and OSC escape sequences while preserving document formatting.
        $ansi = '\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))'
        $fullOutputText = [regex]::Replace($Stdout, $ansi, '')
        if ([string]::IsNullOrWhiteSpace($fullOutputText)) {
            $fullOutputText = [regex]::Replace($Stderr, $ansi, '')
        }
        $encoding = [System.Text.UTF8Encoding]::new($false)
        $bytes = $encoding.GetBytes($fullOutputText)
        $limit = 256KB
        if ($bytes.Length -gt $limit) {
            # Keep the UTF-8 prefix through the last complete code point.
            while (($bytes[$limit] -band 0xC0) -eq 0x80) { $limit-- }
            $fullOutputText = $encoding.GetString($bytes, 0, $limit)
        }
        return Save-DeskRunDocument -DataDir $DataDir -RunId $RunId -Kind "output" -Content $fullOutputText
    } catch {}
    return ""
}

function Write-DeskActivityEvent {
    param(
        [string]$DataDir,
        [hashtable]$Event
    )
    try {
        if ($null -eq $Event) { return }
        if ([string]::IsNullOrWhiteSpace($DataDir)) { return }

        # Copy the event before adding the timestamp.
        $payload = @{}
        foreach ($key in $Event.Keys) {
            $payload[$key] = $Event[$key]
        }
        if (-not $payload.ContainsKey("ts") -or [string]::IsNullOrWhiteSpace([string]$payload["ts"])) {
            $payload["ts"] = [DateTimeOffset]::UtcNow.ToString("o")
        }

        $json = ConvertTo-Json -InputObject $payload -Compress -Depth 6
        if ($null -eq $json) { return }
        $line = [string]$json + "`n"
        $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($line)

        $path = Join-Path -Path $DataDir -ChildPath "activity.jsonl"
        [void][System.IO.Directory]::CreateDirectory($DataDir)

        $random = [System.Random]::new()
        $retries = 0
        while ($true) {
            try {
                $stream = [System.IO.FileStream]::new(
                    $path,
                    [System.IO.FileMode]::Append,
                    [System.IO.FileAccess]::Write,
                    [System.IO.FileShare]::Read
                )
                try {
                    $stream.Write($bytes, 0, $bytes.Length)
                    $stream.Flush()
                } finally {
                    $stream.Dispose()
                }
                return
            } catch [System.IO.IOException] {
                # Retry append lock conflicts up to six times.
                if ($retries -ge 6) { return }
                $retries++
                $delay = $random.Next(30, 121)
                Start-Sleep -Milliseconds $delay
            } catch {
                return
            }
        }
    } catch {
        # Ignore logging failures.
    }
}

function Write-DeskActivityStart {
    param(
        [string]$DataDir,
        [hashtable]$Event,
        [int]$IdleTimeoutSec = 0,
        [int]$MaxTotalTimeoutSec = 0,
        [string]$ProcessStartedAt = ''
    )
    try {
        $eventData = $Event.Clone()
        $eventData['event'] = 'start'
        if ($IdleTimeoutSec -gt 0) { $eventData['idleTimeoutSec'] = $IdleTimeoutSec }
        if ($MaxTotalTimeoutSec -gt 0) { $eventData['maxTotalTimeoutSec'] = $MaxTotalTimeoutSec }
        if ($ProcessStartedAt) { $eventData['processStartedAt'] = $ProcessStartedAt }
        Write-DeskActivityEvent -DataDir $DataDir -Event $eventData
    } catch {}
}

function Write-DeskActivityHeartbeat {
    param(
        [string]$DataDir,
        [string]$RunId,
        [string]$Agent,
        [string]$WorkDir,
        [string]$ConversationId,
        [int]$PidValue,
        [string]$LivenessState,
        [string]$LivenessDetail,
        [string]$LastOutputAt
    )
    try {
        Write-DeskActivityEvent -DataDir $DataDir -Event @{
            event = 'heartbeat'
            runId = $RunId
            agent = $Agent
            workDir = $WorkDir
            conversationId = $ConversationId
            pid = $PidValue
            livenessState = $LivenessState
            livenessDetail = $LivenessDetail
            lastOutputAt = $LastOutputAt
        }
    } catch {}
}

function Write-DeskActivityFinish {
    param(
        [string]$DataDir,
        [hashtable]$Event,
        [string]$OutputFile,
        [string]$OutputText,
        [string]$Stdout,
        [string]$Stderr,
        [string]$TimeoutReason = '',
        [Nullable[bool]]$KillOk = $null,
        [string]$LastOutputAt = '',
        [string]$LivenessDetail = '',
        [bool]$AllowOutputFileArchive = $true
    )
    try {
        $eventData = $Event.Clone()
        $eventData['event'] = 'finish'
        $runId = [string]$eventData['runId']
        $archivedFile = if ($PSBoundParameters.ContainsKey('OutputText')) {
            Save-DeskRunDocument -DataDir $DataDir -RunId $runId -Kind 'output' -Content $OutputText
        } else {
            Resolve-DeskRunOutputFile -DataDir $DataDir -RunId $runId -OutputFile $OutputFile `
                -Stdout $Stdout -Stderr $Stderr -AllowOutputFileArchive $AllowOutputFileArchive
        }
        if ($archivedFile) { $eventData['outputFile'] = $archivedFile }
        if ($TimeoutReason) {
            $eventData['timeoutReason'] = $TimeoutReason
            $eventData['summary'] = $eventData['outputSummary']
        }
        if ($null -ne $KillOk) { $eventData['killOk'] = [bool]$KillOk }
        if ($LastOutputAt) { $eventData['lastOutputAt'] = $LastOutputAt }
        if ($LivenessDetail) { $eventData['livenessDetail'] = $LivenessDetail }
        Write-DeskActivityEvent -DataDir $DataDir -Event $eventData
    } catch {}
}
