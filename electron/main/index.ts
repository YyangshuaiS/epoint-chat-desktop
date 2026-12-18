/**
 * Electron Main 进程入口。
 */
import { app, BrowserWindow, shell } from 'electron';
import { join } from 'node:path';
import { createDesktopRuntime, type DesktopRuntime } from './bootstrap.js';
import { registerIpc } from './ipc.js';
import { setupTray, destroyTray } from './tray.js';
import { setupNotifier } from './notifier.js';
import { registerShortcuts, unregisterShortcuts } from './shortcuts.js';
import { OaWidgetManager } from './oa-widget.js';

let mainWindow: BrowserWindow | null = null;
let runtime: DesktopRuntime | null = null;
let oaWidget: OaWidgetManager | null = null;
let cleanupIpc: (() => void) | null = null;
let cleanupNotifier: (() => void) | null = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 880,
    minWidth: 1024,
    minHeight: 640,
    frame: false,
    show: false,
    backgroundColor: '#0F1115',
    title: '新点通讯工作台',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // 点击关闭按钮默认隐藏到系统托盘
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    mainWindow.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  runtime = await createDesktopRuntime();
  createWindow();
  oaWidget = new OaWidgetManager({ runtime });
  cleanupIpc = registerIpc({
    runtime,
    getWindow: () => mainWindow,
    oaWidget
  });
  cleanupNotifier = setupNotifier({
    runtime,
    getWindow: () => mainWindow
  });
  registerShortcuts(() => mainWindow);
  setupTray({
    getWindow: () => mainWindow,
    onSync: () => {
      runtime?.syncer.run({ incremental: true }).catch(() => {});
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    }
  });
  // 启动时按总开关拉起浮窗（关闭状态不创建窗口）
  oaWidget.syncWithConfig();
});

app.on('before-quit', () => {
  isQuitting = true;
  unregisterShortcuts();
  // 主程序退出时同步销毁独立浮窗，并先把位置落盘
  if (oaWidget) {
    oaWidget.destroy();
    oaWidget = null;
  }
  if (cleanupNotifier) {
    cleanupNotifier();
    cleanupNotifier = null;
  }
  if (cleanupIpc) {
    cleanupIpc();
    cleanupIpc = null;
  }
  destroyTray();
  if (runtime) {
    runtime.dispose();
    runtime = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});
