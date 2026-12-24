import { useMemo } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  AlertTriangle
} from 'lucide-react';
import { useUpdaterStore } from '../stores/updaterStore';
import { useAppStore } from '../stores/appStore';

interface NoteBlock {
  type: 'heading' | 'bullet' | 'paragraph';
  level?: number;
  text: string;
}

function parseNotes(markdown: string): NoteBlock[] {
  const clean = String(markdown || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const blocks: NoteBlock[] = [];
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      blocks.push({ type: 'heading', level: h[1].length, text: h[2].trim() });
      continue;
    }
    const b = line.match(/^[-*•]\s+(.+)$/);
    if (b) {
      blocks.push({ type: 'bullet', text: b[1].trim() });
      continue;
    }
    blocks.push({ type: 'paragraph', text: line });
  }
  return blocks;
}

function formatBytes(bytes: number): string {
  const n = Number(bytes || 0);
  if (n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatReleaseDate(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 安全渲染带行内 `code` 和 **bold** 的纯文本（绝不使用 dangerouslySetInnerHTML）。 */
function renderInlineText(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded font-mono text-[11px]"
          style={{ backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)' }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold" style={{ color: 'var(--text-primary)' }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function UpdateModal() {
  const {
    info,
    modalOpen,
    closeModal,
    startDownload,
    ignoreCurrentVersion,
    installNow,
    checkForUpdates,
    openReleases
  } = useUpdaterStore();
  const openSettingsSection = useAppStore((s) => s.openSettingsSection);

  const noteBlocks = useMemo(() => parseNotes(info?.releaseNotes || ''), [info?.releaseNotes]);

  if (!modalOpen || !info) return null;

  const isDownloading = info.status === 'downloading';
  const isDownloaded = info.status === 'downloaded';
  const isError = info.status === 'error';
  const percent = Math.max(0, Math.min(100, info.progress?.percent || 0));
  const releaseDateText = formatReleaseDate(info.releaseDate);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.58)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="epcp-update-modal-title"
    >
      <div
        className="w-full max-w-lg rounded-xl border shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
      >
        {/* 顶部标题区 */}
        <div
          className="px-5 py-4 border-b flex items-start justify-between gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              {isDownloaded ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--success)' }} />
              ) : isError ? (
                <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--danger)' }} />
              ) : (
                <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} />
              )}
              <h2 id="epcp-update-modal-title" className="text-[15px] font-semibold">
                {isDownloaded
                  ? '新版本已就绪，可立即重启更新'
                  : isDownloading
                    ? '正在下载新版本安装包'
                    : isError
                      ? '更新过程中出现异常'
                      : '发现新版本可更新'}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              <span
                className="px-2 py-0.5 rounded font-mono text-[11px]"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                v{info.currentVersion}
              </span>
              {info.latestVersion ? (
                <>
                  <ArrowRight className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  <span
                    className="px-2 py-0.5 rounded font-mono text-[11px] font-semibold"
                    style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    v{info.latestVersion}
                  </span>
                </>
              ) : null}
              {releaseDateText ? (
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  发布于 {releaseDateText}
                </span>
              ) : null}
              {info.activeFeed ? (
                <span
                  className="text-[11px] px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                >
                  来源：{info.activeFeed.label}
                </span>
              ) : null}
            </div>
          </div>

          <button
            onClick={closeModal}
            title="稍后提醒"
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 中部内容区：更新说明 + 下载进度 / 错误提示 */}
        <div className="px-5 py-4 space-y-3 overflow-y-auto flex-1 min-h-0">
          {/* 发版更新描述 */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              本次更新内容
            </div>
            <div
              className="rounded-lg border p-3.5 space-y-1.5 text-[12px] leading-relaxed max-h-60 overflow-y-auto"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)'
              }}
            >
              {noteBlocks.length > 0 ? (
                noteBlocks.map((block, index) => {
                  if (block.type === 'heading') {
                    return (
                      <div
                        key={index}
                        className="font-semibold pt-1.5 first:pt-0 text-[12.5px]"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {renderInlineText(block.text)}
                      </div>
                    );
                  }
                  if (block.type === 'bullet') {
                    return (
                      <div key={index} className="flex items-start gap-2 pl-1">
                        <span className="mt-1.5 w-1 h-1 rounded-full shrink-0" style={{ backgroundColor: 'var(--brand)' }} />
                        <span className="flex-1 break-words">{renderInlineText(block.text)}</span>
                      </div>
                    );
                  }
                  return (
                    <p key={index} className="break-words">
                      {renderInlineText(block.text)}
                    </p>
                  );
                })
              ) : (
                <div style={{ color: 'var(--text-muted)' }}>
                  本次发版未附带详细更新说明，可前往 Release 页面查看完整变更记录。
                </div>
              )}
            </div>
          </div>

          {/* 下载进度条 */}
          {isDownloading ? (
            <div
              className="rounded-lg border p-3 space-y-2"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium">下载进度：{percent.toFixed(1)}%</span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {formatBytes(info.progress?.transferred || 0)}
                  {info.progress?.total ? ` / ${formatBytes(info.progress.total)}` : ''}
                  {info.progress?.bytesPerSecond ? ` · ${formatBytes(info.progress.bytesPerSecond)}/s` : ''}
                </span>
              </div>
              <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-hover)' }}>
                <div
                  className="h-full rounded-full transition-[width] duration-200"
                  style={{ width: `${percent}%`, backgroundColor: 'var(--brand)' }}
                />
              </div>
            </div>
          ) : null}

          {/* 下载完成提示 */}
          {isDownloaded ? (
            <div
              className="rounded-lg border p-3 text-[12px] flex items-start gap-2"
              style={{
                backgroundColor: 'var(--success-soft)',
                borderColor: 'var(--success)',
                color: 'var(--text-primary)'
              }}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--success)' }} />
              <span>
                新版本安装包已下载并通过 SHA-512 完整性校验。点击「立即重启并更新」后，将自动静默覆盖原安装目录并重启应用。
              </span>
            </div>
          ) : null}

          {/* 错误提示 */}
          {isError && info.error ? (
            <div
              className="rounded-lg border p-3 text-[12px] flex items-start gap-2"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger)',
                color: 'var(--text-primary)'
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
              <span className="break-words">{info.error}</span>
            </div>
          ) : null}

          {/* 数据与配置保留承诺 */}
          <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--success)' }} />
            <span>更新仅替换程序本体，不会覆盖你的本地配置、加密 API Key、项目绑定与历史数据库。</span>
          </div>
        </div>

        {/* 底部操作按钮 */}
        <div
          className="px-5 py-3.5 border-t flex items-center justify-between gap-2 flex-wrap"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-base)' }}
        >
          {isDownloading ? (
            <>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                可在后台继续下载，完成后再提示重启
              </span>
              <button
                onClick={closeModal}
                className="px-3.5 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                转入后台下载
              </button>
            </>
          ) : isDownloaded ? (
            <>
              <button
                onClick={closeModal}
                className="px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                稍后（退出时安装）
              </button>
              <button
                onClick={installNow}
                className="flex items-center gap-1.5 px-4 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer"
                style={{ backgroundColor: 'var(--brand)' }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>立即重启并更新</span>
              </button>
            </>
          ) : isError ? (
            <>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    closeModal();
                    openSettingsSection('update');
                  }}
                  className="px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  去设置更换更新源
                </button>
                <button
                  onClick={openReleases}
                  className="flex items-center gap-1 px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>手动下载</span>
                </button>
              </div>
              <button
                onClick={() => (info.latestVersion ? startDownload() : checkForUpdates(true))}
                className="px-4 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer"
                style={{ backgroundColor: 'var(--brand)' }}
              >
                重试
              </button>
            </>
          ) : (
            <>
              <button
                onClick={ignoreCurrentVersion}
                className="px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                忽略此版本
              </button>
              <div className="flex items-center gap-2">
                <button
                  onClick={closeModal}
                  className="px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  稍后提醒
                </button>
                <button
                  onClick={startDownload}
                  className="flex items-center gap-1.5 px-4 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>立即下载</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
