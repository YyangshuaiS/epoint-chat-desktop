import {
  CheckSquare,
  MessageSquare,
  FileSpreadsheet,
  ShieldCheck,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Inbox,
  ArrowUpCircle,
  RefreshCw
} from 'lucide-react';
import { useAppStore, type NavTab } from '../../stores/appStore';
import { useUpdaterStore } from '../../stores/updaterStore';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof CheckSquare }> = [
  { id: 'workbench', label: '排查工作台', icon: CheckSquare },
  { id: 'messages', label: '消息整理', icon: MessageSquare },
  { id: 'oa', label: 'OA 归纳', icon: Inbox },
  { id: 'reports', label: '任务清单', icon: FileSpreadsheet },
  { id: 'audit', label: '操作审计', icon: ShieldCheck }
];

export function NavRail() {
  const { tab, setTab, status, navExpanded, toggleNavExpanded } = useAppStore();
  const { info: updaterInfo, busy: updaterBusy, checkForUpdates, openModal: openUpdateModal } = useUpdaterStore();
  const openCount = status?.counts?.open || 0;
  const apiKeyOk = Boolean(status?.apiKey?.configured);
  const updateChecking = updaterBusy || updaterInfo?.status === 'checking';
  const updateHasAction =
    updaterInfo?.status === 'available' ||
    updaterInfo?.status === 'downloaded' ||
    updaterInfo?.status === 'downloading';
  const updateBadgeLabel =
    updaterInfo?.status === 'downloaded'
      ? '待重启'
      : updaterInfo?.status === 'downloading'
        ? `${Math.round(updaterInfo.progress?.percent || 0)}%`
        : updaterInfo?.status === 'available'
          ? '有更新'
          : '';
  const updateTooltip = updateChecking
    ? '正在检测更新…'
    : updaterInfo?.status === 'downloaded'
      ? updaterInfo.latestVersion
        ? `新版本 v${updaterInfo.latestVersion} 已就绪，点击重启更新`
        : '新版本已就绪，点击重启更新'
      : updaterInfo?.status === 'downloading'
        ? `正在下载新版本（${Math.round(updaterInfo.progress?.percent || 0)}%）`
        : updaterInfo?.status === 'available'
          ? updaterInfo.latestVersion
            ? `发现新版本 v${updaterInfo.latestVersion}，点击查看`
            : '发现新版本，点击查看'
          : updaterInfo?.currentVersion
            ? `检测更新（当前 v${updaterInfo.currentVersion}）`
            : '检测更新';

  const handleCheckUpdateClick = () => {
    if (
      updaterInfo?.status === 'available' ||
      updaterInfo?.status === 'downloading' ||
      updaterInfo?.status === 'downloaded'
    ) {
      openUpdateModal();
    } else {
      void checkForUpdates(true);
    }
  };

  return (
    <aside
      className={`${navExpanded ? 'w-[184px]' : 'w-[56px]'} shrink-0 flex flex-col py-2.5 px-2 gap-1 border-r select-none transition-[width] duration-150 overflow-hidden`}
      style={{ backgroundColor: 'var(--bg-base)', borderColor: 'var(--border-subtle)' }}
    >
      <button
        onClick={toggleNavExpanded}
        title={navExpanded ? '收起菜单栏' : '展开菜单栏'}
        className={`h-8 rounded-lg flex items-center ${navExpanded ? 'justify-between px-2.5' : 'justify-center'} hover:bg-[var(--bg-hover)] transition-colors cursor-pointer mb-1`}
        style={{ color: 'var(--text-muted)' }}
      >
        {navExpanded ? <span className="text-[11px] font-medium">功能导航</span> : null}
        {navExpanded ? <PanelLeftClose className="w-4 h-4 shrink-0" /> : <PanelLeftOpen className="w-4 h-4 shrink-0" />}
      </button>

      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = tab === item.id;
        return (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            title={navExpanded ? undefined : item.label}
            className={`relative h-9 rounded-lg flex items-center ${navExpanded ? 'px-2.5 gap-2.5 justify-start' : 'justify-center'} transition-colors cursor-pointer`}
            style={{
              backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
              color: active ? 'var(--brand)' : 'var(--text-secondary)'
            }}
          >
            <Icon className="w-[18px] h-[18px] shrink-0" />
            {navExpanded ? (
              <span className="text-[13px] font-medium truncate flex-1 text-left">{item.label}</span>
            ) : null}
            {item.id === 'workbench' && openCount > 0 ? (
              navExpanded ? (
                <span
                  className="min-w-[18px] h-[18px] px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center text-white"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  {openCount > 99 ? '99+' : openCount}
                </span>
              ) : (
                <span
                  className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-semibold flex items-center justify-center text-white"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  {openCount > 99 ? '99+' : openCount}
                </span>
              )
            ) : null}
          </button>
        );
      })}

      <div
        className="mt-auto flex flex-col gap-1.5 pt-2 border-t"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div
          className={`flex items-center ${navExpanded ? 'px-2.5 gap-2 py-1' : 'justify-center py-1'}`}
          title={apiKeyOk ? '模型 Key 已就绪' : '尚未配置模型 Key'}
        >
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{ backgroundColor: apiKeyOk ? 'var(--success)' : 'var(--warning)' }}
          />
          {navExpanded ? (
            <span className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {apiKeyOk ? '模型接口已就绪' : '未配置 API Key'}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={handleCheckUpdateClick}
          disabled={updateChecking}
          title={updateTooltip}
          aria-label={updateChecking ? '正在检测更新' : '检测更新'}
          className={`relative h-9 rounded-lg flex items-center ${navExpanded ? 'px-2.5 gap-2.5 justify-start' : 'justify-center'} hover:bg-[var(--bg-hover)] disabled:opacity-60 disabled:cursor-not-allowed transition-colors cursor-pointer`}
          style={{
            backgroundColor: updateHasAction
              ? updaterInfo?.status === 'downloaded'
                ? 'var(--success-soft)'
                : 'var(--brand-soft)'
              : 'transparent',
            color:
              updaterInfo?.status === 'downloaded'
                ? 'var(--success)'
                : updateHasAction
                  ? 'var(--brand)'
                  : 'var(--text-secondary)'
          }}
        >
          {updateChecking ? (
            <RefreshCw className="w-[18px] h-[18px] shrink-0 animate-spin" />
          ) : (
            <ArrowUpCircle className="w-[18px] h-[18px] shrink-0" />
          )}
          {navExpanded ? (
            <span className="text-[13px] font-medium truncate flex-1 text-left">
              {updateChecking ? '检测中…' : '检测更新'}
            </span>
          ) : null}
          {!updateChecking && updateHasAction ? (
            navExpanded ? (
              <span
                className="px-1.5 h-[18px] rounded-full text-[10px] font-semibold flex items-center justify-center text-white shrink-0"
                style={{
                  backgroundColor: updaterInfo?.status === 'downloaded' ? 'var(--success)' : 'var(--brand)'
                }}
              >
                {updateBadgeLabel}
              </span>
            ) : (
              <span
                className="absolute top-1 right-1.5 w-2 h-2 rounded-full"
                style={{
                  backgroundColor: updaterInfo?.status === 'downloaded' ? 'var(--success)' : 'var(--brand)'
                }}
              />
            )
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => setTab('settings')}
          title={navExpanded ? undefined : '系统设置'}
          className={`relative h-9 rounded-lg flex items-center ${navExpanded ? 'px-2.5 gap-2.5 justify-start' : 'justify-center'} transition-colors cursor-pointer`}
          style={{
            backgroundColor: tab === 'settings' ? 'var(--brand-soft)' : 'transparent',
            color: tab === 'settings' ? 'var(--brand)' : 'var(--text-secondary)'
          }}
        >
          <Settings className="w-[18px] h-[18px] shrink-0" />
          {navExpanded ? <span className="text-[13px] font-medium truncate flex-1 text-left">系统设置</span> : null}
        </button>
      </div>
    </aside>
  );
}
