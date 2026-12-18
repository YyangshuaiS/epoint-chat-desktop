import { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Pin,
  PanelRight,
  Monitor,
  ExternalLink,
  X,
  Check,
  ChevronRight,
  ChevronDown,
  Link2,
  AlertTriangle
} from 'lucide-react';
import { invoke, subscribeEvents } from '../../lib/ipc';
import {
  type OaAutoLog,
  type OaMessage,
  type OaWidgetState,
  autoLogStatusLabel,
  formatDdl,
  fmtOaShortTime,
  isActiveOaMessage,
  isAutoLogDryRun,
  isFilteredOaMessage,
  isMailReadTracking,
  priorityMeta
} from './oaUi';

const SECTIONS: Array<{ key: 'P0' | 'P1' | 'P2'; label: string; color: string }> = [
  { key: 'P0', label: 'P0 紧急必办', color: 'var(--danger)' },
  { key: 'P1', label: 'P1 重要关注', color: 'var(--warning)' },
  { key: 'P2', label: 'P2 一般提醒', color: 'var(--brand)' }
];

const MODE_OPTIONS: Array<{ id: 'pin' | 'dock' | 'desktop'; label: string; icon: typeof Pin; title: string }> = [
  { id: 'pin', label: '置顶', icon: Pin, title: '置顶悬浮（始终保持在最前）' },
  { id: 'dock', label: '贴边', icon: PanelRight, title: '贴边自动隐藏（靠屏幕边缘停靠）' },
  { id: 'desktop', label: '贴层', icon: Monitor, title: '常规桌面贴层（不遮挡其他窗口）' }
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * OA 桌面待办小工具独立视图（?view=oa-widget）。
 *
 * - 顶部可拖拽栏：标题、未读/P0 角标、一键同步/研判、模式切换、打开主面板、隐藏
 * - 按 P0/P1/P2 分区展示，groupByTemplate: true 折叠系统机器人重复告警（已合并 N 条）
 * - 底部常驻「⚡ 已自动办理」「🛡 已自动过滤」双抽屉
 */
export function OaWidgetApp() {
  const [messages, setMessages] = useState<OaMessage[]>([]);
  const [filtered, setFiltered] = useState<OaMessage[]>([]);
  const [autoLogs, setAutoLogs] = useState<OaAutoLog[]>([]);
  const [autoTotal, setAutoTotal] = useState(0);
  const [widgetState, setWidgetState] = useState<OaWidgetState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [autoOpen, setAutoOpen] = useState(false);
  const [filteredOpen, setFilteredOpen] = useState(false);
  const [now, setNow] = useState(Date.now());

  const loadMessages = async () => {
    try {
      const [activeRes, filteredRes] = await Promise.all([
        invoke<{ items: OaMessage[]; total: number }>('oaListMessages', { limit: 200, groupByTemplate: true }),
        invoke<{ items: OaMessage[]; total: number }>('oaListMessages', { limit: 200, groupByTemplate: false })
      ]);
      setMessages((activeRes?.items || []).filter(isActiveOaMessage));
      setFiltered((filteredRes?.items || []).filter(isFilteredOaMessage));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  };

  const loadAutoLogs = async () => {
    try {
      const res = await invoke<{ items: OaAutoLog[]; total: number }>('oaListAutoLogs', { limit: 50 });
      setAutoLogs(res?.items || []);
      setAutoTotal(Number(res?.total || 0));
    } catch {
      /* 抽屉日志失败不阻断主列表 */
    }
  };

  const loadWidgetState = async () => {
    try {
      const state = await invoke<OaWidgetState>('oaWidget.getState');
      setWidgetState(state);
    } catch {
      /* 非浮窗环境忽略 */
    }
  };

  const refresh = async () => {
    await Promise.all([loadMessages(), loadAutoLogs(), loadWidgetState()]);
  };

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    setLoading(true);
    refresh().finally(() => setLoading(false));
    const unsub = subscribeEvents((event) => {
      if (event.type === 'oa:updated' || event.type === 'oa:remind' || event.type === 'oa:p0_alert') {
        refresh();
      } else if (event.type === 'oaWidget:state') {
        setWidgetState(event.payload as OaWidgetState);
      }
    });
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => {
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
  const currentMode = widgetState?.mode || 'pin';

  const handleSync = async () => {
    if (busy === 'sync') return;
    setBusy('sync');
    try {
      await invoke('oaSync', { force: true });
      await invoke('oaTriage', { limit: 50 });
      await refresh();
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const handleVerdict = async (guid: string, action: string, options: Record<string, unknown> = {}) => {
    setBusy(`${action}:${guid}`);
    try {
      await invoke('oaUpdateVerdict', { messageGuid: guid, action, ...options });
      await refresh();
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

  const handleMode = async (mode: string) => {
    try {
      const state = await invoke<OaWidgetState>('oaWidget.setMode', { mode });
      setWidgetState(state);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handleOpenMain = async () => {
    try {
      await invoke('oaWidget.openMain');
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
    <div className="h-screen w-screen p-1.5" style={{ backgroundColor: 'transparent' }}>
      <div
        className="h-full w-full rounded-2xl border overflow-hidden flex flex-col shadow-2xl"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
      >
        {/* 顶部可拖拽栏 */}
        <header
          className="app-drag shrink-0 px-3 py-2 border-b flex items-center justify-between gap-2"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: 'var(--success)' }} />
            <span className="text-[12px] font-semibold truncate">OA 待办小工具</span>
            {grouped.P0.length > 0 ? (
              <span
                className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold shrink-0"
                style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}
              >
                P0 {grouped.P0.length}
              </span>
            ) : null}
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-full shrink-0"
              style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
              title="未读待办数 / 待办总数"
            >
              {unreadCount}/{messages.length}
            </span>
          </div>

          <div className="app-no-drag flex items-center gap-1 shrink-0">
            <button
              onClick={handleSync}
              disabled={busy === 'sync'}
              title="同步并研判"
              className="w-[26px] h-[26px] rounded-md flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
              style={{ color: 'var(--text-secondary)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
            </button>

            <div
              className="flex items-center rounded-md p-0.5 border"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              {MODE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = currentMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => handleMode(opt.id)}
                    title={opt.title}
                    className="h-5 px-1.5 rounded flex items-center gap-0.5 text-[10px] cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                      color: active ? 'var(--brand)' : 'var(--text-muted)'
                    }}
                  >
                    <Icon className="w-3 h-3" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              onClick={handleOpenMain}
              title="打开主面板"
              className="w-[26px] h-[26px] rounded-md flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleHide}
              title="隐藏小工具"
              className="w-[26px] h-[26px] rounded-md flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {error ? (
          <div
            className="shrink-0 px-3 py-1.5 text-[11px] flex items-center gap-1.5 border-b"
            style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)', borderColor: 'var(--border-subtle)' }}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
        ) : null}

        {/* 优先级分区待办列表 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 space-y-3">
          {loading && !messages.length ? (
            <div className="py-16 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
              正在加载 OA 待办…
            </div>
          ) : !messages.length ? (
            <div className="py-16 text-center space-y-1.5">
              <div className="text-[13px] font-medium">当前暂无待办事项</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                开启 OA 消息归纳总开关后将按轮询间隔自动同步
              </div>
            </div>
          ) : (
            SECTIONS.map((section) => {
              const list = grouped[section.key];
              if (!list.length) return null;
              return (
                <section key={section.key} className="space-y-1.5">
                  <div className="flex items-center gap-1.5 px-0.5">
                    <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: section.color }} />
                    <span className="text-[11px] font-semibold" style={{ color: section.color }}>
                      {section.label}
                    </span>
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {list.length}
                    </span>
                  </div>
                  {list.map((msg) => {
                    const meta = priorityMeta(msg.priority);
                    const ddl = formatDdl(msg.ddlAt, now);
                    const mailRead = isMailReadTracking(msg);
                    const busyKey = busy.endsWith(`:${msg.messageGuid}`) ? busy.split(':')[0] : '';
                    return (
                      <div
                        key={msg.messageGuid}
                        className="rounded-lg border border-l-[3px] p-2.5 space-y-1.5"
                        style={{
                          backgroundColor: 'var(--bg-base)',
                          borderColor: 'var(--border-subtle)',
                          borderLeftColor: meta.color
                        }}
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                            style={{ backgroundColor: meta.bg, color: meta.color }}
                          >
                            {meta.label}
                          </span>
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded"
                            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                          >
                            {msg.typeName || '未分类'}
                          </span>
                          {mailRead ? (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded border"
                              style={{
                                backgroundColor: 'var(--warning-soft)',
                                color: 'var(--warning)',
                                borderColor: 'var(--warning)'
                              }}
                            >
                              邮件已读·持续追踪
                            </span>
                          ) : null}
                          {Number(msg.collapsedCount || 0) > 0 ? (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
                            >
                              已合并 {Number(msg.collapsedCount)} 条
                            </span>
                          ) : null}
                          {ddl ? (
                            <span
                              className="ml-auto text-[10px] px-1.5 py-0.5 rounded font-medium flex items-center gap-0.5 shrink-0"
                              style={{
                                backgroundColor: ddl.overdue
                                  ? 'var(--danger-soft)'
                                  : ddl.urgent
                                    ? 'var(--warning-soft)'
                                    : 'var(--bg-elevated)',
                                color: ddl.overdue
                                  ? 'var(--danger)'
                                  : ddl.urgent
                                    ? 'var(--warning)'
                                    : 'var(--text-secondary)'
                              }}
                            >
                              ⏰ {ddl.text}
                            </span>
                          ) : null}
                        </div>

                        <div className="text-[12px] font-semibold leading-snug">{msg.title}</div>
                        <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {msg.fromUser || '未知发件人'} · {fmtOaShortTime(msg.sendTime)}
                        </div>
                        {msg.reason ? (
                          <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            <span style={{ color: 'var(--text-muted)' }}>研判：</span>
                            {msg.reason}
                          </div>
                        ) : null}
                        {msg.actionSummary ? (
                          <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            <span style={{ color: 'var(--text-muted)' }}>行动：</span>
                            {msg.actionSummary}
                          </div>
                        ) : null}

                        <div className="pt-1.5 border-t flex items-center justify-between gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                          <button
                            onClick={() => handleOpenUrl(msg.linkUrl, msg.title)}
                            disabled={!msg.linkUrl}
                            title={msg.linkUrl ? '通过客户端免登链路打开原 OA' : '该消息没有原文链接'}
                            className="flex items-center gap-1 px-2 h-6 rounded text-[11px] border hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                          >
                            <Link2 className="w-3 h-3" />
                            打开原 OA
                          </button>
                          <div className="flex items-center gap-1">
                            <select
                              value={String(msg.priority || 'P2')}
                              disabled={Boolean(busyKey)}
                              onChange={(e) =>
                                handleVerdict(msg.messageGuid, 'setPriority', { priority: e.target.value })
                              }
                              title="修改优先级"
                              className="h-6 px-1 rounded text-[10.5px] border outline-none cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)'
                              }}
                            >
                              <option value="P0">P0</option>
                              <option value="P1">P1</option>
                              <option value="P2">P2</option>
                            </select>
                            <button
                              onClick={() => handleVerdict(msg.messageGuid, 'done')}
                              disabled={Boolean(busyKey)}
                              className="flex items-center gap-0.5 px-1.5 h-6 rounded text-[10.5px] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                              style={{ color: 'var(--success)' }}
                            >
                              <Check className="w-3 h-3" />
                              完成
                            </button>
                            <button
                              onClick={() => handleVerdict(msg.messageGuid, 'ignored')}
                              disabled={Boolean(busyKey)}
                              className="px-1.5 h-6 rounded text-[10.5px] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              忽略
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>
              );
            })
          )}
        </div>

        {/* 底部常驻双抽屉 */}
        <div
          className="shrink-0 border-t"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              onClick={() => setAutoOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-1.5 font-medium">
                ⚡ 已自动办理 ({autoTotal || autoLogs.length})
              </span>
              {autoOpen ? (
                <ChevronDown className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              )}
            </button>
            {autoOpen ? (
              <div className="px-2.5 pb-2.5 space-y-1.5 max-h-40 overflow-y-auto">
                {!autoLogs.length ? (
                  <div className="py-2 text-center text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    暂无自动办理记录
                  </div>
                ) : (
                  autoLogs.map((log) => (
                    <div
                      key={log.id}
                      className="p-2 rounded-md border text-[10.5px] space-y-1"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="px-1.5 py-0.5 rounded font-medium"
                          style={{
                            backgroundColor: isAutoLogDryRun(log.mode) ? 'var(--warning-soft)' : 'var(--success-soft)',
                            color: isAutoLogDryRun(log.mode) ? 'var(--warning)' : 'var(--success)'
                          }}
                        >
                          {isAutoLogDryRun(log.mode) ? 'Dry-Run 演练' : '真实执行'}
                        </span>
                        <span
                          className="px-1.5 py-0.5 rounded"
                          style={{
                            backgroundColor:
                              log.status === 'rejected_high_risk' || log.status === 'degraded'
                                ? 'var(--danger-soft)'
                                : 'var(--bg-elevated)',
                            color:
                              log.status === 'rejected_high_risk' || log.status === 'degraded'
                                ? 'var(--danger)'
                                : 'var(--text-secondary)'
                          }}
                        >
                          {autoLogStatusLabel(log.status)}
                        </span>
                        <span className="ml-auto" style={{ color: 'var(--text-muted)' }}>
                          {fmtOaShortTime(log.createdAt)}
                        </span>
                      </div>
                      <div className="font-medium truncate">{log.messageTitle || log.messageGuid}</div>
                      {log.reason ? (
                        <div style={{ color: 'var(--text-muted)' }}>
                          <span style={{ color: 'var(--danger)' }}>原因/降级：</span>
                          {log.reason}
                        </div>
                      ) : null}
                      {log.linkUrl ? (
                        <button
                          onClick={() => handleOpenUrl(log.linkUrl, log.messageTitle || '')}
                          className="flex items-center gap-1 hover:underline cursor-pointer"
                          style={{ color: 'var(--brand)' }}
                        >
                          <Link2 className="w-2.5 h-2.5" /> 原文链接
                        </button>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </div>

          <div>
            <button
              onClick={() => setFilteredOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                🛡 已自动过滤 ({filtered.length})
              </span>
              {filteredOpen ? (
                <ChevronDown className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
              )}
            </button>
            {filteredOpen ? (
              <div className="px-2.5 pb-2.5 space-y-1.5 max-h-44 overflow-y-auto">
                {!filtered.length ? (
                  <div className="py-2 text-center text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    暂无已过滤消息
                  </div>
                ) : (
                  filtered.map((msg) => (
                    <div
                      key={msg.messageGuid}
                      className="p-2 rounded-md border text-[10.5px] space-y-1"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium flex-1">{msg.title}</span>
                        <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>
                          {fmtOaShortTime(msg.sendTime)}
                        </span>
                      </div>
                      <div className="truncate" style={{ color: 'var(--text-muted)' }}>
                        {msg.fromUser || '未知发件人'} · {msg.reason || '已过滤'}
                      </div>
                      <div className="flex justify-end">
                        <button
                          onClick={() => handleVerdict(msg.messageGuid, 'rescue', { remember: true })}
                          disabled={Boolean(busy.endsWith(`:${msg.messageGuid}`))}
                          className="px-2 h-[22px] rounded border text-[10px] font-medium hover:bg-[var(--brand-soft)] cursor-pointer disabled:opacity-50"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--brand)' }}
                        >
                          捞回并记住
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
