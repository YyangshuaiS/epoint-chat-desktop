/**
 * Electron Main 进程入口。
 */
import { app, BrowserWindow, dialog, shell } from 'electron';
import { join } from 'node:path';
import { createDesktopRuntime, type DesktopRuntime } from './bootstrap.js';
import { registerIpc, getLastIpcOp } from './ipc.js';
import { setupTray, destroyTray, resolveAppIconPath, setTrayState, setTrayUpdateLabel, type TrayState } from './tray.js';
import { setupNotifier } from './notifier.js';
import { registerShortcuts, unregisterShortcuts } from './shortcuts.js';
import { OaWidgetManager } from './oa-widget.js';
import { DesktopUpdater } from './updater.js';

let mainWindow: BrowserWindow | null = null;
let runtime: DesktopRuntime | null = null;
let oaWidget: OaWidgetManager | null = null;
let updater: DesktopUpdater | null = null;
let cleanupIpc: (() => void) | null = null;
let cleanupNotifier: (() => void) | null = null;
let cleanupTrayEvents: (() => void) | null = null;
let trayBridgeTimer: ReturnType<typeof setInterval> | null = null;
let eventLoopLagTimer: ReturnType<typeof setInterval> | null = null;
let isQuitting = false;

function cleanupBeforeQuit() {
  isQuitting = true;
  unregisterShortcuts();
  if (updater) {
    updater.dispose();
    updater = null;
  }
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
  if (trayBridgeTimer) {
    clearInterval(trayBridgeTimer);
    trayBridgeTimer = null;
  }
  if (eventLoopLagTimer) {
    clearInterval(eventLoopLagTimer);
    eventLoopLagTimer = null;
  }
  if (cleanupTrayEvents) {
    cleanupTrayEvents();
    cleanupTrayEvents = null;
  }
  destroyTray();
  if (runtime) {
    runtime.dispose();
    runtime = null;
  }
}

function getLiveMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function createWindow() {
  const appIcon = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 880,
    minWidth: 1024,
    minHeight: 640,
    frame: false,
    show: false,
    backgroundColor: '#0F1115',
    title: '新点通讯工作台',
    ...(appIcon ? { icon: appIcon } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.once('ready-to-show', () => {
    const win = getLiveMainWindow();
    win?.show();
  });

  // 点击关闭按钮默认隐藏到系统托盘
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      getLiveMainWindow()?.hide();
    }
  });

  mainWindow.on('unresponsive', () => {
    runtime?.logger?.warn(`[main] 主窗口无响应（最近 IPC：${getLastIpcOp()}）`);
  });

  mainWindow.on('responsive', () => {
    runtime?.logger?.info('[main] 主窗口已恢复响应');
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    runtime?.logger?.error(
      `[main] 渲染进程异常退出（reason=${details?.reason || 'unknown'}, exitCode=${details?.exitCode ?? 'unknown'}）`
    );
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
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

if (gotLock) {
  app.on('second-instance', () => {
    const win = getLiveMainWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady()
    .then(async () => {
  runtime = await createDesktopRuntime();
  // 主进程事件循环阻塞监控：每 1s 采样，超过 1500ms 滞后记入 desktop.log
  let lastLagTickAt = Date.now();
  eventLoopLagTimer = setInterval(() => {
    const now = Date.now();
    const lagMs = now - lastLagTickAt - 1000;
    lastLagTickAt = now;
    if (lagMs > 1500) {
      runtime?.logger?.warn(`[perf] 主进程事件循环阻塞 ${lagMs}ms（最近 IPC：${getLastIpcOp()}）`);
    }
  }, 1000);
  if (typeof eventLoopLagTimer.unref === 'function') eventLoopLagTimer.unref();
  createWindow();
  oaWidget = new OaWidgetManager({ runtime });
  let bridgeOnline: boolean | null = null;
  const countUnreadP0 = () => {
    try {
      if (!runtime) return 0;
      const row = runtime.store.get(
        `SELECT COUNT(*) AS c
         FROM oa_messages m
         INNER JOIN oa_verdicts v ON v.message_guid = m.message_guid
         WHERE m.is_read = 0
           AND v.priority = 'P0'
           AND COALESCE(v.followup_status, '') NOT IN ('done', 'ignored', 'archived', 'filtered')`
      );
      return Number(row?.c || 0);
    } catch {
      return 0;
    }
  };
  const syncTrayIndicator = () => {
    const p0Count = countUnreadP0();
    let state: TrayState;
    let tooltip: string;
    let statusLabel: string;

    if (p0Count > 0 && bridgeOnline === false) {
      state = 'p0_offline';
      tooltip = `新点通讯工作台 · 客户端离线 · ${p0Count} 条未读 P0 紧急 OA`;
      statusLabel = `状态：客户端离线 · ${p0Count} 条 P0`;
    } else if (p0Count > 0) {
      state = 'p0';
      tooltip =
        bridgeOnline === true
          ? `新点通讯工作台 · 已连接 · ${p0Count} 条未读 P0 紧急 OA`
          : `新点通讯工作台 · ${p0Count} 条未读 P0 紧急 OA`;
      statusLabel = bridgeOnline === true ? `状态：已连接 · ${p0Count} 条 P0` : `状态：连接中 · ${p0Count} 条 P0`;
    } else if (bridgeOnline === false) {
      state = 'offline';
      tooltip = '新点通讯工作台 · 客户端离线';
      statusLabel = '状态：客户端离线';
    } else if (bridgeOnline === null) {
      state = 'connecting';
      tooltip = '新点通讯工作台 · 正在连接客户端';
      statusLabel = '状态：正在连接客户端';
    } else {
      state = 'online';
      tooltip = '新点通讯工作台 · 已连接';
      statusLabel = '状态：已连接（正常）';
    }

    setTrayState(state, tooltip, statusLabel);
  };
  const probeBridge = () => {
    if (!runtime?.bridge || typeof runtime.bridge.ping !== 'function') {
      if (bridgeOnline !== false) {
        runtime?.logger?.warn('[bridge] 客户端探测失败：bridge 未初始化');
      }
      bridgeOnline = false;
      syncTrayIndicator();
      return;
    }
    runtime.bridge
      .ping()
      .then((res: { ok?: boolean; error?: string }) => {
        const nextOnline = Boolean(res?.ok);
        if (nextOnline !== bridgeOnline) {
          if (nextOnline) {
            runtime?.logger?.info(
              `[bridge] EpointMsg MCP 已连接（${runtime.config.mcpHost || '127.0.0.1'}:${runtime.config.mcpPort || 9527}）`
            );
          } else {
            runtime?.logger?.warn(
              `[bridge] EpointMsg MCP 离线（${runtime.config.mcpHost || '127.0.0.1'}:${runtime.config.mcpPort || 9527}）：${res?.error || '未知错误'}`
            );
          }
        }
        bridgeOnline = nextOnline;
        syncTrayIndicator();
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (bridgeOnline !== false) {
          runtime?.logger?.warn(`[bridge] EpointMsg MCP 探测异常：${msg}`);
        }
        bridgeOnline = false;
        syncTrayIndicator();
      });
  };
  updater = new DesktopUpdater({
    runtime,
    prepareQuitForUpdate: () => {
      cleanupBeforeQuit();
    },
    onStateChanged: (state) => {
      if (state.status === 'downloaded' && state.latestVersion) {
        setTrayUpdateLabel(`重启并更新到 v${state.latestVersion}`);
      } else if (state.status === 'available' && state.latestVersion) {
        setTrayUpdateLabel(`发现新版本 v${state.latestVersion}`);
      } else if (state.status === 'downloading') {
        const pct = Math.round(state.progress?.percent || 0);
        setTrayUpdateLabel(`正在下载更新（${pct}%）`);
      } else {
        setTrayUpdateLabel('');
      }
    }
  });
  cleanupIpc = registerIpc({
    runtime,
    getWindow: () => getLiveMainWindow(),
    oaWidget,
    updater,
    onConfigChanged: () => syncTrayIndicator()
  });
  cleanupNotifier = setupNotifier({
    runtime,
    getWindow: () => getLiveMainWindow()
  });
  registerShortcuts(() => getLiveMainWindow());
  setupTray({
    getWindow: () => getLiveMainWindow(),
    onSync: () => {
      runtime?.syncer.run({ incremental: true }).catch(() => {});
    },
    onCheckUpdate: () => {
      const state = updater?.getState();
      if (state && (state.status === 'available' || state.status === 'downloaded' || state.status === 'downloading')) {
        runtime?.emit('updater:openModal', {});
      } else {
        updater?.checkForUpdates({ manual: true }).catch(() => {});
      }
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    }
  });
  updater.scheduleStartupCheck(15_000);
  syncTrayIndicator();
  probeBridge();
  trayBridgeTimer = setInterval(probeBridge, 60_000);
  if (typeof trayBridgeTimer.unref === 'function') trayBridgeTimer.unref();
  cleanupTrayEvents = runtime.onEvent((event) => {
    if (event.type === 'oa:updated' || event.type === 'oa:p0_alert' || event.type === 'oa:remind') {
      syncTrayIndicator();
    } else if (event.type === 'sync:progress') {
      const payload = (event.payload || {}) as { phase?: string; error?: string };
      if (payload.error) {
        bridgeOnline = false;
        syncTrayIndicator();
      } else if (payload.phase === 'done' || payload.phase === 'messages') {
        if (bridgeOnline !== true) {
          bridgeOnline = true;
          syncTrayIndicator();
        }
      }
    }
  });
  // 启动时按总开关拉起浮窗（关闭状态不创建窗口）
  oaWidget.syncWithConfig();
    })
    .catch((error) => {
      const msg = error instanceof Error ? error.stack || error.message : String(error);
      console.error('[main] 应用初始化失败：', msg);
      try {
        dialog.showErrorBox('新点通讯工作台启动失败', error instanceof Error ? error.message : String(error));
      } catch {
        /* 弹窗失败时直接退出 */
      }
      isQuitting = true;
      app.quit();
    });

  process.on('uncaughtException', (error) => {
    runtime?.logger?.error('[main] 未捕获异常:', error);
  });
  process.on('unhandledRejection', (reason) => {
    runtime?.logger?.error('[main] 未处理的 Promise 拒绝:', reason instanceof Error ? reason : String(reason));
  });

  app.on('before-quit', () => {
    cleanupBeforeQuit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}
