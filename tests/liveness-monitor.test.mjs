import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scriptsDir = fileURLToPath(new URL('../scripts/', import.meta.url));
const launchers = {
  codex: ['run-codex-sol.ps1', 'CodexPath'],
  copilot: ['run-copilot-agent.ps1', 'CopilotPath'],
  dsh: ['run-dsh-agent.ps1', 'DshPath'],
};
const helpers = ['liveness-monitor.ps1', 'activity-logger.ps1'];
const bom = Buffer.from([0xef, 0xbb, 0xbf]);
const windows = { skip: process.platform !== 'win32' };
const encoder = new TextDecoder('utf-8', { fatal: true });
const sessionId = 'b8f23f68-64ef-4ef0-a7d3-027442d55d78';
const dshSessionId = `session-${sessionId}`;
const dshEvents = [
  { type: 'session', sessionId: dshSessionId, cwd: '/fixture/project' },
  { type: 'status', phase: 'turn_start', turn: 1 },
  { type: 'status', phase: 'step_start', turn: 1, step: 1 },
  { type: 'thinking', text: 'Inspecting the version file' },
  { type: 'tool_call', callId: 'read-1', tool: 'read', input: { path: 'package.json' } },
  { type: 'tool_result', callId: 'read-1', status: 'completed', result: 'fixture tool payload' },
  { type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { outputTokens: 2 } },
  { type: 'text', text: 'streamed draft' },
  { type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } },
  { type: 'final', text: '1.4.1' },
];

const fakeCli = String.raw`
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const scenario = process.env.DESK_TEST_SCENARIO;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function burn(ms) {
  const end = performance.now() + ms;
  let value = 1;
  while (performance.now() < end) {
    for (let i = 0; i < 5000; i++) value = Math.sin(value + i);
  }
  return value;
}

async function main() {
  if (args[0] === 'worker') { burn(2400); return; }
  if (args[0] === 'hold-pipe') {
    fs.writeFileSync(process.env.DESK_TEST_PID_FILE, String(process.pid));
    await pause(3200);
    return;
  }
  const pidFile = process.env.DESK_TEST_PID_FILE;
  fs.writeFileSync(pidFile, String(process.pid));
  const emit = (event) => process.stdout.write(JSON.stringify(event) + '\n');
  if (scenario.startsWith('dsh-') && (args[0] !== '--profile' || args[1] !== 'headless' || !args.includes('--json'))) {
    throw new Error('headless launcher must request --json');
  }
  switch (scenario) {
    case 'args':
      process.stdout.write(JSON.stringify({ args, stdin: fs.readFileSync(0, 'utf8') }));
      break;
    case 'stream':
      for (let i = 0; i < 10; i++) { process.stdout.write('x'); await pause(180); }
      process.stdout.write('done');
      break;
    case 'dsh-events': {
      const patch = args[args.indexOf('--patch') + 1];
      if (!fs.existsSync(patch)) throw new Error('expected generated overlay');
      const events = process.env.DESK_TEST_DSH_EVENTS;
      process.stdout.write(events.slice(0, 30));
      await pause(100);
      process.stdout.write(events.slice(30));
      process.exitCode = Number(process.env.DESK_TEST_DSH_EXIT_CODE || 0);
      break;
    }
    case 'dsh-thinking':
    case 'dsh-empty-thinking': {
      emit({ type: 'text', text: 'unfinished draft' });
      // A nonempty pulse followed by empty events must not sustain a thinking round.
      emit({ type: 'thinking', text: 'first pulse' });
      const thinkingText = scenario === 'dsh-thinking' ? 'still thinking' : '';
      for (let i = 0; i < 26; i++) {
        emit({ type: 'thinking', text: thinkingText });
        await pause(85);
      }
      emit({ type: 'final', text: 'finished' });
      break;
    }
    case 'dsh-session': {
      emit({ type: 'session', sessionId: process.env.DESK_TEST_SESSION_ID });
      await pause(1250);
      const session = process.env.DESK_TEST_SESSION_FILE;
      fs.mkdirSync(require('node:path').dirname(session), { recursive: true });
      for (let i = 0; i < 8; i++) {
        fs.appendFileSync(session, 'fixture activity\n');
        await pause(160);
      }
      emit({ type: 'final', text: 'session-ok' });
      break;
    }
    case 'grandchild': {
      const child = spawn(process.execPath, [__filename, 'worker'], { stdio: 'ignore', windowsHide: true });
      fs.appendFileSync(pidFile, ' ' + child.pid);
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('worker exit ' + code)));
      });
      process.stdout.write('cpu-ok');
      break;
    }
    case 'session': {
      const agent = process.env.DESK_TEST_SESSION_AGENT;
      const id = process.env.DESK_TEST_SESSION_ID;
      if (agent === 'codex') {
        process.stderr.write('session id: ' + id.slice(0, 18));
        await pause(100);
        process.stderr.write(id.slice(18) + '\n');
      } else if (agent === 'copilot') {
        process.stdout.write('{"sessionId":"' + id.slice(0, 18));
        await pause(100);
        process.stdout.write(id.slice(18) + '"}\n');
      }
      for (let i = 0; i < 15; i++) {
        fs.appendFileSync(process.env.DESK_TEST_SESSION_FILE, '{}\n');
        await pause(165);
      }
      const codexOutput = args.indexOf('-o');
      if (codexOutput !== -1) fs.writeFileSync(args[codexOutput + 1], 'session-ok');
      process.stdout.write('session-ok');
      break;
    }
    case 'idle':
      process.stderr.write('startup warning\n');
      await pause(8000);
      break;
    case 'cpu-limit':
      burn(8000);
      break;
    case 'total':
      for (let i = 0; i < 32; i++) { process.stdout.write('y'); await pause(170); }
      break;
    case 'boundary': {
      const gate = process.env.DESK_TEST_BOUNDARY_GATE;
      for (let i = 0; i < 200 && !fs.existsSync(gate); i++) await pause(20);
      if (!fs.existsSync(gate)) throw new Error('boundary probe did not run');
      process.stdout.write('boundary-ok');
      break;
    }
    default:
      throw new Error('unknown scenario ' + scenario);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 9; });
`;

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-liveness-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Using files also permits capture in sandboxes where Node's child pipes are restricted.
function runPowerShell(dir, args, env = {}, shell = 'powershell.exe') {
  const stdoutPath = path.join(dir, 'shell.stdout');
  const stderrPath = path.join(dir, 'shell.stderr');
  const stdoutFd = fs.openSync(stdoutPath, 'w');
  const stderrFd = fs.openSync(stderrPath, 'w');
  let result;
  try {
    result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
      cwd: dir,
      env: { ...process.env, ...env },
      stdio: ['ignore', stdoutFd, stderrFd],
      timeout: 15_000,
      windowsHide: true,
    });
  } finally {
    fs.closeSync(stdoutFd);
    fs.closeSync(stderrFd);
  }
  return { ...result, stdout: fs.readFileSync(stdoutPath, 'utf8'), stderr: fs.readFileSync(stderrPath, 'utf8') };
}

function commandArgs(source) {
  return ['-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')];
}

function assertExit(result, code) {
  assert.ifError(result.error);
  assert.equal(result.status, code, (result.stderr + result.stdout).slice(0, 3000));
}

function readUtf8(file) {
  const bytes = fs.readFileSync(file);
  assert.ok(!bytes.subarray(0, 3).equals(bom), `${path.basename(file)} must have no BOM`);
  return encoder.decode(bytes);
}

function toNdjson(events, newline = '\n') {
  return events.map((event) => JSON.stringify(event) + newline).join('');
}

function makeFixture(t, { agent = 'copilot', include = helpers } = {}) {
  const dir = temporaryDirectory(t);
  const [name, cliParam] = launchers[agent];
  const scriptDir = path.join(dir, 'scripts');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(scriptDir);
  fs.mkdirSync(dataDir);
  for (const script of [name, ...include]) {
    fs.copyFileSync(path.join(scriptsDir, script), path.join(scriptDir, script));
  }
  const launcher = path.join(scriptDir, name);
  const cli = path.join(dir, 'fake-cli.cmd');
  const nodeScript = path.join(dir, 'fake-cli.cjs');
  const outputFile = path.join(dir, 'answer.md');
  const pidFile = path.join(dir, 'pids');
  const settingsFile = path.join(dataDir, 'settings.json');
  const homes = Object.fromEntries(['CODEX_HOME', 'COPILOT_HOME', 'DSH_HOME'].map((name) => [name, path.join(dir, name)]));
  fs.writeFileSync(cli, [
    '@echo off',
    'if "%DESK_TEST_SCENARIO%"=="orphan" (',
    `  start "" /b "${process.execPath}" "${nodeScript}" hold-pipe`,
    '  echo root-exited',
    '  exit /b 7',
    ')',
    `"${process.execPath}" "${nodeScript}" %*`,
    '',
  ].join('\r\n'));
  fs.writeFileSync(nodeScript, fakeCli);
  fs.writeFileSync(settingsFile, '{}');

  return {
    dir, dataDir, outputFile, pidFile, homes,
    run(scenario, { idle = 1, total = 7, env = {}, params = {}, cimBody } = {}) {
      const args = {
        WorkDir: dir, SettingsPath: settingsFile, [cliParam]: cli, TimeoutSec: idle,
        MaxTotalTimeoutSec: total, OutputFile: outputFile, ConversationId: 'liveness-test', ...params,
      };
      if (!Object.hasOwn(args, 'PromptFile')) args.Prompt ??= 'fake task';
      const variables = {
        ...homes,
        DESK_TEST_SCENARIO: scenario,
        DESK_TEST_PID_FILE: pidFile,
        ANTIGRAVITY_DESK_SESSION_PROBE_FILE: '',
        ANTIGRAVITY_DESK_PROBE_INTERVAL_MS: '225',
        ANTIGRAVITY_DESK_OBSERVE_GRACE_SEC: '1',
        ANTIGRAVITY_DESK_MAX_IDLE_GRACE_SEC: '3',
        ANTIGRAVITY_DESK_DRAIN_GRACE_MS: '300',
        ANTIGRAVITY_DESK_OVERLAY_MAX_AGE_SEC: '',
        ...env,
      };
      if (cimBody) {
        const command = `
function Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName, [int]$OperationTimeoutSec)
    ${cimBody}
}
$launchParams = @{}
foreach ($property in (ConvertFrom-Json $env:DESK_TEST_PARAMETERS).PSObject.Properties) {
    $launchParams[$property.Name] = $property.Value
}
& $env:DESK_TEST_LAUNCHER @launchParams
exit $LASTEXITCODE
`;
        return runPowerShell(dir, commandArgs(command), {
          ...variables, DESK_TEST_PARAMETERS: JSON.stringify(args), DESK_TEST_LAUNCHER: launcher,
        });
      }
      const flags = Object.entries(args).flatMap(([key, value]) => value === true ? [`-${key}`] : [`-${key}`, String(value)]);
      return runPowerShell(dir, ['-File', launcher, ...flags], variables);
    },
    events() {
      return readUtf8(path.join(dataDir, 'activity.jsonl')).trimEnd().split('\n').map((line) => JSON.parse(line));
    },
  };
}

let nativeCim;
function getTreeProbe(t, fixture) {
  nativeCim ??= runPowerShell(fixture.dir, commandArgs(`
try { $null = Get-CimInstance Win32_Process -ErrorAction Stop; exit 0 }
catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
`));
  assert.ifError(nativeCim.error);
  if (nativeCim.status === 0) return undefined;
  t.diagnostic('Win32_Process query unavailable. Test CIM rows use real CPU counters and fixture process IDs.');
  return String.raw`
    $parentId = 0
    $ids = @($RootPid) + @(([System.IO.File]::ReadAllText($env:DESK_TEST_PID_FILE) -split ' ') | ForEach-Object { [int]$_ })
    foreach ($processId in $ids) {
        $child = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($child) {
            [pscustomobject]@{
                ProcessId = $processId
                ParentProcessId = $parentId
                CreationDate = $child.StartTime
                KernelModeTime = $child.PrivilegedProcessorTime.Ticks
                UserModeTime = $child.UserProcessorTime.Ticks
                ReadTransferCount = 0
                WriteTransferCount = 0
            }
        }
        $parentId = $processId
    }
`;
}

function assertBudget(events, idle, total) {
  const start = events[0];
  assert.equal(start.event, 'start');
  assert.ok(start.pid > 0);
  assert.equal(start.idleTimeoutSec, idle);
  assert.equal(start.maxTotalTimeoutSec, total);
  assert.match(start.processStartedAt, /^\d{4}-\d\d-\d\dT.*Z$/);
  assert.ok(Date.parse(start.processStartedAt) <= Date.parse(start.ts));
  assert.ok(events.every(({ runId, pid, conversationId }) =>
    runId === start.runId && pid === start.pid && conversationId === 'liveness-test'));
  assert.equal(events.filter(({ event }) => event === 'finish').length, 1);
  assert.equal(events.at(-1).event, 'finish');
}

function assertTimeout(fixture, result, reason) {
  assertExit(result, 124);
  const finish = fixture.events().at(-1);
  assert.equal(finish.event, 'finish');
  assert.equal(finish.status, 'timeout');
  assert.equal(finish.exitCode, 124);
  assert.equal(finish.timeoutReason, reason);
  assert.equal(finish.killOk, true);
  assert.equal(finish.summary, finish.outputSummary);
  assert.match(finish.livenessDetail, /root_exited=True/);
  assertFixtureProcessesExited(fixture);
  return finish;
}

function assertFixtureProcessesExited(fixture) {
  for (const pid of fs.readFileSync(fixture.pidFile, 'utf8').trim().split(' ').map(Number)) {
    assert.ok(Number.isInteger(pid) && pid > 0);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
}

test('shared scripts are ASCII and launchers are UTF-8 with BOM', () => {
  for (const name of helpers) {
    assert.ok(fs.readFileSync(path.join(scriptsDir, name)).every((byte) => byte < 128), name);
  }
  for (const [name] of Object.values(launchers)) {
    const bytes = fs.readFileSync(path.join(scriptsDir, name));
    assert.deepEqual(bytes.subarray(0, 3), bom, name);
    encoder.decode(bytes);
  }
});

test('PowerShell 5.1 and installed PowerShell 7 parse all scripts', windows, (t) => {
  const dir = temporaryDirectory(t);
  const code = `
$ProgressPreference = 'SilentlyContinue'
foreach ($file in (ConvertFrom-Json $env:DESK_TEST_PARSE_FILES)) {
    $tokens = $null
    $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { $errors | Out-String; exit 1 }
}
`;
  const env = {
    DESK_TEST_PARSE_FILES: JSON.stringify([...helpers, ...Object.values(launchers).map(([name]) => name)]
      .map((name) => path.join(scriptsDir, name))),
  };
  assertExit(runPowerShell(dir, commandArgs(code), env), 0);
  const pwsh = runPowerShell(dir, commandArgs(code), env, 'pwsh.exe');
  if (pwsh.error?.code === 'ENOENT') t.diagnostic('Optional PowerShell 7 parser is unavailable.');
  else assertExit(pwsh, 0);
});

test('tree deltas use both CPU and I/O thresholds and distinguish reused descendant PIDs', windows, (t) => {
  const dir = temporaryDirectory(t);
  assertExit(runPowerShell(dir, commandArgs(`
. $env:DESK_TEST_MONITOR
$previous = @{ ok = $true; cpuMs = 0; ioBytes = 0; descendantKeys = @{ '99:100' = $true } }
$current = @{ ok = $true; cpuMs = 49; ioBytes = 4095; descendantKeys = @{ '99:100' = $true } }
if ((Measure-DeskTreeDelta $previous $current).treeActive) { throw 'Subthreshold activity' }
$current.ioBytes = 4096
if (-not (Measure-DeskTreeDelta $previous $current).treeActive) { throw 'Missing I/O activity' }
$current.ioBytes = 0
$current.cpuMs = 50
if (-not (Measure-DeskTreeDelta $previous $current).treeActive) { throw 'Missing CPU activity' }
$current.cpuMs = 0
$current.descendantKeys = @{ '99:200' = $true }
if (-not (Measure-DeskTreeDelta $previous $current).treeActive) { throw 'Missing change in PID identity' }
`), { DESK_TEST_MONITOR: path.join(scriptsDir, 'liveness-monitor.ps1') }), 0);
});

test('Copilot streams inline and stdin prompts, including standalone JSON mode', windows, (t) => {
  for (const inline of [true, false]) {
    const fixture = makeFixture(t, { include: inline ? helpers : [] });
    const prompt = inline ? 'inline prompt' : '第一行任务\n第二行任务';
    const promptFile = path.join(fixture.dir, 'prompt.md');
    fs.writeFileSync(promptFile, prompt);
    const result = fixture.run('args', { params: inline ? { Prompt: prompt } : { PromptFile: promptFile, Json: true } });
    assertExit(result, 0);
    const { args, stdin } = JSON.parse(result.stdout);
    assert.ok(!args.includes('-s'));
    assert.ok(args.includes('--no-ask-user'));
    assert.equal(args[args.indexOf('--stream') + 1], 'on');
    if (inline) {
      assert.equal(args[args.indexOf('-p') + 1], prompt);
      assert.equal(stdin, '');
      assertBudget(fixture.events(), 1, 7);
    } else {
      assert.ok(!args.includes('-p'));
      assert.equal(args[args.indexOf('--output-format') + 1], 'json');
      assert.equal(stdin, prompt);
    }
    assert.equal(readUtf8(fixture.outputFile), result.stdout);
  }
});

test('unbroken small stdout chunks reset the quiet clock in DSH', windows, (t) => {
  const fixture = makeFixture(t, { agent: 'dsh' });
  const result = fixture.run('stream');
  assertExit(result, 0);
  assert.equal(result.stdout, 'xxxxxxxxxxdone');
  assert.equal(readUtf8(fixture.outputFile), result.stdout);
  const events = fixture.events();
  assertBudget(events, 1, 7);
  assert.deepEqual(events.map(({ event }) => event), ['start', 'finish']);
  assert.ok(events.at(-1).durationMs > 1000);
  assert.ok(Date.parse(events.at(-1).lastOutputAt) >= Date.parse(events[0].processStartedAt));
});

test('DSH default mode consumes headless NDJSON and archives only the final answer', windows, (t) => {
  const fixture = makeFixture(t, { agent: 'dsh' });
  const result = fixture.run('dsh-events', {
    params: { MaxThinkingSec: 0 },
    env: { DESK_TEST_DSH_EVENTS: toNdjson(dshEvents) },
  });
  assertExit(result, 0);
  assert.match(result.stderr, new RegExp(`\\[dsh\\] session=${dshSessionId}`));
  assert.match(result.stderr, /\[dsh\] step 1: thinking/);
  assert.match(result.stderr, /\[dsh\] step 1: tool=read/);
  assert.doesNotMatch(result.stderr, /"type":|fixture tool payload|streamed draft/);
  assert.equal(result.stdout, '1.4.1\n');
  assert.equal(readUtf8(fixture.outputFile), '1.4.1');
  const events = fixture.events();
  assertBudget(events, 1, 7);
  const finish = events.at(-1);
  assert.ok(Date.parse(finish.lastOutputAt) >= Date.parse(events[0].processStartedAt));
  assert.equal(finish.outputSummary, '1.4.1');
  assert.equal(readUtf8(finish.outputFile), '1.4.1');
});

test('DSH explicit JSON mode passes through raw NDJSON, including CRLF', windows, (t) => {
  const fixture = makeFixture(t, { agent: 'dsh' });
  const ndjson = toNdjson(dshEvents, '\r\n').trimEnd();
  const result = fixture.run('dsh-events', {
    params: { Json: true },
    env: { DESK_TEST_DSH_EVENTS: ndjson },
  });
  assertExit(result, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, ndjson);
  assert.equal(readUtf8(fixture.outputFile), ndjson);
});

test('DSH assembles text chunks or result content and reports structured errors on stderr', windows, async (t) => {
  const textParts = [{ type: 'text', text: 'first ' }, { type: 'text', text: 'second' }];
  for (const [name, events, answer, exitCode] of [
    ['uses result when final is empty', [...textParts, { type: 'result', result: 'result answer' }, { type: 'final', text: '' }], 'result answer', 0],
    ['joins text without a final event', textParts, 'first second', 0],
    ['reports a turn_end error once', [
      { type: 'status', phase: 'turn_end', reason: { kind: 'error', error: { message: 'fixture error', code: 'fixture' } } },
      { type: 'error', message: 'fixture error' },
    ], '', 7],
  ]) {
    await t.test(name, (child) => {
      const fixture = makeFixture(child, { agent: 'dsh' });
      const result = fixture.run('dsh-events', {
        env: { DESK_TEST_DSH_EVENTS: toNdjson(events).trimEnd(), DESK_TEST_DSH_EXIT_CODE: String(exitCode) },
      });
      assertExit(result, exitCode);
      assert.equal(result.stdout, answer ? answer + '\n' : '');
      if (answer) {
        assert.equal(readUtf8(fixture.outputFile), answer);
        assert.equal(fixture.events().at(-1).outputSummary, answer);
      } else {
        assert.equal(result.stderr.trim(), '[dsh] error: fixture error');
        assert.equal(fixture.events().at(-1).outputSummary, 'fixture error');
        assert.ok(!fs.existsSync(fixture.outputFile));
      }
    });
  }
});

for (const [mode, params] of [['default', {}], ['explicit JSON', { Json: true }]]) {
  test(`DSH ${mode} times out continuous thinking but permits empty thinking events`, windows, (t) => {
    const fixture = makeFixture(t, { agent: 'dsh' });
    const options = { params: { MaxThinkingSec: 1, ...params } };
    const result = fixture.run('dsh-thinking', options);
    assertExit(result, 125);
    assert.match(result.stderr, /思考超时熔断/);
    const finish = fixture.events().at(-1);
    assert.equal(finish.status, 'timeout');
    assert.equal(finish.timeoutReason, 'thinking_timeout');
    assert.equal(finish.killOk, true);
    if (params.Json) {
      const raw = result.stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
      assert.deepEqual(raw[0], { type: 'text', text: 'unfinished draft' });
      assert.ok(raw.length > 2 && raw.slice(1).every(({ type }) => type === 'thinking'));
      assert.equal(readUtf8(fixture.outputFile), result.stdout);
    } else {
      assert.equal(result.stdout, '');
      assert.ok(!fs.existsSync(fixture.outputFile));
    }

    const completed = fixture.run('dsh-empty-thinking', options);
    assertExit(completed, 0);
    assert.doesNotMatch(completed.stderr, /思考超时熔断/);
    assert.ok(fixture.events().at(-1).durationMs > 1000);
    if (params.Json) {
      assert.match(completed.stdout, /"type":"thinking","text":""/);
      assert.match(completed.stdout, /"type":"final","text":"finished"/);
      assert.equal(readUtf8(fixture.outputFile), completed.stdout);
    } else {
      assert.equal(completed.stdout, 'finished\n');
      assert.equal(readUtf8(fixture.outputFile), 'finished');
    }
  });
}

test('DSH session probe aggregates exact session files and prefers the compressed journal', windows, (t) => {
  const dir = temporaryDirectory(t);
  const main = path.join(dir, 'sessions', 'encoded-project', dshSessionId, 'session.v4.jsonl.zstd');
  const cache = path.join(dir, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
  const unrelated = path.join(dir, 'sessions', 'other-project', dshSessionId + '-other', 'session.v4.jsonl.zstd');
  for (const file of [main, cache, unrelated]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(cache, 'cache');
  fs.writeFileSync(unrelated, 'unrelated');
  const cacheTime = new Date('2026-12-05T01:02:03Z');
  fs.utimesSync(cache, cacheTime, cacheTime);
  assertExit(runPowerShell(dir, commandArgs(`
$ErrorActionPreference = 'Stop'
. $env:DESK_TEST_MONITOR
$start = [datetime]::UtcNow
$cacheTime = [datetime]::Parse($env:DESK_TEST_CACHE_TIME).ToUniversalTime()
$before = Get-DeskSessionSnapshot dsh $env:DESK_TEST_SESSION_ID $start '' $null
if (-not $before.ok -or $before.sessionId -ne $env:DESK_TEST_SESSION_ID -or
    $before.path -ne $env:DESK_TEST_CACHE -or $before.length -ne 5 -or
    $before.lastWriteUtc -ne $cacheTime -or $before.lastWriteUtc.Kind -ne 'Utc') { throw 'Incorrect cache snapshot' }
[IO.File]::WriteAllText($env:DESK_TEST_MAIN, 'journal')
[IO.File]::SetLastWriteTimeUtc($env:DESK_TEST_MAIN, $cacheTime.AddMinutes(-1))
$after = Get-DeskSessionSnapshot dsh $env:DESK_TEST_SESSION_ID $start '' $before
if (-not $after.ok -or $after.path -ne $env:DESK_TEST_MAIN -or $after.length -ne 12 -or
    $after.lastWriteUtc -ne $cacheTime) { throw 'Incorrect aggregate after the journal appears' }
if (-not (Test-DeskSessionActivity dsh $before $after $start)) { throw 'Missing activity on primary path change' }
$same = Get-DeskSessionSnapshot dsh $env:DESK_TEST_SESSION_ID $start '' $after
if ($same.length -ne 12 -or (Test-DeskSessionActivity dsh $after $same $start)) { throw 'Duplicate or idle session file' }
$bare = Get-DeskSessionSnapshot dsh $env:DESK_TEST_BARE_ID $start '' $null
if ($bare.sessionId -ne $env:DESK_TEST_BARE_ID -or $bare.path -ne $after.path -or
    $bare.length -ne $after.length) { throw 'Missing prefixed journal for a bare ID' }
$invalid = Get-DeskSessionSnapshot dsh '../invalid' $start '' $after
if (-not $invalid.ok -or $invalid.path) { throw 'Probed an invalid session ID' }
`), {
    DSH_HOME: dir,
    DESK_TEST_MONITOR: path.join(scriptsDir, 'liveness-monitor.ps1'),
    DESK_TEST_MAIN: main,
    DESK_TEST_CACHE: cache,
    DESK_TEST_CACHE_TIME: cacheTime.toISOString(),
    DESK_TEST_SESSION_ID: dshSessionId,
    DESK_TEST_BARE_ID: sessionId,
  }), 0);
});

test('silent DSH gets grace when its session probe switches from cache to journal', windows, (t) => {
  const fixture = makeFixture(t, { agent: 'dsh' });
  const home = fixture.homes.DSH_HOME;
  const cache = path.join(home, 'storages', 'session_projcache', 'sessions', `${dshSessionId}.json`);
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, '{}');
  const result = fixture.run('dsh-session', {
    params: { MaxThinkingSec: 0 },
    cimBody: 'throw "Fixture process tree counters are unavailable"',
    env: {
      DESK_TEST_SESSION_ID: dshSessionId,
      DESK_TEST_SESSION_FILE: path.join(home, 'sessions', 'encoded-project', dshSessionId, 'session.v4.jsonl.zstd'),
    },
  });
  assertExit(result, 0);
  assert.equal(result.stdout, 'session-ok\n');
  assert.equal(readUtf8(fixture.outputFile), 'session-ok');
  const events = fixture.events();
  assertBudget(events, 1, 7);
  const beat = events.find(({ livenessState, livenessDetail }) =>
    livenessState === 'grace_active' && /session_active=True/.test(livenessDetail));
  assert.ok(beat, JSON.stringify(events));
  assert.ok(Date.parse(beat.ts) - Date.parse(beat.lastOutputAt) >= 1000);
});

test('DSH removes expired orphan overlays and cleans up its own overlay', windows, (t) => {
  const fixture = makeFixture(t, { agent: 'dsh' });
  const old = path.join(fixture.dataDir, 'tmp-dsh-patch-old.yml');
  const active = path.join(fixture.dataDir, 'tmp-dsh-patch-active.yml');
  const settings = path.join(fixture.dataDir, 'settings.json');
  fs.writeFileSync(old, 'old patch');
  fs.writeFileSync(active, 'active patch');
  const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000);
  fs.utimesSync(old, oldTime, oldTime);
  fs.utimesSync(settings, oldTime, oldTime);
  const result = fixture.run('dsh-events', { env: { DESK_TEST_DSH_EVENTS: toNdjson(dshEvents) } });
  assertExit(result, 0);
  assert.equal(readUtf8(active), 'active patch');
  assert.equal(readUtf8(settings), '{}');
  assert.deepEqual(fs.readdirSync(fixture.dataDir).filter((name) => /^tmp-dsh-patch-.*\.yml$/.test(name)), [path.basename(active)]);
});

test('a silent grandchild doing CPU work gets grace and returns its output', windows, (t) => {
  const fixture = makeFixture(t);
  const result = fixture.run('grandchild', { cimBody: getTreeProbe(t, fixture) });
  assertExit(result, 0);
  assert.equal(readUtf8(fixture.outputFile), 'cpu-ok');
  const events = fixture.events();
  assertBudget(events, 1, 7);
  assert.ok(events.some(({ livenessState, livenessDetail }) =>
    livenessState === 'grace_active' && /cpu_delta_ms=(?:[5-9]\d|\d{3,})\b/.test(livenessDetail)), JSON.stringify(events));
  assert.ok(events.at(-1).durationMs > 2000);
});

for (const probe of ['hint', 'codex', 'copilot']) {
  test(`session growth grants quiet grace through the ${probe} probe`, windows, (t) => {
    const fixture = makeFixture(t, { agent: probe === 'codex' ? 'codex' : 'copilot' });
    const dateFolder = new Date().toISOString().slice(0, 10).split('-');
    const sessionFile = {
      hint: path.join(fixture.dir, 'hint.jsonl'),
      copilot: path.join(fixture.homes.COPILOT_HOME, 'session-state', sessionId, 'events.jsonl'),
      codex: path.join(fixture.homes.CODEX_HOME, 'sessions', ...dateFolder, `rollout-today-${sessionId}.jsonl`),
    }[probe];
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, '');
    const result = fixture.run('session', { env: {
      DESK_TEST_SESSION_FILE: sessionFile,
      DESK_TEST_SESSION_AGENT: probe,
      DESK_TEST_SESSION_ID: sessionId,
      ...(probe === 'hint' && { ANTIGRAVITY_DESK_SESSION_PROBE_FILE: sessionFile }),
    } });
    assertExit(result, 0);
    assert.match(readUtf8(fixture.outputFile), /session-ok$/);
    const events = fixture.events();
    assertBudget(events, 1, 7);
    const beat = events.find(({ livenessState, livenessDetail }) =>
      livenessState === 'grace_active' && livenessDetail.includes('session_active=True'));
    assert.ok(beat, JSON.stringify(events));
    if (probe === 'hint') assert.equal(beat.lastOutputAt, '');
  });
}

for (const agent of ['copilot', 'codex']) {
  test(`${agent} kills a stalled process before logging idle timeout and excludes stale output`, windows, (t) => {
    const fixture = makeFixture(t, { agent });
    fs.writeFileSync(fixture.outputFile, 'old reply');
    const finish = assertTimeout(fixture, fixture.run('idle', { cimBody: getTreeProbe(t, fixture) }), 'idle_timeout');
    assert.match(finish.summary, /无输出静默超时/);
    assert.ok(finish.durationMs >= 2000);
    assert.ok(Number.isFinite(Date.parse(finish.lastOutputAt)));
    assert.equal(readUtf8(fixture.outputFile), 'old reply');
    assert.notEqual(finish.outputFile, fixture.outputFile);
    assert.doesNotMatch(readUtf8(finish.outputFile), /old reply/);
  });
}

test('sustained silent CPU activity hits the extra quiet grace limit', windows, (t) => {
  const fixture = makeFixture(t);
  const result = fixture.run('cpu-limit', {
    cimBody: getTreeProbe(t, fixture), env: { ANTIGRAVITY_DESK_MAX_IDLE_GRACE_SEC: '1' },
  });
  const finish = assertTimeout(fixture, result, 'idle_grace_exhausted');
  assert.ok(finish.durationMs >= 2000);
  assert.match(finish.summary, /静默宽限已用尽/);
});

test('a total budget shorter than the quiet budget wins even during streaming', windows, (t) => {
  const fixture = makeFixture(t);
  const result = fixture.run('total', { idle: 5, total: 2, cimBody: getTreeProbe(t, fixture) });
  const finish = assertTimeout(fixture, result, 'total_timeout');
  assertBudget(fixture.events(), 5, 2);
  assert.match(finish.summary, /总时长兜底超时/);
  assert.match(readUtf8(fixture.outputFile), /^y+$/);
});

test('root exit and ready output take priority when a probe crosses both deadlines', windows, (t) => {
  const fixture = makeFixture(t);
  const result = fixture.run('boundary', {
    idle: 2,
    total: 2,
    env: { DESK_TEST_BOUNDARY_GATE: path.join(fixture.dir, 'probe-started') },
    cimBody: `
    $root = [System.Diagnostics.Process]::GetProcessById($RootPid)
    try {
        while ($TotalSw.Elapsed.TotalSeconds -le 2.05) { Start-Sleep -Milliseconds 20 }
        [System.IO.File]::WriteAllText($env:DESK_TEST_BOUNDARY_GATE, 'ready')
        if (-not $root.WaitForExit(3000)) { throw 'boundary CLI did not exit' }
    } finally {
        $root.Dispose()
    }
    throw 'delayed CIM sample'
`,
  });
  assertExit(result, 0);
  assert.equal(readUtf8(fixture.outputFile), 'boundary-ok');
  const finish = fixture.events().at(-1);
  assert.ok(finish.durationMs >= 2000);
  assert.equal(finish.timeoutReason, undefined);
});

test('a descendant holding the pipes cannot replace the real root exit code', windows, (t) => {
  const fixture = makeFixture(t);
  const result = fixture.run('orphan', {
    total: 1, cimBody: getTreeProbe(t, fixture), env: { ANTIGRAVITY_DESK_DRAIN_GRACE_MS: '600' },
  });
  assertExit(result, 7);
  assert.equal(readUtf8(fixture.outputFile).trim(), 'root-exited');
  const finish = fixture.events().at(-1);
  assert.equal(finish.exitCode, 7);
  assert.equal(finish.timeoutReason, undefined);
  assert.match(finish.livenessDetail, /pipe_drain_expired/);
  assert.ok(finish.durationMs < 3000);
  assertFixtureProcessesExited(fixture);
});
