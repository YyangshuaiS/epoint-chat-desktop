import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  AtSign,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Info,
  Link2,
  Monitor,
  Moon,
  PanelRight,
  Pin,
  RefreshCw,
  Shield,
  Sun,
  X,
  Zap
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { invoke, subscribeEvents } from '@/lib/ipc';
import { cn } from '@/lib/utils';
import type { TodoItem } from '@/stores/workbenchStore';
import {
  type OaAutoLog,
  type OaMailGroupData,
  type OaMessage,
  type OaWidgetState,
  autoLogStatusLabel,
  formatDdl,
  fmtOaShortTime,
  isActiveOaMessage,
  isAutoLogDryRun,
  isFilteredOaMessage,
  isMailReadTracking,
  mailTypeLabel
} from './oaUi';
import { OaMailGroupDetail } from './widget/OaMailGroupDetail';
import { WidgetFeedSkeleton } from './widget/WidgetSkeletons';
import { WorkbenchTodoFeed, isActionableTodo } from './widget/WorkbenchTodoFeed';

type WidgetTab = 'oa' | 'workbench';
type WidgetTheme = 'light' | 'dark';
type DrawerKey = 'auto' | 'filtered' | null;
type PriorityTier = 'P0' | 'P1' | 'P2';
type PriorityFilter = 'ALL' | PriorityTier;

const WIDGET_TAB_STORAGE_KEY = 'oa-widget-tab';
const WIDGET_THEME_STORAGE_KEY = 'oa-widget-theme';
const WIDGET_COLLAPSED_TIERS_KEY = 'oa-widget-collapsed-tiers';
const APP_THEME_STORAGE_KEY = 'epcp-theme';

function readInitialCollapsedTiers(): Record<PriorityTier, boolean> {
  const fallback: Record<PriorityTier, boolean> = { P0: false, P1: false, P2: false };
  try {
    const raw = localStorage.getItem(WIDGET_COLLAPSED_TIERS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      P0: Boolean(parsed.P0),
      P1: Boolean(parsed.P1),
      P2: Boolean(parsed.P2)
    };
  } catch {
    return fallback;
  }
}

const SECTIONS: Array<{
  key: 'P0' | 'P1' | 'P2';
  label: string;
  dotClass: string;
  labelClass: string;
  badgeVariant: 'p0' | 'p1' | 'p2';
}> = [
  {
    key: 'P0',
    label: 'P0 紧急必办',
    dotClass: 'bg-signal-p0',
    labelClass: 'text-signal-p0',
    badgeVariant: 'p0'
  },
  {
    key: 'P1',
    label: 'P1 重要关注',
    dotClass: 'bg-signal-p1',
    labelClass: 'text-signal-p1',
    badgeVariant: 'p1'
  },
  {
    key: 'P2',
    label: 'P2 一般提醒',
    dotClass: 'bg-signal-p2',
    labelClass: 'text-signal-p2',
    badgeVariant: 'p2'
  }
];

const MODE_OPTIONS: Array<{
  id: 'pin' | 'dock' | 'desktop';
  icon: typeof Pin;
  label: string;
  tooltip: string;
}> = [
  { id: 'pin', icon: Pin, label: '置顶悬浮', tooltip: '置顶悬浮（始终保持在最前）' },
  { id: 'dock', icon: PanelRight, label: '贴边自动隐藏', tooltip: '贴边自动隐藏（移开鼠标自动收起，移到屏幕侧边自动弹出）' },
  { id: 'desktop', icon: Monitor, label: '常规桌面贴层', tooltip: '常规桌面贴层（不遮挡其他窗口）' }
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readInitialTab(): WidgetTab {
  try {
    const saved = localStorage.getItem(WIDGET_TAB_STORAGE_KEY);
    if (saved === 'workbench' || saved === 'oa') return saved;
  } catch {
    /* ignore storage errors */
  }
  return 'oa';
}

function readInitialTheme(): WidgetTheme {
  try {
    const widgetSaved = localStorage.getItem(WIDGET_THEME_STORAGE_KEY);
    if (widgetSaved === 'light' || widgetSaved === 'dark') return widgetSaved;
    const appSaved = localStorage.getItem(APP_THEME_STORAGE_KEY);
    if (appSaved === 'light' || appSaved === 'dark') return appSaved;
  } catch {
    /* ignore storage errors */
  }
  if (typeof document !== 'undefined') {
    if (document.documentElement.classList.contains('dark')) return 'dark';
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

/**
 * OA 桌面待办小工具独立视图（?view=oa-widget）。
 *
 * - 双态主题（浅色 Warm Paper / 深色 Machined Slate），支持一键切换与持久化
 * - 顶部双分类分段切换：OA（P0/P1/P2 分区 + 自动办理/过滤抽屉）| 消息事项（活跃聊天排查工单）
 * - 全量 shadcn/ui (Radix + Lucide) 控件，所有数据严格走 epcp:invoke 白名单通道
 */
export function OaWidgetApp() {
  const [activeTab, setActiveTab] = useState<WidgetTab>(() => readInitialTab());
  const [theme, setTheme] = useState<WidgetTheme>(() => readInitialTheme());

  const [messages, setMessages] = useState<OaMessage[]>([]);
  const [filtered, setFiltered] = useState<OaMessage[]>([]);
  const [autoLogs, setAutoLogs] = useState<OaAutoLog[]>([]);
  const [autoTotal, setAutoTotal] = useState(0);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [widgetState, setWidgetState] = useState<OaWidgetState | null>(null);

  const [loadingOa, setLoadingOa] = useState(true);
  const [loadingTodos, setLoadingTodos] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [openDrawer, setOpenDrawer] = useState<DrawerKey>(null);
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>('ALL');
  const [collapsedTiers, setCollapsedTiers] = useState<Record<PriorityTier, boolean>>(() =>
    readInitialCollapsedTiers()
  );
  const [selectedGroupGuid, setSelectedGroupGuid] = useState('');
  const [groupData, setGroupData] = useState<OaMailGroupData | null>(null);
  const [loadingGroup, setLoadingGroup] = useState(false);
  const [fetchingDetail, setFetchingDetail] = useState(false);
  const [now, setNow] = useState(Date.now());
  const selectedGroupGuidRef = useRef('');
  const groupReqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const oaReqSeqRef = useRef(0);
  const todoReqSeqRef = useRef(0);
  const oaRefreshTimerRef = useRef<number | null>(null);
  const todoRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    selectedGroupGuidRef.current = selectedGroupGuid;
  }, [selectedGroupGuid]);

  // 主题类同步到 html.dark
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // 监听主窗口 epcp-theme / 浮窗 oa-widget-theme 跨窗口存储变更
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === WIDGET_THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
        setTheme(e.newValue);
      } else if (e.key === APP_THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
        let hasWidgetOverride = false;
        try {
          const override = localStorage.getItem(WIDGET_THEME_STORAGE_KEY);
          hasWidgetOverride = override === 'light' || override === 'dark';
        } catch {
          hasWidgetOverride = false;
        }
        if (!hasWidgetOverride) {
          setTheme(e.newValue);
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const loadOaMessages = async () => {
    const seq = ++oaReqSeqRef.current;
    try {
      const [activeRes, filteredRes] = await Promise.all([
        invoke<{ items: OaMessage[]; total: number }>('oaListMessages', {
          limit: 200,
          groupByTemplate: true
        }),
        invoke<{ items: OaMessage[]; total: number }>('oaListMessages', {
          limit: 200,
          groupByTemplate: false
        })
      ]);
      if (!mountedRef.current || seq !== oaReqSeqRef.current) return;
      setMessages((activeRes?.items || []).filter(isActiveOaMessage));
      setFiltered((filteredRes?.items || []).filter(isFilteredOaMessage));
      setError('');
    } catch (e) {
      if (!mountedRef.current || seq !== oaReqSeqRef.current) return;
      setError(errorText(e));
    }
  };

  const loadAutoLogs = async () => {
    try {
      const res = await invoke<{ items: OaAutoLog[]; total: number }>('oaListAutoLogs', {
        limit: 50
      });
      if (!mountedRef.current) return;
      setAutoLogs(res?.items || []);
      setAutoTotal(Number(res?.total || 0));
    } catch {
      /* 抽屉日志失败不阻断主列表 */
    }
  };

  const loadTodos = async (reportError = false) => {
    const seq = ++todoReqSeqRef.current;
    try {
      const res = await invoke<TodoItem[] | { items?: TodoItem[] }>('listTodos', {
        status: 'open',
        limit: 150,
        sort: 'recent'
      });
      if (!mountedRef.current || seq !== todoReqSeqRef.current) return;
      const list = Array.isArray(res) ? res : res?.items || [];
      setTodos(list);
    } catch (e) {
      if (!mountedRef.current || seq !== todoReqSeqRef.current) return;
      if (reportError) {
        setError(errorText(e));
      }
    }
  };

  const loadWidgetState = async () => {
    try {
      const state = await invoke<OaWidgetState>('oaWidget.getState');
      if (!mountedRef.current) return;
      setWidgetState(state);
    } catch {
      /* 非浮窗环境忽略 */
    }
  };

  const refreshOa = async () => {
    await Promise.all([loadOaMessages(), loadAutoLogs(), loadWidgetState()]);
  };

  useEffect(() => {
    mountedRef.current = true;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';

    setLoadingOa(true);
    setLoadingTodos(true);
    refreshOa().finally(() => {
      if (mountedRef.current) setLoadingOa(false);
    });
    loadTodos().finally(() => {
      if (mountedRef.current) setLoadingTodos(false);
    });

    const scheduleRefreshOa = () => {
      if (oaRefreshTimerRef.current !== null) {
        window.clearTimeout(oaRefreshTimerRef.current);
      }
      oaRefreshTimerRef.current = window.setTimeout(() => {
        oaRefreshTimerRef.current = null;
        if (mountedRef.current) {
          void refreshOa();
        }
      }, 350);
    };

    const scheduleLoadTodos = () => {
      if (todoRefreshTimerRef.current !== null) {
        window.clearTimeout(todoRefreshTimerRef.current);
      }
      todoRefreshTimerRef.current = window.setTimeout(() => {
        todoRefreshTimerRef.current = null;
        if (mountedRef.current) {
          void loadTodos();
        }
      }, 350);
    };

    const unsub = subscribeEvents((event) => {
      if (event.type === 'oa:updated' || event.type === 'oa:remind' || event.type === 'oa:p0_alert') {
        scheduleRefreshOa();
      } else if (event.type === 'oaWidget:state') {
        setWidgetState(event.payload as OaWidgetState);
      } else if (
        event.type === 'item:updated' ||
        event.type === 'invest:concluded' ||
        event.type === 'invest:round' ||
        event.type === 'invest:stopped' ||
        event.type === 'invest:timeout' ||
        (event.type === 'sync:progress' && event.payload?.phase === 'done')
      ) {
        scheduleLoadTodos();
      }
    });

    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
      mountedRef.current = false;
      if (oaRefreshTimerRef.current !== null) {
        window.clearTimeout(oaRefreshTimerRef.current);
        oaRefreshTimerRef.current = null;
      }
      if (todoRefreshTimerRef.current !== null) {
        window.clearTimeout(todoRefreshTimerRef.current);
        todoRefreshTimerRef.current = null;
      }
      unsub();
      clearInterval(timer);
    };
  }, []);

  const grouped = useMemo(() => {
    const groups: Record<'P0' | 'P1' | 'P2', OaMessage[]> = { P0: [], P1: [], P2: [] };
    for (const msg of messages) {
      const p = String(msg.priority || '');
      if (p === 'P0' || p === 'P1' || p === 'P2') groups[p].push(msg);
    }
    for (const key of ['P0', 'P1', 'P2'] as const) {
      groups[key].sort((a, b) => {
        const ad = Number(a.ddlAt || 0);
        const bd = Number(b.ddlAt || 0);
        if (ad && bd && ad !== bd) return ad - bd;
        if (Boolean(ad) !== Boolean(bd)) return ad ? -1 : 1;
        return Number(b.sendTime || 0) - Number(a.sendTime || 0);
      });
    }
    return groups;
  }, [messages]);

  const unreadCount = useMemo(() => messages.filter((m) => !m.isRead).length, [messages]);
  const actionableTodoCount = useMemo(
    () => todos.filter(isActionableTodo).length,
    [todos]
  );
  const nonEmptyTiers = useMemo(
    () => SECTIONS.filter((s) => grouped[s.key].length > 0).map((s) => s.key),
    [grouped]
  );
  const allTiersCollapsed =
    nonEmptyTiers.length > 0 && nonEmptyTiers.every((key) => collapsedTiers[key]);

  useEffect(() => {
    if (priorityFilter !== 'ALL' && grouped[priorityFilter].length === 0) {
      setPriorityFilter('ALL');
    }
  }, [priorityFilter, grouped]);

  const persistCollapsedTiers = (next: Record<PriorityTier, boolean>) => {
    try {
      localStorage.setItem(WIDGET_COLLAPSED_TIERS_KEY, JSON.stringify(next));
    } catch {
      /* ignore storage errors */
    }
  };

  const toggleTierCollapsed = (tier: PriorityTier) => {
    setCollapsedTiers((prev) => {
      const next = { ...prev, [tier]: !prev[tier] };
      persistCollapsedTiers(next);
      return next;
    });
  };

  const handleToggleAllTiers = () => {
    const collapseAll = !allTiersCollapsed;
    const next: Record<PriorityTier, boolean> = {
      P0: collapseAll,
      P1: collapseAll,
      P2: collapseAll
    };
    setCollapsedTiers(next);
    persistCollapsedTiers(next);
  };
  const currentMode = widgetState?.mode || 'pin';
  const isSyncing = busy === 'sync-oa' || busy === 'scan-todos';

  const handleTabChange = (next: string) => {
    const tab: WidgetTab = next === 'workbench' ? 'workbench' : 'oa';
    setActiveTab(tab);
    setSelectedGroupGuid('');
    setGroupData(null);
    try {
      localStorage.setItem(WIDGET_TAB_STORAGE_KEY, tab);
    } catch {
      /* ignore storage errors */
    }
  };

  const openMailGroup = async (messageGuid: string) => {
    const seq = ++groupReqSeqRef.current;
    selectedGroupGuidRef.current = messageGuid;
    setSelectedGroupGuid(messageGuid);
    setLoadingGroup(true);
    try {
      const res = await invoke<OaMailGroupData>('oaGetMailGroup', { messageGuid });
      if (seq !== groupReqSeqRef.current || selectedGroupGuidRef.current !== messageGuid) return;
      setGroupData(res || null);
      setError('');
    } catch (e) {
      if (seq !== groupReqSeqRef.current) return;
      setError(errorText(e));
    } finally {
      if (seq === groupReqSeqRef.current) {
        setLoadingGroup(false);
      }
    }
  };

  const handleFetchMailDetail = async (messageGuid: string) => {
    if (fetchingDetail) return;
    setFetchingDetail(true);
    try {
      const res = await invoke<{ ok?: boolean; error?: string }>('oaFetchMailDetail', {
        messageGuid,
        force: true,
        retriage: true
      });
      if (res && res.ok === false && res.error) {
        setError(res.error);
      } else {
        setError('');
      }
      // 若用户已返回列表或切去其他邮件组，仅刷新列表，不再把界面强拉回旧详情
      if (selectedGroupGuidRef.current === messageGuid) {
        await Promise.all([refreshOa(), openMailGroup(messageGuid)]);
      } else {
        await refreshOa();
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFetchingDetail(false);
    }
  };

  const handleGroupAction = async (
    templateKey: string,
    messageGuid: string,
    action: 'done' | 'mute_template'
  ) => {
    setBusy(`group:${messageGuid}`);
    try {
      await invoke('oaUpdateGroupVerdict', { templateKey, messageGuid, action });
      setSelectedGroupGuid('');
      setGroupData(null);
      await refreshOa();
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleToggleTheme = () => {
    setTheme((prev) => {
      const next: WidgetTheme = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', next === 'dark');
      try {
        localStorage.setItem(WIDGET_THEME_STORAGE_KEY, next);
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  };

  const handleSyncOa = async () => {
    if (busy === 'sync-oa') return;
    setBusy('sync-oa');
    try {
      await invoke('oaSync', { force: true });
      const MAX_TRIAGE_ROUNDS = 10;
      let rounds = 0;
      for (let round = 0; round < MAX_TRIAGE_ROUNDS; round += 1) {
        const step = await invoke<{
          skipped?: boolean;
          processed?: number;
          mailDetailsFetched?: number;
          remaining?: number;
        }>('oaTriage', { limit: 50, allowWhenDisabled: true });
        if (step?.skipped) break;
        rounds += 1;
        await refreshOa();
        const processed = Number(step?.processed || 0);
        const fetched = Number(step?.mailDetailsFetched || 0);
        const remaining = Number(step?.remaining || 0);
        if (remaining <= 0 || (processed === 0 && fetched === 0)) break;
      }
      if (rounds === 0) {
        await refreshOa();
      }
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleScanTodos = async () => {
    if (busy === 'scan-todos') return;
    setBusy('scan-todos');
    try {
      await invoke('scanTodos', { immediate: true, syncFirst: true });
      await loadTodos(true);
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleHeaderSync = () => {
    if (activeTab === 'workbench') {
      void handleScanTodos();
    } else {
      void handleSyncOa();
    }
  };

  const handleVerdict = async (
    guid: string,
    action: string,
    options: Record<string, unknown> = {}
  ) => {
    setBusy(`oa:${guid}`);
    try {
      await invoke('oaUpdateVerdict', { messageGuid: guid, action, ...options });
      await refreshOa();
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleOpenUrl = async (url: string, title: string) => {
    if (!url) return;
    try {
      await invoke('oaOpenUrl', { url, title });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleCompleteTodo = async (todoId: string) => {
    setBusy(`todo:${todoId}`);
    try {
      await invoke('completeTodo', { todoId });
      await loadTodos();
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleDismissTodo = async (todoId: string) => {
    setBusy(`todo:${todoId}`);
    try {
      await invoke('dismissTodo', { todoId, scope: 'todo' });
      await loadTodos();
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleMode = async (mode: string) => {
    try {
      const state = await invoke<OaWidgetState>('oaWidget.setMode', { mode });
      setWidgetState(state);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleOpenMain = async (opts?: { tab?: WidgetTab; todoId?: string; messageGuid?: string }) => {
    try {
      const targetTab = opts?.tab || activeTab;
      await invoke('oaWidget.openMain', {
        tab: targetTab,
        todoId: opts?.todoId || '',
        messageGuid: opts?.messageGuid || ''
      });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleHide = async () => {
    try {
      await invoke('oaWidget.hide');
      setWidgetState((s) => ({ ...(s || {}), visible: false }));
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <TooltipProvider delayDuration={350}>
      <div className="oa-widget-shell h-screen w-screen bg-transparent p-1.5">
        <div className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-widget-border-strong bg-background text-foreground shadow-shell-light dark:shadow-shell-dark">
          {/* Zone 1: Top Drag Header (44px) */}
          <header className="app-drag flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-widget-toolbar px-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  error ? 'bg-signal-p0' : 'bg-signal-done'
                )}
              />
              <span className="type-widget-title truncate text-foreground">OA 待办小工具</span>
            </div>

            <div className="app-no-drag flex shrink-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={isSyncing}
                    onClick={handleHeaderSync}
                    aria-label={activeTab === 'workbench' ? '扫描消息待办' : '同步并研判 OA'}
                  >
                    <RefreshCw
                      className={cn(isSyncing && 'animate-spin')}
                      strokeWidth={1.75}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {activeTab === 'workbench' ? '扫描消息待办' : '同步并研判 OA'}
                </TooltipContent>
              </Tooltip>

              <div
                className="flex h-7 items-center gap-0.5 rounded-md border border-border bg-background/70 p-0.5"
                role="group"
                aria-label="浮窗显示模式"
              >
                {MODE_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = currentMode === opt.id;
                  return (
                    <Tooltip key={opt.id}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() => handleMode(opt.id)}
                          aria-label={opt.label}
                          aria-pressed={active}
                          className={cn(
                            'flex size-[22px] items-center justify-center rounded-sm border transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] cursor-pointer',
                            active
                              ? 'border-border/60 bg-card text-foreground shadow-xs'
                              : 'border-transparent bg-transparent text-muted-foreground hover:text-foreground'
                          )}
                        >
                          <Icon className="size-3" strokeWidth={1.75} />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">{opt.tooltip}</TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={handleToggleTheme}
                    aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                  >
                    {theme === 'dark' ? (
                      <Sun strokeWidth={1.75} />
                    ) : (
                      <Moon strokeWidth={1.75} />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => handleOpenMain({ tab: activeTab })}
                    aria-label="打开主面板"
                  >
                    <ExternalLink strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {activeTab === 'workbench' ? '打开排查工作台' : '打开主面板'}
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={handleHide}
                    aria-label="隐藏小工具"
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">隐藏小工具</TooltipContent>
              </Tooltip>
            </div>
          </header>

          {/* Zone 2: Dual Category Segmented Tabs (OA | 消息事项) */}
          <div className="shrink-0 border-b border-border bg-background px-2.5 py-1.5">
            <Tabs value={activeTab} onValueChange={handleTabChange}>
              <TabsList className="grid w-full grid-cols-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <TabsTrigger value="oa">
                      <span>OA</span>
                      {grouped.P0.length > 0 ? (
                        <Badge
                          variant="p0"
                          className="h-[18px] px-1.5 type-widget-mono"
                        >
                          {grouped.P0.length}/{messages.length}
                        </Badge>
                      ) : (
                        <Badge
                          variant="neutral"
                          className="h-[18px] px-1.5 type-widget-mono"
                        >
                          {messages.length}
                        </Badge>
                      )}
                    </TabsTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    P0 紧急 {grouped.P0.length} · 未读 {unreadCount} / 待办 {messages.length}
                  </TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <TabsTrigger value="workbench">
                      <span>消息事项</span>
                      {actionableTodoCount > 0 ? (
                        <Badge
                          variant="p1"
                          className="h-[18px] px-1.5 type-widget-mono"
                        >
                          {actionableTodoCount}/{todos.length}
                        </Badge>
                      ) : (
                        <Badge
                          variant="neutral"
                          className="h-[18px] px-1.5 type-widget-mono"
                        >
                          {todos.length}
                        </Badge>
                      )}
                    </TabsTrigger>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    待我拍板 {actionableTodoCount} / 活跃事项 {todos.length}
                  </TooltipContent>
                </Tooltip>
              </TabsList>
            </Tabs>

            {/* OA 分级快速切换与一键收起/展开条 */}
            {activeTab === 'oa' && !selectedGroupGuid && messages.length > 0 ? (
              <div className="mt-1.5 flex items-center gap-1">
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPriorityFilter('ALL')}
                    className={cn(
                      'inline-flex h-6 items-center gap-1 rounded-md px-1.5 type-widget-meta transition-colors cursor-pointer',
                      priorityFilter === 'ALL'
                        ? 'bg-secondary font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    )}
                  >
                    <span>全部</span>
                    <span className="type-widget-mono opacity-80">{messages.length}</span>
                  </button>
                  {SECTIONS.map((sec) => {
                    const count = grouped[sec.key].length;
                    const active = priorityFilter === sec.key;
                    return (
                      <button
                        key={sec.key}
                        type="button"
                        disabled={count === 0}
                        onClick={() => setPriorityFilter(active ? 'ALL' : sec.key)}
                        className={cn(
                          'inline-flex h-6 items-center gap-1 rounded-md px-1.5 type-widget-meta transition-colors',
                          count === 0
                            ? 'cursor-not-allowed opacity-40 text-muted-foreground'
                            : 'cursor-pointer',
                          active
                            ? sec.key === 'P0'
                              ? 'bg-signal-p0-soft font-medium text-signal-p0'
                              : sec.key === 'P1'
                                ? 'bg-signal-p1-soft font-medium text-signal-p1'
                                : 'bg-signal-p2-soft font-medium text-signal-p2'
                            : count > 0
                              ? 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                              : ''
                        )}
                      >
                        <span className={cn('size-1.5 shrink-0 rounded-full', sec.dotClass)} />
                        <span>{sec.key}</span>
                        <span className="type-widget-mono">{count}</span>
                      </button>
                    );
                  })}
                </div>
                {priorityFilter === 'ALL' && nonEmptyTiers.length > 0 ? (
                  <button
                    type="button"
                    onClick={handleToggleAllTiers}
                    className="shrink-0 rounded-md px-1.5 py-0.5 type-widget-meta text-muted-foreground hover:bg-muted/60 hover:text-foreground transition-colors cursor-pointer"
                  >
                    {allTiersCollapsed ? '全部展开' : '全部收起'}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Zone 3: Conditional Dismissible Error Strip */}
          {error ? (
            <div className="flex shrink-0 items-center gap-1.5 border-b border-signal-p0-border bg-signal-p0-soft px-2.5 py-1.5 text-signal-p0">
              <AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.75} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="min-w-0 flex-1 truncate type-widget-meta">{error}</span>
                </TooltipTrigger>
                <TooltipContent side="bottom" align="start">
                  {error}
                </TooltipContent>
              </Tooltip>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="关闭错误提示"
                className="flex size-5 shrink-0 items-center justify-center rounded-sm text-signal-p0 hover:bg-signal-p0/10 cursor-pointer"
              >
                <X className="size-3" strokeWidth={1.75} />
              </button>
            </div>
          ) : null}

          {/* Zone 4: Scrollable Feed */}
          <ScrollArea className="min-h-0 flex-1">
            <div className="px-2.5 py-2.5">
              {activeTab === 'oa' ? (
                selectedGroupGuid ? (
                  <OaMailGroupDetail
                    data={groupData}
                    loading={loadingGroup}
                    fetchingDetail={fetchingDetail}
                    busy={Boolean(busy)}
                    onBack={() => {
                      setSelectedGroupGuid('');
                      setGroupData(null);
                    }}
                    onFetchDetail={handleFetchMailDetail}
                    onOpenUrl={handleOpenUrl}
                    onCompleteSingle={async (guid) => {
                      await handleVerdict(guid, 'done');
                      setSelectedGroupGuid('');
                      setGroupData(null);
                    }}
                    onIgnoreSingle={async (guid) => {
                      await handleVerdict(guid, 'ignored');
                      setSelectedGroupGuid('');
                      setGroupData(null);
                    }}
                    onGroupAction={handleGroupAction}
                  />
                ) : loadingOa && !messages.length ? (
                  <WidgetFeedSkeleton />
                ) : !messages.length ? (
                  <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
                    <CheckCircle2
                      className="size-6 text-muted-foreground/60"
                      strokeWidth={1.75}
                    />
                    <div className="type-widget-card-title text-foreground">当前暂无 OA 待办</div>
                    <div className="type-widget-meta text-muted-foreground">
                      开启 OA 消息归纳总开关后将按轮询间隔自动同步
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={handleSyncOa}
                      disabled={busy === 'sync-oa'}
                      className="mt-1"
                    >
                      立即同步并研判
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {SECTIONS.map((section) => {
                      if (priorityFilter !== 'ALL' && priorityFilter !== section.key) return null;
                      const list = grouped[section.key];
                      if (!list.length) return null;
                      const isExpanded = priorityFilter !== 'ALL' || !collapsedTiers[section.key];
                      return (
                        <Collapsible
                          key={section.key}
                          open={isExpanded}
                          onOpenChange={() => {
                            if (priorityFilter === 'ALL') toggleTierCollapsed(section.key);
                          }}
                          className="flex flex-col gap-2"
                        >
                          <CollapsibleTrigger asChild>
                            <button
                              type="button"
                              className={cn(
                                'group flex w-full items-center gap-1.5 rounded-lg border px-1.5 py-1 text-left transition-colors',
                                priorityFilter === 'ALL'
                                  ? 'cursor-pointer border-transparent hover:border-border hover:bg-muted/50'
                                  : 'cursor-default border-transparent',
                                !isExpanded && 'border-border/80 bg-card/70'
                              )}
                            >
                              {priorityFilter === 'ALL' ? (
                                isExpanded ? (
                                  <ChevronDown
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    strokeWidth={1.75}
                                  />
                                ) : (
                                  <ChevronRight
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    strokeWidth={1.75}
                                  />
                                )
                              ) : null}
                              <span
                                className={cn('size-1.5 shrink-0 rounded-full', section.dotClass)}
                              />
                              <span className={cn('type-widget-section', section.labelClass)}>
                                {section.label}
                              </span>
                              <span className="type-widget-mono text-muted-foreground">
                                {list.length}
                              </span>
                              {priorityFilter === 'ALL' ? (
                                <span className="ml-auto type-widget-meta text-muted-foreground/80 group-hover:text-foreground">
                                  {isExpanded ? '收起' : '展开'}
                                </span>
                              ) : null}
                            </button>
                          </CollapsibleTrigger>

                          <CollapsibleContent className="flex flex-col gap-2">
                          {list.map((msg) => {
                            const ddl = formatDdl(msg.ddlAt, now);
                            const mailRead = isMailReadTracking(msg);
                            const isCardBusy = busy === `oa:${msg.messageGuid}`;
                            const isP0 = section.key === 'P0';
                            const primarySummary = msg.actionSummary || msg.reason || '';
                            const extraReason =
                              msg.actionSummary && msg.reason && msg.reason !== msg.actionSummary
                                ? msg.reason
                                : '';
                            const collapsed = Number(msg.collapsedCount || 0);
                            const displayTitle = collapsed > 0 && msg.groupTitle ? msg.groupTitle : msg.title;
                            const mType = mailTypeLabel(msg.mailType);

                            return (
                              <Card
                                key={msg.messageGuid}
                                className={cn(
                                  'p-2.5',
                                  isP0
                                    ? 'border-signal-p0-border bg-signal-p0-soft/25 hover:border-signal-p0/55'
                                    : 'border-border bg-card hover:border-widget-border-strong',
                                  isCardBusy && 'pointer-events-none opacity-60'
                                )}
                              >
                                {/* Row 1: Signal Header */}
                                <div className="flex flex-wrap items-center gap-1">
                                  <Badge variant={section.badgeVariant}>{section.key}</Badge>
                                  <Badge
                                    variant="neutral"
                                    className="max-w-[110px] truncate rounded-sm"
                                  >
                                    {mType || msg.typeName || '未分类'}
                                  </Badge>
                                  {msg.mentionedMe ? (
                                    <Badge variant="p0" className="gap-0.5">
                                      <AtSign data-icon="inline-start" strokeWidth={1.75} />
                                      @我
                                    </Badge>
                                  ) : msg.userRole === 'cc' ? (
                                    <Badge variant="neutral" className="rounded-sm">
                                      抄送
                                    </Badge>
                                  ) : msg.userRole === 'to' ? (
                                    <Badge variant="p2" className="rounded-sm">
                                      主送
                                    </Badge>
                                  ) : null}
                                  {collapsed > 0 ? (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={() => openMailGroup(msg.messageGuid)}
                                          className="cursor-pointer rounded-4xl"
                                        >
                                          <Badge variant="p2" className="type-widget-mono hover:opacity-85">
                                            已合并 {collapsed} 条 · 明细
                                          </Badge>
                                        </button>
                                      </TooltipTrigger>
                                      <TooltipContent side="top">
                                        共 {collapsed + 1} 封同源提醒，点击查看具体邮件标题列表
                                      </TooltipContent>
                                    </Tooltip>
                                  ) : null}
                                  {ddl ? (
                                    <Badge
                                      variant={ddl.overdue ? 'p0' : ddl.urgent ? 'p1' : 'neutral'}
                                      className="ml-auto shrink-0 type-widget-mono"
                                    >
                                      {ddl.overdue ? (
                                        <AlertCircle data-icon="inline-start" strokeWidth={1.75} />
                                      ) : (
                                        <Clock data-icon="inline-start" strokeWidth={1.75} />
                                      )}
                                      {ddl.text}
                                    </Badge>
                                  ) : null}
                                </div>

                                {/* Row 2: Title & Origin (点击标题进入二级详情/历史邮件列表) */}
                                <div className="flex flex-col gap-0.5">
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <button
                                        type="button"
                                        onClick={() => openMailGroup(msg.messageGuid)}
                                        className="w-full text-left type-widget-card-title line-clamp-2 text-foreground hover:text-signal-p2 transition-colors cursor-pointer"
                                      >
                                        {displayTitle}
                                      </button>
                                    </TooltipTrigger>
                                    <TooltipContent side="top" align="start">
                                      {msg.title}（点击查看正文总结与明细）
                                    </TooltipContent>
                                  </Tooltip>

                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span className="type-widget-meta truncate text-muted-foreground">
                                      {msg.fromUser || '未知发件人'}
                                    </span>
                                    <span className="shrink-0 text-muted-foreground/50">·</span>
                                    <span className="shrink-0 type-widget-mono text-muted-foreground">
                                      {fmtOaShortTime(msg.sendTime)}
                                    </span>
                                    {mailRead ? (
                                      <Badge variant="p1" className="ml-auto shrink-0">
                                        邮件已读·持续追踪
                                      </Badge>
                                    ) : null}
                                  </div>
                                </div>

                                {/* Row 3: Progressive Triage Summary */}
                                {primarySummary ? (
                                  <div className="flex items-start gap-1">
                                    <div className="min-w-0 flex-1 type-widget-body line-clamp-2 text-widget-ink-secondary">
                                      {primarySummary}
                                    </div>
                                    {extraReason ? (
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <button
                                            type="button"
                                            aria-label="查看研判依据"
                                            className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground cursor-pointer"
                                          >
                                            <Info className="size-3" strokeWidth={1.75} />
                                          </button>
                                        </TooltipTrigger>
                                        <TooltipContent side="top" align="end">
                                          {extraReason}
                                        </TooltipContent>
                                      </Tooltip>
                                    ) : null}
                                  </div>
                                ) : null}

                                {/* Row 4: Inline Action Bar */}
                                <Separator className="bg-border/70" />
                                <div className="flex items-center justify-between gap-1.5">
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        variant="outline"
                                        size="xs"
                                        disabled={!msg.linkUrl || isCardBusy}
                                        onClick={() => handleOpenUrl(msg.linkUrl, msg.title)}
                                      >
                                        <Link2 data-icon="inline-start" strokeWidth={1.75} />
                                        打开原 OA
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side="top">
                                      {msg.linkUrl
                                        ? '通过客户端免登链路打开原 OA'
                                        : '该消息没有原文链接'}
                                    </TooltipContent>
                                  </Tooltip>

                                  <div className="flex shrink-0 items-center gap-1">
                                    <Select
                                      value={String(msg.priority || 'P2')}
                                      disabled={isCardBusy}
                                      onValueChange={(value) =>
                                        handleVerdict(msg.messageGuid, 'setPriority', {
                                          priority: value
                                        })
                                      }
                                    >
                                      <SelectTrigger
                                        size="xs"
                                        aria-label="修改优先级"
                                        className="w-[58px] type-widget-mono"
                                      >
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectGroup>
                                          <SelectItem value="P0">
                                            <span className="inline-flex items-center gap-1.5 type-widget-mono">
                                              <span className="size-1.5 rounded-full bg-signal-p0" />
                                              P0
                                            </span>
                                          </SelectItem>
                                          <SelectItem value="P1">
                                            <span className="inline-flex items-center gap-1.5 type-widget-mono">
                                              <span className="size-1.5 rounded-full bg-signal-p1" />
                                              P1
                                            </span>
                                          </SelectItem>
                                          <SelectItem value="P2">
                                            <span className="inline-flex items-center gap-1.5 type-widget-mono">
                                              <span className="size-1.5 rounded-full bg-signal-p2" />
                                              P2
                                            </span>
                                          </SelectItem>
                                        </SelectGroup>
                                      </SelectContent>
                                    </Select>

                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      disabled={isCardBusy}
                                      onClick={() => handleVerdict(msg.messageGuid, 'done')}
                                      className="text-signal-done hover:bg-signal-done-soft hover:text-signal-done"
                                    >
                                      <Check data-icon="inline-start" strokeWidth={1.75} />
                                      完成
                                    </Button>

                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      disabled={isCardBusy}
                                      onClick={() => handleVerdict(msg.messageGuid, 'ignored')}
                                      className="text-muted-foreground hover:text-foreground"
                                    >
                                      忽略
                                    </Button>
                                  </div>
                                </div>
                              </Card>
                            );
                          })}
                          </CollapsibleContent>
                        </Collapsible>
                      );
                    })}
                  </div>
                )
              ) : loadingTodos && !todos.length ? (
                <WidgetFeedSkeleton />
              ) : (
                <WorkbenchTodoFeed
                  items={todos}
                  now={now}
                  busyKey={busy}
                  scanning={busy === 'scan-todos'}
                  onScan={handleScanTodos}
                  onOpenTodo={(todoId) => handleOpenMain({ tab: 'workbench', todoId })}
                  onCompleteTodo={handleCompleteTodo}
                  onDismissTodo={handleDismissTodo}
                />
              )}
            </div>
          </ScrollArea>

          {/* Zone 5: Contextual Footer Dock */}
          {activeTab === 'oa' ? (
            <div className="shrink-0 border-t border-border bg-widget-toolbar">
              {/* Drawer 1: 已自动办理 */}
              <Collapsible
                open={openDrawer === 'auto'}
                onOpenChange={(open) => setOpenDrawer(open ? 'auto' : null)}
              >
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="flex h-9 w-full items-center justify-between px-3 transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-accent cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <Zap className="size-3.5 text-signal-p1" strokeWidth={1.75} />
                      <span className="type-widget-section text-foreground">已自动办理</span>
                      <Badge variant="neutral" className="type-widget-mono">
                        {autoTotal || autoLogs.length}
                      </Badge>
                    </span>
                    {openDrawer === 'auto' ? (
                      <ChevronDown className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                    ) : (
                      <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                    )}
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ScrollArea className="max-h-40">
                    <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
                      {!autoLogs.length ? (
                        <div className="py-2 text-center type-widget-meta text-muted-foreground">
                          暂无自动办理记录
                        </div>
                      ) : (
                        autoLogs.map((log) => {
                          const dryRun = isAutoLogDryRun(log.mode);
                          const isRiskOrDegraded =
                            log.status === 'rejected_high_risk' || log.status === 'degraded';
                          return (
                            <div
                              key={log.id}
                              className="flex flex-col gap-1 rounded-lg border border-border bg-card p-2"
                            >
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge variant={dryRun ? 'p1' : 'done'}>
                                  {dryRun ? 'Dry-Run 演练' : '真实执行'}
                                </Badge>
                                <Badge variant={isRiskOrDegraded ? 'p0' : 'neutral'}>
                                  {autoLogStatusLabel(log.status)}
                                </Badge>
                                <span className="ml-auto shrink-0 type-widget-mono text-muted-foreground">
                                  {fmtOaShortTime(log.createdAt)}
                                </span>
                              </div>
                              <div className="type-widget-meta truncate font-medium text-foreground">
                                {log.messageTitle || log.messageGuid}
                              </div>
                              {log.reason ? (
                                <div className="type-widget-meta line-clamp-2 text-muted-foreground">
                                  {log.reason}
                                </div>
                              ) : null}
                              {log.linkUrl ? (
                                <div className="flex justify-start">
                                  <Button
                                    variant="link"
                                    size="xs"
                                    onClick={() => handleOpenUrl(log.linkUrl, log.messageTitle || '')}
                                    className="h-5 px-0 type-widget-meta"
                                  >
                                    <Link2 data-icon="inline-start" strokeWidth={1.75} />
                                    原文链接
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </ScrollArea>
                </CollapsibleContent>
              </Collapsible>

              <Separator />

              {/* Drawer 2: 已自动过滤 */}
              <Collapsible
                open={openDrawer === 'filtered'}
                onOpenChange={(open) => setOpenDrawer(open ? 'filtered' : null)}
              >
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="flex h-9 w-full items-center justify-between px-3 transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-accent cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <Shield className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                      <span className="type-widget-section text-widget-ink-secondary">
                        已自动过滤
                      </span>
                      <Badge variant="neutral" className="type-widget-mono">
                        {filtered.length}
                      </Badge>
                    </span>
                    {openDrawer === 'filtered' ? (
                      <ChevronDown className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                    ) : (
                      <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                    )}
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ScrollArea className="max-h-40">
                    <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
                      {!filtered.length ? (
                        <div className="py-2 text-center type-widget-meta text-muted-foreground">
                          暂无已过滤消息
                        </div>
                      ) : (
                        filtered.map((msg) => {
                          const isRescuing = busy === `oa:${msg.messageGuid}`;
                          return (
                            <div
                              key={msg.messageGuid}
                              className={cn(
                                'flex flex-col gap-1 rounded-lg border border-border bg-card p-2',
                                isRescuing && 'pointer-events-none opacity-60'
                              )}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="min-w-0 flex-1 truncate type-widget-meta font-medium text-foreground">
                                  {msg.title}
                                </span>
                                <span className="shrink-0 type-widget-mono text-muted-foreground">
                                  {fmtOaShortTime(msg.sendTime)}
                                </span>
                              </div>
                              <div className="truncate type-widget-meta text-muted-foreground">
                                {msg.fromUser || '未知发件人'} · {msg.reason || '已过滤'}
                              </div>
                              <div className="flex justify-end">
                                <Button
                                  variant="outline"
                                  size="xs"
                                  disabled={isRescuing}
                                  onClick={() =>
                                    handleVerdict(msg.messageGuid, 'rescue', { remember: true })
                                  }
                                >
                                  捞回并记住
                                </Button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </ScrollArea>
                </CollapsibleContent>
              </Collapsible>
            </div>
          ) : (
            <div className="flex h-7 shrink-0 items-center justify-between border-t border-border bg-widget-toolbar px-3">
              <span className="type-widget-mono text-muted-foreground">
                共 {todos.length} 项 · 待拍板 {actionableTodoCount}
              </span>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => handleOpenMain({ tab: 'workbench' })}
                className="h-5 px-1.5 type-widget-meta text-widget-ink-secondary hover:text-foreground"
              >
                打开排查工作台
                <ExternalLink data-icon="inline-end" strokeWidth={1.75} />
              </Button>
            </div>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
