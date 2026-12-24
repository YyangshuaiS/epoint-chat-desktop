#!/usr/bin/env node
/** 客户端定位与进程检测（patch-mcp 共用）。 */
import { existsSync, statSync, readdirSync, readFileSync, writeFileSync } from './raw-fs.js';
import { dirname, join, normalize } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { connect } from 'node:net';

const CANDIDATES = [
  process.env.EPOINT_MSG_DIR,
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'EpointMsg') : '',
  'C:/Program Files/EpointMsg',
  'C:/Program Files (x86)/EpointMsg',
  'D:/APP/EpointMsg',
  'E:/APP/EpointMsg'
].filter(Boolean);

const PROBE_CACHE_MS = 5000;
let probeCache = { port: 0, at: 0, dirs: [] };

/**
 * 校验并归一化客户端根目录（含 resources/app.asar）。
 * 兼容用户误选 resources 子目录或 app.asar 文件本身。
 */
export function resolveClientRoot(candidate) {
  const raw = String(candidate || '').trim().replace(/^["']|["']$/g, '');
  if (!raw) return null;
  const cleaned = normalize(raw);
  const attempts = [cleaned];
  if (/[/\\]app\.asar$/i.test(cleaned)) {
    attempts.unshift(dirname(dirname(cleaned)));
  } else if (/[/\\]resources$/i.test(cleaned)) {
    attempts.unshift(dirname(cleaned));
  }
  for (const dir of attempts) {
    if (!dir) continue;
    const asar = join(dir, 'resources', 'app.asar');
    if (existsSync(asar)) {
      return { dir, asar, unpacked: `${asar}.unpacked`, size: statSync(asar).size };
    }
  }
  return null;
}

/**
 * Windows 动态探测客户端目录：
 * 1. 监听 MCP 端口（默认 9527）的进程所在目录（客户端能同步数据时必命中）；
 * 2. 运行中名称或路径含 EpointMsg / 新点 的进程目录；
 * 3. 注册表卸载项（HKCU / HKLM）中的安装目录。
 */
export function probeWindowsClientDirs(mcpPort = Number(process.env.EPOINT_MCP_PORT) || 9527) {
  if (process.platform !== 'win32') return [];
  const port = Math.max(1, Math.min(65535, Math.trunc(Number(mcpPort) || 9527)));
  const now = Date.now();
  if (probeCache.port === port && now - probeCache.at < PROBE_CACHE_MS) {
    return probeCache.dirs;
  }
  const script = [
    '$dirs = New-Object System.Collections.Generic.List[string]',
    `try { Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.Path) { $dirs.Add((Split-Path $p.Path -Parent)) } } } catch {}`,
    "try { Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -like '*EpointMsg*' -or $_.ProcessName -like '*Epoint*' -or $_.Path -like '*新点*') } | ForEach-Object { $dirs.Add((Split-Path $_.Path -Parent)) } } catch {}",
    "$regPaths = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
    "try { Get-ItemProperty $regPaths -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'EpointMsg|新点' -or $_.InstallLocation -match 'EpointMsg' } | ForEach-Object { if ($_.InstallLocation) { $dirs.Add($_.InstallLocation) }; if ($_.DisplayIcon) { $icon = ($_.DisplayIcon -split ',')[0].Trim('\"'); if ($icon) { $dirs.Add((Split-Path $icon -Parent)) } } } } catch {}",
    '$dirs | Where-Object { $_ } | Select-Object -Unique'
  ].join('; ');
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const dirs = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    probeCache = { port, at: now, dirs };
    return dirs;
  } catch {
    probeCache = { port, at: now, dirs: [] };
    return [];
  }
}

/** 找到含 resources/app.asar 的客户端目录。 */
export function detectClient(explicit, options = {}) {
  const staticList = explicit ? [explicit, ...CANDIDATES] : CANDIDATES;
  for (const dir of staticList) {
    const found = resolveClientRoot(dir);
    if (found) return found;
  }
  const dynamicList = probeWindowsClientDirs(options.mcpPort);
  for (const dir of dynamicList) {
    const found = resolveClientRoot(dir);
    if (found) return found;
  }
  return null;
}

/**
 * 端口是否在监听（客户端内置 MCP 默认 9527）。
 * 比进程名可靠：进程名可能是中文、tasklist 输出还受控制台编码影响。
 */
export function isPortOpen(host = '127.0.0.1', port = Number(process.env.EPOINT_MCP_PORT) || 9527) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(800);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

/** 用 PowerShell 找可执行路径在客户端目录下或监听 MCP 端口的进程（参数走环境变量避免命令注入）。 */
function clientProcessIds(clientDir = '', mcpPort = Number(process.env.EPOINT_MCP_PORT) || 9527) {
  const port = Math.max(1, Math.min(65535, Math.trunc(Number(mcpPort) || 9527)));
  const normalizedDir = clientDir ? normalize(String(clientDir)) : '';
  const script = [
    '$ids = New-Object System.Collections.Generic.List[int]',
    '$dir = $env:EPOINT_CLIENT_DIR',
    'try {',
    '  Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '    $_.Path -and (',
    '      ($dir -and $_.Path.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase)) -or',
    "      $_.Path -like '*\\EpointMsg\\*'",
    '    )',
    '  } | ForEach-Object { $ids.Add($_.Id) }',
    '} catch {}',
    `try { Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { if ($_.OwningProcess -gt 0) { $ids.Add([int]$_.OwningProcess) } } } catch {}`,
    '$ids | Select-Object -Unique'
  ].join('\n');
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, EPOINT_CLIENT_DIR: normalizedDir }
    });
    return out
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((id) => Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

/** 客户端是否在运行：返回 { running, pids, viaPort }。 */
export async function inspectClientRunning(options = {}) {
  const port = Number(options.mcpPort || process.env.EPOINT_MCP_PORT) || 9527;
  const pids = clientProcessIds(options.clientDir || '', port);
  const portOpen = await isPortOpen('127.0.0.1', port);
  return { running: pids.length > 0 || portOpen, pids, viaPort: portOpen };
}

/** 结束客户端进程（尽力而为）。 */
export async function stopClient(options = {}) {
  const port = Number(options.mcpPort || process.env.EPOINT_MCP_PORT) || 9527;
  const pids = clientProcessIds(options.clientDir || '', port);
  for (const pid of pids) {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/F', '/T'], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* 忽略：可能权限不足或已退出 */
    }
  }
  return pids;
}

/** 查找客户端主程序 exe（排除 Uninstall/unins 卸载程序）。 */
export function findClientExecutable(clientDir) {
  if (!clientDir) return '';
  try {
    const entries = readdirSync(clientDir);
    const exes = entries.filter((name) => /\.exe$/i.test(name) && !/^unins/i.test(name));
    if (!exes.length) return '';
    const preferred =
      exes.find((name) => /新点即时通讯\.exe$/i.test(name)) ||
      exes.find((name) => /epointmsg\.exe$/i.test(name)) ||
      exes[0];
    return join(clientDir, preferred);
  } catch {
    return '';
  }
}

/** 重新启动客户端进程（独立进程，不随当前进程退出）。 */
export function startClient(clientDir) {
  const exe = findClientExecutable(clientDir);
  if (!exe || !existsSync(exe)) return { started: false, exe: '' };
  try {
    const child = spawn(exe, [], {
      cwd: clientDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
    return { started: true, exe };
  } catch {
    return { started: false, exe };
  }
}

/** 查找客户端 setting_rong.json。 */
export function findSettingFile(clientDir = '', explicitSettingPath = '') {
  const candidates = [];
  if (explicitSettingPath) candidates.push(String(explicitSettingPath).trim());
  if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, 'EpointMsg', 'setting_rong.json'));
  if (clientDir) {
    candidates.push(join(clientDir, 'setting_rong.json'), join(clientDir, 'resources', 'setting_rong.json'));
  }
  for (const file of candidates) {
    if (file && existsSync(file)) return file;
  }
  return '';
}

/** 读取 setting_rong.json 中的 MCP 启用状态（不读取也不暴露 mcpToken）。 */
export function inspectMcpEnabledSetting(clientDir = '', explicitSettingPath = '') {
  const file = findSettingFile(clientDir, explicitSettingPath);
  if (!file) return { found: false, path: '', mcpEnabled: null, mcpPort: null };
  try {
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const data = JSON.parse(raw);
    return {
      found: true,
      path: file,
      mcpEnabled: data && typeof data.mcpEnabled === 'boolean' ? data.mcpEnabled : Boolean(data && data.mcpEnabled),
      mcpPort: data && data.mcpPort ? Number(data.mcpPort) : null
    };
  } catch {
    return { found: true, path: file, mcpEnabled: null, mcpPort: null };
  }
}

/**
 * 确保 setting_rong.json 中 mcpEnabled 为 true（新版 EpointMsg 隐藏了设置页 MCP 开关，
 * 打补丁时自动开启可避免新用户重启后工作台一直离线）。
 */
export function ensureMcpEnabledSetting(clientDir = '', explicitSettingPath = '') {
  const file = findSettingFile(clientDir, explicitSettingPath);
  if (!file) return { ok: false, changed: false, path: '', reason: '未找到 setting_rong.json' };
  try {
    const raw = readFileSync(file, 'utf8');
    const hasBom = raw.startsWith('\uFEFF');
    const body = hasBom ? raw.slice(1) : raw;
    const data = JSON.parse(body);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, changed: false, path: file, reason: 'setting_rong.json 格式无效' };
    }
    let changed = false;
    if (data.mcpEnabled !== true) {
      data.mcpEnabled = true;
      changed = true;
    }
    if (data.mcpAutoStart === false) {
      data.mcpAutoStart = true;
      changed = true;
    }
    if (!changed) {
      return { ok: true, changed: false, path: file };
    }
    const indentMatch = body.match(/\n([ \t]+)"/);
    const indent = indentMatch ? indentMatch[1] : 2;
    const next = `${hasBom ? '\uFEFF' : ''}${JSON.stringify(data, null, indent)}\n`;
    writeFileSync(file, next, 'utf8');
    return { ok: true, changed: true, path: file };
  } catch (error) {
    return {
      ok: false,
      changed: false,
      path: file,
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

/** 同步版本的简单判断（供旧调用点使用）。 */
export function isClientRunning(options = {}) {
  const port = Number(options.mcpPort || process.env.EPOINT_MCP_PORT) || 9527;
  return clientProcessIds(options.clientDir || '', port);
}
