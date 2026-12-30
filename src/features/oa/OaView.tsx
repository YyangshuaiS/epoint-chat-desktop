import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Link2,
  ListChecks,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  XCircle,
  Zap
} from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { useAppStore } from '../../stores/appStore';
import { useOaStore } from '../../stores/oaStore';
import {
  type OaMessage,
  OA_TYPE_FILTERS,
  RULE_KIND_OPTIONS,
  autoLogStatusLabel,
  categoryLabel,
  fmtOaTime,
  formatDdl,
  isActiveOaMessage,
  isAutoLogDryRun,
  isDoneOaMessage,
  isFilteredOaMessage,
  isMailReadTracking,
  priorityMeta,
  ruleKindLabel
} from './oaUi';

type OaTab = 'triage' | 'rules' | 'auto' | 'diag';
type OaTierKey = 'P0' | 'P1' | 'P2' | 'OTHER';

const OA_VIEW_COLLAPSED_KEY = 'oa-view-collapsed-tiers';

const OA_TIER_SECTIONS: Array<{ key: OaTierKey; label: string; color: string }> = [
  { key: 'P0', label: 'P0 紧急必办', color: 'var(--danger)' },
  { key: 'P1', label: 'P1 重要关注', color: 'var(--warning)' },
  { key: 'P2', label: 'P2 一般提醒', color: 'var(--brand)' },
  { key: 'OTHER', label: '已过滤 / 其他', color: 'var(--text-muted)' }
];

function readInitialOaViewCollapsed(): Record<OaTierKey, boolean> {
  const fallback: Record<OaTierKey, boolean> = { P0: false, P1: false, P2: false, OTHER: false };
  try {
    const raw = localStorage.getItem(OA_VIEW_COLLAPSED_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      P0: Boolean(parsed.P0),
      P1: Boolean(parsed.P1),
      P2: Boolean(parsed.P2),
      OTHER: Boolean(parsed.OTHER)
    };
  } catch {
    return fallback;
  }
}

const SUB_TABS: Array<{ id: OaTab; label: string; icon: typeof ListChecks }> = [
  { id: 'triage', label: '待办归纳', icon: ListChecks },
  { id: 'rules', label: '本地规则配置', icon: Settings2 },
  { id: 'auto', label: '自动办理日志', icon: Zap },
  { id: 'diag', label: '诊断与状态', icon: Activity }
];

const STATUS_FILTERS: Array<{ id: 'pending' | 'done' | 'filtered' | 'all'; label: string }> = [
  { id: 'pending', label: '待处理' },
  { id: 'done', label: '已完成' },
  { id: 'filtered', label: '已过滤' },
  { id: 'all', label: '全部' }
];

const FOLLOWUP_LABELS: Record<string, string> = {
  new: '待处理',
  tracking: '持续追踪',
  overdue: '已超期',
  done: '已完成',
  ignored: '已忽略',
  archived: '已归档',
  filtered: '已过滤'
};

const SCHEDULE_STATUS_LABELS: Record<string, string> = {
  pending: '待触发',
  fired: '已触发',
  cancelled: '已取消',
  done: '已完成'
};

const BULK_MODES: Array<{ mode: string; label: string }> = [
  { mode: 'archive_old_p2', label: '归档 24h 前 P2' },
  { mode: 'archive_all_read', label: '归档全部已读' },
  { mode: 'mute_bot_broadcast', label: '静音机器人广播' }
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const OA_PATCH_TOOL_NAMES = [
  'get_oa_message_types',
  'get_oa_messages',
  'open_oa_url',
  'execute_oa_task_confirm',
  'fetch_oa_mail_detail'
];

function isOaPatchMissingError(message: string): boolean {
  if (!message) return false;
  if (/EpointMsg\s*客户端尚未升级\s*OA\s*MCP\s*补丁/.test(message)) return true;
  if (/unknown\s+tool/i.test(message) && OA_PATCH_TOOL_NAMES.some((name) => message.includes(name))) {
    return true;
  }
  return false;
}

function formatOaSyncError(raw: string, missingTools?: string[]): string {
  if (isOaPatchMissingError(raw)) {
    const missing = missingTools?.length
      ? missingTools
      : OA_PATCH_TOOL_NAMES.filter((name) => raw.includes(name));
    const detail = missing.length ? `（缺少：${missing.join(', ')}）` : '';
    return `EpointMsg 客户端尚未应用或升级 OA 扩展补丁${detail}。请前往「系统设置 → EpointMsg 客户端发送补丁」点击「一键打补丁 / 升级补丁」，并完全重启 EpointMsg 客户端后重试。`;
  }
  return raw;
}

function priorityRank(priority?: string | null): number {
  if (priority === 'P0') return 0;
  if (priority === 'P1') return 1;
  if (priority === 'P2') return 2;
  return 3;
}

function sortMessages(list: OaMessage[]): OaMessage[] {
  return [...list].sort((a, b) => {
    const pr = priorityRank(a.priority) - priorityRank(b.priority);
    if (pr !== 0) return pr;
    const ad = Number(a.ddlAt || 0);
    const bd = Number(b.ddlAt || 0);
    if (ad && bd && ad !== bd) return ad - bd;
    return Number(b.sendTime || 0) - Number(a.sendTime || 0);
  });
}

/**
 * 主面板左侧导航「OA 消息归纳」模块页。
 * 4 个子标签页：待办归纳 / 本地规则配置 / 自动办理日志 / 诊断与状态。
 */
export function OaView() {
  const notify = useAppStore((s) => s.notify);
  const setAppTab = useAppStore((s) => s.setTab);
  const oa = useOaStore();
  const [tab, setTab] = useState<OaTab>('triage');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'P0' | 'P1' | 'P2'>('ALL');
  const [collapsedTiers, setCollapsedTiers] = useState<Record<OaTierKey, boolean>>(() =>
    readInitialOaViewCollapsed()
  );
  const [now, setNow] = useState(Date.now());
  const [ruleForm, setRuleForm] = useState({
    kind: 'sender_allow',
    pattern: '',
    targetPriority: '',
    note: ''
  });
  const [dryRunResult, setDryRunResult] = useState<any>(null);

  useEffect(() => {
    oa.loadAll();
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const { filters, messages, groupedMessages, selectedGuid } = oa;

  const filterByTypeAndKeyword = (list: OaMessage[]) => {
    const keyword = filters.keyword.trim().toLowerCase();
    return list.filter((msg) => {
      if (filters.typeName && msg.typeName !== filters.typeName) return false;
      if (keyword) {
        const hay = `${msg.title || ''} ${msg.groupTitle || ''} ${msg.contentText || ''} ${msg.fromUser || ''}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });
  };

  const byTypeAndKeyword = useMemo(
    () => filterByTypeAndKeyword(messages),
    [messages, filters.typeName, filters.keyword]
  );

  const groupedByTypeAndKeyword = useMemo(
    () => filterByTypeAndKeyword(groupedMessages.length ? groupedMessages : messages),
    [groupedMessages, messages, filters.typeName, filters.keyword]
  );

  const statusFilteredMessages = useMemo(() => {
    if (filters.status === 'pending') return groupedByTypeAndKeyword.filter(isActiveOaMessage);
    return byTypeAndKeyword.filter((msg) => {
      if (filters.status === 'done') return isDoneOaMessage(msg);
      if (filters.status === 'filtered') return isFilteredOaMessage(msg);
      return true;
    });
  }, [byTypeAndKeyword, groupedByTypeAndKeyword, filters.status]);

  const priorityCounts = useMemo(() => {
    const counts = { ALL: statusFilteredMessages.length, P0: 0, P1: 0, P2: 0 };
    for (const msg of statusFilteredMessages) {
      if (msg.priority === 'P0') counts.P0 += 1;
      else if (msg.priority === 'P1') counts.P1 += 1;
      else if (msg.priority === 'P2') counts.P2 += 1;
    }
    return counts;
  }, [statusFilteredMessages]);

  const visibleMessages = useMemo(() => {
    const list =
      priorityFilter === 'ALL'
        ? statusFilteredMessages
        : statusFilteredMessages.filter((msg) => msg.priority === priorityFilter);
    return sortMessages(list);
  }, [statusFilteredMessages, priorityFilter]);

  const groupedVisible = useMemo(() => {
    const groups: Record<OaTierKey, OaMessage[]> = { P0: [], P1: [], P2: [], OTHER: [] };
    for (const msg of visibleMessages) {
      if (msg.priority === 'P0') groups.P0.push(msg);
      else if (msg.priority === 'P1') groups.P1.push(msg);
      else if (msg.priority === 'P2') groups.P2.push(msg);
      else groups.OTHER.push(msg);
    }
    return groups;
  }, [visibleMessages]);

  const nonEmptyTierKeys = useMemo(
    () => OA_TIER_SECTIONS.filter((s) => groupedVisible[s.key].length > 0).map((s) => s.key),
    [groupedVisible]
  );
  const allTiersCollapsed =
    nonEmptyTierKeys.length > 0 && nonEmptyTierKeys.every((key) => collapsedTiers[key]);

  const persistCollapsedTiers = (next: Record<OaTierKey, boolean>) => {
    try {
      localStorage.setItem(OA_VIEW_COLLAPSED_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const toggleTierCollapsed = (key: OaTierKey) => {
    setCollapsedTiers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      persistCollapsedTiers(next);
      return next;
    });
  };

  const handleToggleAllTiers = () => {
    const collapseAll = !allTiersCollapsed;
    const next: Record<OaTierKey, boolean> = {
      P0: collapseAll,
      P1: collapseAll,
      P2: collapseAll,
      OTHER: collapseAll
    };
    setCollapsedTiers(next);
    persistCollapsedTiers(next);
  };

  useEffect(() => {
    if (oa.loading) return;
    if (!visibleMessages.length) {
      if (selectedGuid) oa.selectMessage('');
      return;
    }
    if (!visibleMessages.some((m) => m.messageGuid === selectedGuid)) {
      oa.selectMessage(visibleMessages[0].messageGuid);
    }
  }, [visibleMessages, selectedGuid, oa.loading]);

  const selected = useMemo(
    () =>
      visibleMessages.find((m) => m.messageGuid === selectedGuid) ||
      groupedMessages.find((m) => m.messageGuid === selectedGuid) ||
      messages.find((m) => m.messageGuid === selectedGuid) ||
      null,
    [visibleMessages, groupedMessages, messages, selectedGuid]
  );

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = { '': messages.length };
    for (const msg of messages) {
      const name = msg.typeName || '未分类';
      counts[name] = (counts[name] || 0) + 1;
    }
    return counts;
  }, [messages]);

  const statusCounts = useMemo(() => {
    return {
      pending: groupedByTypeAndKeyword.filter(isActiveOaMessage).length,
      done: byTypeAndKeyword.filter(isDoneOaMessage).length,
      filtered: byTypeAndKeyword.filter(isFilteredOaMessage).length,
      all: byTypeAndKeyword.length
    };
  }, [byTypeAndKeyword, groupedByTypeAndKeyword]);

  const handleSync = async () => {
    try {
      const { sync, triage } = await oa.syncAndTriage();
      if (sync?.error || triage?.error) {
        const rawErr = sync?.error || triage?.error;
        const missing = useOaStore.getState().status?.capabilities?.missingTools;
        notify('error', formatOaSyncError(rawErr, missing));
      } else if (sync?.skipped) {
        notify('info', `同步已跳过（${sync.reason || '已有任务运行中'}）`);
      } else if (triage?.skipped) {
        const triageReason =
          triage.reason === 'disabled'
            ? 'OA 总开关未开启'
            : triage.reason === 'already-running'
              ? '已有研判任务运行中'
              : triage.reason || '已跳过';
        notify(
          'warning',
          `同步完成（新增 ${sync?.inserted || 0}、更新 ${sync?.updated || 0}），但研判已跳过（${triageReason}）`
        );
      } else {
        const remainingNote =
          Number(triage?.remaining || 0) > 0 ? `（仍有 ${Number(triage.remaining)} 条将在后台继续解析）` : '';
        notify(
          'success',
          `同步并研判完成：新增 ${sync?.inserted || 0}、更新 ${sync?.updated || 0}，研判 ${triage?.processed || 0} 条${remainingNote}`
        );
      }
    } catch (e) {
      const rawErr = errorText(e);
      const missing = useOaStore.getState().status?.capabilities?.missingTools;
      notify('error', formatOaSyncError(rawErr, missing));
    }
  };

  const handleBulkCleanup = async (mode: string, label: string) => {
    try {
      const res = await oa.bulkCleanup(mode);
      notify('success', `${label} 完成：处理 ${res?.updated || 0} 条`);
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const handleOpenWidget = async () => {
    try {
      const state = await oa.openWidget();
      if (state?.ok === false) {
        notify('warning', state.error || '请先在设置页启用 OA 桌面待办小工具');
      } else {
        notify('success', '桌面待办小工具已打开');
      }
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const handleVerdict = async (
    messageGuid: string,
    action: string,
    options: { priority?: string; remember?: boolean } = {},
    successText = '已更新'
  ) => {
    try {
      await oa.updateVerdict(messageGuid, action, options);
      notify('success', successText);
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const handleOpenUrl = async (msg: OaMessage) => {
    if (!msg.linkUrl) {
      notify('warning', '该消息没有原文链接');
      return;
    }
    try {
      await invoke('oaOpenUrl', { url: msg.linkUrl, title: msg.title });
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const handleSaveRule = async () => {
    if (!ruleForm.pattern.trim()) {
      notify('warning', '请填写规则匹配内容');
      return;
    }
    try {
      await oa.saveRule({
        kind: ruleForm.kind,
        pattern: ruleForm.pattern.trim(),
        targetPriority: ruleForm.targetPriority,
        note: ruleForm.note.trim()
      });
      setRuleForm({ kind: ruleForm.kind, pattern: '', targetPriority: '', note: '' });
      notify('success', '本地规则已保存');
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const handleDeleteRule = async (id: string) => {
    try {
      await oa.deleteRule(id);
      notify('success', '规则已删除');
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const handleDryRun = async (forceDryRun = false) => {
    try {
      const res = await oa.runAutoHandle(50, { forceDryRun });
      setDryRunResult(res);
      const isDryRun = res?.dryRun !== undefined ? Boolean(res.dryRun) : autoHandleDryRun;
      if (res?.skipped) {
        notify(
          'info',
          res.reason === 'disabled'
            ? '自动办理总开关处于关闭状态，未执行'
            : `${isDryRun ? '演练' : '自动办理'}未执行：${res.reason || ''}`
        );
      } else {
        const skippedText = res?.skippedAlreadyLogged
          ? `，跳过${isDryRun ? '已演练' : '已办理'} ${res.skippedAlreadyLogged} 条`
          : '';
        notify(
          'success',
          isDryRun
            ? `Dry-Run 演练完成：新增处理 ${res?.processed || 0} 条${skippedText}（仅演练，未真实提交）`
            : `自动办理执行完成：新增处理 ${res?.processed || 0} 条${skippedText}`
        );
      }
    } catch (e) {
      notify('error', errorText(e));
    }
  };

  const autoHandleEnabled = oa.config?.oaAutoHandleEnabled === true;
  const autoHandleDryRun = oa.config?.oaAutoHandleDryRun !== false;
  const autoModeLabel = !autoHandleEnabled ? '关闭' : autoHandleDryRun ? 'Dry-Run 演练' : '真实执行';
  const autoModeColor = !autoHandleEnabled ? 'var(--text-muted)' : autoHandleDryRun ? 'var(--warning)' : 'var(--danger)';
  const capabilities = oa.status?.capabilities || {};
  const missingOaTools: string[] = Array.isArray(capabilities.missingTools) ? capabilities.missingTools : [];
  const showOaPatchBanner =
    capabilities.mode === 'mcp' && capabilities.patched === false && missingOaTools.length > 0;

  return (
    <div className="flex-1 min-w-0 flex flex-col min-h-0">
      {/* 顶部标题与子标签页 */}
      <div
        className="shrink-0 px-4 py-2.5 border-b flex items-center justify-between gap-3"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span
              className="w-6 h-6 rounded-md flex items-center justify-center text-[11px] font-bold text-white"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              OA
            </span>
            <span className="font-semibold text-[14px] whitespace-nowrap">OA 消息归纳</span>
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            {SUB_TABS.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className="h-7 px-2.5 rounded-md flex items-center gap-1.5 text-[12px] transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                    color: active ? 'var(--brand)' : 'var(--text-secondary)'
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
        <button
          onClick={() => oa.loadAll()}
          title="刷新全部 OA 数据"
          className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${oa.loading ? 'animate-spin' : ''}`} /> 刷新
        </button>
      </div>

      {/* 子标签页 1：待办归纳 */}
      {tab === 'triage' ? (
        <div className="flex-1 min-h-0 flex flex-col">
          {showOaPatchBanner ? (
            <div
              className="shrink-0 px-4 py-2.5 border-b flex items-center justify-between gap-3 text-[12px]"
              style={{
                backgroundColor: 'rgba(245, 158, 11, 0.12)',
                borderColor: 'rgba(245, 158, 11, 0.35)',
                color: 'var(--text-primary)'
              }}
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
                <div className="min-w-0 leading-relaxed">
                  <span>
                    当前 EpointMsg 客户端尚未应用或升级 OA 扩展补丁（缺少：{missingOaTools.join(', ')}）。请前往「系统设置 → EpointMsg 客户端发送补丁」点击「一键打补丁 / 升级补丁」，并完全退出后重新启动 EpointMsg 客户端。
                  </span>
                </div>
              </div>
              <button
                onClick={() => setAppTab('settings')}
                className="shrink-0 px-2.5 h-7 rounded-md text-[11.5px] font-medium text-white cursor-pointer whitespace-nowrap"
                style={{ backgroundColor: 'var(--warning)' }}
              >
                前往系统设置
              </button>
            </div>
          ) : null}
          <div
            className="shrink-0 px-4 py-2 border-b flex items-center gap-2 flex-wrap"
            style={{ backgroundColor: 'var(--bg-base)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                value={filters.keyword}
                onChange={(e) => oa.setFilters({ keyword: e.target.value })}
                placeholder="搜索标题 / 发件人 / 正文…"
                className="h-8 w-56 pl-8 pr-2.5 rounded-md border text-[12px] outline-none"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
            <button
              onClick={handleSync}
              disabled={oa.syncing}
              className="flex items-center gap-1.5 px-3 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${oa.syncing ? 'animate-spin' : ''}`} />
              {oa.syncing ? (oa.triaging ? '研判中…' : '同步中…') : '同步并研判'}
            </button>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                批量归并清理
              </span>
              {BULK_MODES.map((item) => (
                <button
                  key={item.mode}
                  onClick={() => handleBulkCleanup(item.mode, item.label)}
                  className="px-2 h-7 rounded border text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button
              onClick={handleOpenWidget}
              className="ml-auto flex items-center gap-1.5 px-2.5 h-8 rounded-md border text-[12px] hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              <Monitor className="w-3.5 h-3.5" />
              打开桌面小工具
            </button>
          </div>

          <div className="flex-1 min-h-0 flex">
            {/* 左侧分类与状态筛选 */}
            <aside
              className="w-[190px] shrink-0 border-r overflow-y-auto p-3 space-y-4"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <div className="text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  消息分类
                </div>
                <div className="space-y-0.5">
                  {['', ...OA_TYPE_FILTERS].map((typeName) => {
                    const active = filters.typeName === typeName;
                    return (
                      <button
                        key={typeName || 'all'}
                        onClick={() => oa.setFilters({ typeName })}
                        className="w-full h-7 px-2 rounded-md flex items-center justify-between text-[12px] cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                          color: active ? 'var(--brand)' : 'var(--text-secondary)'
                        }}
                      >
                        <span>{typeName || '全部'}</span>
                        <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          {typeCounts[typeName] || 0}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  优先级分级
                </div>
                <div className="space-y-0.5">
                  {(
                    [
                      { id: 'ALL', label: '全部级别' },
                      { id: 'P0', label: 'P0 紧急必办' },
                      { id: 'P1', label: 'P1 重要关注' },
                      { id: 'P2', label: 'P2 一般提醒' }
                    ] as const
                  ).map((item) => {
                    const active = priorityFilter === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => setPriorityFilter(item.id)}
                        className="w-full h-7 px-2 rounded-md flex items-center justify-between text-[12px] cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                          color: active ? 'var(--brand)' : 'var(--text-secondary)'
                        }}
                      >
                        <span>{item.label}</span>
                        <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          {priorityCounts[item.id]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                  处理状态
                </div>
                <div className="space-y-0.5">
                  {STATUS_FILTERS.map((item) => {
                    const active = filters.status === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => oa.setFilters({ status: item.id })}
                        className="w-full h-7 px-2 rounded-md flex items-center justify-between text-[12px] cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                          color: active ? 'var(--brand)' : 'var(--text-secondary)'
                        }}
                      >
                        <span>{item.label}</span>
                        <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                          {statusCounts[item.id]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="pt-2 border-t text-[10.5px] leading-relaxed" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                共 {oa.total} 条已同步消息，当前筛选 {visibleMessages.length} 条。
                {oa.lastError ? <div style={{ color: 'var(--danger)' }}>最近错误：{oa.lastError}</div> : null}
              </div>
            </aside>

            {/* 卡片列表（支持 P0/P1/P2 分页切换与分组展开/收起） */}
            <div
              className="w-[360px] shrink-0 border-r flex flex-col min-h-0"
              style={{ backgroundColor: 'var(--bg-base)', borderColor: 'var(--border-subtle)' }}
            >
              {statusFilteredMessages.length > 0 ? (
                <div
                  className="shrink-0 px-2.5 py-1.5 border-b flex items-center gap-1"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center gap-1 flex-1 min-w-0">
                    {(
                      [
                        { id: 'ALL', label: '全部', color: 'var(--text-primary)' },
                        { id: 'P0', label: 'P0', color: 'var(--danger)' },
                        { id: 'P1', label: 'P1', color: 'var(--warning)' },
                        { id: 'P2', label: 'P2', color: 'var(--brand)' }
                      ] as const
                    ).map((pill) => {
                      const count = priorityCounts[pill.id];
                      const active = priorityFilter === pill.id;
                      const disabled = pill.id !== 'ALL' && count === 0;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => setPriorityFilter(active && pill.id !== 'ALL' ? 'ALL' : pill.id)}
                          className="inline-flex items-center gap-1 h-6 px-1.5 rounded text-[11px] transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
                            color: active ? 'var(--brand)' : 'var(--text-secondary)',
                            fontWeight: active ? 600 : 400
                          }}
                        >
                          {pill.id !== 'ALL' ? (
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: pill.color }}
                            />
                          ) : null}
                          <span>{pill.label}</span>
                          <span className="tabular-nums text-[10.5px] opacity-80">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                  {priorityFilter === 'ALL' && nonEmptyTierKeys.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleToggleAllTiers}
                      className="shrink-0 px-1.5 py-0.5 rounded text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {allTiersCollapsed ? '全部展开' : '全部收起'}
                    </button>
                  ) : null}
                </div>
              ) : null}

              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5">
                {oa.loading && !messages.length ? (
                  <div className="py-16 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
                    正在加载 OA 消息…
                  </div>
                ) : !visibleMessages.length ? (
                  <div className="py-16 text-center text-[12px] space-y-1" style={{ color: 'var(--text-muted)' }}>
                    <div>当前筛选条件下暂无消息</div>
                    <div className="text-[11px]">可点击「同步并研判」拉取最新消息中心数据</div>
                  </div>
                ) : (
                  OA_TIER_SECTIONS.map((section) => {
                    const list = groupedVisible[section.key];
                    if (!list.length) return null;
                    const isExpanded = priorityFilter !== 'ALL' || !collapsedTiers[section.key];
                    return (
                      <div key={section.key} className="space-y-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (priorityFilter === 'ALL') toggleTierCollapsed(section.key);
                          }}
                          className="w-full flex items-center gap-1.5 px-2 py-1 rounded-md border text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{
                            backgroundColor: isExpanded ? 'transparent' : 'var(--bg-surface)',
                            borderColor: isExpanded ? 'transparent' : 'var(--border-subtle)'
                          }}
                        >
                          {priorityFilter === 'ALL' ? (
                            isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                            )
                          ) : null}
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: section.color }}
                          />
                          <span className="text-[11.5px] font-semibold" style={{ color: section.color }}>
                            {section.label}
                          </span>
                          <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                            {list.length}
                          </span>
                          {priorityFilter === 'ALL' ? (
                            <span className="ml-auto text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                              {isExpanded ? '收起' : '展开'}
                            </span>
                          ) : null}
                        </button>

                        {isExpanded ? (
                          <div className="space-y-2">
                            {list.map((msg) => {
                              const meta = priorityMeta(msg.priority);
                              const isSelected = msg.messageGuid === selectedGuid;
                              const ddl = formatDdl(msg.ddlAt, now);
                              return (
                                <button
                                  key={msg.messageGuid}
                                  onClick={() => oa.selectMessage(msg.messageGuid)}
                                  className="w-full text-left rounded-lg border border-l-[3px] p-2.5 space-y-1 cursor-pointer transition-colors"
                                  style={{
                                    backgroundColor: isSelected ? 'var(--bg-surface)' : 'var(--bg-surface)',
                                    borderColor: isSelected ? 'var(--brand)' : 'var(--border-subtle)',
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
                                    {isMailReadTracking(msg) ? (
                                      <span
                                        className="text-[10px] px-1.5 py-0.5 rounded border"
                                        style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)', borderColor: 'var(--warning)' }}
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
                                  </div>
                                  <div className="text-[12.5px] font-semibold leading-snug">
                                    {Number(msg.collapsedCount || 0) > 0 && msg.groupTitle ? msg.groupTitle : msg.title}
                                  </div>
                                  <div className="flex items-center justify-between gap-2 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                                    <span className="truncate">
                                      {msg.fromUser || '未知发件人'} · {fmtOaTime(msg.sendTime)}
                                    </span>
                                    <span
                                      className="shrink-0"
                                      style={{ color: FOLLOWUP_LABELS[String(msg.followupStatus || '')] ? 'var(--text-secondary)' : 'var(--text-muted)' }}
                                    >
                                      {FOLLOWUP_LABELS[String(msg.followupStatus || '')] || '未研判'}
                                    </span>
                                  </div>
                                  {ddl ? (
                                    <div
                                      className="text-[10.5px]"
                                      style={{ color: ddl.overdue ? 'var(--danger)' : ddl.urgent ? 'var(--warning)' : 'var(--text-muted)' }}
                                    >
                                      ⏰ {ddl.text}
                                    </div>
                                  ) : null}
                                  {msg.reason ? (
                                    <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                                      {msg.reason}
                                    </div>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* 详情区 */}
            <div className="flex-1 min-w-0 overflow-y-auto p-4">
              {!selected ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  <div>点击左侧卡片查看 OA 消息详情与研判依据</div>
                  <div className="text-[11px]">所有操作仅通过本地白名单 IPC 完成，不接触 OA 凭据</div>
                </div>
              ) : (
                <div className="max-w-3xl space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap mb-1">
                        {(() => {
                          const meta = priorityMeta(selected.priority);
                          return (
                            <span
                              className="text-[11px] px-2 py-0.5 rounded font-semibold"
                              style={{ backgroundColor: meta.bg, color: meta.color }}
                            >
                              {meta.label}
                            </span>
                          );
                        })()}
                        <span
                          className="text-[11px] px-2 py-0.5 rounded"
                          style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                        >
                          {selected.typeName || '未分类'}
                        </span>
                        <span
                          className="text-[11px] px-2 py-0.5 rounded"
                          style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                        >
                          {categoryLabel(selected.category)}
                        </span>
                        {isMailReadTracking(selected) ? (
                          <span
                            className="text-[11px] px-2 py-0.5 rounded border"
                            style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)', borderColor: 'var(--warning)' }}
                          >
                            邮件已读·持续追踪
                          </span>
                        ) : null}
                        <span
                          className="text-[11px] px-2 py-0.5 rounded"
                          style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
                        >
                          {FOLLOWUP_LABELS[String(selected.followupStatus || '')] || '未研判'}
                        </span>
                      </div>
                      <h2 className="text-[16px] font-semibold leading-snug">{selected.title}</h2>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => handleOpenUrl(selected)}
                        className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        <Link2 className="w-3.5 h-3.5" /> 打开原 OA
                      </button>
                    </div>
                  </div>

                  <div
                    className="grid grid-cols-3 gap-2.5 p-3 rounded-lg border text-[11.5px]"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>发件人：</span>
                      {selected.fromUser || '—'}
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>接收时间：</span>
                      {fmtOaTime(selected.sendTime)}
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>原 OA 状态：</span>
                      {selected.isRead ? '已读' : '未读'}
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>研判来源：</span>
                      {selected.source || '—'}
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>置信度：</span>
                      {selected.confidence != null ? Number(selected.confidence).toFixed(2) : '—'}
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)' }}>DDL：</span>
                      {selected.ddlAt ? fmtOaTime(selected.ddlAt) : '无'}
                      {selected.ddlAt ? (
                        <span
                          className="ml-1"
                          style={{
                            color: formatDdl(selected.ddlAt, now)?.overdue ? 'var(--danger)' : 'var(--text-muted)'
                          }}
                        >
                          （{formatDdl(selected.ddlAt, now)?.text}）
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div
                    className="p-3 rounded-lg border space-y-1.5 text-[12px]"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="font-medium text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      研判依据
                    </div>
                    <div>{selected.reason || '（暂无研判理由）'}</div>
                    {selected.actionSummary ? (
                      <div style={{ color: 'var(--text-secondary)' }}>
                        <span style={{ color: 'var(--text-muted)' }}>建议行动：</span>
                        {selected.actionSummary}
                      </div>
                    ) : null}
                    {Number(selected.collapsedCount || 0) > 0 ? (
                      <div style={{ color: 'var(--brand)' }}>
                        同源模板已合并 {Number(selected.collapsedCount)} 条重复告警
                      </div>
                    ) : null}
                  </div>

                  <div
                    className="p-3 rounded-lg border space-y-1.5"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      消息正文
                    </div>
                    <div className="text-[12px] leading-relaxed whitespace-pre-wrap max-h-72 overflow-y-auto" style={{ color: 'var(--text-secondary)' }}>
                      {selected.contentText || '（无正文）'}
                    </div>
                  </div>

                  <div
                    className="p-3 rounded-lg border flex items-center gap-2 flex-wrap"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <button
                      onClick={() => handleVerdict(selected.messageGuid, 'done', {}, '已标记完成')}
                      className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] font-medium cursor-pointer"
                      style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
                    >
                      <Check className="w-3.5 h-3.5" /> 完成
                    </button>
                    <button
                      onClick={() => handleVerdict(selected.messageGuid, 'ignored', {}, '已忽略并学习')}
                      className="px-2.5 h-7 rounded border text-[12px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      忽略
                    </button>
                    <button
                      onClick={() => handleVerdict(selected.messageGuid, 'tracking', {}, '已设为持续追踪')}
                      className="px-2.5 h-7 rounded border text-[12px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      持续追踪
                    </button>
                    <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      改级别
                      <select
                        value={String(selected.priority || 'P2')}
                        onChange={(e) =>
                          handleVerdict(
                            selected.messageGuid,
                            'setPriority',
                            { priority: e.target.value },
                            `已调整为 ${e.target.value}`
                          )
                        }
                        className="h-7 px-1.5 rounded border text-[12px] outline-none cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                      >
                        <option value="P0">P0</option>
                        <option value="P1">P1</option>
                        <option value="P2">P2</option>
                        <option value="filtered">filtered（过滤）</option>
                      </select>
                    </label>
                    {isFilteredOaMessage(selected) ? (
                      <button
                        onClick={() =>
                          handleVerdict(
                            selected.messageGuid,
                            'rescue',
                            { remember: true },
                            '已捞回并记住（写入发件人白名单规则）'
                          )
                        }
                        className="px-2.5 h-7 rounded text-[12px] font-medium cursor-pointer"
                        style={{ backgroundColor: 'var(--brand)', color: 'white' }}
                      >
                        捞回并记住
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* 子标签页 2：本地规则配置 */}
      {tab === 'rules' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          <div className="max-w-5xl space-y-4">
            <section
              className="p-4 rounded-xl border space-y-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-[14px]">本地规则配置（oa_rules）</div>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  共 {oa.rules.length} 条
                </span>
              </div>
              <div className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                规则优先级高于默认研判；block/mute 优先于 allow。「捞回并记住」会自动沉淀一条发件人白名单（sender_allow）规则。
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={ruleForm.kind}
                  onChange={(e) => setRuleForm((f) => ({ ...f, kind: e.target.value }))}
                  className="h-8 px-2 rounded-md border text-[12px] outline-none"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  {RULE_KIND_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <input
                  value={ruleForm.pattern}
                  onChange={(e) => setRuleForm((f) => ({ ...f, pattern: e.target.value }))}
                  placeholder="匹配内容：发件人 / 关键词 / 模板指纹"
                  className="flex-1 min-w-[200px] h-8 px-2.5 rounded-md border text-[12px] outline-none"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                />
                <select
                  value={ruleForm.targetPriority}
                  onChange={(e) => setRuleForm((f) => ({ ...f, targetPriority: e.target.value }))}
                  className="h-8 px-2 rounded-md border text-[12px] outline-none"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">默认级别</option>
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                  <option value="filtered">filtered</option>
                </select>
                <input
                  value={ruleForm.note}
                  onChange={(e) => setRuleForm((f) => ({ ...f, note: e.target.value }))}
                  placeholder="备注（可选）"
                  className="w-40 h-8 px-2.5 rounded-md border text-[12px] outline-none"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                />
                <button
                  onClick={handleSaveRule}
                  className="flex items-center gap-1 px-3 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  <Plus className="w-3.5 h-3.5" /> 新增规则
                </button>
              </div>
            </section>

            <section className="space-y-2">
              {!oa.rules.length ? (
                <div
                  className="p-8 rounded-xl border text-center text-[12px]"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                >
                  暂无本地规则；可在浮窗「已自动过滤」抽屉中点击「捞回并记住」自动生成
                </div>
              ) : (
                oa.rules.map((rule) => (
                  <div
                    key={rule.id}
                    className="p-3 rounded-lg border flex items-center gap-3"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <span
                      className="text-[11px] px-2 py-0.5 rounded shrink-0"
                      style={{
                        backgroundColor: rule.kind.includes('block') || rule.kind === 'template_mute' ? 'var(--danger-soft)' : 'var(--success-soft)',
                        color: rule.kind.includes('block') || rule.kind === 'template_mute' ? 'var(--danger)' : 'var(--success)'
                      }}
                    >
                      {ruleKindLabel(rule.kind)}
                    </span>
                    <span className="font-mono text-[12px] truncate flex-1 min-w-0">{rule.pattern}</span>
                    {rule.targetPriority ? (
                      <span
                        className="text-[11px] px-1.5 py-0.5 rounded shrink-0"
                        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                      >
                        目标 {rule.targetPriority}
                      </span>
                    ) : null}
                    <span className="text-[11px] shrink-0" style={{ color: rule.enabled ? 'var(--success)' : 'var(--text-muted)' }}>
                      {rule.enabled ? '启用' : '停用'}
                    </span>
                    {rule.note ? (
                      <span className="text-[11px] truncate max-w-[220px]" style={{ color: 'var(--text-muted)' }} title={rule.note}>
                        {rule.note}
                      </span>
                    ) : null}
                    <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                      {fmtOaTime(rule.createdAt)}
                    </span>
                    <button
                      onClick={() => handleDeleteRule(rule.id)}
                      title="删除规则"
                      className="w-7 h-7 rounded flex items-center justify-center hover:bg-[var(--danger-soft)] cursor-pointer shrink-0"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </section>
          </div>
        </div>
      ) : null}

      {/* 子标签页 3：自动办理日志 */}
      {tab === 'auto' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          <div className="max-w-5xl space-y-4">
            <section
              className="p-4 rounded-xl border flex items-center justify-between gap-3 flex-wrap"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="space-y-1">
                <div className="font-semibold text-[14px] flex items-center gap-2">
                  自动办理审计日志
                  <span
                    className="text-[11px] px-2 py-0.5 rounded font-medium"
                    style={{ backgroundColor: 'var(--bg-elevated)', color: autoModeColor }}
                  >
                    当前模式：{autoModeLabel}
                  </span>
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                  每日上限 {oa.config?.oaAutoHandleDailyLimit ?? 20} 条 · 仅白名单机械动作可命中，默认 Dry-Run 只留痕不提交
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleDryRun(false)}
                  disabled={oa.autoRunning}
                  className="flex items-center gap-1.5 px-3 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--brand)' }}
                >
                  <Zap className="w-3.5 h-3.5" />
                  {oa.autoRunning
                    ? '执行中…'
                    : oa.config?.oaAutoHandleDryRun !== false
                      ? '执行一次 Dry-Run 演练'
                      : '立即执行自动接收确认'}
                </button>
                {oa.config?.oaAutoHandleDryRun !== false ? (
                  <button
                    onClick={() => handleDryRun(true)}
                    disabled={oa.autoRunning}
                    title="忽略已演练去重，按最新动作计划重新演练一次（仍不执行真实提交）"
                    className="flex items-center gap-1.5 px-2.5 h-8 rounded-md text-[12px] border cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)'
                    }}
                  >
                    强制重新演练
                  </button>
                ) : null}
              </div>
            </section>

            <div
              className="p-3 rounded-lg border flex items-start gap-2 text-[12px]"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              <Zap className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--brand)' }} />
              <div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>任务接收确认自动执行规则</div>
                <div className="text-[11.5px] mt-0.5">
                  开启自动办理并关闭 Dry-Run 后，系统将在后台静音窗口中自动打开待接收任务页：若有「设计评分」先点 5 星，再点击左上角「接收确认」并校验「接收成功」回执；若页面缺失按钮或存在未填必填项则安全降级为 P1 人工待办。
                </div>
              </div>
            </div>

            {dryRunResult ? (
              <section
                className="p-3 rounded-lg border text-[12px] space-y-1.5"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="font-medium">
                  {dryRunResult.dryRun !== false ? '本次演练结果' : '本次执行结果'}
                </div>
                {dryRunResult.skipped ? (
                  <div style={{ color: 'var(--warning)' }}>
                    未执行：{dryRunResult.reason === 'disabled' ? '自动办理总开关关闭（设置页可开启，默认保持关闭）' : dryRunResult.reason}
                  </div>
                ) : (
                  <div className="flex items-center gap-3 flex-wrap" style={{ color: 'var(--text-secondary)' }}>
                    <span>本次新增处理 {dryRunResult.processed || 0} 条</span>
                    <span>
                      跳过{dryRunResult.dryRun !== false ? '已演练' : '已办理'} {dryRunResult.skippedAlreadyLogged || 0} 条
                    </span>
                    <span>模式：{dryRunResult.dryRun !== false ? 'Dry-Run（未真实提交）' : '真实执行'}</span>
                    <span>发生降级：{dryRunResult.degraded ? '是' : '否'}</span>
                    <span>触达每日上限：{dryRunResult.stoppedByDailyLimit ? '是' : '否'}</span>
                  </div>
                )}
              </section>
            ) : null}

            <section className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <table className="w-full text-left text-[12px]">
                <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-3 py-2 w-36">执行时间</th>
                    <th className="px-3 py-2 w-28">模式</th>
                    <th className="px-3 py-2 w-36">状态</th>
                    <th className="px-3 py-2 w-36">插件</th>
                    <th className="px-3 py-2">消息 / 原因</th>
                    <th className="px-3 py-2 w-20">原文</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {!oa.autoLogs.length ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                        暂无自动办理审计记录
                      </td>
                    </tr>
                  ) : (
                    oa.autoLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-3 py-2 align-top" style={{ color: 'var(--text-muted)' }}>
                          {fmtOaTime(log.createdAt)}
                        </td>
                        <td className="px-3 py-2 align-top">
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor: isAutoLogDryRun(log.mode) ? 'var(--warning-soft)' : 'var(--success-soft)',
                              color: isAutoLogDryRun(log.mode) ? 'var(--warning)' : 'var(--success)'
                            }}
                          >
                            {isAutoLogDryRun(log.mode) ? 'Dry-Run' : '真实执行'}
                          </span>
                        </td>
                        <td className="px-3 py-2 align-top">
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor: log.status === 'rejected_high_risk' || log.status === 'degraded' ? 'var(--danger-soft)' : 'var(--bg-elevated)',
                              color: log.status === 'rejected_high_risk' || log.status === 'degraded' ? 'var(--danger)' : 'var(--text-secondary)'
                            }}
                          >
                            {autoLogStatusLabel(log.status)}
                          </span>
                        </td>
                        <td className="px-3 py-2 align-top font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {log.pluginId}
                        </td>
                        <td className="px-3 py-2 align-top">
                          <div className="truncate max-w-md">{log.messageTitle || log.messageGuid}</div>
                          {log.reason ? (
                            <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {log.reason}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 align-top">
                          {log.linkUrl ? (
                            <button
                              onClick={() => invoke('oaOpenUrl', { url: log.linkUrl, title: log.messageTitle || '' }).catch((e) => notify('error', errorText(e)))}
                              className="text-[11px] hover:underline cursor-pointer"
                              style={{ color: 'var(--brand)' }}
                            >
                              打开
                            </button>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      ) : null}

      {/* 子标签页 4：诊断与状态 */}
      {tab === 'diag' ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          <div className="max-w-5xl space-y-4">
            <section
              className="p-4 rounded-xl border space-y-3"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between">
                <div className="font-semibold text-[14px]">OA 消息中心诊断</div>
                <button
                  onClick={() => {
                    oa.loadStatus();
                    oa.loadSchedules();
                  }}
                  className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <RefreshCw className="w-3 h-3" /> 刷新状态
                </button>
              </div>
              <div className="grid grid-cols-4 gap-3 text-[12px]">
                {[
                  { label: '总开关', value: oa.status?.enabled ? '已启用' : '未启用', tone: oa.status?.enabled ? 'var(--success)' : 'var(--text-muted)' },
                  { label: '数据模式', value: oa.status?.mode || '—', tone: 'var(--brand)' },
                  { label: '离线模拟回放', value: oa.status?.useMock ? '开启' : '关闭', tone: oa.status?.useMock ? 'var(--warning)' : 'var(--text-secondary)' },
                  { label: '后台运行中', value: oa.status?.running ? '是' : '否', tone: oa.status?.running ? 'var(--success)' : 'var(--text-secondary)' },
                  { label: '消息总数', value: String(oa.status?.totalMessages ?? 0), tone: 'var(--text-primary)' },
                  { label: '未读消息', value: String(oa.status?.unreadMessages ?? 0), tone: 'var(--text-primary)' },
                  { label: '上次轮询', value: fmtOaTime(oa.status?.lastPollAt), tone: 'var(--text-secondary)' },
                  { label: '上次全量同步', value: fmtOaTime(oa.status?.lastFullSyncAt), tone: 'var(--text-secondary)' },
                  { label: '上次同步', value: fmtOaTime(oa.status?.lastSyncAt), tone: 'var(--text-secondary)' },
                  { label: '连续失败次数', value: String(oa.status?.pollFailures ?? 0), tone: (oa.status?.pollFailures || 0) > 0 ? 'var(--danger)' : 'var(--text-secondary)' },
                  { label: '下次重试时间', value: oa.status?.nextPollAt ? fmtOaTime(oa.status.nextPollAt) : '—', tone: 'var(--text-secondary)' },
                  { label: '最近错误', value: oa.status?.lastError || '无', tone: oa.status?.lastError ? 'var(--danger)' : 'var(--text-muted)' }
                ].map((item) => (
                  <div
                    key={item.label}
                    className="p-2.5 rounded-lg border"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                      {item.label}
                    </div>
                    <div className="mt-0.5 font-medium truncate" style={{ color: item.tone }} title={item.value}>
                      {item.value}
                    </div>
                  </div>
                ))}
              </div>

              <div
                className="p-3 rounded-lg border space-y-1.5 text-[12px]"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="font-medium flex items-center gap-1.5">
                  {capabilities.ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" style={{ color: 'var(--danger)' }} />
                  )}
                  MCP 补丁能力探测
                </div>
                <div className="flex items-center gap-3 flex-wrap text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
                  <span>连通：{capabilities.ok ? '正常' : '异常'}</span>
                  <span>补丁：{capabilities.patched ? '已具备 OA 扩展工具' : '未就绪'}</span>
                  <span>模式：{capabilities.mode || oa.status?.mode || '—'}</span>
                  {capabilities.missingTools?.length ? <span>缺少工具：{capabilities.missingTools.join(', ')}</span> : null}
                  {capabilities.error ? <span style={{ color: 'var(--danger)' }}>{capabilities.error}</span> : null}
                </div>
              </div>
            </section>

            <section
              className="rounded-xl border overflow-hidden"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="px-3 py-2.5 border-b flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-semibold text-[13px]">提醒日程表（oa_schedules）</div>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  共 {oa.scheduleTotal} 条 · 待触发 {oa.schedules.filter((s) => s.status === 'pending').length} 条
                </span>
              </div>
              <table className="w-full text-left text-[12px]">
                <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="px-3 py-2 w-24">状态</th>
                    <th className="px-3 py-2 w-24">类型</th>
                    <th className="px-3 py-2">消息</th>
                    <th className="px-3 py-2 w-20">优先级</th>
                    <th className="px-3 py-2 w-36">触发时间</th>
                    <th className="px-3 py-2 w-36">触发完成时间</th>
                    <th className="px-3 py-2 w-36">DDL</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {!oa.schedules.length ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-10 text-center" style={{ color: 'var(--text-muted)' }}>
                        暂无提醒日程
                      </td>
                    </tr>
                  ) : (
                    oa.schedules.map((sched) => (
                      <tr key={sched.id}>
                        <td className="px-3 py-2">
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded"
                            style={{
                              backgroundColor:
                                sched.status === 'pending'
                                  ? 'var(--warning-soft)'
                                  : sched.status === 'fired'
                                    ? 'var(--success-soft)'
                                    : 'var(--bg-elevated)',
                              color:
                                sched.status === 'pending'
                                  ? 'var(--warning)'
                                  : sched.status === 'fired'
                                    ? 'var(--success)'
                                    : 'var(--text-muted)'
                            }}
                          >
                            {SCHEDULE_STATUS_LABELS[sched.status] || sched.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {sched.kind}
                        </td>
                        <td className="px-3 py-2">
                          <div className="truncate max-w-md">{sched.title || sched.messageGuid}</div>
                          {sched.followupStatus ? (
                            <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                              跟进状态：{FOLLOWUP_LABELS[sched.followupStatus] || sched.followupStatus}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2" style={{ color: priorityMeta(sched.priority).color }}>
                          {sched.priority || '—'}
                        </td>
                        <td className="px-3 py-2" style={{ color: 'var(--text-secondary)' }}>
                          {fmtOaTime(sched.triggerAt)}
                        </td>
                        <td className="px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                          {sched.firedAt ? fmtOaTime(sched.firedAt) : '—'}
                        </td>
                        <td className="px-3 py-2" style={{ color: 'var(--text-muted)' }}>
                          {sched.ddlAt ? fmtOaTime(sched.ddlAt) : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      ) : null}
    </div>
  );
}
