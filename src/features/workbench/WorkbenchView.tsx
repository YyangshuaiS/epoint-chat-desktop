import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Sparkles,
  Check,
  X,
  PanelRight,
  Send,
  AlertTriangle,
  Code2,
  Clock,
  StopCircle,
  RotateCcw,
  Eye,
  Zap,
  CheckCircle2,
  FileCode,
  Star,
  CalendarClock,
  ExternalLink,
  ArrowDownWideNarrow,
  Maximize2,
  Minimize2
} from 'lucide-react';
import { useWorkbenchStore, type QueueFilter, type TodoItem } from '../../stores/workbenchStore';
import { useAppStore } from '../../stores/appStore';
import { fmtTime, relTime } from '../../lib/format';
import { invoke } from '../../lib/ipc';
import { ChatBubbleList } from '../../components/media/ChatBubbleList';

const FILTER_PILLS: Array<{ id: QueueFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'actionable', label: '待我拍板' },
  { id: 'investigating', label: '排查中' },
  { id: 'private', label: '私聊' },
  { id: 'group', label: '群组' }
];

const INVEST_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  investigating: { label: '排查中', color: 'var(--brand)', bg: 'var(--brand-soft)' },
  pending_send: { label: '待发追问', color: 'var(--warning)', bg: 'var(--warning-soft)' },
  awaiting_reply: { label: '等回复', color: 'var(--brand)', bg: 'var(--brand-soft)' },
  concluded: { label: '结论就绪', color: 'var(--success)', bg: 'var(--success-soft)' },
  stopped: { label: '已停止', color: 'var(--warning)', bg: 'var(--warning-soft)' }
};

const INSPECTOR_WIDTH_KEY = 'workbench.inspectorWidth';
const INSPECTOR_DEFAULT_WIDTH = 380;
const INSPECTOR_WIDE_WIDTH = 640;
const INSPECTOR_MIN_WIDTH = 300;
const INSPECTOR_MAX_WIDTH = 820;

function loadInspectorWidth(): number {
  try {
    const raw = typeof localStorage !== 'undefined' ? Number(localStorage.getItem(INSPECTOR_WIDTH_KEY)) : NaN;
    if (Number.isFinite(raw) && raw >= INSPECTOR_MIN_WIDTH && raw <= INSPECTOR_MAX_WIDTH) return raw;
  } catch {
    /* ignore */
  }
  return INSPECTOR_DEFAULT_WIDTH;
}

function isActionable(item: TodoItem): boolean {
  return (
    item.investStatus === 'concluded' ||
    item.investStatus === 'pending_send' ||
    Boolean(item.suspectedResolvedAt)
  );
}

export function WorkbenchView() {
  const notify = useAppStore((s) => s.notify);
  const setTab = useAppStore((s) => s.setTab);
  const {
    filter,
    sortMode,
    search,
    items,
    loadingList,
    selectedId,
    detail,
    inspectorOpen,
    inspectorTab,
    draftTexts,
    investPhases,
    debounces,
    busyOp,
    setFilter,
    setSortMode,
    setSearch,
    setInspectorOpen,
    setInspectorTab,
    setDraftText,
    selectTodo,
    scanNow,
    reviewAllResolutions,
    startInvestigation,
    stopInvestigation,
    toggleSendMode,
    createManualDraft,
    saveDraft,
    sendDraft,
    completeTodo,
    dismissTodo,
    clearSuspected,
    reviewSingleResolution,
    flushDebounce,
    togglePin,
    setDueAt
  } = useWorkbenchStore();

  const [codePattern, setCodePattern] = useState('');
  const [codeHits, setCodeHits] = useState<Array<{ relative: string; line: number; text: string }>>([]);
  const [searchingCode, setSearchingCode] = useState(false);
  const [showAllMessages, setShowAllMessages] = useState(false);
  const [batchSuspectOpen, setBatchSuspectOpen] = useState(false);
  const [dueMenuOpen, setDueMenuOpen] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [projectOptions, setProjectOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [inspectorWidth, setInspectorWidth] = useState<number>(loadInspectorWidth);
  const [resizingInspector, setResizingInspector] = useState(false);
  const inspectorWidthRef = useRef(inspectorWidth);

  useEffect(() => {
    inspectorWidthRef.current = inspectorWidth;
  }, [inspectorWidth]);

  const persistInspectorWidth = (next: number) => {
    const maxAllowed = Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, Math.floor(window.innerWidth * 0.6)));
    const clamped = Math.round(Math.min(Math.max(next, INSPECTOR_MIN_WIDTH), maxAllowed));
    setInspectorWidth(clamped);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(INSPECTOR_WIDTH_KEY, String(clamped));
    } catch {
      /* ignore */
    }
  };

  const handleInspectorResizeStart = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = inspectorWidthRef.current;
    setResizingInspector(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      const maxAllowed = Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, Math.floor(window.innerWidth * 0.6)));
      const clamped = Math.round(Math.min(Math.max(startWidth + delta, INSPECTOR_MIN_WIDTH), maxAllowed));
      setInspectorWidth(clamped);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      setResizingInspector(false);
      persistInspectorWidth(inspectorWidthRef.current);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  useEffect(() => {
    invoke<any>('getSettings')
      .then((res) => {
        if (Array.isArray(res?.projects)) setProjectOptions(res.projects);
        setProjectsLoaded(true);
      })
      .catch(() => {});
  }, []);

  const activeDebounce = selectedId ? debounces[selectedId] : undefined;
  const activePhase = selectedId ? investPhases[selectedId] : undefined;

  useEffect(() => {
    const fireAt = activeDebounce?.fireAt || 0;
    if (!fireAt) return;
    const initialNow = Date.now();
    setNowMs(initialNow);
    if (initialNow >= fireAt) return;
    const id = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= fireAt) {
        clearInterval(id);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [activeDebounce?.fireAt]);

  const suspectedItems = useMemo(() => items.filter((x) => Boolean(x.suspectedResolvedAt)), [items]);
  const actionableCount = useMemo(() => items.filter(isActionable).length, [items]);
  const suspectedCount = suspectedItems.length;

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'actionable' && !isActionable(item)) return false;
      if (filter === 'investigating' && item.investStatus !== 'investigating' && item.investStatus !== 'awaiting_reply') return false;
      if (filter === 'private' && Number(item.conversationType) !== 1) return false;
      if (filter === 'group' && Number(item.conversationType) !== 3) return false;
      if (q) {
        const hay = `${item.title} ${item.summary} ${item.conversationTitle} ${item.projectName || item.project || item.projectId || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, filter, search]);

  const todo = detail?.todo;
  const draft = detail?.draft;
  const inv = detail?.investigation;
  const currentText = todo ? (draftTexts[todo.id] ?? draft?.replyText ?? '') : '';
  const limit = draft?.mode === 'followup' ? 80 : 200;

  const handleSend = async (acceptStale = false, forceLong = false) => {
    try {
      const res = await sendDraft({ acceptStale, forceLong });
      if (!res) return;
      if (res.ok === false) {
        if (res.code === 'STALE_TODO' && window.confirm(`${res.message}\n\n是否仍然发送当前内容？`)) {
          return handleSend(true, forceLong);
        }
        if (res.code === 'TOO_LONG' && window.confirm(`${res.message}\n\n是否仍然发送？`)) {
          return handleSend(acceptStale, true);
        }
        notify('warning', res.message || '发送被拦截');
        return;
      }
      notify('success', `已发送至「${todo?.conversationTitle || '目标会话'}」`);
    } catch (error) {
      notify('error', `发送失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const openInIde = async (relativePath: string, line?: number) => {
    try {
      await invoke('ide.openLocation', {
        projectId: todo?.project || todo?.projectId || '',
        relativePath,
        line
      });
    } catch (error) {
      notify('warning', error instanceof Error ? error.message : String(error));
    }
  };

  const pickDuePreset = async (daysOffset: number) => {
    if (!todo) return;
    const d = new Date();
    d.setDate(d.getDate() + daysOffset);
    d.setHours(18, 0, 0, 0);
    const ok = await setDueAt(todo.id, d.getTime());
    if (ok) {
      setDueMenuOpen(false);
      notify('success', `已设置截止时间：${fmtTime(d.getTime())}`);
    }
  };
  const handleCodeSearch = async () => {
    if (!codePattern.trim()) return;
    setSearchingCode(true);
    try {
      const res = await invoke<{ hits?: Array<{ relative: string; line: number; text: string }> }>('codeSearch', {
        project: todo?.project || todo?.projectId || '',
        pattern: codePattern.trim(),
        limit: 40
      });
      setCodeHits(res?.hits || []);
    } catch (error) {
      notify('error', `代码检索失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSearchingCode(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 flex overflow-hidden">
      {/* 左栏：行动分流队列 */}
      <section
        className="w-[330px] shrink-0 flex flex-col border-r"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="p-3 border-b space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
          {projectsLoaded && projectOptions.length === 0 ? (
            <div
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border text-[11px]"
              style={{ backgroundColor: 'var(--warning-soft)', borderColor: 'var(--border-subtle)', color: 'var(--warning)' }}
            >
              <span>尚未配置本地项目，排查无法定位代码</span>
              <button
                onClick={() => setTab('settings')}
                className="underline font-medium shrink-0 cursor-pointer"
              >
                去添加
              </button>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[14px]">事项队列 ({filteredItems.length})</span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={async () => {
                  try {
                    const res = await reviewAllResolutions();
                    notify('info', `复核完成：自动解决 ${res.resolved || 0}，疑似 ${res.suspected || 0}`);
                  } catch (e) {
                    notify('error', e instanceof Error ? e.message : String(e));
                  }
                }}
                disabled={Boolean(busyOp)}
                className="px-2 h-6 rounded text-[11px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                title="批量检查活跃事项是否已在对话中解决"
              >
                {busyOp === 'reviewAll' ? '复核中…' : '检查已解决'}
              </button>
              <button
                onClick={async () => {
                  try {
                    const res = await scanNow();
                    const syncPrefix = res?.synced ? `同步 ${res.synced} 条，` : '';
                    if (res?.errors?.length) {
                      notify('warning', `分析完成（${syncPrefix}新增 ${res.created || 0}，合并 ${res.merged || 0}），部分异常：${res.errors[0]}`);
                    } else {
                      notify('success', `分析完成：${syncPrefix}候选 ${res?.candidates || 0} 条，新增 ${res?.created || 0}、合并 ${res?.merged || 0}、关注 ${res?.attention || 0}`);
                    }
                  } catch (e) {
                    notify('error', e instanceof Error ? e.message : String(e));
                  }
                }}
                disabled={Boolean(busyOp)}
                className="px-2 h-6 rounded text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                style={{ backgroundColor: 'var(--brand)' }}
                title="先增量同步最新消息，再立即分析待处理队列"
              >
                {busyOp === 'scan' ? '分析中…' : '分析新消息'}
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: 'var(--text-muted)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索事项标题、会话或项目..."
              className="w-full h-7 pl-8 pr-2.5 rounded-md border text-[12px] outline-none focus:border-[var(--brand)]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)'
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-1">
            <div className="flex flex-wrap gap-1">
              {FILTER_PILLS.map((pill) => {
                const active = filter === pill.id;
                return (
                  <button
                    key={pill.id}
                    onClick={() => setFilter(pill.id)}
                    className="px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-soft)' : 'var(--bg-elevated)',
                      color: active ? 'var(--brand)' : 'var(--text-secondary)',
                      fontWeight: active ? 600 : 400
                    }}
                  >
                    {pill.label}
                    {pill.id === 'actionable' && actionableCount > 0 ? ` ${actionableCount}` : ''}
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => setSortMode(sortMode === 'recent' ? 'queue' : 'recent')}
              className="shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] border hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              title={sortMode === 'recent' ? '当前：最新活跃优先（点击切为最早待办优先）' : '当前：最早待办优先（点击切为最新活跃优先）'}
            >
              <ArrowDownWideNarrow className="w-3 h-3" />
              <span>{sortMode === 'recent' ? '最新' : '最早'}</span>
            </button>
          </div>
        </div>

        {suspectedCount > 0 ? (
          <div className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <div
              className="px-3 py-1.5 text-[11px] flex items-center justify-between"
              style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
            >
              <span>有 {suspectedCount} 条事项疑似已解决</span>
              <button onClick={() => setBatchSuspectOpen((v) => !v)} className="underline cursor-pointer font-medium">
                {batchSuspectOpen ? '收起' : '快速核对'}
              </button>
            </div>
            {batchSuspectOpen ? (
              <div className="max-h-48 overflow-y-auto divide-y p-1.5 space-y-1" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                {suspectedItems.map((si) => (
                  <div key={si.id} className="p-2 rounded flex items-center justify-between gap-2 text-[11px]" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <span className="truncate flex-1 cursor-pointer hover:underline" onClick={() => selectTodo(si.id)}>
                      {si.title}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => completeTodo(si.id)}
                        className="px-1.5 py-0.5 rounded text-white cursor-pointer"
                        style={{ backgroundColor: 'var(--success)' }}
                      >
                        完成
                      </button>
                      <button
                        onClick={() => clearSuspected(si.id)}
                        className="px-1.5 py-0.5 rounded border cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        未好
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {loadingList && !items.length ? (
            <div className="p-6 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
              正在加载事项队列...
            </div>
          ) : !filteredItems.length ? (
            <div className="p-8 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
              暂无匹配事项。可点击右上角「同步」或「分析新消息」。
            </div>
          ) : (
            filteredItems.map((item) => {
              const active = item.id === selectedId;
              const badge = item.investStatus ? INVEST_BADGE[item.investStatus] : null;
              const stripeColor =
                item.priority === 'high'
                  ? 'var(--danger)'
                  : item.investStatus === 'concluded'
                    ? 'var(--success)'
                    : 'transparent';
              return (
                <div
                  key={item.id}
                  onClick={() => selectTodo(item.id)}
                  className="group relative pl-3 pr-2.5 py-2.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                    borderLeft: `3px solid ${stripeColor}`
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-medium text-[13px] leading-snug line-clamp-1 flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                      {item.pinned ? <Star className="w-3 h-3 shrink-0 fill-amber-400 text-amber-400" /> : null}
                      <span className="truncate">{item.title}</span>
                    </div>
                    <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {relTime(item.lastActivityAt)}
                    </span>
                  </div>
                  <div className="mt-1 text-[12px] line-clamp-1" style={{ color: 'var(--text-secondary)' }}>
                    {item.summary || '（无摘要）'}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                    {item.projectName || item.project || item.projectId ? (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                      >
                        {item.projectName || item.project || item.projectId}
                      </span>
                    ) : null}
                    <span className="text-[11px] truncate max-w-[140px]" style={{ color: 'var(--text-muted)' }}>
                      {item.conversationTitle}
                    </span>
                    {badge ? (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium ml-auto"
                        style={{ backgroundColor: badge.bg, color: badge.color }}
                      >
                        {badge.label}
                      </span>
                    ) : null}
                    {item.suspectedResolvedAt ? (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                        style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
                      >
                        疑似已解决
                      </span>
                    ) : null}
                  </div>
                  <div className="hidden group-hover:flex items-center gap-1 absolute right-2 bottom-2 bg-[var(--bg-surface)] px-1 py-0.5 rounded border shadow-sm" style={{ borderColor: 'var(--border-subtle)' }}>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        completeTodo(item.id);
                      }}
                      title="标记完成"
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--success)] cursor-pointer"
                    >
                      <Check className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        dismissTodo(item.id, 'todo');
                      }}
                      title="忽略当前事项"
                      className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 中栏：统一因果工作区 + 吸底 Dock */}
      <main className="flex-1 min-w-0 flex flex-col" style={{ backgroundColor: 'var(--bg-base)' }}>
        {!todo ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2" style={{ color: 'var(--text-muted)' }}>
            <Sparkles className="w-8 h-8 opacity-40" />
            <div className="text-[13px]">从左侧选择一个事项开始排查或回复</div>
          </div>
        ) : (
          <>
            {/* 吸顶头 */}
            <div
              className="shrink-0 px-5 py-3 border-b flex items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold truncate">{todo.title}</h2>
                  {todo.projectName || todo.project || todo.projectId ? (
                    <span
                      className="text-[11px] px-2 py-0.5 rounded font-medium shrink-0"
                      style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
                    >
                      {todo.projectName || todo.project || todo.projectId}
                      {todo.projectSource === 'member' && todo.projectMember ? ` · 按人员 ${todo.projectMember}` : ''}
                      {todo.projectSource === 'pinned' ? ' · 会话固定' : ''}
                    </span>
                  ) : null}
                  {projectOptions.length ? (
                    <select
                      value={todo.project || todo.projectId || ''}
                      onChange={async (e) => {
                        const nextProj = e.target.value;
                        try {
                          await invoke('conversation.bindProject', {
                            conversationId: todo.conversationId,
                            projectId: nextProj
                          });
                          await selectTodo(todo.id);
                          notify('success', nextProj ? '已将当前会话固定绑定到该项目' : '已取消会话固定项目绑定');
                        } catch (err) {
                          notify('error', err instanceof Error ? err.message : String(err));
                        }
                      }}
                      title="将该会话固定绑定到指定项目（优先级最高）"
                      className="h-6 px-1.5 rounded border text-[11px] shrink-0 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)'
                      }}
                    >
                      <option value="">自动识别项目</option>
                      {projectOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          绑定：{p.name}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
                <div className="text-[11px] mt-0.5 flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                  <span>来源：{todo.conversationTitle}</span>
                  <span>·</span>
                  <span>{Number(todo.conversationType) === 1 ? '私聊' : '群聊'}</span>
                  <span>·</span>
                  <span>更新于 {fmtTime(todo.lastActivityAt)}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 relative">
                <button
                  onClick={() => togglePin(todo.id, !todo.pinned)}
                  className="w-7 h-7 rounded flex items-center justify-center border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                  title={todo.pinned ? '取消置顶' : '置顶此事项（置顶事项不会自动过期）'}
                >
                  <Star className={`w-3.5 h-3.5 ${todo.pinned ? 'fill-amber-400 text-amber-400' : ''}`} style={!todo.pinned ? { color: 'var(--text-secondary)' } : undefined} />
                </button>
                <div className="relative">
                  <button
                    onClick={() => setDueMenuOpen((v) => !v)}
                    className="w-7 h-7 rounded flex items-center justify-center border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: todo.dueAt ? 'var(--warning)' : 'var(--text-secondary)'
                    }}
                    title={todo.dueAt ? `截止：${fmtTime(todo.dueAt)}` : '设置截止时间'}
                  >
                    <CalendarClock className="w-3.5 h-3.5" />
                  </button>
                  {dueMenuOpen ? (
                    <div
                      className="absolute right-0 top-8 z-30 w-36 rounded-lg border shadow-lg p-1 text-[12px]"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                    >
                      <button onClick={() => pickDuePreset(0)} className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
                        今天 18:00
                      </button>
                      <button onClick={() => pickDuePreset(1)} className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[var(--bg-hover)] cursor-pointer">
                        明天 18:00
                      </button>
                      {todo.dueAt ? (
                        <button
                          onClick={async () => {
                            const ok = await setDueAt(todo.id, 0);
                            if (ok) setDueMenuOpen(false);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--danger)] cursor-pointer"
                        >
                          清除截止时间
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <button
                  onClick={async () => {
                    const res = await reviewSingleResolution(todo.id);
                    if (!res) return;
                    notify('info', res?.resolved ? '已确认解决并移出队列' : res?.suspected ? '标记为疑似已解决' : '暂未发现解决确认信号');
                  }}
                  disabled={Boolean(busyOp)}
                  className="px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  检查已解决
                </button>
                <button
                  onClick={() => completeTodo(todo.id)}
                  disabled={Boolean(busyOp)}
                  className="px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--success)' }}
                >
                  完成
                </button>
                <button
                  onClick={() => dismissTodo(todo.id, 'todo')}
                  disabled={Boolean(busyOp)}
                  className="px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  忽略
                </button>
                <button
                  onClick={() => setInspectorOpen(!inspectorOpen)}
                  className="w-7 h-7 rounded flex items-center justify-center border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: inspectorOpen ? 'var(--brand)' : 'var(--text-secondary)'
                  }}
                  title="切换右侧诊断与代码抽屉"
                >
                  <PanelRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 中部滚动内容：疑似解决提醒 + 关键消息 + 排查进度时间线 */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {todo.suspectedResolvedAt ? (
                <div
                  className="p-3 rounded-lg border flex items-center justify-between gap-3"
                  style={{ backgroundColor: 'var(--warning-soft)', borderColor: 'var(--warning)' }}
                >
                  <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--warning)' }}>
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>系统检测到对方可能已确认问题解决，是否完成此事项？</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => completeTodo(todo.id)}
                      className="px-2.5 h-6 rounded text-[11px] font-medium text-white cursor-pointer"
                      style={{ backgroundColor: 'var(--success)' }}
                    >
                      确认完成
                    </button>
                    <button
                      onClick={() => clearSuspected(todo.id)}
                      className="px-2.5 h-6 rounded text-[11px] border cursor-pointer"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                    >
                      还没解决
                    </button>
                  </div>
                </div>
              ) : null}

              {/* 关键消息流（IM 气泡风格） */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-[11px] font-medium uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    会话上下文 ({detail?.messages?.length || 0} 条)
                  </div>
                  {(detail?.messages?.length || 0) > 15 ? (
                    <button
                      onClick={() => setShowAllMessages((v) => !v)}
                      className="text-[11px] hover:underline cursor-pointer"
                      style={{ color: 'var(--brand)' }}
                    >
                      {showAllMessages ? '只看最近 15 条' : `展开全部 ${detail?.messages?.length} 条`}
                    </button>
                  ) : null}
                </div>
                <ChatBubbleList
                  messages={showAllMessages ? (detail?.messages || []) : (detail?.messages || []).slice(-15)}
                  showContextBadge
                />
              </div>

              {/* 实时排查阶段条 / 防抖倒计时条 */}
              {activePhase && activePhase.phase !== 'idle' && activePhase.detail ? (
                <div
                  className="px-3 py-2 rounded-lg border flex items-center gap-2 text-[12px]"
                  style={{ backgroundColor: 'var(--brand-soft)', borderColor: 'var(--brand)', color: 'var(--brand)' }}
                >
                  <Sparkles className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>第 {activePhase.round} 轮排查：{activePhase.detail}</span>
                </div>
              ) : null}

              {activeDebounce && activeDebounce.fireAt > nowMs ? (
                <div
                  className="px-3 py-2 rounded-lg border flex items-center justify-between gap-2 text-[12px]"
                  style={{ backgroundColor: 'var(--brand-soft)', borderColor: 'var(--brand)', color: 'var(--brand)' }}
                >
                  <span className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    收到对方新消息，{Math.max(1, Math.ceil((activeDebounce.fireAt - nowMs) / 1000))} 秒后自动启动下一轮排查…
                  </span>
                  <button
                    onClick={() => flushDebounce(todo.id)}
                    className="px-2 h-6 rounded text-[11px] font-medium text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--brand)' }}
                  >
                    立即续轮
                  </button>
                </div>
              ) : null}

              {/* 多轮排查进度与结论摘要 */}
              {inv && inv.investStatus !== 'idle' ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="text-[11px] font-medium uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      排查轮次记录 (第 {inv.round} 轮)
                    </div>
                    {inv.investStatus === 'investigating' || inv.investStatus === 'awaiting_reply' ? (
                      <button
                        onClick={stopInvestigation}
                        className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--warning)' }}
                      >
                        <StopCircle className="w-3 h-3" /> 停止排查
                      </button>
                    ) : null}
                  </div>
                  <div className="space-y-2">
                    {inv.turns.map((t) => (
                      <div
                        key={`${t.round}-${t.createdAt}`}
                        className="p-2.5 rounded-lg border-l-2 border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          borderLeftColor:
                            t.verdict === 'concluded'
                              ? 'var(--success)'
                              : t.verdict === 'need_info'
                                ? 'var(--warning)'
                                : 'var(--danger)'
                        }}
                      >
                        <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          <span>第 {t.round} 轮 · {fmtTime(t.createdAt)}</span>
                          <span>{t.evidenceCount ? `证据 ${t.evidenceCount} 处` : ''}</span>
                        </div>
                        <div className="mt-1 text-[12px]" style={{ color: 'var(--text-primary)' }}>
                          {t.verdict === 'concluded'
                            ? '✅ 已定位原因并生成排查结论（见右侧结论栏）'
                            : t.verdict === 'need_info'
                              ? `追问：${t.followupText}`
                              : t.error || t.verdict}
                        </div>
                        {t.missing?.length ? (
                          <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            仍缺：{t.missing.join('、')}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

            {/* 底部吸底 Action Dock */}
            <div
              className="shrink-0 p-3 border-t space-y-2"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => startInvestigation(inv?.investStatus === 'concluded' || inv?.investStatus === 'stopped')}
                    disabled={busyOp === 'investigate' || inv?.investStatus === 'investigating'}
                    className="flex items-center gap-1.5 px-3 h-7 rounded-md text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer"
                    style={{ backgroundColor: 'var(--brand)' }}
                  >
                    {inv?.investStatus === 'concluded' || inv?.investStatus === 'stopped' ? (
                      <RotateCcw className="w-3.5 h-3.5" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {busyOp === 'investigate'
                        ? '正在排查…'
                        : inv?.investStatus === 'concluded' || inv?.investStatus === 'stopped'
                          ? '重新排查'
                          : '开始排查'}
                    </span>
                  </button>

                  <button
                    onClick={toggleSendMode}
                    className="flex items-center gap-1 px-2.5 h-7 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    title="切换信息不足时追问的发送模式"
                  >
                    {inv?.sendMode === 'confirm' ? <Eye className="w-3.5 h-3.5" /> : <Zap className="w-3.5 h-3.5" />}
                    <span>{inv?.sendMode === 'confirm' ? '追问需确认' : '追问自动发'}</span>
                  </button>

                  {!draft ? (
                    <button
                      onClick={createManualDraft}
                      disabled={Boolean(busyOp)}
                      className="px-2.5 h-7 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      人工起草
                    </button>
                  ) : null}
                </div>

                {inv?.investStatus === 'awaiting_reply' ? (
                  <span className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--brand)' }}>
                    <Clock className="w-3.5 h-3.5" /> 等待对方回复中，收到消息将自动续轮
                  </span>
                ) : null}
              </div>

              {draft ? (
                <div className="space-y-2">
                  <textarea
                    value={currentText}
                    onChange={(e) => setDraftText(todo.id, e.target.value)}
                    rows={3}
                    placeholder="输入发给对方的 IM 短回复..."
                    className="w-full p-2.5 rounded-lg border text-[13px] outline-none resize-none focus:border-[var(--brand)]"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)'
                    }}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px]">
                      <span
                        className="px-2 py-0.5 rounded font-medium"
                        style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
                      >
                        发送至：{todo.conversationTitle}
                      </span>
                      <span style={{ color: currentText.trim().length > limit ? 'var(--danger)' : 'var(--text-muted)' }}>
                        {currentText.trim().length} / {limit} 字
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={saveDraft}
                        disabled={Boolean(busyOp)}
                        className="px-2.5 h-7 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        保存草稿
                      </button>
                      <button
                        onClick={() => handleSend(false, false)}
                        disabled={Boolean(busyOp) || !currentText.trim()}
                        className="flex items-center gap-1.5 px-3 h-7 rounded-md text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer"
                        style={{ backgroundColor: 'var(--success)' }}
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{busyOp === 'send' ? '发送中…' : '确认发送'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </>
        )}
      </main>

      {/* 右栏：可拖拽调整宽度的 Inspector 抽屉 */}
      {inspectorOpen && todo ? (
        <aside
          className="relative shrink-0 flex flex-col border-l"
          style={{
            width: `${inspectorWidth}px`,
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)'
          }}
        >
          {/* 左边缘拖拽手柄：拖动调宽，双击恢复默认 */}
          <div
            onMouseDown={handleInspectorResizeStart}
            onDoubleClick={() => persistInspectorWidth(INSPECTOR_DEFAULT_WIDTH)}
            title="拖拽调整右侧面板宽度（双击恢复默认）"
            className="group absolute left-0 top-0 bottom-0 w-1.5 -ml-[3px] z-20 cursor-col-resize flex items-center justify-center"
          >
            <div
              className={`w-[2px] h-full transition-colors ${resizingInspector ? 'bg-[var(--brand)]' : 'bg-transparent group-hover:bg-[var(--brand)]/60'}`}
            />
          </div>

          <div className="h-10 px-3 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setInspectorTab('conclusion')}
                className="px-2.5 py-1 rounded text-[12px] font-medium cursor-pointer"
                style={{
                  backgroundColor: inspectorTab === 'conclusion' ? 'var(--brand-soft)' : 'transparent',
                  color: inspectorTab === 'conclusion' ? 'var(--brand)' : 'var(--text-secondary)'
                }}
              >
                结论与证据
              </button>
              <button
                onClick={() => setInspectorTab('code')}
                className="px-2.5 py-1 rounded text-[12px] font-medium cursor-pointer"
                style={{
                  backgroundColor: inspectorTab === 'code' ? 'var(--brand-soft)' : 'transparent',
                  color: inspectorTab === 'code' ? 'var(--brand)' : 'var(--text-secondary)'
                }}
              >
                项目代码排查
              </button>
            </div>
            <button
              onClick={() =>
                persistInspectorWidth(inspectorWidth >= INSPECTOR_WIDE_WIDTH - 40 ? INSPECTOR_DEFAULT_WIDTH : INSPECTOR_WIDE_WIDTH)
              }
              className="w-6 h-6 rounded flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              style={{ color: 'var(--text-secondary)' }}
              title={inspectorWidth >= INSPECTOR_WIDE_WIDTH - 40 ? '恢复默认宽度' : '加宽面板以便阅读结论与代码'}
            >
              {inspectorWidth >= INSPECTOR_WIDE_WIDTH - 40 ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {inspectorTab === 'conclusion' ? (
              inv?.conclusion ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--success)' }}>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>排查结论 · 置信度 {Math.round(Number(inv.conclusion.confidence || 0) * 100)}%</span>
                  </div>
                  <div>
                    <div className="text-[11px] mb-0.5" style={{ color: 'var(--text-muted)' }}>问题定位</div>
                    <div className="text-[12px] p-2 rounded border break-words [overflow-wrap:anywhere] select-text" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      {inv.conclusion.problem || '—'}
                    </div>
                  </div>
                  {inv.conclusion.cause ? (
                    <div>
                      <div className="text-[11px] mb-0.5" style={{ color: 'var(--text-muted)' }}>原因分析</div>
                      <div className="text-[12px] p-2 rounded border whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                        {inv.conclusion.cause}
                      </div>
                    </div>
                  ) : null}
                  <div>
                    <div className="text-[11px] mb-0.5" style={{ color: 'var(--text-muted)' }}>解决方案</div>
                    <div className="text-[12px] p-2 rounded border whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      {inv.conclusion.solution || '—'}
                    </div>
                  </div>
                  {inv.conclusion.evidence?.length ? (
                    <div>
                      <div className="text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>代码证据（点击在本地 IDE 中打开）</div>
                      <div className="space-y-1">
                        {inv.conclusion.evidence.map((ev, i) => (
                          <button
                            key={i}
                            onClick={() => openInIde(ev)}
                            className="w-full text-left text-[11px] font-mono px-2 py-1 rounded border flex items-center gap-1.5 hover:border-[var(--brand)] cursor-pointer transition-colors"
                            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                            title="在本地 IDE 中定位此代码行"
                          >
                            <FileCode className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--brand)' }} />
                            <span className="truncate flex-1">{ev}</span>
                            <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  <div className="pt-2 border-t flex items-center gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <button
                      onClick={async () => {
                        try {
                          const res = await invoke<{ day: string; title: string }>('report.adoptConclusion', { todoId: todo.id });
                          notify('success', `已将「${res.title}」并入 ${res.day} 任务清单`);
                        } catch (err) {
                          notify('error', err instanceof Error ? err.message : String(err));
                        }
                      }}
                      className="flex-1 h-7 rounded-md text-[12px] font-medium border hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--brand)', color: 'var(--brand)' }}
                    >
                      并入今日工时
                    </button>
                  </div>
                </div>
              ) : draft?.evidence?.length || draft?.internalSummary?.length ? (
                <div className="space-y-3">
                  {draft.internalSummary?.length ? (
                    <div>
                      <div className="text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>内部诊断</div>
                      <ul className="space-y-1 text-[12px] list-disc pl-4">
                        {draft.internalSummary.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {draft.evidence?.length ? (
                    <div>
                      <div className="text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>参考代码（点击跳 IDE）</div>
                      <div className="space-y-1.5">
                        {draft.evidence.map((ev, i) => (
                          <button
                            key={i}
                            onClick={() => openInIde(ev.relative, ev.line)}
                            className="w-full text-left p-2 rounded border text-[11px] hover:border-[var(--brand)] cursor-pointer transition-colors"
                            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="font-mono font-medium flex items-center justify-between gap-1" style={{ color: 'var(--brand)' }}>
                              <span className="truncate">{ev.relative}:{ev.line}</span>
                              <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
                            </div>
                            <div className="mt-0.5 font-mono truncate" style={{ color: 'var(--text-secondary)' }}>
                              {ev.text}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="py-12 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  点击下方「开始排查」后，定位结论与代码依据将显示在这里。
                </div>
              )
            ) : (
              <div className="space-y-2.5">
                <div className="flex gap-1.5">
                  <input
                    value={codePattern}
                    onChange={(e) => setCodePattern(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleCodeSearch()}
                    placeholder="输入接口/类名/报错关键词..."
                    className="flex-1 h-7 px-2.5 rounded border text-[12px] outline-none"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)'
                    }}
                  />
                  <button
                    onClick={handleCodeSearch}
                    disabled={searchingCode}
                    className="px-2.5 h-7 rounded text-[12px] text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--brand)' }}
                  >
                    <Code2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="space-y-1.5">
                  {codeHits.map((hit, idx) => (
                    <button
                      key={idx}
                      onClick={() => openInIde(hit.relative, hit.line)}
                      className="w-full text-left p-2 rounded border text-[11px] hover:border-[var(--brand)] cursor-pointer transition-colors"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="font-mono font-medium flex items-center justify-between gap-1" style={{ color: 'var(--brand)' }}>
                        <span className="truncate">{hit.relative}:{hit.line}</span>
                        <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
                      </div>
                      <div className="mt-0.5 font-mono line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                        {hit.text}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </aside>
      ) : null}
    </div>
  );
}
