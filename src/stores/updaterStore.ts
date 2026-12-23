import { create } from 'zustand';
import { invoke } from '../lib/ipc';
import { useAppStore } from './appStore';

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

export interface UpdaterStateSnapshot {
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

interface UpdaterStore {
  info: UpdaterStateSnapshot | null;
  modalOpen: boolean;
  lastPromptNonce: number;
  busy: boolean;
  loadState: () => Promise<void>;
  applyRemoteState: (snapshot: UpdaterStateSnapshot) => void;
  openModal: () => void;
  closeModal: () => void;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  startDownload: () => Promise<void>;
  ignoreCurrentVersion: () => Promise<void>;
  clearIgnored: () => Promise<void>;
  installNow: () => Promise<void>;
  openReleases: () => Promise<void>;
}

export const useUpdaterStore = create<UpdaterStore>((set, get) => ({
  info: null,
  modalOpen: false,
  lastPromptNonce: 0,
  busy: false,

  loadState: async () => {
    try {
      const info = await invoke<UpdaterStateSnapshot>('updater.getState');
      if (!info) return;
      const shouldOpen = Boolean(info.shouldPrompt && info.promptNonce > get().lastPromptNonce);
      set({
        info,
        modalOpen: shouldOpen ? true : get().modalOpen,
        lastPromptNonce: shouldOpen ? info.promptNonce : get().lastPromptNonce
      });
    } catch {
      /* 初始化前忽略 */
    }
  },

  applyRemoteState: (snapshot) => {
    if (!snapshot) return;
    const prevNonce = get().lastPromptNonce;
    const shouldOpen = Boolean(snapshot.shouldPrompt && snapshot.promptNonce > prevNonce);
    set({
      info: snapshot,
      modalOpen: shouldOpen ? true : get().modalOpen,
      lastPromptNonce: shouldOpen ? snapshot.promptNonce : prevNonce
    });
  },

  openModal: () => set({ modalOpen: true }),
  closeModal: () => set({ modalOpen: false }),

  checkForUpdates: async (manual = true) => {
    if (get().busy) return;
    set({ busy: true });
    const notify = useAppStore.getState().notify;
    try {
      const info = await invoke<UpdaterStateSnapshot>('updater.check', { manual });
      if (info) {
        get().applyRemoteState(info);
        if (manual) {
          if (info.status === 'available' || info.status === 'downloaded') {
            set({ modalOpen: true, lastPromptNonce: Math.max(get().lastPromptNonce, info.promptNonce) });
          } else if (info.status === 'not-available') {
            notify('success', `当前已是最新版本 v${info.currentVersion}`);
          } else if (info.status === 'unsupported') {
            notify('info', info.error || '开发调试模式下不支持在线更新');
          } else if (info.status === 'error') {
            notify('error', info.error || '检查更新失败');
          }
        }
      }
    } catch (error) {
      if (manual) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    } finally {
      set({ busy: false });
    }
  },

  startDownload: async () => {
    const notify = useAppStore.getState().notify;
    try {
      const info = await invoke<UpdaterStateSnapshot>('updater.download');
      if (info) {
        get().applyRemoteState(info);
        if (info.status === 'error' && info.error) {
          notify('error', info.error);
        }
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  },

  ignoreCurrentVersion: async () => {
    const notify = useAppStore.getState().notify;
    const version = get().info?.latestVersion;
    try {
      const info = await invoke<UpdaterStateSnapshot>('updater.ignore', version ? { version } : {});
      if (info) {
        set({ info, modalOpen: false });
      } else {
        set({ modalOpen: false });
      }
      if (version) {
        notify('info', `已忽略 v${version} 的自动提醒，后续仍可在系统设置中手动检测`);
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  },

  clearIgnored: async () => {
    const notify = useAppStore.getState().notify;
    try {
      const info = await invoke<UpdaterStateSnapshot>('updater.clearIgnored');
      if (info) set({ info });
      notify('success', '已恢复该版本的更新提醒');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  },

  installNow: async () => {
    const notify = useAppStore.getState().notify;
    try {
      notify('info', '正在退出并静默覆盖安装新版本，安装完成后将自动重启…');
      await invoke('updater.install');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  },

  openReleases: async () => {
    try {
      await invoke('updater.openReleases');
    } catch {
      /* ignore */
    }
  }
}));
