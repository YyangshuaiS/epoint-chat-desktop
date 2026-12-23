import { useEffect, useMemo, useState } from 'react';
import { Sparkles, Download, RefreshCw, Calendar, Edit3, Check, X } from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { todayStr } from '../../lib/format';
import { useAppStore } from '../../stores/appStore';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function formatDayHeader(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${day} · ${WEEKDAYS[d.getDay()]}`;
}

export function ReportsView() {
  const notify = useAppStore((s) => s.notify);
  const [from, setFrom] = useState(todayStr(-4));
  const [to, setTo] = useState(todayStr(0));
  const [perDay, setPerDay] = useState(5);
  const [includeWeekend, setIncludeWeekend] = useState(false);
  const [report, setReport] = useState<any>(null);
  const [generating, setGenerating] = useState(false);
  const [regenDay, setRegenDay] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editDraft, setEditDraft] = useState({ title: '', content: '' });

  const loadLatest = async () => {
    try {
      const latest = await invoke<any>('latestReport');
      if (latest) setReport(latest);
    } catch (e) {
      notify('error', `加载最新日报失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    loadLatest();
  }, []);

  const groupedDays = useMemo(() => {
    const items = report?.items || [];
    const map = new Map<string, any[]>();
    for (const item of items) {
      const key = String(item.day || '');
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [report]);

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const res = await invoke<any>('generateReport', { from, to, perDay, includeWeekend });
      setReport(res);
      notify('success', `任务清单已生成（共 ${res?.items?.length || 0} 条）`);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
  };

  const handleRegenDay = async (day: string) => {
    if (!report?.id) return;
    setRegenDay(day);
    try {
      const res = await invoke<any>('regenerateReportDay', { reportId: report.id, day });
      setReport(res);
      notify('success', `${day} 已重新生成`);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setRegenDay('');
    }
  };

  const handleSaveEdit = async (itemId: string) => {
    try {
      const res = await invoke<any>('updateReportItem', { itemId, patch: editDraft });
      if (res?.items) setReport(res);
      else await loadLatest();
      setEditingId('');
      notify('success', '已保存修改');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleExport = async (op: 'exportReport' | 'exportConclusions', format: string) => {
    try {
      const args = op === 'exportReport' ? { reportId: report?.id, format } : { from, to, format };
      const res = await invoke<any>(op, args);
      notify('success', `已导出：${res?.file || res?.path || '完成'}`);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div
        className="px-4 py-2.5 border-b flex items-center gap-3 flex-wrap"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-7 px-2 rounded border text-[12px]"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          />
          <span style={{ color: 'var(--text-muted)' }}>至</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="h-7 px-2 rounded border text-[12px]"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          />
        </div>

        <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
          <span>每天</span>
          <select
            value={perDay}
            onChange={(e) => setPerDay(Number(e.target.value))}
            className="h-7 px-2 rounded border text-[12px]"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
              <option key={n} value={n}>{n} 条</option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5 text-[12px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
          <input
            type="checkbox"
            checked={includeWeekend}
            onChange={(e) => setIncludeWeekend(e.target.checked)}
            className="rounded"
          />
          <span>含周末</span>
        </label>

        <button
          onClick={handleGenerate}
          disabled={generating}
          className="flex items-center gap-1.5 px-3 h-7 rounded text-[12px] font-medium text-white cursor-pointer disabled:opacity-50"
          style={{ backgroundColor: 'var(--brand)' }}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{generating ? '生成中…' : '生成任务清单'}</span>
        </button>

        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={() => handleExport('exportConclusions', 'excel')}
            className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Download className="w-3.5 h-3.5" /> 导出排查结论
          </button>
          {report?.id ? (
            <>
              <button
                onClick={() => handleExport('exportReport', 'markdown')}
                className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Download className="w-3.5 h-3.5" /> Markdown
              </button>
              <button
                onClick={() => handleExport('exportReport', 'excel')}
                className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <Download className="w-3.5 h-3.5" /> 导出 Excel
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-5xl w-full mx-auto">
        {!groupedDays.length ? (
          <div className="py-20 text-center space-y-2" style={{ color: 'var(--text-muted)' }}>
            <Calendar className="w-8 h-8 mx-auto opacity-40" />
            <div className="text-[13px]">选择日期范围与每天条数，点击「生成任务清单」。</div>
          </div>
        ) : (
          groupedDays.map(([day, dayItems]) => {
            const isOvertime = dayItems.some((x) => x.overtime);
            return (
              <section
                key={day}
                className="rounded-xl border overflow-hidden shadow-xs"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <div
                  className="px-5 py-3 border-b flex items-center justify-between"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center gap-2.5">
                    <Calendar className="w-4 h-4" style={{ color: 'var(--brand)' }} />
                    <span className="font-semibold text-[14px]">{formatDayHeader(day)}</span>
                    <span
                      className="text-[11px] px-2 py-0.5 rounded-full"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      {dayItems.length} 条任务
                    </span>
                    {isOvertime ? (
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full"
                        style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
                      >
                        周末加班
                      </span>
                    ) : null}
                  </div>
                  <button
                    onClick={() => handleRegenDay(day)}
                    disabled={Boolean(regenDay) || generating}
                    className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    <RefreshCw className={`w-3 h-3 ${regenDay === day ? 'animate-spin' : ''}`} />
                    <span>{regenDay === day ? '重生成中…' : '重生成当日'}</span>
                  </button>
                </div>

                <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {dayItems.map((item: any, idx: number) => {
                    const editing = editingId === item.id;
                    return (
                      <div key={item.id} className="px-5 py-4 hover:bg-[var(--bg-hover)] transition-colors">
                        {editing ? (
                          <div className="space-y-2.5">
                            <input
                              value={editDraft.title}
                              onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
                              className="w-full h-8 px-3 rounded border text-[13px] font-medium"
                              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                            />
                            <textarea
                              rows={3}
                              value={editDraft.content}
                              onChange={(e) => setEditDraft((d) => ({ ...d, content: e.target.value }))}
                              className="w-full p-2.5 rounded border text-[13px] leading-relaxed"
                              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                onClick={() => setEditingId('')}
                                className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border cursor-pointer"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              >
                                <X className="w-3.5 h-3.5" /> 取消
                              </button>
                              <button
                                onClick={() => handleSaveEdit(item.id)}
                                className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] text-white cursor-pointer"
                                style={{ backgroundColor: 'var(--brand)' }}
                              >
                                <Check className="w-3.5 h-3.5" /> 保存
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-start gap-4">
                            <div
                              className="w-6 h-6 rounded-md shrink-0 flex items-center justify-center text-[11px] font-semibold mt-0.5"
                              style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
                            >
                              {item.seq || idx + 1}
                            </div>

                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex items-center justify-between gap-3">
                                <div className="font-semibold text-[14px]" style={{ color: 'var(--text-primary)' }}>
                                  {item.title}
                                  {item.edited ? (
                                    <span className="ml-2 text-[10px] font-normal px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
                                      已编辑
                                    </span>
                                  ) : null}
                                </div>
                                <button
                                  onClick={() => {
                                    setEditingId(item.id);
                                    setEditDraft({ title: item.title || '', content: item.content || '' });
                                  }}
                                  className="p-1 rounded hover:bg-[var(--bg-elevated)] cursor-pointer shrink-0"
                                  style={{ color: 'var(--text-muted)' }}
                                  title="编辑此条任务"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                                {item.content}
                              </p>

                              <div className="pt-1 flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>来源：</span>
                                {item.sources?.length ? (
                                  item.sources.map((s: any, sIdx: number) => (
                                    <span
                                      key={sIdx}
                                      className="text-[11px] px-2 py-0.5 rounded border"
                                      style={{
                                        backgroundColor: 'var(--bg-elevated)',
                                        borderColor: 'var(--border-subtle)',
                                        color: 'var(--text-secondary)'
                                      }}
                                    >
                                      {s.label || s.title || s.name}
                                    </span>
                                  ))
                                ) : (
                                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    {item.sourceLabel || '来源待核对'}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
