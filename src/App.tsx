import { useEffect, useRef, useState } from 'react';
import { TitleBar } from './components/layout/TitleBar';
import { NavRail } from './components/layout/NavRail';
import { CommandPalette } from './components/layout/CommandPalette';
import { UpdateModal } from './components/UpdateModal';
import { WorkbenchView } from './features/workbench/WorkbenchView';
import { MessagesView } from './features/messages/MessagesView';
import { ReportsView } from './features/reports/ReportsView';
import { AuditView } from './features/audit/AuditView';
import { SettingsView } from './features/settings/SettingsView';
import { OaView } from './features/oa/OaView';
import { useAppStore } from './stores/appStore';
import { useWorkbenchStore } from './stores/workbenchStore';
import { useOaStore } from './stores/oaStore';
import { useUpdaterStore, type UpdaterStateSnapshot } from './stores/updaterStore';
import { subscribeEvents } from './lib/ipc';

export function App() {
  const { tab, setTab, toasts, dismissToast, refreshStatus, setSyncProgress, notify } = useAppStore();
  const { loadList, selectTodo, setInvestPhase, setDebounce } = useWorkbenchStore();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const syncDoneTimerRef = useRef<number | null>(null);
  const workbenchRefreshTimerRef = useRef<number | null>(null);
  const oaRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    refreshStatus();
    loadList();
    useUpdaterStore.getState().loadState();

    let pendingWorkbenchStatus = false;

    const scheduleWorkbenchRefresh = (includeStatus = true) => {
      if (includeStatus) {
        pendingWorkbenchStatus = true;
      }
      if (workbenchRefreshTimerRef.current !== null) {
        window.clearTimeout(workbenchRefreshTimerRef.current);
      }
      workbenchRefreshTimerRef.current = window.setTimeout(() => {
        workbenchRefreshTimerRef.current = null;
        const shouldRefreshStatus = pendingWorkbenchStatus;
        pendingWorkbenchStatus = false;
        if (shouldRefreshStatus) {
          void refreshStatus();
        }
        void loadList();
      }, 350);
    };

    const scheduleOaRefresh = () => {
      if (useAppStore.getState().tab !== 'oa') return;
      if (oaRefreshTimerRef.current !== null) {
        window.clearTimeout(oaRefreshTimerRef.current);
      }
      oaRefreshTimerRef.current = window.setTimeout(() => {
        oaRefreshTimerRef.current = null;
        if (useAppStore.getState().tab !== 'oa') return;
        void useOaStore.getState().refreshFromEvent();
      }, 400);
    };

    const unsub = subscribeEvents((event) => {
      if (event.type === 'sync:progress') {
        if (syncDoneTimerRef.current !== null) {
          window.clearTimeout(syncDoneTimerRef.current);
          syncDoneTimerRef.current = null;
        }
        setSyncProgress(event.payload);
        if (event.payload?.phase === 'done') {
          syncDoneTimerRef.current = window.setTimeout(() => {
            syncDoneTimerRef.current = null;
            setSyncProgress(null);
          }, 1500);
          scheduleWorkbenchRefresh(true);
        }
      } else if (event.type === 'invest:phase') {
        const todoId = String(event.payload?.todoId || '');
        if (todoId) {
          setInvestPhase(todoId, {
            round: Number(event.payload?.round || 0),
            phase: String(event.payload?.phase || 'idle'),
            detail: String(event.payload?.detail || '')
          });
        }
      } else if (event.type === 'invest:debounce') {
        const todoId = String(event.payload?.todoId || '');
        if (todoId) {
          setDebounce(todoId, {
            fireAt: Number(event.payload?.fireAt || 0),
            delaySec: Number(event.payload?.delaySec || 0)
          });
        }
      } else if (event.type === 'nav:openTodo') {
        const todoId = String(event.payload?.todoId || '');
        setTab('workbench');
        if (todoId) {
          selectTodo(todoId);
        }
      } else if (event.type === 'nav:openOa') {
        setTab('oa');
        const oa = useOaStore.getState();
        const messageGuid = String(event.payload?.messageGuid || '');
        oa.setFilters({ typeName: '', status: 'all', keyword: '' });
        if (messageGuid) oa.selectMessage(messageGuid);
        oa.loadAll();
      } else if (event.type === 'oa:updated') {
        scheduleOaRefresh();
      } else if (event.type === 'oa:remind') {
        notify('info', `OA 提醒：${String(event.payload?.title || '有事项临期')}`);
        scheduleOaRefresh();
      } else if (event.type === 'oa:p0_alert') {
        notify('warning', `OA 紧急事项（P0）：${String(event.payload?.title || '请立即处理')}`);
        scheduleOaRefresh();
      } else if (event.type === 'oaWidget:state') {
        useOaStore.setState({ widgetState: event.payload as any });
      } else if (event.type === 'updater:status') {
        useUpdaterStore.getState().applyRemoteState(event.payload as UpdaterStateSnapshot);
      } else if (event.type === 'updater:openModal') {
        useUpdaterStore.getState().openModal();
      } else if (
        event.type === 'item:updated' ||
        event.type === 'invest:concluded' ||
        event.type === 'invest:round' ||
        event.type === 'invest:stopped'
      ) {
        if (event.type === 'invest:concluded') {
          notify('success', '排查已得出结论，请查看详情');
        }
        scheduleWorkbenchRefresh(true);
      } else if (event.type === 'invest:timeout') {
        notify('warning', '有排查追问已超 24 小时未收到回复');
        scheduleWorkbenchRefresh(false);
      }
    });

    return () => {
      if (syncDoneTimerRef.current !== null) {
        window.clearTimeout(syncDoneTimerRef.current);
        syncDoneTimerRef.current = null;
      }
      if (workbenchRefreshTimerRef.current !== null) {
        window.clearTimeout(workbenchRefreshTimerRef.current);
        workbenchRefreshTimerRef.current = null;
      }
      if (oaRefreshTimerRef.current !== null) {
        window.clearTimeout(oaRefreshTimerRef.current);
        oaRefreshTimerRef.current = null;
      }
      unsub();
    };
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--bg-base)' }}>
      <TitleBar onOpenPalette={() => setPaletteOpen(true)} />
      <div className="flex-1 min-h-0 min-w-0 flex overflow-hidden">
        <NavRail />
        {tab === 'workbench' ? <WorkbenchView /> : null}
        {tab === 'messages' ? <MessagesView /> : null}
        {tab === 'oa' ? <OaView /> : null}
        {tab === 'reports' ? <ReportsView /> : null}
        {tab === 'audit' ? <AuditView /> : null}
        {tab === 'settings' ? <SettingsView /> : null}
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <UpdateModal />

      {/* 全局 Toast */}
      {toasts.length ? (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              onClick={() => dismissToast(t.id)}
              className="px-3.5 py-2.5 rounded-lg border shadow-lg text-[12px] cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor:
                  t.tone === 'error'
                    ? 'var(--danger)'
                    : t.tone === 'warning'
                      ? 'var(--warning)'
                      : t.tone === 'success'
                        ? 'var(--success)'
                        : 'var(--border-strong)',
                color: 'var(--text-primary)'
              }}
            >
              {t.text}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
