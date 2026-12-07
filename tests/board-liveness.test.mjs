import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { appendActivityEvent, readActivityBoard, stopActivityRun } from '../src/backend.mjs';

const nowMs = Date.parse('2026-12-04T03:30:00Z');
const ago = (ms) => new Date(nowMs - ms).toISOString();
const live = { nowMs, isPidAlive: () => true };

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-liveness-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const add = (event, fields = {}) => appendActivityEvent(dataDir, {
    runId: 'run', agent: 'codex', pid: 12345, ts: ago(0), event, ...fields,
  });
  const log = () => fs.readFileSync(path.join(dataDir, 'activity.jsonl'), 'utf8');
  return { dataDir, add, log };
}

test('heartbeats update the running task without adding feed entries', (t) => {
  const { dataDir, add } = fixture(t);
  add('start', { ts: ago(100_000), idleTimeoutSec: 60, maxTotalTimeoutSec: 1800, processStartedAt: ago(99_000) });
  add('heartbeat', {
    ts: ago(5000), livenessState: 'grace_active', livenessDetail: 'tree_active(desc=1,cpu=320ms)',
    lastOutputAt: ago(80_000),
  });
  add('heartbeat', { ts: ago(10_000), livenessState: 'observing', lastOutputAt: ago(90_000) });
  add('heartbeat', { runId: 'orphan', workDir: 'C:\\orphan', livenessState: 'active' });

  const board = readActivityBoard(dataDir, live);
  const expected = {
    livenessState: 'grace_active', livenessDetail: 'tree_active(desc=1,cpu=320ms)',
    lastOutputAt: ago(80_000), lastHeartbeatAt: ago(5000), lastActiveAt: ago(5000),
    idleTimeoutSec: 60, maxTotalTimeoutSec: 1800, processStartedAt: ago(99_000), staleSuspected: false,
  };
  assert.equal(board.activeCount, 1);
  assert.equal(board.activeRuns.length, 1);
  assert.deepEqual(board.workDirs, []);
  for (const [key, value] of Object.entries(expected)) assert.equal(board.activeRuns[0][key], value, key);
  const member = board.members.find(({ id }) => id === 'codex');
  assert.deepEqual(member.activeRuns, board.activeRuns);
  assert.equal(member.lastActiveAt, ago(5000));
  assert.deepEqual(board.messages.map(({ id }) => id), ['run:dispatch']);
  assert.equal(board.messages[0].livenessState, 'grace_active');
  assert.equal(board.messages[0].livenessDetail, expected.livenessDetail);
});

test('recorded budgets and process start time take precedence over current settings and dispatch time', (t) => {
  const { dataDir, add, log } = fixture(t);
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ timeoutSec: 60, maxTotalTimeoutSec: 60 }));
  add('start', { runId: 'recorded-budget', ts: ago(300_000), maxTotalTimeoutSec: 1800 });
  add('start', { runId: 'late-spawn', ts: ago(300_000), processStartedAt: ago(30_000), maxTotalTimeoutSec: 60 });
  add('start', { runId: 'legacy', ts: ago(300_000) });

  const board = readActivityBoard(dataDir, live);
  assert.deepEqual(board.activeRuns.map(({ runId }) => runId).sort(), ['late-spawn', 'recorded-budget']);
  assert.equal(JSON.parse(log().trimEnd().split('\n').at(-1)).runId, 'legacy');
  assert.equal(board.messages.find(({ id }) => id === 'legacy:reply').status, 'aborted');
});

test('overdue live runs with a heartbeat within 90 seconds remain active and stoppable', (t) => {
  const { dataDir, add, log } = fixture(t);
  add('start', { ts: ago(300_000), maxTotalTimeoutSec: 60 });
  add('heartbeat', { ts: ago(90_000), livenessState: 'observing' });
  const original = log();

  const board = readActivityBoard(dataDir, live);
  assert.equal(board.activeCount, 1);
  assert.equal(board.activeRuns[0].livenessState, 'overdue');
  assert.equal(board.activeRuns[0].staleSuspected, true);
  assert.equal(board.messages[0].livenessState, 'overdue');
  assert.equal(log(), original);

  const killed = [];
  const stopped = stopActivityRun(dataDir, 'run', { ...live, killPid: (pid) => killed.push(pid) });
  assert.equal(stopped.ok, true);
  assert.deepEqual(killed, [12345]);
  assert.equal(stopped.board.activeCount, 0);
});

test('a stale heartbeat cannot prevent stale_timeout, and a fresh heartbeat cannot protect an exited process', (t) => {
  const { dataDir, add, log } = fixture(t);
  add('start', { ts: ago(300_000), maxTotalTimeoutSec: 60 });
  add('heartbeat', { ts: ago(90_001), livenessState: 'active' });
  add('start', { runId: 'exited', pid: 54321, ts: ago(300_000), maxTotalTimeoutSec: 60 });
  add('heartbeat', { runId: 'exited', pid: 54321, livenessState: 'active' });
  const options = { nowMs, isPidAlive: (pid) => pid === 12345 };
  const original = log();

  assert.equal(stopActivityRun(dataDir, 'run', {
    ...options,
    killPid: () => assert.fail('must not kill a potentially reused PID'),
  }).ok, false);
  assert.equal(log(), original);

  const board = readActivityBoard(dataDir, options);
  assert.equal(board.activeCount, 0);
  const calibrated = log();
  const finishes = calibrated.trimEnd().split('\n').map((line) => JSON.parse(line))
    .filter(({ event }) => event === 'finish');
  assert.deepEqual(finishes.map(({ runId, status, abortedReason }) => [runId, status, abortedReason]), [
    ['run', 'aborted', 'stale_timeout'], ['exited', 'aborted', 'process_exited'],
  ]);
  assert.deepEqual(readActivityBoard(dataDir, options).messages, board.messages);
  assert.equal(log(), calibrated);
});

test('reply messages preserve the real timeout result despite synthetic finishes', (t) => {
  const { dataDir, add } = fixture(t);
  const reasons = ['idle_timeout', 'idle_grace_exhausted', 'total_timeout'];
  for (const [index, runId] of reasons.entries()) {
    const calibration = { runId, ts: ago(60_000), status: 'aborted', abortedReason: 'stale_timeout', outputSummary: 'calibrated' };
    add('start', { runId, ts: ago(300_000) });
    add('finish', calibration);
    add('finish', {
      runId, status: 'timeout', timeoutReason: runId, killOk: [false, true, null][index],
      lastOutputAt: ago(100_000), livenessDetail: 'probe detail',
    });
    add('finish', calibration);
  }
  const replies = readActivityBoard(dataDir, live).messages.filter(({ kind }) => kind === 'reply');
  assert.equal(replies.length, reasons.length);
  for (const [index, reason] of reasons.entries()) {
    const reply = replies.find(({ runId }) => runId === reason);
    assert.equal(reply.status, 'timeout');
    assert.equal(reply.ts, ago(0));
    assert.equal(reply.timeoutReason, reason);
    assert.equal(reply.killOk, [false, true, null][index]);
    assert.equal(reply.lastOutputAt, ago(100_000));
    assert.equal(reply.livenessDetail, 'probe detail');
    assert.notEqual(reply.summary, 'calibrated');
  }
});

test('a failed kill only records aborted/137 if the process is confirmed gone', (t) => {
  const { dataDir, add, log } = fixture(t);
  add('start', { ts: ago(5000) });
  const original = log();
  const killPid = () => ({ ok: false });

  assert.deepEqual(stopActivityRun(dataDir, 'run', { ...live, killPid }), {
    ok: false, error: 'KILL_FAILED', message: '停止子代理失败，进程仍在运行',
  });
  assert.equal(log(), original);

  let probes = 0;
  const result = stopActivityRun(dataDir, 'run', { nowMs, isPidAlive: () => ++probes === 1, killPid });
  assert.equal(probes, 2);
  assert.equal(result.ok, true);
  assert.equal(result.alreadyExited, true);
  const finish = JSON.parse(log().trimEnd().split('\n').at(-1));
  assert.equal(finish.status, 'aborted');
  assert.equal(finish.exitCode, 137);
});
