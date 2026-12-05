import { RefreshCw, Sun, Moon, Minus, Square, X, Wifi, WifiOff, Search } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { invoke } from '../../lib/ipc';

export function TitleBar({ onOpenPalette }: { onOpenPalette?: () => void }) {
  const { status, syncing, syncProgress, theme, toggleTheme, triggerSync } = useAppStore();
  const bridgeOk = Boolean(status?.bridge?.ok);

  return (
    <header
      className="app-drag h-[38px] shrink-0 flex items-center justify-between px-3 border-b select-none"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex items-center gap-2.5">
        <div
          className="w-5 h-5 rounded-md flex items-center justify-center text-xs font-bold text-white"
          style={{ backgroundColor: 'var(--brand)' }}
        >
          E
        </div>
        <span className="font-semibold text-[13px] tracking-tight" style={{ color: 'var(--text-primary)' }}>
          新点通讯工作台
        </span>
        <span
          className="text-[11px] px-1.5 py-0.5 rounded"
          style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
        >
          Desktop
        </span>
      </div>

      <button
        onClick={onOpenPalette}
        className="app-no-drag flex items-center gap-2 w-64 h-6 px-2.5 rounded-md border text-[11px] transition-colors hover:border-[var(--border-strong)] cursor-pointer"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-muted)'
        }}
        title="打开全局命令面板 (Ctrl+K)"
      >
        <Search className="w-3 h-3 shrink-0" />
        <span className="flex-1 text-left truncate">搜索事项或命令…</span>
        <span className="text-[10px] px-1 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
          Ctrl+K
        </span>
      </button>

      <div className="app-no-drag flex items-center gap-2">
        {syncProgress && syncProgress.phase !== 'done' ? (
          <span
            className="text-[11px] px-2 py-0.5 rounded-full"
            style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
          >
            同步中 {syncProgress.done || 0}/{syncProgress.total || 0} (+{syncProgress.added || 0})
          </span>
        ) : null}

        <div
          className="flex items-center gap-1.5 px-2.5 h-6 rounded-full text-[11px] border"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: bridgeOk ? 'var(--success)' : 'var(--danger)'
          }}
          title={bridgeOk ? 'EpointMsg MCP 已连接' : status?.bridge?.error || '客户端未连接'}
        >
          {bridgeOk ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
          <span>{bridgeOk ? '客户端已连接' : '客户端离线'}</span>
        </div>

        <button
          onClick={() => triggerSync(true)}
          disabled={syncing}
          className="flex items-center gap-1 px-2.5 h-6 rounded text-[11px] border transition-colors hover:opacity-90 disabled:opacity-50 cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)'
          }}
          title="增量同步最新会话与消息"
        >
          <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? '同步中' : '同步'}</span>
        </button>

        <button
          onClick={toggleTheme}
          className="w-7 h-7 rounded flex items-center justify-center transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="切换明暗主题"
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        <div className="w-px h-4 mx-0.5" style={{ backgroundColor: 'var(--border-subtle)' }} />

        <button
          onClick={() => invoke('window.minimize')}
          className="w-7 h-7 rounded flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="最小化"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => invoke('window.toggleMaximize')}
          className="w-7 h-7 rounded flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="最大化 / 还原"
        >
          <Square className="w-3 h-3" />
        </button>
        <button
          onClick={() => invoke('window.close')}
          className="w-7 h-7 rounded flex items-center justify-center hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="隐藏到系统托盘"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
