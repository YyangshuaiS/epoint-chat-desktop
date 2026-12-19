import { create } from 'zustand';
import { invoke } from '../lib/ipc';

export type QueueFilter = 'all' | 'actionable' | 'investigating' | 'private' | 'group';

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
  search: string;
  items: TodoItem[];
  loadingList: boolean;
  selectedId: string;
  detail: TodoDetail | null;
  loadingDetail: boolean;
  inspectorOpen: boolean;
  inspectorTab: 'conclusion' | 'code';
  draftTexts: Record<string, string>;
  investPhases: Record<string, { round: number; phase: string; detail: string }>;
  debounces: Record<string, { fireAt: number; delaySec: number }>;
  busyOp: string;
  setFilter: (filter: QueueFilter) => void;
  setSearch: (search: string) => void;
  setInspectorOpen: (open: boolean) => void;
  setInspectorTab: (tab: 'conclusion' | 'code') => void;
  setDraftText: (todoId: string, text: string) => void;
  setInvestPhase: (todoId: string, info: { round: number; phase: string; detail: string }) => void;
  setDebounce: (todoId: string, info: { fireAt: number; delaySec: number }) => void;
  flushDebounce: (todoId: string) => Promise<void>;
  togglePin: (todoId: string, pinned: boolean) => Promise<void>;
  setDueAt: (todoId: string, dueAt: number) => Promise<void>;
  loadList: () => Promise<void>;
  selectTodo: (todoId: string) => Promise<void>;
  scanNow: () => Promise<{
    candidates?: number;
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
  search: '',
  items: [],
  loadingList: false,
  selectedId: '',
  detail: null,
  loadingDetail: false,
  inspectorOpen: true,
  inspectorTab: 'conclusion',
  draftTexts: {},
  investPhases: {},
  debounces: {},
  busyOp: '',

  setFilter: (filter) => set({ filter }),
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
    await invoke('invest.flushDebounce', { todoId });
    await get().loadList();
  },
  togglePin: async (todoId, pinned) => {
    await invoke('todo.setPin', { todoId, pinned });
    await get().loadList();
  },
  setDueAt: async (todoId, dueAt) => {
    await invoke('todo.setDue', { todoId, dueAt });
    await get().loadList();
  },

  loadList: async () => {
    set({ loadingList: true });
    try {
      const res = await invoke<TodoItem[] | { items?: TodoItem[] }>('listTodos', { status: 'open', limit: 150 });
      const items = Array.isArray(res) ? res : (res?.items || []);
      set({ items });
      const current = get().selectedId;
      if (current && items.some((x) => x.id === current)) {
        await get().selectTodo(current);
      } else if (items.length && !current) {
        await get().selectTodo(items[0].id);
      } else if (!items.length) {
        set({ selectedId: '', detail: null });
      }
    } finally {
      set({ loadingList: false });
    }
  },

  selectTodo: async (todoId) => {
    if (!todoId) return;
    set({ selectedId: todoId, loadingDetail: true });
    try {
      const detail = await invoke<TodoDetail>('openTodo', { todoId });
      set((s) => {
        const nextTexts = { ...s.draftTexts };
        if (detail?.draft && nextTexts[todoId] === undefined) {
          nextTexts[todoId] = detail.draft.replyText || detail.draft.content || '';
        }
        return { detail, draftTexts: nextTexts };
      });
    } finally {
      set({ loadingDetail: false });
    }
  },

  scanNow: async () => {
    set({ busyOp: 'scan' });
    try {
      const res = await invoke<any>('scanTodos', { immediate: true });
      await get().loadList();
      return res || {};
    } finally {
      set({ busyOp: '' });
    }
  },

  reviewAllResolutions: async () => {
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
    const todoId = get().selectedId;
    if (!todoId) return;
    set({ busyOp: 'investigate' });
    try {
      await invoke('startInvestigation', { todoId, reset });
      await get().loadList();
    } finally {
      set({ busyOp: '' });
    }
  },

  stopInvestigation: async () => {
    const todoId = get().selectedId;
    if (!todoId) return;
    set({ busyOp: 'investigate' });
    try {
      await invoke('stopInvestigation', { todoId });
      await get().selectTodo(todoId);
    } finally {
      set({ busyOp: '' });
    }
  },

  toggleSendMode: async () => {
    const current = get().detail?.investigation?.sendMode || 'auto';
    const next = current === 'auto' ? 'confirm' : 'auto';
    await invoke('updateConfig', { values: { investFollowupSendMode: next } });
    if (get().selectedId) await get().selectTodo(get().selectedId);
  },

  createManualDraft: async () => {
    const todoId = get().selectedId;
    if (!todoId) return;
    set({ busyOp: 'draft' });
    try {
      const text = get().draftTexts[todoId] || '';
      await invoke('manualDraft', { todoId, replyText: text });
      await get().selectTodo(todoId);
    } finally {
      set({ busyOp: '' });
    }
  },

  saveDraft: async () => {
    const detail = get().detail;
    const todoId = get().selectedId;
    if (!detail?.draft || !todoId) return;
    set({ busyOp: 'save' });
    try {
      const text = get().draftTexts[todoId] ?? '';
      await invoke('updateDraft', { draftId: detail.draft.id, replyText: text });
      await get().selectTodo(todoId);
    } finally {
      set({ busyOp: '' });
    }
  },

  sendDraft: async (opts = {}) => {
    const detail = get().detail;
    const todoId = get().selectedId;
    if (!detail?.draft || !todoId) return null;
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
    const target = todoId || get().selectedId;
    if (!target) return;
    set({ busyOp: 'complete' });
    try {
      await invoke('completeTodo', { todoId: target });
      if (get().selectedId === target) set({ selectedId: '', detail: null });
      await get().loadList();
    } finally {
      set({ busyOp: '' });
    }
  },

  dismissTodo: async (todoId, scope = 'todo') => {
    set({ busyOp: 'dismiss' });
    try {
      await invoke('dismissTodo', { todoId, scope });
      if (get().selectedId === todoId) set({ selectedId: '', detail: null });
      await get().loadList();
    } finally {
      set({ busyOp: '' });
    }
  },

  clearSuspected: async (todoId) => {
    await invoke('clearSuspectedResolved', { todoId });
    await get().loadList();
  },

  reviewSingleResolution: async (todoId) => {
    set({ busyOp: 'review' });
    try {
      const res = await invoke('reviewResolution', { todoId });
      await get().loadList();
      return res;
    } finally {
      set({ busyOp: '' });
    }
  }
}));
