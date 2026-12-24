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
  DOCK_LEAVE_PADDING_PX,
  WIDGET_DEFAULT_BOUNDS,
  WIDGET_MIN_SIZE,
  isPointInDockTrigger,
  isPointInRect,
  normalizeWidgetMode,
  resolveDockBounds,
  resolveDockWorkArea,
  resolveWidgetBounds
} from '../../core/oa/widget-bounds.js';

export type OaWidgetMode = 'pin' | 'dock' | 'desktop';

const SETTINGS_KEY = 'oaWidgetBounds';
/** 贴边自动隐藏：光标轮询间隔 / 边缘悬停展开延迟 / 移出自动收起延迟 / 初始宽限期 / 拖拽保护时长（ms）。 */
const DOCK_POLL_INTERVAL_MS = 120;
const DOCK_EXPAND_DELAY_MS = 100;
const DOCK_COLLAPSE_DELAY_MS = 450;
const DOCK_GRACE_MS = 1500;
const DOCK_INTERACT_HOLD_MS = 600;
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
  dockEdge?: 'left' | 'right';
}

export class OaWidgetManager {
  private runtime: DesktopRuntime;
  private win: BrowserWindow | null = null;
  private mode: OaWidgetMode = 'pin';
  private dockEdge: 'left' | 'right' = 'right';
  private dockExpanded = true;
  private dockSuspended = false;
  private dockPollTimer: ReturnType<typeof setInterval> | null = null;
  private dockEdgeEnterAt = 0;
  private dockLeaveAt = 0;
  private dockGraceUntil = 0;
  private dockInteracting = false;
  private dockInteractingUntil = 0;
  private hasLastBounds = false;
  private positioning = false;
  private destroying = false;
  private ready = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedScreenInfo: { displays: Display[]; primaryWorkArea?: Rectangle } | null = null;
  private screenChangeListener: (() => void) | null = null;
  private lastBounds: { x: number; y: number; width: number; height: number } = {
    x: 0,
    y: 0,
    width: WIDGET_DEFAULT_BOUNDS.width,
    height: WIDGET_DEFAULT_BOUNDS.height
  };

  constructor({ runtime }: { runtime: DesktopRuntime }) {
    this.runtime = runtime;
    const stored = this.readStored();
    this.mode = normalizeWidgetMode(stored.mode) as OaWidgetMode;
    if (stored.dockEdge === 'left' || stored.dockEdge === 'right') {
      this.dockEdge = stored.dockEdge;
    }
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
      mode: normalizeWidgetMode(next.mode, this.mode),
      dockEdge: next.dockEdge === 'left' || next.dockEdge === 'right' ? next.dockEdge : this.dockEdge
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
      this.hasLastBounds = true;
      this.writeStored({ ...bounds, mode: this.mode, dockEdge: this.dockEdge });
    } catch {
      /* 窗口正在销毁时忽略 */
    }
  }

  private attachScreenListeners() {
    if (this.screenChangeListener) return;
    const onChanged = () => {
      this.cachedScreenInfo = null;
    };
    try {
      screen.on('display-added', onChanged);
      screen.on('display-removed', onChanged);
      screen.on('display-metrics-changed', onChanged);
      this.screenChangeListener = onChanged;
    } catch {
      this.screenChangeListener = null;
    }
  }

  private detachScreenListeners() {
    if (!this.screenChangeListener) return;
    try {
      screen.removeListener('display-added', this.screenChangeListener);
      screen.removeListener('display-removed', this.screenChangeListener);
      screen.removeListener('display-metrics-changed', this.screenChangeListener);
    } catch {
      /* ignore */
    }
    this.screenChangeListener = null;
    this.cachedScreenInfo = null;
  }

  private screenInfo(): { displays: Display[]; primaryWorkArea?: Rectangle } {
    this.attachScreenListeners();
    if (this.cachedScreenInfo) return this.cachedScreenInfo;
    try {
      const primary = screen.getPrimaryDisplay();
      const info = {
        displays: screen.getAllDisplays(),
        primaryWorkArea: primary ? primary.workArea : undefined
      };
      this.cachedScreenInfo = info;
      return info;
    } catch {
      return { displays: [] };
    }
  }

  private applyMode(win: BrowserWindow) {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(ALWAYS_ON_TOP[this.mode]);
  }

  /** 启动贴边模式的屏幕边缘光标感应（仅在 dock 模式且启用、未手动隐藏时运行）。 */
  private startDockWatch() {
    if (this.dockPollTimer) return;
    this.dockPollTimer = setInterval(() => {
      this.pollDockCursor();
    }, DOCK_POLL_INTERVAL_MS);
    if (typeof this.dockPollTimer.unref === 'function') this.dockPollTimer.unref();
  }

  private stopDockWatch() {
    if (this.dockPollTimer) {
      clearInterval(this.dockPollTimer);
      this.dockPollTimer = null;
    }
    this.dockEdgeEnterAt = 0;
    this.dockLeaveAt = 0;
  }

  private syncDockWatch() {
    if (
      this.mode === 'dock' &&
      !this.dockSuspended &&
      !this.destroying &&
      this.runtime.config?.oaWidgetEnabled === true
    ) {
      this.startDockWatch();
    } else {
      this.stopDockWatch();
    }
  }

  /** 轮询光标位置：收起态靠近停靠侧边自动展开，展开态移开窗口自动收起。 */
  private pollDockCursor() {
    if (
      this.mode !== 'dock' ||
      this.dockSuspended ||
      this.destroying ||
      this.runtime.config?.oaWidgetEnabled !== true
    ) {
      this.stopDockWatch();
      return;
    }
    const win = this.win;
    if (!win || win.isDestroyed() || !this.ready) return;

    let cursor: { x: number; y: number };
    try {
      cursor = screen.getCursorScreenPoint();
    } catch {
      return;
    }

    const now = Date.now();
    const visible = win.isVisible();

    if (!this.dockExpanded || !visible) {
      this.dockLeaveAt = 0;
      const { displays, primaryWorkArea } = this.screenInfo();
      const source = this.hasLastBounds ? this.lastBounds : this.readStored();
      const workArea = resolveDockWorkArea(source, displays, { primaryWorkArea });
      if (isPointInDockTrigger(cursor, workArea, this.dockEdge)) {
        if (!this.dockEdgeEnterAt) this.dockEdgeEnterAt = now;
        if (now - this.dockEdgeEnterAt >= DOCK_EXPAND_DELAY_MS) {
          this.dockEdgeEnterAt = 0;
          this.setDockExpanded(true, { anchorY: cursor.y });
        }
      } else {
        this.dockEdgeEnterAt = 0;
      }
      return;
    }

    this.dockEdgeEnterAt = 0;
    if (this.dockInteracting || now < this.dockInteractingUntil) {
      this.dockLeaveAt = 0;
      return;
    }

    let bounds: Rectangle;
    try {
      bounds = win.getBounds();
    } catch {
      return;
    }

    if (isPointInRect(cursor, bounds, DOCK_LEAVE_PADDING_PX)) {
      this.dockLeaveAt = 0;
      this.dockGraceUntil = 0;
      return;
    }

    const { displays, primaryWorkArea } = this.screenInfo();
    const workArea = resolveDockWorkArea(bounds, displays, { primaryWorkArea });
    if (isPointInDockTrigger(cursor, workArea, this.dockEdge)) {
      this.dockLeaveAt = 0;
      return;
    }

    if (now < this.dockGraceUntil) {
      this.dockLeaveAt = 0;
      return;
    }

    if (!this.dockLeaveAt) {
      this.dockLeaveAt = now;
    } else if (now - this.dockLeaveAt >= DOCK_COLLAPSE_DELAY_MS) {
      this.dockLeaveAt = 0;
      this.setDockExpanded(false);
    }
  }

  /** 应用窗口边界并在跨不同 DPI 显示器时补偿校正一次，避免 Windows DWM 缩放偏差。 */
  private applyWindowBounds(
    win: BrowserWindow,
    target: { x: number; y: number; width: number; height: number }
  ) {
    if (!win || win.isDestroyed()) return;
    const current = win.getBounds();
    if (
      current.x === target.x &&
      current.y === target.y &&
      current.width === target.width &&
      current.height === target.height
    ) {
      return;
    }
    this.positioning = true;
    try {
      win.setBounds(target);
      const after = win.getBounds();
      if (
        after.x !== target.x ||
        after.y !== target.y ||
        after.width !== target.width ||
        after.height !== target.height
      ) {
        win.setBounds(target);
      }
    } finally {
      this.positioning = false;
    }
  }

  /** 将窗口移动到所在显示器的停靠边缘（兼容主屏、横屏/竖屏副屏与不同 DPI）。 */
  private positionDock(
    win: BrowserWindow,
    options: { fromCurrent?: boolean; keepEdge?: boolean; anchorY?: number } = {}
  ) {
    if (!win || win.isDestroyed()) return;
    const { displays, primaryWorkArea } = this.screenInfo();
    const current = win.getBounds();
    const sourceBounds = options.fromCurrent
      ? current
      : this.hasLastBounds
        ? this.lastBounds
        : this.readStored();
    const dock = resolveDockBounds(sourceBounds, displays, {
      primaryWorkArea,
      edge: options.keepEdge !== false ? this.dockEdge : undefined,
      anchorY: options.anchorY
    });
    this.dockEdge = dock.edge;
    const target = { x: dock.x, y: dock.y, width: dock.width, height: dock.height };
    this.applyWindowBounds(win, target);
    this.lastBounds = target;
    this.hasLastBounds = true;
  }

  /** 创建浮窗（如果尚未创建），复用同一 renderer 并带上 ?view=oa-widget。 */
  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const { displays, primaryWorkArea } = this.screenInfo();
    const saved = this.readStored();
    this.mode = normalizeWidgetMode(saved.mode, this.mode) as OaWidgetMode;

    let bounds = resolveWidgetBounds(saved, displays, { primaryWorkArea });
    if (this.mode === 'dock') {
      const dock = resolveDockBounds(saved, displays, {
        primaryWorkArea,
        edge: saved.dockEdge === 'left' || saved.dockEdge === 'right' ? saved.dockEdge : undefined
      });
      bounds = { x: dock.x, y: dock.y, width: dock.width, height: dock.height };
      this.dockEdge = dock.edge;
    }
    this.lastBounds = bounds;
    this.hasLastBounds = true;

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

    // 移动 / 缩放：拖拽中不强行拉回（方便拖到横/竖副屏），松手后自动吸附到所在屏幕边缘并持久化
    const commitBounds = () => {
      this.dockInteracting = false;
      if (this.saveTimer) {
        clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      if (!this.win || this.win.isDestroyed()) return;
      if (this.mode === 'dock' && this.dockExpanded && this.win.isVisible()) {
        this.dockInteractingUntil = Date.now() + 300;
        this.positionDock(this.win, { fromCurrent: true, keepEdge: false });
      }
      this.persistBounds();
      this.emitState();
    };
    const onMovingOrResizing = () => {
      if (this.positioning) return;
      this.dockInteracting = true;
      this.dockInteractingUntil = Date.now() + DOCK_INTERACT_HOLD_MS;
      if (this.saveTimer) clearTimeout(this.saveTimer);
      // dock 模式拖拽中只设较长兜底（以防漏发 moved/resized）；非 dock 模式按 250ms 防抖保存
      const delay = this.mode === 'dock' ? 750 : 250;
      this.saveTimer = setTimeout(commitBounds, delay);
      if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref();
    };
    const onMoveOrResizeEnd = () => {
      if (this.positioning) return;
      commitBounds();
    };
    win.on('move', onMovingOrResizing);
    win.on('resize', onMovingOrResizing);
    win.on('moved', onMoveOrResizeEnd);
    win.on('resized', onMoveOrResizeEnd);

    // dock 模式：失去焦点且鼠标已不在浮窗区域时贴边自动收起，不遮挡日常窗口
    win.on('blur', () => {
      if (this.mode !== 'dock' || !this.dockExpanded || this.runtime.config?.oaWidgetEnabled !== true) return;
      if (this.dockInteracting || Date.now() < this.dockInteractingUntil) return;
      try {
        const cursor = screen.getCursorScreenPoint();
        if (isPointInRect(cursor, win.getBounds(), DOCK_LEAVE_PADDING_PX)) {
          return;
        }
      } catch {
        /* 无法读取光标时按默认行为收起 */
      }
      this.setDockExpanded(false);
    });

    win.on('close', (event) => {
      if (this.destroying) return;
      event.preventDefault();
      this.hide();
    });
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.stopDockWatch();
      }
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
    this.dockSuspended = false;
    const win = this.ensureWindow();
    this.applyMode(win);
    if (this.mode === 'dock') {
      this.dockExpanded = true;
      this.dockEdgeEnterAt = 0;
      this.dockLeaveAt = 0;
      this.dockGraceUntil = Date.now() + DOCK_GRACE_MS;
      this.positionDock(win, { keepEdge: true });
    }
    // 新建窗口等待 ready-to-show 后再显示，避免首帧闪烁；使用 showInactive 避免抢占主窗口焦点
    if (this.ready || win.isVisible()) {
      win.showInactive();
      if (typeof win.moveTop === 'function') win.moveTop();
    }
    this.syncDockWatch();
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

  /** 隐藏浮窗（保留窗口实例，下次 show 恢复；dock 模式下暂停侧边自动弹出）。 */
  hide() {
    const win = this.win;
    if (win && !win.isDestroyed() && win.isVisible()) {
      this.persistBounds();
      win.hide();
    }
    if (this.mode === 'dock') {
      this.dockExpanded = false;
      this.dockSuspended = true;
    }
    this.stopDockWatch();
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
      const nextExpanded = !(win.isVisible() && this.dockExpanded);
      this.setDockExpanded(nextExpanded, { graceMs: nextExpanded ? DOCK_GRACE_MS : 0 });
    } else if (win.isVisible()) {
      this.hide();
    } else {
      this.show();
    }
    return { ...this.getState(), ok: true };
  }

  /** dock 模式展开/收起（自动收起时保持侧边光标监听，鼠标移至屏幕侧边可再次自动弹出）。 */
  setDockExpanded(expanded: boolean, options: { graceMs?: number; anchorY?: number } = {}) {
    const win = this.ensureWindow();
    this.dockExpanded = Boolean(expanded);
    this.dockEdgeEnterAt = 0;
    this.dockLeaveAt = 0;
    if (this.dockExpanded) {
      this.dockSuspended = false;
      this.dockGraceUntil = options.graceMs ? Date.now() + options.graceMs : 0;
      this.positionDock(win, { keepEdge: true, anchorY: options.anchorY });
      this.applyMode(win);
      if (this.runtime.config?.oaWidgetEnabled === true && (this.ready || win.isVisible())) {
        win.showInactive();
        if (typeof win.moveTop === 'function') win.moveTop();
      }
    } else {
      this.dockGraceUntil = 0;
      if (win.isVisible()) {
        this.persistBounds();
        win.hide();
      }
    }
    this.syncDockWatch();
    this.emitState();
    return { ...this.getState(), ok: true };
  }

  /** 切换窗口模式：pin | dock | desktop。 */
  setMode(mode: string) {
    const next = normalizeWidgetMode(mode, this.mode) as OaWidgetMode;
    this.mode = next;
    this.dockSuspended = false;

    // 总开关关闭时仅持久化模式并推送状态，不创建隐藏窗口
    if (this.runtime.config?.oaWidgetEnabled !== true) {
      const stored = this.readStored();
      this.writeStored({ ...stored, mode: this.mode, dockEdge: this.dockEdge });
      this.stopDockWatch();
      this.emitState();
      return { ...this.getState(), ok: true };
    }

    const wasVisible = Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
    const win = this.ensureWindow();
    this.applyMode(win);

    if (next === 'dock') {
      // 按当前窗口所在位置推断贴靠左/右边缘并保留当前纵向位置
      this.positionDock(win, { fromCurrent: wasVisible, keepEdge: false });
      this.dockExpanded = wasVisible;
      this.dockGraceUntil = wasVisible ? Date.now() + DOCK_GRACE_MS : 0;
    } else {
      this.dockGraceUntil = 0;
    }

    this.persistBounds();
    if (wasVisible && this.runtime.config?.oaWidgetEnabled === true) {
      this.applyMode(win);
      win.showInactive();
      if (typeof win.moveTop === 'function') win.moveTop();
    }
    this.syncDockWatch();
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
    this.stopDockWatch();
    this.detachScreenListeners();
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
    this.dockSuspended = false;
    this.dockGraceUntil = 0;
    this.dockInteracting = false;
    this.dockInteractingUntil = 0;
    this.hasLastBounds = false;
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
