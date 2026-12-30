import { create } from 'zustand';
import { invoke } from '../lib/ipc';
import type { OaAutoLog, OaMessage, OaRule, OaSchedule, OaStatus, OaWidgetState } from '../features/oa/oaUi';

export type OaStatusFilter = 'pending' | 'done' | 'filtered' | 'all';

export interface OaFilters {
  typeName: string;
  status: OaStatusFilter;
  keyword: string;
}

interface OaStoreState {
  status: OaStatus | null;
  messages: OaMessage[];
  groupedMessages: OaMessage[];
  total: number;
  widgetState: OaWidgetState | null;
  rules: OaRule[];
  autoLogs: OaAutoLog[];
  autoLogTotal: number;
  schedules: OaSchedule[];
  scheduleTotal: number;
  /** getSettings 中的 OA 相关运行配置（用于展示自动办理当前模式）。 */
  config: Record<string, any>;
  selectedGuid: string;
  filters: OaFilters;
  loading: boolean;
  syncing: boolean;
  triaging: boolean;
  autoRunning: boolean;
  lastError: string;
  setFilters: (patch: Partial<OaFilters>) => void;
  selectMessage: (guid: string) => void;
  loadStatus: () => Promise<OaStatus | null>;
  loadMessages: () => Promise<void>;
  loadRules: () => Promise<void>;
  loadAutoLogs: () => Promise<void>;
  loadSchedules: () => Promise<void>;
  loadWidgetState: () => Promise<OaWidgetState | null>;
  loadConfig: () => Promise<void>;
  loadAll: () => Promise<void>;
  refreshFromEvent: () => Promise<void>;
  syncAndTriage: () => Promise<{ sync: any; triage: any }>;
  updateVerdict: (
    messageGuid: string,
    action: string,
    options?: { priority?: string; remember?: boolean }
  ) => Promise<any>;
  saveRule: (input: {
    kind: string;
    pattern: string;
    targetPriority?: string;
    note?: string;
    enabled?: boolean;
  }) => Promise<any>;
  deleteRule: (id: string) => Promise<any>;
  bulkCleanup: (mode: string, olderThanHours?: number) => Promise<any>;
  runAutoHandle: (limit?: number, options?: { forceDryRun?: boolean }) => Promise<any>;
  openWidget: () => Promise<OaWidgetState>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useOaStore = create<OaStoreState>((set, get) => ({
  status: null,
  messages: [],
  groupedMessages: [],
  total: 0,
  widgetState: null,
  rules: [],
  autoLogs: [],
  autoLogTotal: 0,
  schedules: [],
  scheduleTotal: 0,
  config: {},
  selectedGuid: '',
  filters: { typeName: '', status: 'pending', keyword: '' },
  loading: false,
  syncing: false,
  triaging: false,
  autoRunning: false,
  lastError: '',

  setFilters: (patch) => set((state) => ({ filters: { ...state.filters, ...patch } })),
  selectMessage: (guid) => set({ selectedGuid: guid }),

  loadStatus: async () => {
    try {
      const status = await invoke<OaStatus>('oaStatus');
      set({ status, lastError: '' });
      return status;
    } catch (error) {
      set({ lastError: errorText(error) });
      return null;
    }
  },

  loadMessages: async () => {
    try {
      const [groupedRes, flatRes] = await Promise.all([
        invoke<{ items: OaMessage[]; total: number }>('oaListMessages', {
          limit: 200,
          groupByTemplate: true
        }),
        invoke<{ items: OaMessage[]; total: number }>('oaListMessages', {
          limit: 200,
          groupByTemplate: false
        })
      ]);
      set({
        groupedMessages: groupedRes?.items || [],
        messages: flatRes?.items || [],
        total: Number(flatRes?.total || groupedRes?.total || 0)
      });
    } catch (error) {
      set({ lastError: errorText(error) });
    }
  },

  loadRules: async () => {
    try {
      const list = await invoke<OaRule[]>('oaListRules');
      set({ rules: Array.isArray(list) ? list : [] });
    } catch (error) {
      set({ lastError: errorText(error) });
    }
  },

  loadAutoLogs: async () => {
    try {
      const res = await invoke<{ items: OaAutoLog[]; total: number }>('oaListAutoLogs', { limit: 100 });
      set({ autoLogs: res?.items || [], autoLogTotal: Number(res?.total || 0) });
    } catch (error) {
      set({ lastError: errorText(error) });
    }
  },

  loadSchedules: async () => {
    try {
      const res = await invoke<{ items: OaSchedule[]; total: number }>('oaListSchedules', { limit: 100 });
      set({ schedules: res?.items || [], scheduleTotal: Number(res?.total || 0) });
    } catch (error) {
      set({ lastError: errorText(error) });
    }
  },

  loadWidgetState: async () => {
    try {
      const state = await invoke<OaWidgetState>('oaWidget.getState');
      set({ widgetState: state });
      return state;
    } catch {
      set({ widgetState: null });
      return null;
    }
  },

  loadConfig: async () => {
    try {
      const res = await invoke<{ values?: Record<string, any> }>('getSettings');
      set({ config: res?.values || {} });
    } catch {
      /* 配置读取失败不影响主流程 */
    }
  },

  loadAll: async () => {
    set({ loading: true });
    try {
      const { loadStatus, loadMessages, loadRules, loadAutoLogs, loadSchedules, loadWidgetState, loadConfig } = get();
      await Promise.all([
        loadStatus(),
        loadMessages(),
        loadRules(),
        loadAutoLogs(),
        loadSchedules(),
        loadWidgetState(),
        loadConfig()
      ]);
    } finally {
      set({ loading: false });
    }
  },

  refreshFromEvent: async () => {
    const { loadStatus, loadMessages, loadSchedules, loadWidgetState } = get();
    await Promise.all([loadStatus(), loadMessages(), loadSchedules(), loadWidgetState()]);
  },

  syncAndTriage: async () => {
    if (get().syncing) return { sync: { skipped: true, reason: 'already-running' }, triage: null };
    set({ syncing: true });
    try {
      let sync: any = null;
      try {
        sync = await invoke('oaSync', { force: true });
      } catch (error) {
        sync = { error: errorText(error) };
      }
      set({ triaging: true });
      const MAX_TRIAGE_ROUNDS = 10;
      let totalProcessed = 0;
      let totalAiCalls = 0;
      let totalFallback = 0;
      let totalMailDetailsFetched = 0;
      let remaining = 0;
      let rounds = 0;
      let triage: any = null;

      for (let round = 0; round < MAX_TRIAGE_ROUNDS; round += 1) {
        let step: any = null;
        try {
          step = await invoke('oaTriage', { limit: 50, allowWhenDisabled: true });
        } catch (error) {
          triage = rounds > 0
            ? {
                skipped: false,
                processed: totalProcessed,
                aiCalls: totalAiCalls,
                fallback: totalFallback,
                mailDetailsFetched: totalMailDetailsFetched,
                remaining,
                rounds,
                error: errorText(error)
              }
            : { error: errorText(error) };
          break;
        }
        if (step?.skipped) {
          triage = rounds > 0
            ? {
                skipped: false,
                processed: totalProcessed,
                aiCalls: totalAiCalls,
                fallback: totalFallback,
                mailDetailsFetched: totalMailDetailsFetched,
                remaining,
                rounds
              }
            : step;
          break;
        }
        rounds += 1;
        const processed = Number(step?.processed || 0);
        const fetched = Number(step?.mailDetailsFetched || 0);
        totalProcessed += processed;
        totalAiCalls += Number(step?.aiCalls || 0);
        totalFallback += Number(step?.fallback || 0);
        totalMailDetailsFetched += fetched;
        remaining = Number(step?.remaining || 0);
        triage = {
          skipped: false,
          processed: totalProcessed,
          aiCalls: totalAiCalls,
          fallback: totalFallback,
          mailDetailsFetched: totalMailDetailsFetched,
          remaining,
          rounds
        };
        await Promise.all([get().loadStatus(), get().loadMessages(), get().loadSchedules()]);
        if (remaining <= 0 || (processed === 0 && fetched === 0)) {
          break;
        }
      }

      if (rounds === 0) {
        await Promise.all([get().loadStatus(), get().loadMessages(), get().loadSchedules()]);
      }
      return { sync, triage };
    } finally {
      set({ syncing: false, triaging: false });
    }
  },

  updateVerdict: async (messageGuid, action, options = {}) => {
    const res = await invoke('oaUpdateVerdict', { messageGuid, action, ...options });
    await Promise.all([get().loadMessages(), get().loadRules(), get().loadSchedules(), get().loadStatus()]);
    return res;
  },

  saveRule: async (input) => {
    const res = await invoke('oaSaveRule', { rule: input });
    await Promise.all([get().loadRules(), get().loadMessages(), get().loadSchedules(), get().loadStatus()]);
    return res;
  },

  deleteRule: async (id) => {
    const res = await invoke('oaDeleteRule', { id });
    await Promise.all([get().loadRules(), get().loadMessages(), get().loadSchedules(), get().loadStatus()]);
    return res;
  },

  bulkCleanup: async (mode, olderThanHours = 24) => {
    const res = await invoke('oaBulkCleanup', { mode, olderThanHours });
    await Promise.all([get().loadMessages(), get().loadStatus()]);
    return res;
  },

  runAutoHandle: async (limit = 50, options = {}) => {
    if (get().autoRunning) return null;
    set({ autoRunning: true });
    try {
      const res = await invoke('oaRunAutoHandle', { limit, forceDryRun: Boolean(options?.forceDryRun) });
      await Promise.all([get().loadAutoLogs(), get().loadMessages(), get().loadSchedules()]);
      return res;
    } finally {
      set({ autoRunning: false });
    }
  },

  openWidget: async () => {
    const state = await invoke<OaWidgetState>('oaWidget.show');
    set({ widgetState: state });
    return state;
  }
}));
