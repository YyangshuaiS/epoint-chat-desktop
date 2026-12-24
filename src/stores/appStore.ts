import { create } from 'zustand';
import { invoke } from '../lib/ipc';

const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

export type NavTab = 'workbench' | 'messages' | 'oa' | 'reports' | 'audit' | 'settings';

export type SettingsSection =
  | 'model'
  | 'oa'
  | 'params'
  | 'patch'
  | 'projects'
  | 'agents'
  | 'bindings'
  | 'sensitive'
  | 'diagnostics'
  | 'update';

export interface ToastItem {
  id: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

export interface AppStatus {
  bridge?: { ok?: boolean; error?: string };
  sync?: { running?: boolean; lastSyncAt?: number; lastError?: string };
  msgCount?: number;
  lastSyncAt?: number;
  llm?: { available?: boolean; provider?: string; model?: string; pinned?: boolean };
  apiKey?: { configured: boolean; source: string; masked: string; encryptionAvailable: boolean };
  counts?: { open?: number; waiting?: number; snoozed?: number; done?: number; dismissed?: number; expired?: number };
  paths?: { dataDir?: string; db?: string };
}

interface AppState {
  tab: NavTab;
  settingsSection: SettingsSection;
  theme: 'dark' | 'light';
  navExpanded: boolean;
  status: AppStatus | null;
  syncProgress: { phase?: string; done?: number; total?: number; added?: number } | null;
  syncing: boolean;
  toasts: ToastItem[];
  setTab: (tab: NavTab) => void;
  setSettingsSection: (section: SettingsSection) => void;
  openSettingsSection: (section: SettingsSection) => void;
  toggleTheme: () => void;
  toggleNavExpanded: () => void;
  refreshStatus: () => Promise<void>;
  triggerSync: (incremental?: boolean) => Promise<void>;
  setSyncProgress: (progress: { phase?: string; done?: number; total?: number; added?: number } | null) => void;
  notify: (tone: ToastItem['tone'], text: string) => void;
  dismissToast: (id: string) => void;
}

const EPCP_THEME_KEY = 'epcp-theme';

function resolveInitialTheme(): 'dark' | 'light' {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(EPCP_THEME_KEY) : null;
    if (stored === 'light' || stored === 'dark') {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('dark', stored === 'dark');
      }
      return stored;
    }
  } catch {
    /* ignore storage errors */
  }
  return typeof document !== 'undefined' && !document.documentElement.classList.contains('dark')
    ? 'light'
    : 'dark';
}

export const useAppStore = create<AppState>((set, get) => ({
  tab: 'workbench',
  settingsSection: 'model',
  theme: resolveInitialTheme(),
  navExpanded: true,
  status: null,
  syncProgress: null,
  syncing: false,
  toasts: [],

  setTab: (tab) => set({ tab }),

  setSettingsSection: (settingsSection) => set({ settingsSection }),

  openSettingsSection: (settingsSection) => set({ tab: 'settings', settingsSection }),

  toggleNavExpanded: () => set((s) => ({ navExpanded: !s.navExpanded })),

  toggleTheme: () =>
    set((state) => {
      const next = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', next === 'dark');
      try {
        localStorage.setItem(EPCP_THEME_KEY, next);
      } catch {
        /* ignore storage errors */
      }
      return { theme: next };
    }),

  refreshStatus: async () => {
    try {
      const status = await invoke<AppStatus>('status');
      set({ status });
    } catch (error) {
      get().notify('error', `状态读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  },

  triggerSync: async (incremental = true) => {
    if (get().syncing) return;
    set({ syncing: true });
    try {
      const res = await invoke<{ added?: number; skipped?: boolean }>('sync', { incremental });
      if (res?.skipped) {
        get().notify('info', '同步正在进行中');
      } else {
        get().notify('success', `同步完成，新增 ${res?.added || 0} 条消息`);
      }
      await get().refreshStatus();
    } catch (error) {
      get().notify('error', `同步失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      set({ syncing: false, syncProgress: null });
    }
  },

  setSyncProgress: (progress) => set({ syncProgress: progress }),

  notify: (tone, text) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((s) => {
      const dropped = s.toasts.length >= 4 ? s.toasts.slice(0, s.toasts.length - 3) : [];
      for (const old of dropped) {
        const t = toastTimers.get(old.id);
        if (t !== undefined) {
          clearTimeout(t);
          toastTimers.delete(old.id);
        }
      }
      return { toasts: [...s.toasts.slice(-3), { id, tone, text }] };
    });
    const timer = setTimeout(() => {
      toastTimers.delete(id);
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4000);
    toastTimers.set(id, timer);
  },

  dismissToast: (id) => {
    const t = toastTimers.get(id);
    if (t !== undefined) {
      clearTimeout(t);
      toastTimers.delete(id);
    }
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  }
}));
