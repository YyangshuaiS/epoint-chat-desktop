/**
 * Windows 11 原生风格系统托盘与应用图标管理。
 *
 * 特性：
 * - 兼容开发态与打包态（自动优先读取 app.asar.unpacked 物理路径，避开 Win32 无法穿透 ASAR 的限制）
 * - 自动识别 Windows 任务栏深/浅色主题（SystemUsesLightTheme，回退 Electron nativeTheme）
 * - 5 态形状编码（online / connecting / offline / p0 / p0_offline），色盲友好且复合态不互相覆盖
 * - 内嵌 16×16 Base64 PNG 兜底（彻底替代 Electron 不解码的 SVG DataURL）
 * - 右键菜单顶部提供禁用态状态摘要行，便于读屏与快速确认连接态
 */
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, Tray, type NativeImage } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { TRAY_FALLBACK_PNG_BASE64 } from './tray-fallbacks.js';

export type TrayState = 'online' | 'connecting' | 'offline' | 'p0' | 'p0_offline';
export type TrayTheme = 'dark' | 'light';

const DEFAULT_TOOLTIP = '新点通讯工作台 · 正在连接客户端';
const DEFAULT_STATUS_LABEL = '状态：正在连接客户端';

let tray: Tray | null = null;
let currentState: TrayState = 'connecting';
let currentTheme: TrayTheme | null = null;
let currentTooltip = '';
let currentStatusLabel = '';
let currentUpdateMenuLabel = '';
let onSyncHandler: (() => void) | null = null;
let onQuitHandler: (() => void) | null = null;
let onCheckUpdateHandler: (() => void) | null = null;
let getWindowHandler: (() => BrowserWindow | null) | null = null;
let themeListener: (() => void) | null = null;
let themeQuerySeq = 0;
const iconCache = new Map<string, NativeImage>();

/**
 * 解析打包态或开发态下的真实物理资源路径（优先 app.asar.unpacked）。
 */
function resolveResourcePath(...segments: string[]): string {
  const appPath = app.getAppPath();
  if (/app\.asar$/i.test(appPath)) {
    const unpacked = join(appPath.replace(/app\.asar$/i, 'app.asar.unpacked'), 'resources', ...segments);
    if (existsSync(unpacked)) return unpacked;
  }
  return join(appPath, 'resources', ...segments);
}

/**
 * 解析主窗口与任务栏图标路径（优先多尺寸 .ico，回退 512px .png）。
 */
export function resolveAppIconPath(): string | undefined {
  const files = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico'];
  for (const name of files) {
    const p = resolveResourcePath(name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

function fallbackTrayTheme(): TrayTheme {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

/**
 * 异步探测 Windows 系统任务栏主题（SystemUsesLightTheme: 0=深色，1=浅色）。
 * 非 Windows 或读取失败时回退至 Electron nativeTheme.shouldUseDarkColors。
 */
function detectTaskbarThemeAsync(): Promise<TrayTheme> {
  if (process.platform !== 'win32') {
    return Promise.resolve(fallbackTrayTheme());
  }
  return new Promise((resolve) => {
    try {
      execFile(
        'reg',
        [
          'query',
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
          '/v',
          'SystemUsesLightTheme'
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 1500 },
        (error, stdout) => {
          if (!error && stdout) {
            if (/0x1\b/i.test(stdout)) return resolve('light');
            if (/0x0\b/i.test(stdout)) return resolve('dark');
          }
          resolve(fallbackTrayTheme());
        }
      );
    } catch {
      resolve(fallbackTrayTheme());
    }
  });
}

function loadTrayIcon(theme: TrayTheme, state: TrayState): NativeImage {
  const key = `${theme}-${state}`;
  const cached = iconCache.get(key);
  if (cached && !cached.isEmpty()) return cached;

  const files = process.platform === 'win32' ? [`${key}.ico`, `${key}.png`] : [`${key}.png`, `${key}.ico`];
  for (const file of files) {
    const filePath = resolveResourcePath('tray', file);
    if (!existsSync(filePath)) continue;
    try {
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) {
        iconCache.set(key, img);
        return img;
      }
    } catch {
      /* 继续尝试下一个文件 */
    }
  }

  // 兜底：使用生成脚本写入的真实 16×16 Base64 PNG（Electron 原生支持，绝不空白）
  const fallbackB64 = TRAY_FALLBACK_PNG_BASE64[key] || TRAY_FALLBACK_PNG_BASE64[`${theme}-online`];
  if (fallbackB64) {
    const img = nativeImage.createFromBuffer(Buffer.from(fallbackB64, 'base64'));
    if (!img.isEmpty()) {
      iconCache.set(key, img);
      return img;
    }
  }

  return nativeImage.createEmpty();
}

function rebuildContextMenu() {
  if (!tray || tray.isDestroyed()) return;
  const showWindow = () => {
    const win = getWindowHandler?.();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  const menu = Menu.buildFromTemplate([
    { label: currentStatusLabel || DEFAULT_STATUS_LABEL, enabled: false },
    { type: 'separator' },
    { label: '打开工作台', click: showWindow },
    { label: '立即同步消息', click: () => onSyncHandler?.() },
    {
      label: currentUpdateMenuLabel || '检查更新',
      click: () => {
        showWindow();
        onCheckUpdateHandler?.();
      }
    },
    { type: 'separator' },
    { label: '退出', click: () => onQuitHandler?.() }
  ]);
  tray.setContextMenu(menu);
}

export function setTrayUpdateLabel(label: string) {
  const next = String(label || '');
  if (currentUpdateMenuLabel === next) return;
  currentUpdateMenuLabel = next;
  rebuildContextMenu();
}

export function setTrayState(state: TrayState, tooltip?: string, statusLabel?: string) {
  if (!tray || tray.isDestroyed()) return;
  const theme = currentTheme || fallbackTrayTheme();
  currentTheme = theme;

  const nextTooltip = tooltip || DEFAULT_TOOLTIP;
  const nextStatusLabel = statusLabel || DEFAULT_STATUS_LABEL;
  const iconChanged = currentState !== state;
  currentState = state;

  if (iconChanged) {
    tray.setImage(loadTrayIcon(theme, state));
  }
  if (currentTooltip !== nextTooltip) {
    currentTooltip = nextTooltip;
    tray.setToolTip(nextTooltip);
  }
  if (currentStatusLabel !== nextStatusLabel) {
    currentStatusLabel = nextStatusLabel;
    rebuildContextMenu();
  }
}

export function refreshTrayTheme() {
  if (!tray || tray.isDestroyed()) return;
  const seq = ++themeQuerySeq;
  detectTaskbarThemeAsync()
    .then((nextTheme) => {
      if (!tray || tray.isDestroyed() || seq !== themeQuerySeq) return;
      if (nextTheme === currentTheme) return;
      currentTheme = nextTheme;
      tray.setImage(loadTrayIcon(nextTheme, currentState));
    })
    .catch(() => {
      /* 忽略异步探测异常 */
    });
}

export function setupTray({
  getWindow,
  onSync,
  onCheckUpdate,
  onQuit
}: {
  getWindow: () => BrowserWindow | null;
  onSync: () => void;
  onCheckUpdate?: () => void;
  onQuit: () => void;
}) {
  if (tray) return tray;
  getWindowHandler = getWindow;
  onSyncHandler = onSync;
  onCheckUpdateHandler = onCheckUpdate || null;
  onQuitHandler = onQuit;
  currentState = 'connecting';
  currentTheme = fallbackTrayTheme();
  currentTooltip = DEFAULT_TOOLTIP;
  currentStatusLabel = DEFAULT_STATUS_LABEL;
  currentUpdateMenuLabel = '';

  tray = new Tray(loadTrayIcon(currentTheme, currentState));
  tray.setToolTip(currentTooltip);
  rebuildContextMenu();
  // 异步校正 Windows 任务栏真实主题，不阻塞应用启动
  refreshTrayTheme();

  const showWindow = () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);

  themeListener = () => refreshTrayTheme();
  nativeTheme.on('updated', themeListener);

  return tray;
}

export function destroyTray() {
  if (themeListener) {
    nativeTheme.removeListener('updated', themeListener);
    themeListener = null;
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
  currentState = 'connecting';
  currentTheme = null;
  currentTooltip = '';
  currentStatusLabel = '';
  currentUpdateMenuLabel = '';
  onSyncHandler = null;
  onCheckUpdateHandler = null;
  onQuitHandler = null;
  getWindowHandler = null;
  iconCache.clear();
}
