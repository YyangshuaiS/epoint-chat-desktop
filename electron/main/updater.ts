/**
 * Electron Main 进程在线自动更新管理器。
 *
 * 特性：
 * - 基于 electron-updater generic provider，支持多更新源按优先级自动回退：
 *   用户自定义更新源 → 腾讯云 HTTPS 加速源 → GitHub Releases 备源
 * - 强制关闭自动下载（autoDownload = false），发现新版本后推送给前端弹窗由用户决定下载或忽略
 * - 透传发版更新说明（latest.yml 内嵌 releaseNotes）
 * - 支持忽略指定版本（持久化到 runtimeConfig，不拦截手动检测）
 * - 下载完成后支持静默覆盖安装并自动重启（quitAndInstall(true, true)），重启前解除托盘拦截并释放 SQLite
 */
import { app, shell } from 'electron';
import updaterPkg, { type ProgressInfo, type UpdateInfo } from 'electron-updater';
import type { DesktopRuntime } from './bootstrap.js';
import {
  DEFAULT_FALLBACK_FEED_URL,
  DEFAULT_PRIMARY_FEED_URL,
  RELEASES_PAGE_URL,
  buildFeedCandidates,
  compareSemver,
  formatUpdaterError,
  normalizeReleaseNotes,
  normalizeVersion,
  shouldPromptUpdate
} from '../../core/updater/policy.js';

const { autoUpdater } = updaterPkg;

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'unsupported';

export interface UpdaterFeedInfo {
  id: 'custom' | 'primary' | 'fallback';
  label: string;
  url: string;
}

export interface UpdaterProgress {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}

export interface UpdaterSnapshot {
  status: UpdaterStatus;
  packaged: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseDate: string;
  releaseNotes: string;
  ignoredVersion: string;
  activeFeed: UpdaterFeedInfo | null;
  defaultPrimaryFeed: string;
  defaultFallbackFeed: string;
  progress: UpdaterProgress | null;
  checkedAt: number;
  lastManual: boolean;
  shouldPrompt: boolean;
  promptNonce: number;
  error: string;
}

const FEED_CHECK_TIMEOUT_MS = 18_000;
const PROGRESS_THROTTLE_MS = 200;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} 连接超时（${Math.round(ms / 1000)}s）`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export class DesktopUpdater {
  private runtime: DesktopRuntime;
  private prepareQuitForUpdate: () => void;
  private onStateChanged?: (snapshot: UpdaterSnapshot) => void;
  private snapshot: UpdaterSnapshot;
  private isProbingFeeds = false;
  private isInstalling = false;
  private lastProgressEmitAt = 0;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor({
    runtime,
    prepareQuitForUpdate,
    onStateChanged
  }: {
    runtime: DesktopRuntime;
    prepareQuitForUpdate: () => void;
    onStateChanged?: (snapshot: UpdaterSnapshot) => void;
  }) {
    this.runtime = runtime;
    this.prepareQuitForUpdate = prepareQuitForUpdate;
    this.onStateChanged = onStateChanged;

    const currentVersion = normalizeVersion(app.getVersion() || '0.0.0');
    const ignoredVersion = normalizeVersion(String(runtime.config.ignoredUpdateVersion || ''));

    this.snapshot = {
      status: app.isPackaged ? 'idle' : 'unsupported',
      packaged: app.isPackaged,
      currentVersion,
      latestVersion: '',
      releaseDate: '',
      releaseNotes: '',
      ignoredVersion,
      activeFeed: null,
      defaultPrimaryFeed: DEFAULT_PRIMARY_FEED_URL,
      defaultFallbackFeed: DEFAULT_FALLBACK_FEED_URL,
      progress: null,
      checkedAt: 0,
      lastManual: false,
      shouldPrompt: false,
      promptNonce: 0,
      error: ''
    };

    // 核心策略：不自动下载，等用户弹窗确认；下载完成后退出时可自动静默安装
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.logger = {
      info: (...args: unknown[]) => this.runtime.logger.info('[updater]', ...args),
      warn: (...args: unknown[]) => this.runtime.logger.warn('[updater]', ...args),
      error: (...args: unknown[]) => this.runtime.logger.error('[updater]', ...args),
      debug: () => {
        /* 跳过高频调试日志 */
      }
    };

    this.bindEvents();
  }

  private bindEvents() {
    autoUpdater.on('download-progress', (info: ProgressInfo) => {
      if (this.disposed) return;
      const now = Date.now();
      const percent = Math.max(0, Math.min(100, Number(info?.percent || 0)));
      if (percent < 100 && now - this.lastProgressEmitAt < PROGRESS_THROTTLE_MS) {
        return;
      }
      this.lastProgressEmitAt = now;
      this.updateSnapshot({
        status: 'downloading',
        progress: {
          percent: Math.round(percent * 10) / 10,
          bytesPerSecond: Number(info?.bytesPerSecond || 0),
          transferred: Number(info?.transferred || 0),
          total: Number(info?.total || 0)
        },
        error: ''
      });
    });

    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      if (this.disposed) return;
      const latestVersion = normalizeVersion(info?.version || this.snapshot.latestVersion);
      const releaseNotes = normalizeReleaseNotes(info?.releaseNotes) || this.snapshot.releaseNotes;
      const releaseDate = String(info?.releaseDate || this.snapshot.releaseDate || '');
      this.runtime.logger.info(`[updater] 新版本 v${latestVersion} 已下载并校验完成`);
      this.updateSnapshot({
        status: 'downloaded',
        latestVersion,
        releaseDate,
        releaseNotes,
        progress: {
          percent: 100,
          bytesPerSecond: 0,
          transferred: this.snapshot.progress?.total || this.snapshot.progress?.transferred || 0,
          total: this.snapshot.progress?.total || 0
        },
        shouldPrompt: true,
        promptNonce: this.snapshot.promptNonce + 1,
        error: ''
      });
    });

    autoUpdater.on('error', (error: Error) => {
      if (this.disposed || this.isProbingFeeds) return;
      const formatted = formatUpdaterError(error, this.snapshot.activeFeed ? [this.snapshot.activeFeed] : []);
      this.runtime.logger.warn(`[updater] 更新过程异常：${error?.message || String(error)}`);
      this.updateSnapshot({
        status: 'error',
        progress: null,
        error: formatted
      });
    });
  }

  private updateSnapshot(patch: Partial<UpdaterSnapshot>) {
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      ignoredVersion: normalizeVersion(String(this.runtime.config.ignoredUpdateVersion || this.snapshot.ignoredVersion || ''))
    };
    this.runtime.emit('updater:status', this.snapshot);
    this.onStateChanged?.(this.snapshot);
  }

  public getState(): UpdaterSnapshot {
    this.snapshot.ignoredVersion = normalizeVersion(String(this.runtime.config.ignoredUpdateVersion || ''));
    return { ...this.snapshot };
  }

  /** 启动后延迟执行一次静默自动检测。 */
  public scheduleStartupCheck(delayMs = 15_000) {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      if (this.disposed) return;
      if (this.runtime.config.autoCheckUpdate === false) {
        this.runtime.logger.info('[updater] 已关闭启动自动检测更新，跳过');
        return;
      }
      if (!app.isPackaged && process.env.EPCP_DEV_UPDATE !== '1') {
        return;
      }
      this.checkForUpdates({ manual: false }).catch((err) => {
        this.runtime.logger.warn(`[updater] 启动静默检测失败：${err instanceof Error ? err.message : String(err)}`);
      });
    }, delayMs);
    if (typeof this.startupTimer.unref === 'function') this.startupTimer.unref();
  }

  /**
   * 检测在线更新（按自定义源 → 腾讯云加速源 → GitHub Releases 依次尝试）。
   */
  public async checkForUpdates(options: { manual?: boolean } = {}): Promise<UpdaterSnapshot> {
    const manual = Boolean(options.manual);

    if (this.snapshot.status === 'downloading') {
      return this.getState();
    }
    if (this.snapshot.status === 'downloaded') {
      if (manual) {
        this.updateSnapshot({
          lastManual: true,
          shouldPrompt: true,
          promptNonce: this.snapshot.promptNonce + 1
        });
      }
      return this.getState();
    }
    if (this.snapshot.status === 'checking') {
      return this.getState();
    }

    if (!app.isPackaged && process.env.EPCP_DEV_UPDATE !== '1') {
      this.updateSnapshot({
        status: 'unsupported',
        packaged: false,
        checkedAt: Date.now(),
        lastManual: manual,
        shouldPrompt: false,
        error: manual ? '当前为开发调试模式，仅打包安装后的桌面客户端支持在线自动更新' : ''
      });
      return this.getState();
    }

    // 显式允许开发调试模式下强制测试更新（配合 EPCP_DEV_UPDATE=1）
    if (!app.isPackaged && process.env.EPCP_DEV_UPDATE === '1') {
      (autoUpdater as unknown as { forceDevUpdateConfig: boolean }).forceDevUpdateConfig = true;
    }

    let candidates: UpdaterFeedInfo[] = [];
    try {
      const customFeedUrl = String(this.runtime.config.updateFeedUrl || '').trim();
      candidates = buildFeedCandidates(customFeedUrl) as UpdaterFeedInfo[];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateSnapshot({
        status: 'error',
        checkedAt: Date.now(),
        lastManual: manual,
        shouldPrompt: false,
        error: `自定义更新源无效：${msg}`
      });
      return this.getState();
    }

    this.updateSnapshot({
      status: 'checking',
      lastManual: manual,
      shouldPrompt: false,
      error: ''
    });

    this.isProbingFeeds = true;
    const attempted: UpdaterFeedInfo[] = [];
    let lastError: unknown = null;

    try {
      for (const feed of candidates) {
        attempted.push(feed);
        try {
          this.runtime.logger.info(`[updater] 尝试检测更新源：${feed.label} (${feed.url})`);
          autoUpdater.setFeedURL({
            provider: 'generic',
            url: feed.url
          });
          const result = await withTimeout(
            autoUpdater.checkForUpdates(),
            FEED_CHECK_TIMEOUT_MS,
            feed.label
          );
          const info = result?.updateInfo;
          const latestVersion = normalizeVersion(info?.version || '');
          const currentVersion = this.snapshot.currentVersion;
          const hasNewer = Boolean(latestVersion) && compareSemver(latestVersion, currentVersion) > 0;
          const releaseNotes = normalizeReleaseNotes(info?.releaseNotes);
          const releaseDate = String(info?.releaseDate || '');
          const ignoredVersion = normalizeVersion(String(this.runtime.config.ignoredUpdateVersion || ''));

          if (hasNewer) {
            const prompt = shouldPromptUpdate({
              currentVersion,
              latestVersion,
              ignoredVersion,
              manual
            });
            this.runtime.logger.info(
              `[updater] 发现新版本 v${latestVersion}（当前 v${currentVersion}，来源：${feed.label}，弹窗=${prompt}）`
            );
            this.updateSnapshot({
              status: 'available',
              latestVersion,
              releaseDate,
              releaseNotes,
              ignoredVersion,
              activeFeed: feed,
              progress: null,
              checkedAt: Date.now(),
              lastManual: manual,
              shouldPrompt: prompt,
              promptNonce: prompt ? this.snapshot.promptNonce + 1 : this.snapshot.promptNonce,
              error: ''
            });
          } else {
            this.runtime.logger.info(`[updater] 当前已是最新版本 v${currentVersion}（来源：${feed.label}）`);
            this.updateSnapshot({
              status: 'not-available',
              latestVersion: latestVersion || currentVersion,
              releaseDate,
              releaseNotes: '',
              activeFeed: feed,
              progress: null,
              checkedAt: Date.now(),
              lastManual: manual,
              shouldPrompt: false,
              error: ''
            });
          }
          return this.getState();
        } catch (err) {
          lastError = err;
          this.runtime.logger.warn(
            `[updater] 更新源 ${feed.label} 不可用：${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      const formattedError = formatUpdaterError(lastError, attempted);
      this.updateSnapshot({
        status: 'error',
        checkedAt: Date.now(),
        lastManual: manual,
        shouldPrompt: false,
        progress: null,
        error: formattedError
      });
      return this.getState();
    } finally {
      this.isProbingFeeds = false;
    }
  }

  /** 用户点击「立即下载」后触发后台下载安装包。 */
  public async downloadUpdate(): Promise<UpdaterSnapshot> {
    if (this.snapshot.status === 'downloading' || this.snapshot.status === 'downloaded') {
      return this.getState();
    }
    if (!app.isPackaged && process.env.EPCP_DEV_UPDATE !== '1') {
      throw new Error('开发调试模式下不支持下载安装包');
    }
    if (!this.snapshot.latestVersion || compareSemver(this.snapshot.latestVersion, this.snapshot.currentVersion) <= 0) {
      await this.checkForUpdates({ manual: true });
      if (this.snapshot.status !== 'available') {
        return this.getState();
      }
    }

    if (this.snapshot.activeFeed) {
      autoUpdater.setFeedURL({
        provider: 'generic',
        url: this.snapshot.activeFeed.url
      });
    }

    this.lastProgressEmitAt = 0;
    this.updateSnapshot({
      status: 'downloading',
      progress: {
        percent: 0,
        bytesPerSecond: 0,
        transferred: 0,
        total: 0
      },
      error: ''
    });

    try {
      await autoUpdater.downloadUpdate();
      return this.getState();
    } catch (err) {
      const formatted = formatUpdaterError(err, this.snapshot.activeFeed ? [this.snapshot.activeFeed] : []);
      this.runtime.logger.warn(`[updater] 下载安装包失败：${err instanceof Error ? err.message : String(err)}`);
      this.updateSnapshot({
        status: 'error',
        progress: null,
        error: formatted
      });
      return this.getState();
    }
  }

  /** 忽略指定版本（持久化写入配置，后续自动检测不再弹窗，但不拦手动检测）。 */
  public async ignoreVersion(version?: string): Promise<UpdaterSnapshot> {
    const target = normalizeVersion(version || this.snapshot.latestVersion);
    if (!target) return this.getState();
    await this.runtime.dispatch({
      op: 'updateConfig',
      args: { values: { ignoredUpdateVersion: target } }
    });
    this.updateSnapshot({
      ignoredVersion: target,
      shouldPrompt: false
    });
    return this.getState();
  }

  /** 清除已忽略的版本号。 */
  public async clearIgnoredVersion(): Promise<UpdaterSnapshot> {
    await this.runtime.dispatch({
      op: 'updateConfig',
      args: { values: { ignoredUpdateVersion: '' } }
    });
    this.updateSnapshot({
      ignoredVersion: ''
    });
    return this.getState();
  }

  /** 立即退出当前应用并静默覆盖安装新版本，安装完成后自动重启（绝不覆盖用户配置与数据）。 */
  public installNow(): { ok: boolean } {
    if (this.snapshot.status !== 'downloaded') {
      throw new Error('新版本安装包尚未下载完成');
    }
    if (this.isInstalling) {
      return { ok: true };
    }
    this.isInstalling = true;
    this.runtime.logger.info(
      `[updater] 准备静默覆盖安装 v${this.snapshot.latestVersion} 并自动重启（用户配置与数据库保持不变）`
    );

    setImmediate(() => {
      try {
        this.prepareQuitForUpdate();
      } catch (err) {
        this.runtime.logger.warn(
          `[updater] 安装前清理阶段出现告警：${err instanceof Error ? err.message : String(err)}`
        );
      }
      // isSilent = true（静默覆盖原安装目录）, isForceRunAfter = true（安装后自动重启）
      autoUpdater.quitAndInstall(true, true);
    });

    return { ok: true };
  }

  /** 浏览器打开 GitHub Releases 兜底下载页。 */
  public openReleasesPage(): { ok: boolean; url: string } {
    shell.openExternal(RELEASES_PAGE_URL);
    return { ok: true, url: RELEASES_PAGE_URL };
  }

  public dispose() {
    this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    autoUpdater.removeAllListeners('download-progress');
    autoUpdater.removeAllListeners('update-downloaded');
    autoUpdater.removeAllListeners('error');
  }
}
