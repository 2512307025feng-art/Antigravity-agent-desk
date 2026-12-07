#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSettings, syncAgentsPriorityRule } from '../src/backend.mjs';
import { resolveDefaultThemePatchUserDir, syncThemePatchCodexCard } from '../src/theme-patch-sync.mjs';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginId = 'antigravity-agent-desk';
const LEGACY_PLUGIN_IDS = ['antigravity-codex-dsh-desk', 'codex-sol-desk'];
const pluginsDir = path.join(os.homedir(), '.gemini', 'config', 'plugins');
const files = ['mcp_config.json', 'package.json', 'package-lock.json', 'README.md', 'LICENSE', 'plugin.json'];
const directories = ['assets', 'bin', 'rules', 'scripts', 'skills', 'src', 'tests'];
const generated = ['node_modules', 'dist'];
const excluded = new Set(['.git', ...generated, 'data', '.test-tmp']);
const managed = [...directories, ...generated, ...files];
const isWindows = process.platform === 'win32';
const npmCommand = isWindows ? 'npm.cmd' : 'npm';
const npmArgs = ['install', '--include=dev', '--no-audit', '--no-fund'];
const buildScript = 'scripts/build-ui.mjs';

function printHelp() {
  console.log(`Antigravity-agent-desk 安装器（Codex + DSH + GitHub Copilot CLI 三合一）

用法  node bin/install.mjs [选项]

  --dir <路径>              指定目标目录，覆盖 ANTIGRAVITY_PLUGIN_DIR
  --theme-patch-user-dir    指定 theme-patch/user 目录以同步左下角 Codex 限额卡片
  --skip-theme-patch        跳过同步 theme-patch 左下角 Codex 限额卡片
  --dry-run                 预览操作步骤
  --skip-npm                仅复制插件文件，跳过依赖安装和 UI 构建
  --uninstall               卸载插件，保留 data/ 个人配置
  --purge-data              配合 --uninstall 删除整个安装目录及个人配置
  --help, -h                显示帮助

默认目录  ${path.join(pluginsDir, pluginId)}
重复执行安装命令即可升级，原有 data/ 会完整保留。`);
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--dir':
        options.dir = args[++i];
        if (!options.dir?.trim() || options.dir.startsWith('-')) {
          throw new Error('--dir 需要指定目标路径。');
        }
        break;
      case '--theme-patch-user-dir':
        options.themePatchUserDir = args[++i];
        if (!options.themePatchUserDir?.trim() || options.themePatchUserDir.startsWith('-')) {
          throw new Error('--theme-patch-user-dir 需要指定目标路径。');
        }
        break;
      case '--skip-theme-patch':
        options.skipThemePatch = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--skip-npm':
        options.skipNpm = true;
        break;
      case '--uninstall':
        options.uninstall = true;
        break;
      case '--purge-data':
        options.purgeData = true;
        break;
      default:
        throw new Error(`未知选项 ${arg}。请使用 --help 查看用法。`);
    }
  }
  if (options.purgeData && !options.uninstall) {
    throw new Error('--purge-data 需要与 --uninstall 一起使用。');
  }
  return options;
}

function stat(entry) {
  return fs.lstatSync(entry, { throwIfNoEntry: false });
}

function resolveOnDisk(dir) {
  if (stat(dir)) return fs.realpathSync.native(dir);
  const parent = path.dirname(dir);
  if (parent === dir) throw new Error(`找不到目标磁盘或共享目录：${dir}`);
  return path.join(resolveOnDisk(parent), path.basename(dir));
}

function contains(root, entry) {
  const relative = path.relative(root, entry);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveTarget(dir) {
  const requested = path.resolve(dir);
  const current = stat(requested);
  if (current && !current.isDirectory()) {
    throw new Error(`目标必须是实际目录：${requested}`);
  }
  const target = resolveOnDisk(requested);
  const source = resolveOnDisk(pkgRoot);
  const inPlace = path.relative(source, target) === '';
  if (contains(target, resolveOnDisk(pluginsDir)) || (!inPlace && contains(target, source))) {
    throw new Error(`请指定单独的插件目录：${target}`);
  }
  if ([...managed, ...excluded].some((name) => contains(path.join(source, name), target))) {
    throw new Error(`目标目录与包内容重叠：${target}`);
  }
  return { target, inPlace };
}

function withTargetLock(target, action) {
  const lock = path.join(path.dirname(target), `.${path.basename(target)}.install-lock`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`目标目录已有安装操作锁：${lock}`);
    throw error;
  }
  try {
    action();
  } finally {
    fs.rmdirSync(lock);
  }
}

function run(command, args, cwd, shell = false) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${[command, ...args].join(' ')} 执行失败（${result.signal ?? `退出码 ${result.status}`}）。`);
  }
}

function build(cwd) {
  // Windows batch files need cmd.exe. The shell command contains only fixed literals.
  if (isWindows) run([npmCommand, ...npmArgs].join(' '), [], cwd, true);
  else run(npmCommand, npmArgs, cwd);
  run(process.execPath, [buildScript], cwd);
}

function copyEntries(entries, staging) {
  for (const name of entries) {
    fs.cpSync(path.join(pkgRoot, name), path.join(staging, name), {
      recursive: true,
      filter: (source) => !excluded.has(path.basename(source).toLowerCase()) && !stat(source)?.isSymbolicLink(),
    });
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function moveEntry(from, to) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (!isWindows || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      if (attempt < 4) sleepSync(80 * (attempt + 1));
    }
  }
  // Windows 下目录被宿主文件监听器短暂占用时，回退为复制 + 删除
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  fs.rmSync(from, { recursive: true, force: true });
}

function replaceEntries(entries, target, staging, backup) {
  const saved = [];
  const installed = [];
  try {
    for (const name of entries) {
      const destination = path.join(target, name);
      if (stat(destination)) {
        if (name === 'data') continue;
        moveEntry(destination, path.join(backup, name));
        saved.push(name);
      }
      moveEntry(path.join(staging, name), destination);
      installed.push(name);
    }
  } catch (error) {
    for (const name of installed.reverse()) moveEntry(path.join(target, name), path.join(staging, name));
    for (const name of saved.reverse()) moveEntry(path.join(backup, name), path.join(target, name));
    throw error;
  }
  return installed;
}

function resolveThemePatchTarget(options) {
  if (options.skipThemePatch || process.env.ANTIGRAVITY_DESK_SKIP_THEME_PATCH === '1') return null;
  if (options.themePatchUserDir) return path.resolve(options.themePatchUserDir);
  if (options.dir || process.env.ANTIGRAVITY_PLUGIN_DIR) return null;
  return resolveDefaultThemePatchUserDir();
}

function maybeSyncThemePatch(options, enabled) {
  const themePatchUserDir = resolveThemePatchTarget(options);
  if (!themePatchUserDir) return;
  try {
    const result = syncThemePatchCodexCard({
      themePatchUserDir,
      assetDir: path.join(pkgRoot, 'src', 'theme-patch'),
      enabled,
    });
    if (result.status === 'synced') {
      console.log(`已无损同步左下角 Codex 限额卡片到 ${themePatchUserDir}（theme-patch 将在数秒内自动热重载）。`);
    } else if (result.status === 'removed') {
      console.log(`已从 ${themePatchUserDir} 清理左下角 Codex 限额卡片标记块。`);
    }
  } catch (error) {
    console.error(`警告：同步 theme-patch 左下角卡片失败（不影响主插件安装）：${error.message}`);
  }
}

function resyncInstalledAgentPriority(target) {
  const dataDir = path.join(target, 'data');
  if (!stat(path.join(dataDir, 'settings.json'))?.isFile()) return;
  try {
    const settings = readSettings(dataDir);
    if (Array.isArray(settings?.agentPriority) && settings.agentPriority.length > 0) {
      syncAgentsPriorityRule(target, settings.agentPriority);
    }
  } catch (error) {
    console.error(`警告：回写自定义子代理优先级规则失败：${error.message}`);
  }
}

function findLegacyData(target) {
  const parent = path.dirname(target);
  if (path.relative(resolveOnDisk(pluginsDir), parent) || stat(path.join(target, 'data'))) return null;
  for (const legacyId of LEGACY_PLUGIN_IDS) {
    const legacyData = path.join(parent, legacyId, 'data');
    if (stat(legacyData)?.isDirectory()) return { id: legacyId, path: legacyData };
  }
  return null;
}

function install(target, inPlace, options) {
  const { version } = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
  // npm omits package-lock.json from packed sources. npm install recreates it when needed.
  const hasSourceLock = stat(path.join(pkgRoot, 'package-lock.json'))?.isFile();
  const entries = inPlace ? [] : [...files.filter((name) => hasSourceLock || name !== 'package-lock.json'), ...directories];
  const plannedLegacy = findLegacyData(target);

  console.log(`\nAntigravity-agent-desk v${version}\n目标目录  ${target}`);
  if (options.dryRun) console.log('预览模式');
  if (inPlace) console.log('目标是当前包目录，跳过文件复制。');
  if (!inPlace && options.dryRun) {
    for (const name of entries) {
      const verb = stat(path.join(target, name)) ? '替换' : '复制';
      console.log(`  ${verb} ${name}${directories.includes(name) ? '/' : ''}`);
    }
  }
  if (options.dryRun && plannedLegacy) console.log(`  将迁移旧版个人配置：${plannedLegacy.path} → ${path.join(target, 'data')}`);
  else if (options.dryRun && !inPlace) console.log('  保留 data/');
  if (options.skipNpm) {
    console.log('跳过依赖安装和 UI 构建。');
  } else {
    console.log(`  ${npmCommand} ${npmArgs.join(' ')}\n  node ${buildScript}`);
  }
  if (options.dryRun) return;

  let migratedFrom = null;
  if (inPlace && !plannedLegacy) {
    if (!options.skipNpm) build(target);
    console.log('已处理当前包目录。');
  } else {
    withTargetLock(target, () => {
      const upgrade = stat(path.join(target, 'plugin.json')) || stat(path.join(target, 'data'));
      fs.mkdirSync(target, { recursive: true });
      const staging = fs.mkdtempSync(path.join(target, '.install-'));
      const backup = path.join(staging, 'previous');
      let committed = false;
      try {
        fs.mkdirSync(backup);
        copyEntries(entries, staging);
        if (!options.skipNpm && inPlace) {
          build(target);
        } else if (!options.skipNpm) {
          const oldLock = path.join(target, 'package-lock.json');
          if (!hasSourceLock && stat(oldLock)?.isFile()) {
            fs.copyFileSync(oldLock, path.join(staging, 'package-lock.json'));
          }
          build(staging);
          entries.push(...generated);
          if (!hasSourceLock && stat(path.join(staging, 'package-lock.json'))) entries.push('package-lock.json');
        }
        const legacy = findLegacyData(target);
        if (legacy) {
          fs.cpSync(legacy.path, path.join(staging, 'data'), { recursive: true, verbatimSymlinks: true });
          entries.unshift('data');
        }
        if (replaceEntries(entries, target, staging, backup).includes('data') && legacy) {
          migratedFrom = legacy.id;
        }
        committed = true;
      } finally {
        if (committed || !stat(backup) || fs.readdirSync(backup).length === 0) {
          fs.rmSync(staging, { recursive: true, force: true });
        } else {
          console.error(`升级前的文件备份位于 ${backup}`);
        }
      }
      if (inPlace) console.log('已处理当前包目录。');
      else console.log(upgrade ? '已完成无损升级，原有 data/ 个人配置已保留。' : '已完成全新安装。');
    });
  }
  if (migratedFrom) console.log(`已迁移旧版个人配置。确认设置和壁纸后，可手动移除旧目录 ${migratedFrom}，避免侧边栏重复。`);
  resyncInstalledAgentPriority(target);
  maybeSyncThemePatch(options, true);
  console.log(`在 Antigravity 侧边栏打开「子代理控制台」。若应用已开启，重启应用或在 MCP Servers 设置中刷新 ${pluginId}_desk。`);
}

function uninstall(target, inPlace, options) {
  if (!stat(target)) {
    console.log(`未找到安装目录：${target}`);
    return;
  }
  if (inPlace && stat(path.join(target, '.git'))) throw new Error(`请通过 npx 卸载此 Git 检出：${target}`);

  const remove = () => {
    const names = fs.readdirSync(target);
    const manifest = path.join(target, 'plugin.json');
    const isPlugin = stat(manifest)?.isFile() && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === pluginId;
    if (!isPlugin && !names.every((name) => name === 'data')) throw new Error(`未识别到插件安装：${target}`);

    if (options.purgeData) {
      if (!options.dryRun) fs.rmSync(target, { recursive: true });
      console.log(`${options.dryRun ? '将删除' : '已删除'}安装目录及其中的个人配置：${target}`);
      return;
    }
    // Keep the manifest until the other entries are gone so a failed uninstall can be retried.
    for (const name of managed) {
      const entry = path.join(target, name);
      if (options.dryRun && stat(entry)) console.log(`  删除 ${name}`);
      if (!options.dryRun) fs.rmSync(entry, { recursive: true, force: true });
    }
    if (!options.dryRun && fs.readdirSync(target).length === 0) fs.rmdirSync(target);
    console.log(`${options.dryRun ? '将卸载' : '已卸载'}插件：${target}`);
    if (names.includes('data')) console.log('保留 data/ 个人配置。若要一并删除，请使用 --uninstall --purge-data。');
  };

  if (options.dryRun) remove();
  else {
    withTargetLock(target, remove);
    maybeSyncThemePatch(options, false);
  }
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
  } else {
    const dir = options.dir ?? (process.env.ANTIGRAVITY_PLUGIN_DIR || path.join(pluginsDir, pluginId));
    const { target, inPlace } = resolveTarget(dir);
    if (options.uninstall) uninstall(target, inPlace, options);
    else install(target, inPlace, options);
  }
} catch (error) {
  console.error(`操作失败：${error.message}`);
  process.exitCode = 1;
}
