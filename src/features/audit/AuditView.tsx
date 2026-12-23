import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { fmtTime } from '../../lib/format';
import { useAppStore } from '../../stores/appStore';

export function AuditView() {
  const notify = useAppStore((s) => s.notify);
  const [rows, setRows] = useState<any[]>([]);

  const load = async () => {
    try {
      const res = await invoke<any>('listAudit', { limit: 100 });
      const list = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
      setRows(list);
    } catch (e) {
      notify('error', `加载审计日志失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    load();
  }, []);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-4 py-2.5 border-b flex items-center justify-between" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <span className="font-semibold text-[14px]">操作审计日志</span>
        <button onClick={load} className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
          <RefreshCw className="w-3.5 h-3.5" /> 刷新
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <table className="w-full text-left text-[12px]">
            <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
              <tr>
                <th className="px-3 py-2 w-40">时间</th>
                <th className="px-3 py-2 w-40">动作</th>
                <th className="px-3 py-2 w-44">目标</th>
                <th className="px-3 py-2 w-20">结果</th>
                <th className="px-3 py-2">详情</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2" style={{ color: 'var(--text-muted)' }}>{fmtTime(r.createdAt || r.created_at)}</td>
                  <td className="px-3 py-2 font-mono">{r.action}</td>
                  <td className="px-3 py-2 truncate max-w-[180px]">{r.target}</td>
                  <td className="px-3 py-2">{r.result}</td>
                  <td className="px-3 py-2 font-mono text-[11px] truncate max-w-md" style={{ color: 'var(--text-secondary)' }}>
                    {typeof r.payload === 'string' ? r.payload : JSON.stringify(r.payload || {})}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
