import { useMemo, useState } from 'react';
import { Image as ImageIcon, ExternalLink } from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { ImageLightbox } from './ImageLightbox';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export const AVATAR_PALETTE = [
  '#3B82F6',
  '#8B5CF6',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#06B6D4',
  '#6366F1',
  '#14B8A6'
];

export function avatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function avatarChar(name: string): string {
  const clean = String(name || '').trim();
  if (!clean) return '?';
  return clean.slice(0, 1).toUpperCase();
}

function dayKeyOf(ts: number): string {
  const d = new Date(Number(ts || 0));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayLabelOf(ts: number): string {
  const d = new Date(Number(ts || 0));
  return `${dayKeyOf(ts)} ${WEEKDAYS[d.getDay()]}`;
}

function clockOf(ts: number): string {
  const d = new Date(Number(ts || 0));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isSystemNotice(text: string): boolean {
  return /^\[(群通知|群公告|通知|撤回了一条消息|音视频通话)\]/.test(text.trim());
}

function extractImageUrl(text: string): string | null {
  const m = /^\[图片\]\((https?:\/\/[^\s)]+)\)$/i.exec(String(text || '').trim());
  return m ? m[1] : null;
}

function MessageBubbleContent({
  text,
  isSelf,
  keyword = '',
  onPreviewImage
}: {
  text: string;
  isSelf: boolean;
  keyword?: string;
  onPreviewImage?: (url: string) => void;
}) {
  const raw = String(text || '');
  const imgUrl = extractImageUrl(raw);
  const [imgFailed, setImgFailed] = useState(false);

  if (imgUrl) {
    return (
      <div className="space-y-1.5">
        {!imgFailed ? (
          <img
            src={imgUrl}
            alt="聊天图片"
            onError={() => setImgFailed(true)}
            onClick={() => (onPreviewImage ? onPreviewImage(imgUrl) : invoke('desktop.openExternal', { target: imgUrl }).catch(() => {}))}
            className="max-w-[260px] max-h-[220px] rounded-lg object-cover cursor-zoom-in border hover:opacity-95 transition-opacity"
            style={{ borderColor: 'rgba(255,255,255,0.12)' }}
          />
        ) : (
          <button
            onClick={() => invoke('desktop.openExternal', { target: imgUrl }).catch(() => {})}
            className="flex items-center gap-1.5 text-[12px] underline cursor-pointer"
          >
            <ImageIcon className="w-3.5 h-3.5" /> 查看图片
            <ExternalLink className="w-3 h-3" />
          </button>
        )}
      </div>
    );
  }

  const quoteMatch = /^\[引用\s*([^\]]*)\]\s*([\s\S]*)$/.exec(raw);
  const quoteHead = quoteMatch ? quoteMatch[1].trim() : '';
  const bodyText = quoteMatch ? quoteMatch[2] : raw;

  const renderInline = (content: string) => {
    const urlRegex = /(https?:\/\/[^\s<>"']+)/g;
    const parts = content.split(urlRegex);
    const q = keyword.trim();
    return parts.map((part, idx) => {
      if (/^https?:\/\//i.test(part)) {
        return (
          <a
            key={idx}
            href={part}
            onClick={(e) => {
              e.preventDefault();
              invoke('desktop.openExternal', { target: part }).catch(() => {});
            }}
            className="underline break-all hover:opacity-80"
            style={{ color: isSelf ? '#E0EAFF' : 'var(--brand)' }}
          >
            {part}
          </a>
        );
      }
      if (!q) return <span key={idx}>{part}</span>;
      const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
      return part.split(re).map((seg, sIdx) =>
        seg.toLowerCase() === q.toLowerCase() ? (
          <mark key={`${idx}-${sIdx}`} className="px-0.5 rounded bg-amber-400/35 text-inherit">
            {seg}
          </mark>
        ) : (
          <span key={`${idx}-${sIdx}`}>{seg}</span>
        )
      );
    });
  };

  return (
    <div className="space-y-1.5">
      {quoteHead ? (
        <div
          className="text-[11px] px-2.5 py-1 rounded border-l-2 opacity-90"
          style={{
            backgroundColor: isSelf ? 'rgba(255,255,255,0.14)' : 'var(--bg-elevated)',
            borderLeftColor: isSelf ? 'rgba(255,255,255,0.6)' : 'var(--brand)'
          }}
        >
          {quoteHead}
        </div>
      ) : null}
      <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {renderInline(bodyText || raw)}
      </div>
    </div>
  );
}

export interface ChatBubbleMessage {
  uid?: string;
  messageUid?: string;
  senderName?: string;
  senderId?: string;
  direction: number;
  text: string;
  sentTime: number;
  relation?: string;
}

export function ChatBubbleList({
  messages,
  keyword = '',
  showContextBadge = false
}: {
  messages: ChatBubbleMessage[];
  keyword?: string;
  showContextBadge?: boolean;
}) {
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  const imageUrls = useMemo(() => {
    const list: string[] = [];
    for (const m of messages) {
      const url = extractImageUrl(String(m.text || ''));
      if (url) list.push(url);
    }
    return list;
  }, [messages]);

  const openPreview = (url: string) => {
    const idx = imageUrls.indexOf(url);
    setPreviewIdx(idx >= 0 ? idx : 0);
  };

  return (
    <div className="space-y-1.5">
      {messages.map((m, idx) => {
        const prev = idx > 0 ? messages[idx - 1] : null;
        const showDay = !prev || dayKeyOf(prev.sentTime) !== dayKeyOf(m.sentTime);
        const text = String(m.text || '');

        if (isSystemNotice(text)) {
          return (
            <div key={m.uid || m.messageUid || idx} className="space-y-2">
              {showDay ? (
                <div className="flex justify-center py-2">
                  <span
                    className="text-[11px] px-2.5 py-0.5 rounded-full"
                    style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                  >
                    {dayLabelOf(m.sentTime)}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-center py-1">
                <span
                  className="text-[11px] px-3 py-0.5 rounded-full max-w-lg text-center truncate"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                >
                  {text}
                </span>
              </div>
            </div>
          );
        }

        const isSelf = Number(m.direction) === 1;
        const sender = isSelf ? '我' : m.senderName || m.senderId || '对方';
        const prevSender = prev ? (Number(prev.direction) === 1 ? '我' : prev.senderName || prev.senderId || '对方') : '';
        const sameGroup =
          !showDay &&
          prev &&
          !isSystemNotice(String(prev.text || '')) &&
          Number(prev.direction) === Number(m.direction) &&
          prevSender === sender &&
          Number(m.sentTime) - Number(prev.sentTime) < 5 * 60 * 1000 &&
          (!showContextBadge || prev.relation === m.relation);

        return (
          <div key={m.uid || m.messageUid || idx} className={sameGroup ? 'pt-0.5' : 'pt-2.5'}>
            {showDay ? (
              <div className="flex justify-center py-2">
                <span
                  className="text-[11px] px-2.5 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                >
                  {dayLabelOf(m.sentTime)}
                </span>
              </div>
            ) : null}

            <div className={`flex items-start gap-2.5 ${isSelf ? 'flex-row-reverse' : 'flex-row'}`}>
              {sameGroup ? (
                <div className="w-8 shrink-0" />
              ) : (
                <div
                  className="w-8 h-8 rounded-lg shrink-0 flex items-center justify-center text-white text-[12px] font-semibold mt-0.5"
                  style={{ backgroundColor: isSelf ? 'var(--brand)' : avatarColor(sender) }}
                >
                  {avatarChar(sender)}
                </div>
              )}

              <div className={`max-w-[74%] min-w-0 flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}>
                {!sameGroup ? (
                  <div
                    className={`flex items-center gap-2 mb-1 text-[11px] ${isSelf ? 'flex-row-reverse' : ''}`}
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {sender}
                    </span>
                    <span>{clockOf(m.sentTime)}</span>
                    {showContextBadge && m.relation === 'context' ? (
                      <span
                        className="text-[10px] px-1.5 py-0.2 rounded"
                        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                      >
                        前文
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <div
                  className={`max-w-full min-w-0 px-3.5 py-2 rounded-2xl shadow-xs ${
                    isSelf ? 'rounded-tr-sm text-white' : 'rounded-tl-sm border'
                  }`}
                  style={
                    isSelf
                      ? { backgroundColor: 'var(--brand)' }
                      : {
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)'
                        }
                  }
                >
                  <MessageBubbleContent text={text} isSelf={isSelf} keyword={keyword} onPreviewImage={openPreview} />
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {previewIdx !== null && imageUrls.length ? (
        <ImageLightbox
          images={imageUrls}
          initialIndex={previewIdx}
          onClose={() => setPreviewIdx(null)}
        />
      ) : null}
    </div>
  );
}
