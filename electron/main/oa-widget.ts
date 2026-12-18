/**
 * OA 桌面待办小工具独立浮窗管理器（M5）。
 *
 * 职责：
 * - 创建无边框/透明圆角的独立 BrowserWindow，复用同一 renderer，通过 ?view=oa-widget 加载小工具视图
 * - 三种模式：pin（置顶悬浮）/ dock（贴边自动隐藏）/ desktop（常规桌面贴层）
 * - 多屏记忆与越界校正：位置/尺寸/模式持久化到 settings.oaWidgetBounds，
 *   下次打开时用 screen.getAllDisplays() 校验，越界则校正回主屏右上角工作区
 * - 生命周期跟随主程序：oaWidgetEnabled 切换即时拉起/关闭，主程序退出时同步销毁
 * - 转发主进程 epcp:event 事件到浮窗，避免浮窗不刷新
 *
 * 渲染进程不接触任何 OA 凭证，所有数据仍走 epcp:invoke 白名单通道。
 */
import { BrowserWindow, screen, shell, type Display, type Rectangle } from 'electron';
import { join } from 'node:path';
import type { DesktopRuntime, PanelEvent } from './bootstrap.js';
import {
  WIDGET_DEFAULT_BOUNDS,
  WIDGET_MIN_SIZE,
  normalizeWidgetMode,
  resolveDockBounds,
  resolveWidgetBounds
} from '../../core/oa/widget-bounds.js';

export type OaWidgetMode = 'pin' | 'dock' | 'desktop';

const SETTINGS_KEY = 'oaWidgetBounds';
/** 各模式是否置顶：dock 贴边浮窗同样保持在普通窗口之上，desktop 仅贴合桌面层。 */
const ALWAYS_ON_TOP: Record<OaWidgetMode, boolean> = {
  pin: true,
  dock: true,
  desktop: false
};

interface StoredWidgetBounds {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  mode?: string;
}

export class OaWidgetManager {
  private runtime: DesktopRuntime;
  private win: BrowserWindow | null = null;
  private mode: OaWidgetMode = 'pin';
  private dockEdge: 'left' | 'right' = 'right';
  private dockExpanded = true;
  private destroying = false;
  private ready = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastBounds: { x: number; y: number; width: number; height: number } = {
    x: 0,
    y: 0,
    width: WIDGET_DEFAULT_BOUNDS.width,
    height: WIDGET_DEFAULT_BOUNDS.height
  };

  constructor({ runtime }: { runtime: DesktopRuntime }) {
    this.runtime = runtime;
    this.mode = normalizeWidgetMode(this.readStored().mode) as OaWidgetMode;
  }

  private readStored(): StoredWidgetBounds {
    try {
      const row = this.runtime.store.get('SELECT value FROM settings WHERE key = ?', SETTINGS_KEY);
      if (!row || row.value == null) return {};
      const parsed = JSON.parse(String(row.value));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeStored(next: StoredWidgetBounds) {
    const payload = {
      x: Math.round(Number(next.x) || 0),
      y: Math.round(Number(next.y) || 0),
      width: Math.round(Number(next.width) || WIDGET_DEFAULT_BOUNDS.width),
      height: Math.round(Number(next.height) || WIDGET_DEFAULT_BOUNDS.height),
      mode: normalizeWidgetMode(next.mode, this.mode)
    };
    try {
      this.runtime.store.run(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        SETTINGS_KEY,
        JSON.stringify(payload)
      );
    } catch (error) {
      this.runtime.logger.warn(`保存 OA 浮窗位置失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return payload;
  }

  /** 持久化当前窗口 bounds 与模式到 settings.oaWidgetBounds。 */
  private persistBounds() {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try {
      const bounds = win.getBounds();
      this.lastBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      this.writeStored({ ...bounds, mode: this.mode });
    } catch {
      /* 窗口正在销毁时忽略 */
    }
  }

  private screenInfo(): { displays: Display[]; primaryWorkArea?: Rectangle } {
    try {
      const primary = screen.getPrimaryDisplay();
      return {
        displays: screen.getAllDisplays(),
        primaryWorkArea: primary ? primary.workArea : undefined
      };
    } catch {
      return { displays: [] };
    }
  }

  private applyMode(win: BrowserWindow) {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(ALWAYS_ON_TOP[this.mode]);
  }

  /** 将窗口移动到当前停靠边缘（左/右屏幕边缘）。 */
  private positionDock(win: BrowserWindow) {
    if (!win || win.isDestroyed()) return;
    const { displays, primaryWorkArea } = this.screenInfo();
    const dock = resolveDockBounds(this.readStored(), displays, {
      primaryWorkArea,
      edge: this.dockEdge
    });
    this.dockEdge = dock.edge;
    const current = win.getBounds();
    if (
      current.x !== dock.x ||
      current.y !== dock.y ||
      current.width !== dock.width ||
      current.height !== dock.height
    ) {
      win.setBounds({ x: dock.x, y: dock.y, width: dock.width, height: dock.height });
    }
    this.lastBounds = { x: dock.x, y: dock.y, width: dock.width, height: dock.height };
  }

  /** 创建浮窗（如果尚未创建），复用同一 renderer 并带上 ?view=oa-widget。 */
  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const { displays, primaryWorkArea } = this.screenInfo();
    const saved = this.readStored();
    this.mode = normalizeWidgetMode(saved.mode, this.mode) as OaWidgetMode;

    let bounds = resolveWidgetBounds(saved, displays, { primaryWorkArea });
    if (this.mode === 'dock') {
      const dock = resolveDockBounds(saved, displays, { primaryWorkArea });
      bounds = { x: dock.x, y: dock.y, width: dock.width, height: dock.height };
      this.dockEdge = dock.edge;
    }
    this.lastBounds = bounds;

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: WIDGET_MIN_SIZE.width,
      minHeight: WIDGET_MIN_SIZE.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: true,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      hasShadow: true,
      title: 'OA 待办小工具',
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.mjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    win.setAlwaysOnTop(ALWAYS_ON_TOP[this.mode]);
    this.win = win;
    this.ready = false;

    win.once('ready-to-show', () => {
      if (this.win !== win || win.isDestroyed()) return;
      this.ready = true;
      if (this.runtime.config?.oaWidgetEnabled === true) this.showWindow();
    });

    // 移动 / 缩放后防抖持久化；dock 模式始终贴回边缘
    const scheduleSave = () => {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        if (!this.win || this.win.isDestroyed()) return;
        if (this.mode === 'dock') this.positionDock(this.win);
        this.persistBounds();
      }, 250);
      if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref();
    };
    win.on('move', scheduleSave);
    win.on('resize', scheduleSave);
    win.on('moved', scheduleSave);
    win.on('resized', scheduleSave);

    // dock 模式：失去焦点时贴边自动收起，不遮挡日常窗口
    win.on('blur', () => {
      if (this.mode === 'dock' && this.dockExpanded && this.runtime.config?.oaWidgetEnabled === true) {
        this.setDockExpanded(false);
      }
    });

    win.on('close', (event) => {
      if (this.destroying) return;
      event.preventDefault();
      this.hide();
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });

    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl) {
      const sep = devUrl.includes('?') ? '&' : '?';
      win.loadURL(`${devUrl}${sep}view=oa-widget`);
    } else {
      win.loadFile(join(import.meta.dirname, '../renderer/index.html'), {
        query: { view: 'oa-widget' }
      });
    }
    return win;
  }

  private showWindow() {
    if (this.runtime.config?.oaWidgetEnabled !== true) return;
    const win = this.ensureWindow();
    this.applyMode(win);
    if (this.mode === 'dock') {
      this.dockExpanded = true;
      this.positionDock(win);
    }
    // 新建窗口等待 ready-to-show 后再显示，避免首帧闪烁；使用 showInactive 避免抢占主窗口焦点
    if (this.ready || win.isVisible()) {
      win.showInactive();
    }
  }

  private emitState() {
    try {
      this.runtime.emit('oaWidget:state', this.getState());
    } catch {
      /* 主程序退出过程中忽略 */
    }
  }

  /** 显示浮窗（总开关关闭时拒绝拉起）。 */
  show() {
    if (this.runtime.config?.oaWidgetEnabled !== true) {
      this.emitState();
      return { ...this.getState(), ok: false, error: '请先在设置页启用 OA 桌面待办小工具' };
    }
    this.showWindow();
    this.emitState();
    return { ...this.getState(), ok: true };
  }

  /** 隐藏浮窗（保留窗口实例，下次 show 恢复）。 */
  hide() {
    const win = this.win;
    if (win && !win.isDestroyed() && win.isVisible()) {
      this.persistBounds();
      win.hide();
    }
    if (this.mode === 'dock') this.dockExpanded = false;
    this.emitState();
    return { ...this.getState(), ok: true };
  }

  /** 显隐切换；dock 模式下即切换展开/收起。 */
  toggle() {
    if (this.runtime.config?.oaWidgetEnabled !== true) {
      return { ...this.getState(), ok: false, error: '请先在设置页启用 OA 桌面待办小工具' };
    }
    const win = this.ensureWindow();
    if (this.mode === 'dock') {
      this.setDockExpanded(!(win.isVisible() && this.dockExpanded));
    } else if (win.isVisible()) {
      this.hide();
    } else {
      this.show();
    }
    return { ...this.getState(), ok: true };
  }

  /** dock 模式展开/收起。 */
  setDockExpanded(expanded: boolean) {
    const win = this.ensureWindow();
    this.dockExpanded = Boolean(expanded);
    if (this.dockExpanded) {
      this.positionDock(win);
      if (this.runtime.config?.oaWidgetEnabled === true && (this.ready || win.isVisible())) {
        win.showInactive();
      }
    } else if (win.isVisible()) {
      this.persistBounds();
      win.hide();
    }
    this.emitState();
    return { ...this.getState(), ok: true };
  }

  /** 切换窗口模式：pin | dock | desktop。 */
  setMode(mode: string) {
    const next = normalizeWidgetMode(mode, this.mode) as OaWidgetMode;
    const wasVisible = Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
    this.mode = next;
    const win = this.ensureWindow();
    this.applyMode(win);
    const { displays, primaryWorkArea } = this.screenInfo();

    if (next === 'dock') {
      // 按当前窗口所在位置推断贴靠左/右边缘
      const current = win.getBounds();
      const dock = resolveDockBounds(
        { ...this.readStored(), ...current, mode: 'dock' },
        displays,
        { primaryWorkArea }
      );
      this.dockEdge = dock.edge;
      this.dockExpanded = true;
      this.positionDock(win);
    }

    this.persistBounds();
    if (wasVisible && this.runtime.config?.oaWidgetEnabled === true) {
      this.applyMode(win);
      win.showInactive();
    }
    this.emitState();
    return { ...this.getState(), ok: true };
  }

  /** 配置变更联动：开启则自动拉起，关闭则立即关闭销毁。 */
  syncWithConfig() {
    if (this.runtime.config?.oaWidgetEnabled === true) {
      this.showWindow();
    } else {
      this.destroy();
    }
    this.emitState();
    return this.getState();
  }

  /** 主进程退出 / 关闭总开关时同步销毁浮窗（先落盘 bounds）。 */
  destroy() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const win = this.win;
    if (win && !win.isDestroyed()) {
      this.persistBounds();
      this.destroying = true;
      this.win = null;
      try {
        win.destroy();
      } catch {
        /* ignore */
      } finally {
        this.destroying = false;
      }
    } else {
      this.win = null;
    }
    this.ready = false;
    this.dockExpanded = false;
  }

  /** 把主进程事件同时推送给浮窗渲染进程。 */
  sendEvent(event: PanelEvent) {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send('epcp:event', event);
    } catch {
      /* 页面尚未就绪时忽略，浮窗初始化会主动拉取 */
    }
  }

  getState() {
    const win = this.win;
    const alive = Boolean(win && !win.isDestroyed());
    let bounds = this.lastBounds;
    if (alive) {
      try {
        const current = win!.getBounds();
        bounds = { x: current.x, y: current.y, width: current.width, height: current.height };
      } catch {
        /* ignore */
      }
    }
    return {
      enabled: this.runtime.config?.oaWidgetEnabled === true,
      exists: alive,
      visible: alive && win!.isVisible(),
      mode: this.mode,
      dockEdge: this.dockEdge,
      dockExpanded: this.mode === 'dock' ? this.dockExpanded : true,
      bounds
    };
  }
}
