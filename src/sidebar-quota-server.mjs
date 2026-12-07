import http from 'node:http';
import {
  buildCodexQuotaSnapshot,
  readCodexQuota,
  readCodexQuotaSnapshot,
  writeCodexQuotaSnapshot,
} from './backend.mjs';

export const DEFAULT_SIDEBAR_QUOTA_PORT = 18765;
export const SIDEBAR_QUOTA_SERVICE_ID = 'antigravity-agent-desk-quota';

const AUTO_REFRESH_INTERVAL_MS = 60_000;
const RESPONSE_HEADERS = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Private-Network': 'true',
};

function sendResponse(response, status, body) {
  response.writeHead(status, status === 204 ? RESPONSE_HEADERS : {
    ...RESPONSE_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

function isCurrent(snapshot, now = Date.now()) {
  return [snapshot?.fiveHour, snapshot?.weekly].some((window) =>
    window && (window.resetsAt === null || window.resetsAt * 1000 > now));
}

function isNewerSnapshot(snapshot, current) {
  return snapshot?.available && (!current || snapshot.updatedAt > current.updatedAt ||
    (snapshot.updatedAt === current.updatedAt && snapshot.source === 'live-rpc' && current.source !== 'live-rpc'));
}

function shortError(error, fallback) {
  const message = typeof error === 'string' ? error : error?.message;
  if (typeof message !== 'string') return fallback;
  return message.trim().split(/\r?\n/, 1)[0].slice(0, 160) || fallback;
}

async function readBackendQuota({ live, dataDir }) {
  const quota = await readCodexQuota(undefined, { refreshLive: live, dataDir });
  if (live && quota.source !== 'live-rpc') {
    throw new Error(quota.warning || '实时刷新未返回 Codex 额度');
  }
  return quota;
}

function probeQuotaServer(port) {
  return new Promise((resolve) => {
    const finish = (matches) => {
      clearTimeout(timeout);
      resolve(matches);
    };
    const request = http.get(`http://127.0.0.1:${port}/health`, { agent: false }, (response) => {
      if (response.statusCode !== 200) {
        request.destroy();
        finish(false);
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4096) {
          request.destroy();
          finish(false);
        }
      });
      response.on('error', () => finish(false));
      response.on('end', () => {
        try {
          finish(JSON.parse(body)?.service === SIDEBAR_QUOTA_SERVICE_ID);
        } catch {
          finish(false);
        }
      });
    });
    const timeout = setTimeout(() => {
      request.destroy();
      finish(false);
    }, 600);
    request.on('error', () => finish(false));
  });
}

export async function startSidebarQuotaServer(options = {}) {
  const {
    dataDir,
    port = DEFAULT_SIDEBAR_QUOTA_PORT,
    host = '127.0.0.1',
    readQuota = readBackendQuota,
    forceMinIntervalMs = 5000,
    snapshotStaleMs = 60_000,
    logger = process.stderr,
  } = options;

  let latest;
  let liveRefresh;
  let lastAutoRefreshAt = -Infinity;
  let lastLiveSuccessAt = -Infinity;

  function readLatestSnapshot() {
    const stored = readCodexQuotaSnapshot(dataDir);
    if (isNewerSnapshot(stored, latest)) latest = stored;
    return latest;
  }

  function rememberSnapshot(snapshot, { live = false } = {}) {
    const cached = readLatestSnapshot();
    if (isNewerSnapshot(snapshot, cached) || (live && snapshot.updatedAt === cached?.updatedAt)) {
      latest = snapshot;
      try {
        writeCodexQuotaSnapshot(dataDir, snapshot);
      } catch {
        // The in-memory snapshot is usable even if persistence fails.
      }
    }
    return latest;
  }

  function refreshLive() {
    if (liveRefresh) return liveRefresh;
    const previous = readLatestSnapshot();
    liveRefresh = (async () => {
      try {
        const quota = await readQuota({ live: true, dataDir });
        const snapshot = buildCodexQuotaSnapshot(quota);
        if (!snapshot.available) throw new Error(snapshot.error || '实时刷新未返回 Codex 额度');
        lastLiveSuccessAt = Date.now();
        return rememberSnapshot(snapshot, { live: true });
      } catch (error) {
        const refreshError = shortError(error, 'Codex 额度实时刷新失败');
        const cached = previous ?? readLatestSnapshot();
        if (cached) return { ...cached, refreshError };
        return buildCodexQuotaSnapshot({ error: refreshError });
      }
    })().finally(() => { liveRefresh = undefined; });
    return liveRefresh;
  }

  async function getQuota(force) {
    if (force) {
      if (liveRefresh) return liveRefresh;
      if (Date.now() - lastLiveSuccessAt < forceMinIntervalMs) {
        return { ...readLatestSnapshot(), throttled: true };
      }
      return refreshLive();
    }

    const cached = readLatestSnapshot();
    if (isCurrent(cached) && Date.now() - Date.parse(cached.updatedAt) <= snapshotStaleMs) return cached;

    const unavailable = '尚未读取到 Codex 额度';
    let localError;
    try {
      const local = buildCodexQuotaSnapshot(await readQuota({ live: false, dataDir }));
      localError = local.error;
      if (local.available) {
        const newest = rememberSnapshot(local);
        if (isCurrent(local)) return isCurrent(newest) ? newest : local;
      }
    } catch (error) {
      localError = shortError(error, unavailable);
    }

    if (liveRefresh) return liveRefresh;
    if (Date.now() - lastAutoRefreshAt >= AUTO_REFRESH_INTERVAL_MS) {
      lastAutoRefreshAt = Date.now();
      return refreshLive();
    }
    return readLatestSnapshot() || buildCodexQuotaSnapshot({ error: shortError(localError, unavailable) });
  }

  const server = http.createServer(async (request, response) => {
    if (request.method === 'OPTIONS') {
      sendResponse(response, 204);
      return;
    }

    let url;
    try {
      url = new URL(request.url, 'http://127.0.0.1');
    } catch {
      sendResponse(response, 404, { ok: false, error: 'not_found' });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      sendResponse(response, 200, { ok: true, service: SIDEBAR_QUOTA_SERVICE_ID, version: 1, port: actualPort });
    } else if (request.method === 'GET' && url.pathname === '/api/codex-quota') {
      const force = ['1', 'true'].includes(url.searchParams.get('force'));
      sendResponse(response, 200, await getQuota(force));
    } else {
      sendResponse(response, 404, { ok: false, error: 'not_found' });
    }
  });

  let actualPort;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        actualPort = server.address().port;
        resolve();
      });
    });
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const close = async () => {};
    if (await probeQuotaServer(port)) return { listening: false, reusedExisting: true, port, close };
    const message = `Codex quota HTTP could not bind to ${host}:${port} (EADDRINUSE)`;
    if (typeof logger === 'function') logger(message);
    else logger.write(`${message}\n`);
    return { listening: false, reusedExisting: false, port, error: 'EADDRINUSE', close };
  }

  server.unref();
  let closing;
  const close = () => {
    closing ??= new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    return closing;
  };
  return { listening: true, reusedExisting: false, port: actualPort, server, close };
}
