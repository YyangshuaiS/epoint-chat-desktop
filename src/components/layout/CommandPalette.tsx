import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Sparkles, RefreshCw, Sun, Moon, CheckSquare, MessageSquare, FileSpreadsheet, ShieldCheck, Settings, PanelLeft, Inbox, Monitor, ArrowUpCircle } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { useWorkbenchStore } from '../../stores/workbenchStore';
import { useUpdaterStore } from '../../stores/updaterStore';
import { invoke } from '../../lib/ipc';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: typeof Search;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { setTab, triggerSync, toggleTheme, toggleNavExpanded, theme, notify } = useAppStore();
  const { items, selectTodo, scanNow, reviewAllResolutions } = useWorkbenchStore();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const actions = useMemo(() => {
    const base: PaletteAction[] = [
      {
        id: 'act-sync',
        group: '快捷操作',
        label: '立即增量同步消息',
        hint: 'Sync',
        icon: RefreshCw,
        run: () => triggerSync(true)
      },
      {
        id: 'act-scan',
        group: '快捷操作',
        label: '分析新消息队列',
        hint: 'Scan',
        icon: Sparkles,
        run: () => {
          setTab('workbench');
          scanNow()
            .then((res) => notify('success', `分析完成：新增 ${res?.created || 0}、合并 ${res?.merged || 0}`))
            .catch((e) => notify('error', e instanceof Error ? e.message : String(e)));
        }
      },
      {
        id: 'act-resolve',
        group: '快捷操作',
        label: '批量检查已解决事项',
        icon: CheckSquare,
        run: () => {
          setTab('workbench');
          reviewAllResolutions()
            .then((res) => notify('info', `复核完成：自动完成 ${res?.resolved || 0}，疑似 ${res?.suspected || 0}`))
            .catch((e) => notify('error', e instanceof Error ? e.message : String(e)));
        }
      },
      {
        id: 'act-theme',
        group: '快捷操作',
        label: theme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
        icon: theme === 'dark' ? Sun : Moon,
        run: () => toggleTheme()
      },
      {
        id: 'act-oa-widget',
        group: '快捷操作',
        label: '打开 / 隐藏 OA 桌面待办小工具',
        icon: Monitor,
        run: () => {
          invoke('oaWidget.toggle')
            .then((res: any) => {
              if (res?.ok === false) notify('warning', res.error || '请先在设置页启用 OA 桌面待办小工具');
              else notify('success', res?.visible ? 'OA 桌面待办小工具已打开' : 'OA 桌面待办小工具已隐藏');
            })
            .catch((e) => notify('error', e instanceof Error ? e.message : String(e)));
        }
      },
      {
        id: 'act-nav',
        group: '快捷操作',
        label: '展开 / 收起左侧菜单栏',
        icon: PanelLeft,
        run: () => toggleNavExpanded()
      },
      {
        id: 'act-check-update',
        group: '快捷操作',
        label: '检查应用更新',
        hint: 'Update',
        icon: ArrowUpCircle,
        run: () => {
          const updater = useUpdaterStore.getState();
          const status = updater.info?.status;
          if (status === 'available' || status === 'downloading' || status === 'downloaded') {
            updater.openModal();
          } else {
            void updater.checkForUpdates(true);
          }
        }
      },
      { id: 'nav-wb', group: '页面跳转', label: '前往排查工作台', icon: CheckSquare, run: () => setTab('workbench') },
      { id: 'nav-msg', group: '页面跳转', label: '前往消息整理', icon: MessageSquare, run: () => setTab('messages') },
      { id: 'nav-oa', group: '页面跳转', label: '前往 OA 消息归纳', icon: Inbox, run: () => setTab('oa') },
      { id: 'nav-rep', group: '页面跳转', label: '前往任务清单', icon: FileSpreadsheet, run: () => setTab('reports') },
      { id: 'nav-aud', group: '页面跳转', label: '前往操作审计', icon: ShieldCheck, run: () => setTab('audit') },
      { id: 'nav-set', group: '页面跳转', label: '前往系统设置', icon: Settings, run: () => setTab('settings') }
    ];

    const todoActions: PaletteAction[] = items.slice(0, 40).map((item) => ({
      id: `todo-${item.id}`,
      group: '活跃事项',
      label: item.title,
      hint: `${item.project || item.projectName || ''} · ${item.conversationTitle}`.replace(/^ · /, ''),
      icon: CheckSquare,
      run: () => {
        setTab('workbench');
        selectTodo(item.id);
      }
    }));

    const all = [...base, ...todoActions];
    const q = query.trim().toLowerCase();
    if (!q) return all.slice(0, 14);
    return all.filter((a) => `${a.label} ${a.hint || ''} ${a.group}`.toLowerCase().includes(q)).slice(0, 18);
  }, [items, query, theme]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const exec = (action?: PaletteAction) => {
    if (!action) return;
    onClose();
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/55 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-3.5 h-11 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => (actions.length ? (i + 1) % actions.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => (actions.length ? (i - 1 + actions.length) % actions.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                exec(actions[activeIdx]);
              }
            }}
            placeholder="搜索事项、跳转页面或执行快捷命令..."
            className="flex-1 bg-transparent text-[13px] outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
            Esc
          </span>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-1.5 space-y-0.5">
          {!actions.length ? (
            <div className="py-8 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
              没有匹配的命令或事项
            </div>
          ) : (
            actions.map((act, idx) => {
              const Icon = act.icon;
              const active = idx === activeIdx;
              return (
                <button
                  key={act.id}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => exec(act)}
                  className="w-full px-3 py-2 rounded-lg flex items-center gap-2.5 text-left cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                    color: active ? 'var(--brand)' : 'var(--text-primary)'
                  }}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="text-[13px] truncate flex-1">{act.label}</span>
                  {act.hint ? (
                    <span className="text-[11px] truncate max-w-[160px]" style={{ color: 'var(--text-muted)' }}>
                      {act.hint}
                    </span>
                  ) : null}
                  <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
                    {act.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
