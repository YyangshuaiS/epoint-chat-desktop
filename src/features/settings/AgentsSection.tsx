import { useEffect, useState } from 'react';
import { Bot, RefreshCw, FileText, FolderOpen, Eye, X, CheckCircle2, CircleDashed, Plug } from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { useAppStore } from '../../stores/appStore';

interface AgentFile {
  path: string;
  label: string;
  size: number;
  mtime: number;
  kind: 'file' | 'dir';
  entries?: number;
}

interface McpServer {
  name: string;
  source: string;
  type: string;
  command: string;
  args: string[];
  url: string;
  envKeys: string[];
  headerKeys: string[];
}

interface AgentInfo {
  id: string;
  name: string;
  custom: boolean;
  detected: boolean;
  executable: string;
  configDir: string;
  files: AgentFile[];
  subdirs: Array<{ name: string; path: string; entries: number }>;
  mcpServers: McpServer[];
}

interface ClaudeStatus {
  available: boolean;
  path: string;
  version: string;
  error?: string;
  runsToday: number;
  dailyLimit: number;
}

const fmtTime = (ms: number) => (ms ? new Date(ms).toLocaleString() : '');
const fmtSize = (n: number) => (n > 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

export function AgentsSection() {
  const { notify } = useAppStore();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<{ path: string; content: string; truncated: boolean } | null>(null);

  const load = async (force = false) => {
    setLoading(true);
    try {
      const [scan, status] = await Promise.all([
        invoke<{ agents: AgentInfo[] }>('agents.scan'),
        invoke<ClaudeStatus>('agents.claudeStatus', force ? { force: true } : {})
      ]);
      setAgents(scan.agents || []);
      setClaude(status);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openPreview = async (file: AgentFile) => {
    try {
      const res = await invoke<{ path: string; content: string; truncated: boolean }>('agents.readFile', { path: file.path });
      setPreview(res);
    } catch (e) {
      notify('warning', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-semibold text-[14px]">
            <Bot className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} /> Agent 配置（自动检测 · 只读）
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            排查时在项目启动目录运行 Claude Code，会原生加载下列用户级配置与项目里的 CLAUDE.md、.claude、.mcp.json。敏感字段已脱敏。
          </div>
        </div>
        <button
          onClick={() => load(true)}
          disabled={loading}
          className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <RefreshCw className={`w-3 h-3 shrink-0 ${loading ? 'animate-spin' : ''}`} /> 重新检测
        </button>
      </div>

      {claude ? (
        <div className="p-2.5 rounded-md border text-[12px] flex flex-wrap items-center gap-x-4 gap-y-1" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <span className="font-medium">排查引擎 · Claude Code</span>
          {claude.available ? (
            <span style={{ color: 'var(--success)' }}>可用 · {claude.version}</span>
          ) : (
            <span style={{ color: 'var(--warning)' }}>不可用：{claude.error || '未检测到'}（将使用内置检索）</span>
          )}
          {claude.path ? <span className="font-mono text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>{claude.path}</span> : null}
          <span style={{ color: 'var(--text-muted)' }}>
            今日已用 {claude.runsToday}
            {claude.dailyLimit ? ` / ${claude.dailyLimit}` : '（不限）'} 次
          </span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-2.5">
        {agents.map((agent) => (
          <div key={agent.id} className="p-3 rounded-lg border space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-medium">
                {agent.detected ? <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} /> : <CircleDashed className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />}
                {agent.name}
                {agent.custom ? <span className="text-[10px] px-1.5 rounded-full border" style={{ borderColor: 'var(--border-subtle)' }}>自定义</span> : null}
              </div>
              <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {agent.executable ? <span className="font-mono truncate max-w-[320px]" title={agent.executable}>{agent.executable}</span> : <span>未找到命令</span>}
                {agent.configDir ? (
                  <button
                    onClick={() => {
                      void invoke('shell.showItemInFolder', { path: agent.configDir }).catch((e) =>
                        notify('error', `打开目录失败：${e instanceof Error ? e.message : String(e)}`)
                      );
                    }}
                    className="flex items-center gap-1 hover:text-[var(--brand)] cursor-pointer"
                    title="在资源管理器中打开"
                  >
                    <FolderOpen className="w-3 h-3" /> 配置目录
                  </button>
                ) : null}
              </div>
            </div>

            {!agent.detected ? <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>未检测到该 Agent。</div> : null}

            {agent.files.length ? (
              <div className="space-y-1">
                {agent.files.map((file) => (
                  <div key={file.path} className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FileText className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      <span className="font-mono truncate" title={file.path}>{file.label}</span>
                      <span style={{ color: 'var(--text-muted)' }}>
                        {file.kind === 'dir' ? `${file.entries} 项` : fmtSize(file.size)} · {fmtTime(file.mtime)}
                      </span>
                    </div>
                    {file.kind === 'file' && !/\.claude\.json$/.test(file.path) ? (
                      <button onClick={() => openPreview(file)} className="flex items-center gap-1 hover:text-[var(--brand)] cursor-pointer shrink-0">
                        <Eye className="w-3 h-3" /> 预览
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {agent.subdirs.length ? (
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {agent.subdirs.map((dir) => (
                  <span key={dir.path} className="px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                    {dir.name} · {dir.entries}
                  </span>
                ))}
              </div>
            ) : null}

            {agent.mcpServers.length ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1 text-[11px] font-medium"><Plug className="w-3 h-3" /> MCP 服务（{agent.mcpServers.length}）</div>
                {agent.mcpServers.map((server, index) => (
                  <div key={`${server.name}-${index}`} className="text-[11px] flex flex-wrap gap-x-2" style={{ color: 'var(--text-secondary)' }}>
                    <span className="font-medium" style={{ color: 'var(--text-primary)' }}>{server.name}</span>
                    <span className="font-mono truncate max-w-[480px]">
                      {server.url || [server.command, ...server.args].join(' ')}
                    </span>
                    {server.envKeys.length ? <span style={{ color: 'var(--text-muted)' }}>env: {server.envKeys.join(', ')}（值已隐藏）</span> : null}
                  </div>
                ))}
                <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  在「额外放行的只读工具」里填 mcp__服务名 即可让排查使用对应 MCP（仅放行只读用途）。
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {preview ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setPreview(null)}>
          <div
            className="w-[760px] max-w-[92vw] max-h-[80vh] rounded-xl border flex flex-col"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2 border-b text-[12px]" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="font-mono truncate">{preview.path}</span>
              <button onClick={() => setPreview(null)} className="cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <pre className="flex-1 overflow-auto p-4 text-[11px] whitespace-pre-wrap font-mono">{preview.content}</pre>
            {preview.truncated ? <div className="px-4 py-1 text-[11px]" style={{ color: 'var(--warning)' }}>内容过长，已截断显示（只读预览，敏感字段已脱敏）</div> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
