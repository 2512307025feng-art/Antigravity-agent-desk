import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CODEX_QUOTA_START_MARKER = '/* __AG_DESK_CODEX_QUOTA_START__ */';
export const CODEX_QUOTA_END_MARKER = '/* __AG_DESK_CODEX_QUOTA_END__ */';

const defaultAssetDir = fileURLToPath(new URL('./theme-patch', import.meta.url));

function findMarkedBlock(content, startMarker, endMarker) {
  const start = content.indexOf(startMarker);
  const end = content.indexOf(endMarker);
  if (start === -1 && end === -1) return null;

  if (start === -1 || end < start + startMarker.length
      || content.indexOf(startMarker, start + startMarker.length) !== -1
      || content.indexOf(endMarker, end + endMarker.length) !== -1) {
    throw new Error(`Invalid or duplicate marked block: ${startMarker} / ${endMarker}`);
  }
  return { start, end: end + endMarker.length };
}

export function upsertMarkedBlock(content, startMarker, endMarker, body) {
  const range = findMarkedBlock(content, startMarker, endMarker);
  const block = `${startMarker}\n${body.replace(/(?:\r?\n)+$/, '')}\n${endMarker}`;
  if (range) return content.slice(0, range.start) + block + content.slice(range.end);

  const separator = !content || /\n\r?\n$/.test(content) ? '' : content.endsWith('\n') ? '\n' : '\n\n';
  return `${content}${separator}${block}\n`;
}

export function removeMarkedBlock(content, startMarker, endMarker) {
  const range = findMarkedBlock(content, startMarker, endMarker);
  if (!range) return content;

  let before = content.slice(0, range.start);
  let after = content.slice(range.end);
  const atStart = !before || before === '\uFEFF';
  if ((atStart || before.endsWith('\n')) && (!after || /^\r?\n/.test(after))) {
    after = after.replace(/^\r?\n/, '');
    if (atStart) {
      after = after.replace(/^\r?\n/, '');
    } else if (!after || /^\r?\n/.test(after)) {
      before = before.replace(/(\n)\r?\n$/, '$1');
    }
  }
  return before + after;
}

export function resolveDefaultThemePatchUserDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'antigravity', 'theme-patch', 'user');
}

function readCustomFile(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function writeAtomic(file, content) {
  const tempFile = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  const fd = fs.openSync(tempFile, 'wx', fs.statSync(file, { throwIfNoEntry: false })?.mode);
  try {
    try {
      fs.writeFileSync(fd, content.replace(/^\uFEFF/, ''), 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempFile, file);
  } finally {
    fs.rmSync(tempFile, { force: true });
  }
}

export function syncThemePatchCodexCard({
  themePatchUserDir = resolveDefaultThemePatchUserDir(),
  assetDir = defaultAssetDir,
  enabled = true,
} = {}) {
  if (!fs.statSync(themePatchUserDir, { throwIfNoEntry: false })?.isDirectory()) {
    return { status: 'skipped', reason: 'theme-patch-not-found', themePatchUserDir };
  }

  const files = {
    js: path.join(themePatchUserDir, 'custom.js'),
    css: path.join(themePatchUserDir, 'custom.css'),
  };
  const changes = Object.entries(files).map(([ext, file]) => {
    const current = readCustomFile(file);
    const next = enabled
      ? upsertMarkedBlock(current, CODEX_QUOTA_START_MARKER, CODEX_QUOTA_END_MARKER,
        fs.readFileSync(path.join(assetDir, `codex-quota.${ext}`), 'utf8').replace(/^\uFEFF/, ''))
      : removeMarkedBlock(current, CODEX_QUOTA_START_MARKER, CODEX_QUOTA_END_MARKER);
    return { file, current, next };
  }).filter(({ current, next }) => current !== next);

  for (const { file, next } of changes) writeAtomic(file, next);
  return { status: changes.length ? (enabled ? 'synced' : 'removed') : 'unchanged', files };
}
