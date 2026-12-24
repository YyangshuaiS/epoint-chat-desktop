/**
 * 数据目录与客户端路径解析。
 *
 * 桌面版默认使用 ~/.epoint-chat-desktop（与 DSH 插件数据目录隔离），
 * 也可通过 EPOINT_CHAT_DESKTOP_HOME / EPOINT_CHAT_DESKTOP_DB 环境变量或设置页覆盖。
 */
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import {
  resolveClientRoot,
  probeWindowsClientDirs,
  probeWindowsClientDirsAsync,
  getCachedWindowsClientDirs
} from '../scripts/patch-mcp/client-detect.js';

/** 桌面版用户数据根目录。 */
export function appHome() {
  if (process.env.EPOINT_CHAT_DESKTOP_HOME) return process.env.EPOINT_CHAT_DESKTOP_HOME;
  const home = homedir() || (userInfo && userInfo().homedir) || process.cwd();
  return join(home, '.epoint-chat-desktop');
}

/** 兼容旧调用的别名。 */
export function dshHome() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME;
  const home = homedir() || (userInfo && userInfo().homedir) || process.cwd();
  return join(home, '.dsh');
}

/**
 * 桌面版自有数据目录。
 * @param {string} [configured] 配置项 dataDir；空则用 ~/.epoint-chat-desktop
 */
export function dataDir(configured) {
  const custom = String(configured || '').trim();
  if (custom) return custom;
  return appHome();
}

/**
 * SQLite 数据库路径。
 * @param {string} [configured] 配置项 dbPath；以 .db 结尾视为文件，否则视为目录
 * @param {string} [configuredDataDir] 配置项 dataDir
 */
export function dbPath(configured, configuredDataDir) {
  const custom = String(configured || '').trim();
  if (custom) return /\.db$/i.test(custom) ? custom : join(custom, 'panel.db');
  if (process.env.EPOINT_CHAT_DESKTOP_DB) return process.env.EPOINT_CHAT_DESKTOP_DB;
  if (process.env.EPOINT_CHAT_PANEL_DB) return process.env.EPOINT_CHAT_PANEL_DB;
  return join(dataDir(configuredDataDir), 'panel.db');
}

/** 客户端候选安装目录（不同版本/用户安装位置不同）。 */
export function clientCandidates() {
  const local = process.env.LOCALAPPDATA || '';
  const list = [
    process.env.EPOINT_MSG_DIR || '',
    local ? join(local, 'Programs', 'EpointMsg') : '',
    'C:/Program Files/EpointMsg',
    'C:/Program Files (x86)/EpointMsg',
    'D:/APP/EpointMsg',
    'E:/APP/EpointMsg'
  ].filter(Boolean);
  return list;
}

/** setting_rong.json 候选路径。 */
export function settingCandidates(clientDir) {
  const roaming = process.env.APPDATA || '';
  const list = [];
  if (roaming) list.push(join(roaming, 'EpointMsg', 'setting_rong.json'));
  if (clientDir) list.push(join(clientDir, 'setting_rong.json'), join(clientDir, 'resources', 'setting_rong.json'));
  list.push(join(dshHome(), 'setting_rong.json'));
  return list;
}

/** 探测客户端安装目录（含 resources/app.asar 的那个）。 */
export function detectClientDir(configured, options = {}) {
  const candidates = configured ? [configured, ...clientCandidates()] : clientCandidates();
  for (const dir of candidates) {
    const found = resolveClientRoot(dir);
    if (found) return { dir: found.dir, asar: found.asar };
  }
  const dynamic = probeWindowsClientDirs(options.mcpPort);
  for (const dir of dynamic) {
    const found = resolveClientRoot(dir);
    if (found) return { dir: found.dir, asar: found.asar };
  }
  return null;
}

/** 快速探测客户端安装目录：仅检查静态候选与已有缓存，绝不同步启动 PowerShell。 */
export function detectClientDirFast(configured, options = {}) {
  const candidates = configured ? [configured, ...clientCandidates()] : clientCandidates();
  for (const dir of candidates) {
    const found = resolveClientRoot(dir);
    if (found) return { dir: found.dir, asar: found.asar };
  }
  const cached = getCachedWindowsClientDirs(options.mcpPort);
  for (const dir of cached) {
    const found = resolveClientRoot(dir);
    if (found) return { dir: found.dir, asar: found.asar };
  }
  return null;
}

/** 异步探测客户端安装目录：静态候选优先，未命中再异步执行 Windows 探测。 */
export async function detectClientDirAsync(configured, options = {}) {
  const candidates = configured ? [configured, ...clientCandidates()] : clientCandidates();
  for (const dir of candidates) {
    const found = resolveClientRoot(dir);
    if (found) return { dir: found.dir, asar: found.asar };
  }
  const dynamic = await probeWindowsClientDirsAsync(options.mcpPort, { force: Boolean(options.force) });
  for (const dir of dynamic) {
    const found = resolveClientRoot(dir);
    if (found) return { dir: found.dir, asar: found.asar };
  }
  return null;
}

/** 探测 setting_rong.json。 */
export function detectSettingPath(configured, clientDir) {
  const candidates = configured ? [configured, ...settingCandidates(clientDir)] : settingCandidates(clientDir);
  for (const file of candidates) {
    if (file && existsSync(file)) return file;
  }
  return null;
}
