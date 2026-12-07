import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CODEX_QUOTA_SNAPSHOT_FILE,
  buildCodexQuotaSnapshot,
  readCodexQuota,
  readCodexQuotaSnapshot,
  writeCodexQuotaSnapshot,
} from '../src/backend.mjs';
import { SIDEBAR_QUOTA_SERVICE_ID, startSidebarQuotaServer } from '../src/sidebar-quota-server.mjs';

function tempDir(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-quota-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function quotaAt(now, overrides = {}) {
  const seconds = Math.floor(now / 1000);
  return {
    source: 'live-rpc',
    updatedAt: new Date(now).toISOString(),
    planType: 'plus',
    fiveHour: { remainingPercent: 90, usedPercent: 10, resetsAt: seconds + 3600, windowMinutes: 300 },
    weekly: { remainingPercent: 47, usedPercent: 53, resetsAt: seconds + 86400, windowMinutes: 10080 },
    ...overrides,
  };
}

async function startTestServer(t, dataDir, readQuota, options) {
  const instance = await startSidebarQuotaServer({ dataDir, port: 0, readQuota, ...options });
  t.after(instance.close);
  assert.equal(instance.listening, true);
  return instance;
}

function request(port, pathname, options) {
  return fetch(`http://127.0.0.1:${port}${pathname}`, { signal: AbortSignal.timeout(3000), ...options });
}

function assertCommonHeaders(response) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(response.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
  assert.equal(response.headers.get('access-control-allow-headers'), 'Content-Type');
  assert.equal(response.headers.get('access-control-allow-private-network'), 'true');
}

test('snapshot atomically replaces JSON, and missing or corrupt snapshots read as null', (t) => {
  const dataDir = tempDir(t);
  const file = path.join(dataDir, CODEX_QUOTA_SNAPSHOT_FILE);
  const now = Date.now();
  const quota = quotaAt(now);
  assert.equal(readCodexQuotaSnapshot(dataDir), null);
  const first = writeCodexQuotaSnapshot(dataDir, { ...quota, warning: 'outside snapshot' });
  assert.deepEqual(first, { version: 1, ...quota, available: true, error: null });
  assert.deepEqual(readCodexQuotaSnapshot(dataDir), first);

  const replacement = writeCodexQuotaSnapshot(dataDir, quotaAt(now + 1000, {
    planType: '测试套餐', source: 'local-session', fiveHour: null,
  }));
  assert.equal(replacement.source, 'session-log');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), replacement);
  assert.deepEqual(readCodexQuotaSnapshot(dataDir), replacement);
  assert.deepEqual(fs.readdirSync(dataDir), [CODEX_QUOTA_SNAPSHOT_FILE]);

  fs.writeFileSync(file, '{"version":');
  assert.equal(readCodexQuotaSnapshot(dataDir), null);
  fs.writeFileSync(file, JSON.stringify({ ...replacement, weekly: { remainingPercent: '47' } }));
  assert.equal(readCodexQuotaSnapshot(dataDir), null);

  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.throws(() => writeCodexQuotaSnapshot(dataDir, quota));
  assert.deepEqual(fs.readdirSync(dataDir), [CODEX_QUOTA_SNAPSHOT_FILE]);
});

test('backend writes the session quota without replacing newer data or failing a quota read', async (t) => {
  const dir = tempDir(t);
  const sessions = path.join(dir, 'codex', 'sessions');
  const dataDir = path.join(dir, 'data');
  const now = Date.now();
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, 'quota.jsonl'), JSON.stringify({
    timestamp: new Date(now - 1000).toISOString(),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: { primary: { used_percent: 15, window_minutes: 300 } },
    },
  }));

  const codexHome = path.dirname(sessions);
  const local = await readCodexQuota(codexHome, { dataDir });
  assert.equal(local.source, 'local-session');
  assert.equal(local.fiveHour.remainingPercent, 85);
  assert.deepEqual(readCodexQuotaSnapshot(dataDir), buildCodexQuotaSnapshot(local));

  const live = writeCodexQuotaSnapshot(dataDir, quotaAt(now));
  assert.deepEqual(await readCodexQuota(codexHome, { dataDir }), local);
  assert.deepEqual(readCodexQuotaSnapshot(dataDir), live);
  assert.deepEqual(await readCodexQuota(codexHome, { dataDir: path.join(dataDir, CODEX_QUOTA_SNAPSHOT_FILE) }), local);
});

test('health, preflight and unknown paths use the expected status and headers', async (t) => {
  const readQuota = t.mock.fn();
  const { port, server } = await startTestServer(t, tempDir(t), readQuota);
  assert.equal(server.address().address, '127.0.0.1');

  const health = await request(port, '/health');
  assert.equal(health.status, 200);
  assertCommonHeaders(health);
  assert.equal(health.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await health.json(), { ok: true, service: SIDEBAR_QUOTA_SERVICE_ID, version: 1, port });

  const preflight = await request(port, '/api/codex-quota', {
    method: 'OPTIONS',
    headers: { 'Access-Control-Request-Private-Network': 'true' },
  });
  assert.equal(preflight.status, 204);
  assertCommonHeaders(preflight);
  assert.equal(preflight.headers.get('content-type'), null);
  assert.equal(await preflight.text(), '');

  const missing = await request(port, '/missing');
  assert.equal(missing.status, 404);
  assertCommonHeaders(missing);
  assert.equal(missing.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await missing.json(), { ok: false, error: 'not_found' });
  assert.equal(readQuota.mock.callCount(), 0);
});

test('normal reads use a fresh snapshot until stale, then refresh from the session log', async (t) => {
  const dataDir = tempDir(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const original = quotaAt(now);
  original.fiveHour.resetsAt = Math.floor(now / 1000) - 1;
  const stored = writeCodexQuotaSnapshot(dataDir, original);
  const readQuota = t.mock.fn(() => quotaAt(now, { source: 'local-session', weekly: null }));
  const { port } = await startTestServer(t, dataDir, readQuota);

  const hit = await request(port, '/api/codex-quota');
  assert.equal(hit.status, 200);
  assert.deepEqual(await hit.json(), stored);
  assert.equal(readQuota.mock.callCount(), 0);

  now += 60_001;
  const reread = await request(port, '/api/codex-quota');
  const local = await reread.json();
  assert.equal(reread.status, 200);
  assert.equal(local.source, 'session-log');
  assert.equal(local.updatedAt, new Date(now).toISOString());
  assert.deepEqual(readQuota.mock.calls.map(({ arguments: args }) => args), [[{ live: false, dataDir }]]);
  assert.deepEqual(readCodexQuotaSnapshot(dataDir), local);

  assert.deepEqual(await (await request(port, '/api/codex-quota')).json(), local);
  assert.equal(readQuota.mock.callCount(), 1);
});

test('three concurrent force reads share one refresh and successful refreshes cool down for five seconds', async (t) => {
  const dataDir = tempDir(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const release = Promise.withResolvers();
  const arrived = Promise.withResolvers();
  const readQuota = t.mock.fn(async () => {
    await release.promise;
    return quotaAt(now);
  });
  const { port, server } = await startTestServer(t, dataDir, readQuota);
  let requestCount = 0;
  server.on('request', () => { if (++requestCount === 3) arrived.resolve(); });

  const pending = Promise.all(Array.from({ length: 3 }, async () => {
    const response = await request(port, '/api/codex-quota?force=1');
    assert.equal(response.status, 200);
    return response.json();
  }));
  await Promise.race([arrived.promise, pending]);
  release.resolve();
  const snapshots = await pending;
  assert.deepEqual(readQuota.mock.calls.map(({ arguments: args }) => args), [[{ live: true, dataDir }]]);
  assert.deepEqual(snapshots, Array(3).fill(readCodexQuotaSnapshot(dataDir)));
  assert.equal(snapshots[0].available, true);

  now += 4999;
  const throttled = await request(port, '/api/codex-quota?force=true');
  assert.deepEqual(await throttled.json(), { ...snapshots[0], throttled: true });
  assert.equal(readQuota.mock.callCount(), 1);

  now += 1;
  const refreshed = await request(port, '/api/codex-quota?force=1');
  assert.deepEqual(await refreshed.json(), buildCodexQuotaSnapshot(quotaAt(now)));
  assert.equal(readQuota.mock.callCount(), 2);
});

test('normal reads refresh expired windows automatically at most once per minute', async (t) => {
  const dataDir = tempDir(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const ended = { remainingPercent: 5, resetsAt: Math.floor(now / 1000) - 1 };
  const expired = quotaAt(now, { source: 'session-log', fiveHour: ended, weekly: ended });
  const stored = writeCodexQuotaSnapshot(dataDir, expired);
  const readQuota = t.mock.fn(({ live }) => {
    if (!live) return expired;
    if (readQuota.mock.callCount() < 4) throw new Error('offline');
    return quotaAt(now);
  });
  const { port } = await startTestServer(t, dataDir, readQuota);

  const first = await request(port, '/api/codex-quota');
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ...stored, refreshError: 'offline' });

  now += 59_999;
  assert.deepEqual(await (await request(port, '/api/codex-quota')).json(), stored);
  now += 1;
  assert.deepEqual(await (await request(port, '/api/codex-quota')).json(), buildCodexQuotaSnapshot(quotaAt(now)));
  assert.deepEqual(readQuota.mock.calls.map(({ arguments: [args] }) => args.live), [false, true, false, false, true]);
});

test('force failures preserve the old windows and return 200 even when no snapshot is available', async (t) => {
  const dataDir = tempDir(t);
  const old = quotaAt(Date.now() - 180_000, { source: 'session-log' });
  const snapshot = writeCodexQuotaSnapshot(dataDir, old);
  const readQuota = t.mock.fn(() => { throw new Error('offline\nadditional details'); });
  const { port } = await startTestServer(t, dataDir, readQuota);

  const response = await request(port, '/api/codex-quota?force=1');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...snapshot, refreshError: 'offline' });
  assert.deepEqual(readCodexQuotaSnapshot(dataDir), snapshot);

  const empty = await startTestServer(t, tempDir(t), readQuota);
  const failure = await request(empty.port, '/api/codex-quota?force=1');
  assert.equal(failure.status, 200);
  const { available, source, error, fiveHour, weekly } = await failure.json();
  assert.deepEqual({ available, source, error, fiveHour, weekly }, {
    available: false, source: 'unavailable', error: 'offline', fiveHour: null, weekly: null,
  });
});

test('an occupied quota port is reused quietly and closing the follower leaves the owner listening', async (t) => {
  const dataDir = tempDir(t);
  const readQuota = t.mock.fn();
  const { port } = await startTestServer(t, dataDir, readQuota);
  const logger = { write: t.mock.fn() };
  const follower = await startSidebarQuotaServer({ dataDir, port, readQuota, logger });
  assert.equal(follower.port, port);
  assert.equal(follower.listening, false);
  assert.equal(follower.reusedExisting, true);
  assert.equal(logger.write.mock.callCount(), 0);

  await follower.close();
  const response = await request(port, '/health');
  assert.equal((await response.json()).service, SIDEBAR_QUOTA_SERVICE_ID);
  assert.equal(readQuota.mock.callCount(), 0);
});

test('a foreign service on the requested port is reported once without throwing', async (t) => {
  const foreign = http.createServer((_, response) => response.end('{"service":"other"}'));
  await new Promise((resolve) => foreign.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => foreign.close(resolve)));
  const { port } = foreign.address();
  const logger = { write: t.mock.fn() };
  const follower = await startSidebarQuotaServer({ dataDir: tempDir(t), port, readQuota: t.mock.fn(), logger });
  assert.equal(follower.port, port);
  assert.equal(follower.listening, false);
  assert.equal(follower.reusedExisting, false);
  assert.equal(follower.error, 'EADDRINUSE');
  assert.equal(logger.write.mock.callCount(), 1);
  assert.match(logger.write.mock.calls[0].arguments[0], /EADDRINUSE/);
  await follower.close();
});
