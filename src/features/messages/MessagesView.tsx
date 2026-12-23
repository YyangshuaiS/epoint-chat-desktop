import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Download,
  Sparkles,
  Users,
  User,
  Calendar,
  X,
  MessageSquare
} from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { relTime, todayStr } from '../../lib/format';
import { useAppStore } from '../../stores/appStore';
import { ChatBubbleList, avatarChar, avatarColor } from '../../components/media/ChatBubbleList';

function dateStartMs(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime();
}

function dateEndMs(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return Date.now();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime();
}

export function MessagesView() {
  const notify = useAppStore((s) => s.notify);
  const [presetDays, setPresetDays] = useState<number | 'custom'>(7);
  const [from, setFrom] = useState(todayStr(-7));
  const [to, setTo] = useState(todayStr(0));
  const [convType, setConvType] = useState<'all' | '1' | '3'>('all');
  const [keyword, setKeyword] = useState('');
  const [conversations, setConversations] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [messages, setMessages] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryText, setSummaryText] = useState('');
  const chatEndRef = useRef<HTMLDivElement>(null);
  const convReqSeqRef = useRef(0);
  const msgReqSeqRef = useRef(0);
  const selectedIdRef = useRef('');
  const scrollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
    };
  }, []);

  const applyPreset = (days: number) => {
    const f = todayStr(-days);
    const t = todayStr(0);
    setPresetDays(days);
    setFrom(f);
    setTo(t);
    loadConversations({ fromStr: f, toStr: t });
  };

  const loadMessages = async (conversationId: string, range?: { fromMs: number; toMs: number }) => {
    const seq = ++msgReqSeqRef.current;
    selectedIdRef.current = conversationId;
    setSelectedId(conversationId);
    setSummaryText('');
    const fromMs = range ? range.fromMs : dateStartMs(from);
    const toMs = range ? range.toMs : dateEndMs(to);
    try {
      const res = await invoke<any>('listMessages', {
        conversationId,
        from: fromMs,
        to: toMs,
        limit: 300
      });
      if (seq !== msgReqSeqRef.current) return;
      const list = Array.isArray(res) ? res : (res?.messages || res?.items || []);
      setMessages(list);
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
      }
      scrollTimerRef.current = window.setTimeout(() => {
        scrollTimerRef.current = null;
        chatEndRef.current?.scrollIntoView({ behavior: 'auto' });
      }, 30);
    } catch (e) {
      if (seq !== msgReqSeqRef.current) return;
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const loadConversations = async (opts?: { fromStr?: string; toStr?: string; typeOverride?: 'all' | '1' | '3' }) => {
    const seq = ++convReqSeqRef.current;
    setLoading(true);
    const fStr = opts?.fromStr ?? from;
    const tStr = opts?.toStr ?? to;
    const tType = opts?.typeOverride ?? convType;
    const fromMs = dateStartMs(fStr);
    const toMs = dateEndMs(tStr);
    try {
      const res = await invoke<any>('listConversations', {
        from: fromMs,
        to: toMs,
        type: tType,
        keyword: keyword.trim(),
        limit: 200
      });
      if (seq !== convReqSeqRef.current) return;
      const list = Array.isArray(res) ? res : (res?.conversations || res?.items || []);
      setConversations(list);
      if (list.length) {
        const currentSelected = selectedIdRef.current;
        const keep = list.find((c: any) => (c.conversationId || c.id) === currentSelected);
        const targetId = keep ? (keep.conversationId || keep.id) : (list[0].conversationId || list[0].id);
        await loadMessages(targetId, { fromMs, toMs });
      } else {
        msgReqSeqRef.current += 1;
        selectedIdRef.current = '';
        setSelectedId('');
        setMessages([]);
      }
    } catch (e) {
      if (seq !== convReqSeqRef.current) return;
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === convReqSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    loadConversations();
  }, []);

  const currentConv = useMemo(
    () => conversations.find((c) => (c.conversationId || c.id) === selectedId) || null,
    [conversations, selectedId]
  );

  const handleSummarize = async () => {
    if (!currentConv) return;
    setSummarizing(true);
    try {
      const res = await invoke<any>('summarizeConversations', { cards: [currentConv], limit: 1 });
      const text =
        typeof res === 'string'
          ? res
          : res?.summary || res?.text || (Array.isArray(res?.items) ? res.items[0]?.summary : '') || JSON.stringify(res);
      setSummaryText(text || '未能生成有效摘要');
    } catch (e) {
      notify('error', `摘要失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSummarizing(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex">
      {/* 左侧 IM 会话列表 */}
      <aside
        className="w-[300px] shrink-0 flex flex-col border-r"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="p-3 border-b space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2" style={{ color: 'var(--text-muted)' }} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadConversations()}
              placeholder="搜索联系人、群名或消息内容..."
              className="w-full h-7 pl-8 pr-2.5 rounded-md border text-[12px] outline-none focus:border-[var(--brand)]"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)'
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-1">
            <div className="flex gap-1">
              {[
                { label: '今天', days: 0 },
                { label: '近3天', days: 3 },
                { label: '近7天', days: 7 },
                { label: '近30天', days: 30 }
              ].map((p) => (
                <button
                  key={p.days}
                  onClick={() => applyPreset(p.days)}
                  className="px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors"
                  style={{
                    backgroundColor: presetDays === p.days ? 'var(--brand-soft)' : 'var(--bg-elevated)',
                    color: presetDays === p.days ? 'var(--brand)' : 'var(--text-secondary)',
                    fontWeight: presetDays === p.days ? 600 : 400
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <button
              onClick={() => setPresetDays((v) => (v === 'custom' ? 7 : 'custom'))}
              title="自定义日期范围"
              className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: presetDays === 'custom' ? 'var(--brand)' : 'var(--text-muted)' }}
            >
              <Calendar className="w-3.5 h-3.5" />
            </button>
          </div>

          {presetDays === 'custom' ? (
            <div className="flex items-center gap-1.5 text-[11px]">
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="flex-1 min-w-0 h-6 px-1.5 rounded border"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <span style={{ color: 'var(--text-muted)' }}>-</span>
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="flex-1 min-w-0 h-6 px-1.5 rounded border"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <button
                onClick={() => loadConversations()}
                className="px-2 h-6 rounded text-white cursor-pointer"
                style={{ backgroundColor: 'var(--brand)' }}
              >
                查
              </button>
            </div>
          ) : null}

          <div className="flex items-center gap-1">
            {[
              { id: 'all' as const, label: '全部会话' },
              { id: '1' as const, label: '私聊' },
              { id: '3' as const, label: '群聊' }
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setConvType(t.id);
                  loadConversations({ typeOverride: t.id });
                }}
                className="flex-1 h-6 rounded text-[11px] cursor-pointer transition-colors"
                style={{
                  backgroundColor: convType === t.id ? 'var(--bg-elevated)' : 'transparent',
                  color: convType === t.id ? 'var(--text-primary)' : 'var(--text-muted)',
                  fontWeight: convType === t.id ? 600 : 400
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {!conversations.length ? (
            <div className="p-8 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
              {loading ? '正在加载会话...' : '当前条件暂无会话消息'}
            </div>
          ) : (
            conversations.map((c) => {
              const cid = c.conversationId || c.id;
              const title = c.title || cid;
              const active = cid === selectedId;
              const isGroup = Number(c.conversationType) === 3;
              return (
                <div
                  key={cid}
                  onClick={() => loadMessages(cid)}
                  className="px-3 py-2.5 flex items-center gap-2.5 cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
                  style={{ backgroundColor: active ? 'var(--brand-soft)' : 'transparent' }}
                >
                  <div
                    className="relative w-9 h-9 rounded-lg shrink-0 flex items-center justify-center text-white font-semibold text-[13px]"
                    style={{ backgroundColor: avatarColor(title) }}
                  >
                    {avatarChar(title)}
                    {isGroup ? (
                      <span
                        className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full flex items-center justify-center border"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        <Users className="w-2 h-2" />
                      </span>
                    ) : null}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-medium text-[13px] truncate" style={{ color: 'var(--text-primary)' }}>
                        {title}
                      </span>
                      <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {relTime(c.lastTime || c.lastMsgTime)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1.5 mt-0.5">
                      <span className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {c.preview || `${c.messageCount || 0} 条消息`}
                      </span>
                      {c.unread > 0 ? (
                        <span
                          className="min-w-[16px] h-4 px-1 rounded-full text-[10px] text-white flex items-center justify-center shrink-0"
                          style={{ backgroundColor: 'var(--danger)' }}
                        >
                          {c.unread > 99 ? '99+' : c.unread}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* 右侧 IM 聊天主区 */}
      <main className="flex-1 min-w-0 flex flex-col" style={{ backgroundColor: 'var(--bg-base)' }}>
        {!currentConv ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2" style={{ color: 'var(--text-muted)' }}>
            <MessageSquare className="w-8 h-8 opacity-35" />
            <div className="text-[13px]">从左侧选择一个会话查看聊天记录</div>
          </div>
        ) : (
          <>
            <header
              className="h-12 shrink-0 px-4 border-b flex items-center justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-7 h-7 rounded-md shrink-0 flex items-center justify-center text-white text-[12px] font-semibold"
                  style={{ backgroundColor: avatarColor(currentConv.title || selectedId) }}
                >
                  {avatarChar(currentConv.title || selectedId)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[14px] truncate">{currentConv.title || selectedId}</span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded flex items-center gap-1"
                      style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                    >
                      {Number(currentConv.conversationType) === 3 ? (
                        <>
                          <Users className="w-2.5 h-2.5" /> 群聊
                        </>
                      ) : (
                        <>
                          <User className="w-2.5 h-2.5" /> 私聊
                        </>
                      )}
                    </span>
                  </div>
                </div>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  · 共 {messages.length} 条
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={handleSummarize}
                  disabled={summarizing}
                  className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--brand)' }}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{summarizing ? '摘要中…' : 'AI 摘要'}</span>
                </button>
                <button
                  onClick={async () => {
                    try {
                      const res = await invoke<any>('exportMessages', {
                        from: dateStartMs(from),
                        to: dateEndMs(to),
                        keyword: keyword.trim(),
                        format: 'markdown'
                      });
                      notify('success', `已导出到 ${res?.file || res?.path || '数据目录'}`);
                    } catch (e) {
                      notify('error', e instanceof Error ? e.message : String(e));
                    }
                  }}
                  className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  <Download className="w-3.5 h-3.5" /> 导出 Markdown
                </button>
              </div>
            </header>

            {summaryText ? (
              <div
                className="mx-5 mt-3 p-3 rounded-xl border flex items-start justify-between gap-3"
                style={{ backgroundColor: 'var(--brand-soft)', borderColor: 'var(--brand)' }}
              >
                <div className="space-y-1 text-[12px]">
                  <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--brand)' }}>
                    <Sparkles className="w-3.5 h-3.5" /> 会话 AI 摘要
                  </div>
                  <div className="whitespace-pre-wrap leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                    {summaryText}
                  </div>
                </div>
                <button
                  onClick={() => setSummaryText('')}
                  className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : null}

            <div className="flex-1 overflow-y-auto px-6 py-4">
              {!messages.length ? (
                <div className="py-16 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  该时间段内暂无消息记录
                </div>
              ) : (
                <ChatBubbleList messages={messages} keyword={keyword} />
              )}
              <div ref={chatEndRef} />
            </div>
          </>
        )}
      </main>
    </div>
  );
}
