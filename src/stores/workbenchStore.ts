import { create } from 'zustand';
import { invoke } from '../lib/ipc';
import { useAppStore } from './appStore';

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type QueueFilter = 'all' | 'actionable' | 'investigating' | 'private' | 'group';
export type SortMode = 'recent' | 'queue';

const SORT_STORAGE_KEY = 'workbench.sortMode';

function loadSavedSortMode(): SortMode {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SORT_STORAGE_KEY) : '';
    return raw === 'queue' ? 'queue' : 'recent';
  } catch {
    return 'recent';
  }
}

export interface TodoItem {
  id: string;
  title: string;
  summary: string;
  conversationId: string;
  conversationTitle: string;
  conversationType: number;
  project?: string;
  projectId?: string;
  projectName?: string;
  projectSource?: string;
  projectMember?: string;
  category: string;
  priority: string;
  status: string;
  version: number;
  investStatus?: string;
  round?: number;
  suspectedResolvedAt?: number;
  lastActivityAt: number;
  needsActionSince: number;
  pinned?: boolean;
  dueAt?: number;
  messageCount?: number;
  sourceCount?: number;
  analysisStatus?: string;
  notificationStatus?: number;
}

export interface TodoDetail {
  todo: TodoItem;
  messages: Array<{
    uid?: string;
    messageUid?: string;
    senderName: string;
    direction: number;
    text: string;
    sentTime: number;
    relation: string;
  }>;
  events: Array<{ id: string; type: string; payload: any; createdAt: number }>;
  draft: {
    id: string;
    caseId: string;
    replyText: string;
    content: string;
    mode: string;
    status: string;
    version: number;
    basedOnVersion: number;
    internalSummary: string[];
    evidence: Array<{ relative: string; line: number; text: string }>;
    missing: string[];
  } | null;
  investigation: {
    caseId: string;
    investStatus: string;
    round: number;
    sendMode: 'auto' | 'confirm';
    awaitingSince: number;
    lastReplyAt: number;
    conclusion: {
      problem?: string;
      cause?: string;
      solution?: string;
      evidence?: string[];
      confidence?: number;
      suggestedReply?: string;
    } | null;
    turns: Array<{
      round: number;
      verdict: string;
      followupText: string;
      missing: string[];
      evidenceCount: number;
      error: string;
      createdAt: number;
    }>;
  } | null;
}

interface WorkbenchState {
  filter: QueueFilter;
  sortMode: SortMode;
  search: string;
  items: TodoItem[];
  loadingList: boolean;
  listReqSeq: number;
  selectedId: string;
  detail: TodoDetail | null;
  loadingDetail: boolean;
  detailReqSeq: number;
  inspectorOpen: boolean;
  inspectorTab: 'conclusion' | 'code';
  draftTexts: Record<string, string>;
  investPhases: Record<string, { round: number; phase: string; detail: string }>;
  debounces: Record<string, { fireAt: number; delaySec: number }>;
  busyOp: string;
  stoppingInvestigation: boolean;
  setFilter: (filter: QueueFilter) => void;
  setSortMode: (sortMode: SortMode) => Promise<void>;
  setSearch: (search: string) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: 'conclusion' | 'code') => void;
  setDraftText: (todoId: string, text: string) => void;
  setInvestPhase: (todoId: string, info: { round: number; phase: string; detail: string }) => void;
  setDebounce: (todoId: string, info: { fireAt: number; delaySec: number }) => void;
  flushDebounce: (todoId: string) => Promise<void>;
  togglePin: (todoId: string, pinned: boolean) => Promise<void>;
  setDueAt: (todoId: string, dueAt: number) => Promise<boolean>;
  loadList: () => Promise<void>;
  selectTodo: (todoId: string) => Promise<void>;
  scanNow: () => Promise<{
    synced?: number;
    candidates?: number;
    requeued?: number;
    created?: number;
    merged?: number;
    resolved?: number;
    attention?: number;
    expired?: number;
    errors?: string[];
  }>;
  reviewAllResolutions: () => Promise<{ resolved?: number; suspected?: number }>;
  startInvestigation: (reset?: boolean) => Promise<void>;
  stopInvestigation: () => Promise<void>;
  toggleSendMode: () => Promise<void>;
  createManualDraft: () => Promise<void>;
  saveDraft: () => Promise<void>;
  sendDraft: (opts?: { acceptStale?: boolean; forceLong?: boolean }) => Promise<any>;
  completeTodo: (todoId?: string) => Promise<void>;
  dismissTodo: (todoId: string, scope?: 'todo' | 'conversation') => Promise<void>;
  clearSuspected: (todoId: string) => Promise<void>;
  reviewSingleResolution: (todoId: string) => Promise<any>;
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  filter: 'all',
  sortMode: loadSavedSortMode(),
  search: '',
  items: [],
  loadingList: false,
  listReqSeq: 0,
  selectedId: '',
  detail: null,
  loadingDetail: false,
  detailReqSeq: 0,
  inspectorOpen: true,
  inspectorTab: 'conclusion',
  draftTexts: {},
  investPhases: {},
  debounces: {},
  busyOp: '',
  stoppingInvestigation: false,

  setFilter: (filter) => set({ filter }),
  setSortMode: async (sortMode) => {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(SORT_STORAGE_KEY, sortMode);
    } catch {
      /* ignore */
    }
    set({ sortMode });
    await get().loadList();
  },
  setSearch: (search) => set({ search }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setDraftText: (todoId, text) =>
    set((s) => ({ draftTexts: { ...s.draftTexts, [todoId]: text } })),
  setInvestPhase: (todoId, info) =>
    set((s) => ({ investPhases: { ...s.investPhases, [todoId]: info } })),
  setDebounce: (todoId, info) =>
    set((s) => ({ debounces: { ...s.debounces, [todoId]: info } })),
  flushDebounce: async (todoId) => {
    try {
      await invoke('invest.flushDebounce', { todoId });
      await get().loadList();
    } catch (error) {
      useAppStore.getState().notify('error', `立即触发排查失败：${errMsg(error)}`);
    }
  },
  togglePin: async (todoId, pinned) => {
    try {
      await invoke('todo.setPin', { todoId, pinned });
      await get().loadList();
    } catch (error) {
      useAppStore.getState().notify('error', `更新置顶状态失败：${errMsg(error)}`);
    }
  },
  setDueAt: async (todoId, dueAt) => {
    try {
      await invoke('todo.setDue', { todoId, dueAt });
      await get().loadList();
      return true;
    } catch (error) {
      useAppStore.getState().notify('error', `更新截止时间失败：${errMsg(error)}`);
      return false;
    }
  },

  loadList: async () => {
    const seq = get().listReqSeq + 1;
    set({ loadingList: true, listReqSeq: seq });
    try {
      const res = await invoke<TodoItem[] | { items?: TodoItem[] }>('listTodos', {
        status: 'open',
        limit: 150,
        sort: get().sortMode
      });
      // 丢弃过期异步响应，防止慢返回的旧列表覆写最新状态
      if (get().listReqSeq !== seq) return;
      const items = Array.isArray(res) ? res : (res?.items || []);
      set({ items });
      const current = get().selectedId;
      if (current && items.some((x) => x.id === current)) {
        await get().selectTodo(current);
      } else if (items.length) {
        // 原选中项已移出队列或尚无选中时，统一回退到新列表首项，避免右侧滞留过期详情
        await get().selectTodo(items[0].id);
      } else {
        set({ selectedId: '', detail: null });
      }
    } catch (error) {
      if (get().listReqSeq === seq) {
        useAppStore.getState().notify('error', `加载事项列表失败：${errMsg(error)}`);
      }
    } finally {
      if (get().listReqSeq === seq) {
        set({ loadingList: false });
      }
    }
  },

  selectTodo: async (todoId) => {
    if (!todoId) return;
    const seq = get().detailReqSeq + 1;
    set({ selectedId: todoId, loadingDetail: true, detailReqSeq: seq });
    try {
      const detail = await invoke<TodoDetail>('openTodo', { todoId });
      // 丢弃过期异步响应，防止慢返回的旧事项覆写当前选中事项详情
      if (get().detailReqSeq !== seq || get().selectedId !== todoId) return;
      set((s) => {
        const nextTexts = { ...s.draftTexts };
        if (detail?.draft && nextTexts[todoId] === undefined) {
          nextTexts[todoId] = detail.draft.replyText || detail.draft.content || '';
        }
        return { detail, draftTexts: nextTexts };
      });
    } catch (error) {
      if (get().detailReqSeq === seq) {
        useAppStore.getState().notify('error', `加载事项详情失败：${errMsg(error)}`);
      }
    } finally {
      if (get().detailReqSeq === seq) {
        set({ loadingDetail: false });
      }
    }
  },

  scanNow: async () => {
    if (get().busyOp) return {};
    set({ busyOp: 'scan' });
    try {
      const res = await invoke<any>('scanTodos', { immediate: true, syncFirst: true });
      await get().loadList();
      return res || {};
    } finally {
      set({ busyOp: '' });
    }
  },

  reviewAllResolutions: async () => {
    if (get().busyOp) return {};
    set({ busyOp: 'reviewAll' });
    try {
      const res = await invoke<{ resolved?: number; suspected?: number }>('reviewResolutions', { limit: 15, force: true });
      await get().loadList();
      return res || {};
    } finally {
      set({ busyOp: '' });
    }
  },

  startInvestigation: async (reset = false) => {
    if (get().busyOp || get().stoppingInvestigation) return;
    const todoId = get().selectedId;
    if (!todoId) return;
    set({ busyOp: 'investigate' });
    try {
      await invoke('startInvestigation', { todoId, reset });
      await get().loadList();
    } catch (error) {
      useAppStore.getState().notify('error', `启动排查失败：${errMsg(error)}`);
    } finally {
      set({ busyOp: '' });
    }
  },

  stopInvestigation: async () => {
    const { busyOp, stoppingInvestigation, selectedId: todoId } = get();
    if (stoppingInvestigation || (busyOp && busyOp !== 'investigate')) return;
    if (!todoId) return;
    set({ stoppingInvestigation: true });
    try {
      await invoke('stopInvestigation', { todoId });
      await get().selectTodo(todoId);
    } catch (error) {
      useAppStore.getState().notify('error', `停止排查失败：${errMsg(error)}`);
    } finally {
      set({ stoppingInvestigation: false });
    }
  },

  toggleSendMode: async () => {
    const current = get().detail?.investigation?.sendMode || 'auto';
    const next = current === 'auto' ? 'confirm' : 'auto';
    try {
      await invoke('updateConfig', { values: { investFollowupSendMode: next } });
      if (get().selectedId) await get().selectTodo(get().selectedId);
    } catch (error) {
      useAppStore.getState().notify('error', `切换追问发送模式失败：${errMsg(error)}`);
    }
  },

  createManualDraft: async () => {
    if (get().busyOp) return;
    const todoId = get().selectedId;
    if (!todoId) return;
    set({ busyOp: 'draft' });
    try {
      const text = get().draftTexts[todoId] || '';
      await invoke('manualDraft', { todoId, replyText: text });
      await get().selectTodo(todoId);
    } catch (error) {
      useAppStore.getState().notify('error', `创建草稿失败：${errMsg(error)}`);
    } finally {
      set({ busyOp: '' });
    }
  },

  saveDraft: async () => {
    if (get().busyOp) return;
    const detail = get().detail;
    const todoId = get().selectedId;
    if (!detail?.draft || !todoId || detail.todo?.id !== todoId) return;
    set({ busyOp: 'save' });
    try {
      const text = get().draftTexts[todoId] ?? '';
      await invoke('updateDraft', { draftId: detail.draft.id, replyText: text });
      await get().selectTodo(todoId);
    } catch (error) {
      useAppStore.getState().notify('error', `保存草稿失败：${errMsg(error)}`);
    } finally {
      set({ busyOp: '' });
    }
  },

  sendDraft: async (opts = {}) => {
    if (get().busyOp) return null;
    const detail = get().detail;
    const todoId = get().selectedId;
    // 强校验 detail 与当前选中项一致，杜绝跨会话错发
    if (!detail?.draft || !todoId || detail.todo?.id !== todoId) return null;
    set({ busyOp: 'send' });
    try {
      const currentText = get().draftTexts[todoId] ?? detail.draft.replyText ?? '';
      let draftVersion = detail.draft.version;
      if (currentText !== (detail.draft.replyText || '')) {
        const updated = await invoke<{ version: number }>('updateDraft', {
          draftId: detail.draft.id,
          replyText: currentText
        });
        if (updated?.version) draftVersion = updated.version;
      }
      const res = await invoke('sendDraft', {
        draftId: detail.draft.id,
        confirm: true,
        basedOnVersion: draftVersion,
        acceptStale: Boolean(opts.acceptStale),
        forceLong: Boolean(opts.forceLong)
      });
      await get().loadList();
      return res;
    } finally {
      set({ busyOp: '' });
    }
  },

  completeTodo: async (todoId) => {
    if (get().busyOp) return;
    const target = todoId || get().selectedId;
    if (!target) return;
    set({ busyOp: 'complete' });
    try {
      await invoke('completeTodo', { todoId: target });
      if (get().selectedId === target) set({ selectedId: '', detail: null });
      await get().loadList();
    } catch (error) {
      useAppStore.getState().notify('error', `标记完成失败：${errMsg(error)}`);
    } finally {
      set({ busyOp: '' });
    }
  },

  dismissTodo: async (todoId, scope = 'todo') => {
    if (get().busyOp) return;
    set({ busyOp: 'dismiss' });
    try {
      await invoke('dismissTodo', { todoId, scope });
      if (get().selectedId === todoId) set({ selectedId: '', detail: null });
      await get().loadList();
    } catch (error) {
      useAppStore.getState().notify('error', `忽略事项失败：${errMsg(error)}`);
    } finally {
      set({ busyOp: '' });
    }
  },

  clearSuspected: async (todoId) => {
    try {
      await invoke('clearSuspectedResolved', { todoId });
      await get().loadList();
    } catch (error) {
      useAppStore.getState().notify('error', `清除疑似已解决标记失败：${errMsg(error)}`);
    }
  },

  reviewSingleResolution: async (todoId) => {
    if (get().busyOp) return null;
    set({ busyOp: 'review' });
    try {
      const res = await invoke('reviewResolution', { todoId });
      await get().loadList();
      return res;
    } catch (error) {
      useAppStore.getState().notify('error', `检查解决状态失败：${errMsg(error)}`);
      return null;
    } finally {
      set({ busyOp: '' });
    }
  }
}));
