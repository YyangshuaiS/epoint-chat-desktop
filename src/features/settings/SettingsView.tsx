import { useEffect, useRef, useState } from 'react';
import {
  KeyRound,
  FolderOpen,
  CheckCircle2,
  Trash2,
  Plus,
  Save,
  Play,
  RefreshCw,
  Wrench,
  RotateCcw,
  Bell,
  AlertTriangle,
  Monitor,
  Download,
  ExternalLink,
  Sparkles,
  ShieldCheck,
  FileText,
  SlidersHorizontal,
  FolderKanban,
  Bot,
  Users,
  ShieldAlert
} from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { useAppStore, type SettingsSection } from '../../stores/appStore';
import { useUpdaterStore } from '../../stores/updaterStore';
import { ProjectsSection } from './ProjectsSection';
import { AgentsSection } from './AgentsSection';

interface SettingsNavItem {
  id: SettingsSection;
  label: string;
  description: string;
  icon: typeof KeyRound;
}

export const SETTINGS_SECTIONS: SettingsNavItem[] = [
  {
    id: 'model',
    label: '模型与 API 配置',
    description: 'DeepSeek 主模型与备选模型自动故障转移配置',
    icon: KeyRound
  },
  {
    id: 'oa',
    label: 'OA 归纳与浮窗',
    description: 'OA 桌面待办小工具总开关、轮询、邮件深度解析、勿扰时段与安全自动办理',
    icon: Bell
  },
  {
    id: 'params',
    label: '路径与排查参数',
    description: '客户端目录、数据目录、IDE、MCP、同步/分析间隔与 Claude Code 参数',
    icon: SlidersHorizontal
  },
  {
    id: 'patch',
    label: '客户端发送补丁',
    description: 'EpointMsg app.asar 补丁检测、演练校验、一键打补丁/升级与回滚',
    icon: Wrench
  },
  {
    id: 'projects',
    label: '项目管理',
    description: '项目仓库目录、Agent 启动目录、别名关键词与 JSON 导入',
    icon: FolderKanban
  },
  {
    id: 'agents',
    label: 'Agent 环境检测',
    description: '自动检测本机 Agent 与 Claude Code 环境配置（只读）',
    icon: Bot
  },
  {
    id: 'bindings',
    label: '人员与项目归属',
    description: '维护成员姓名/别名与项目归属映射，自动回填关联事项',
    icon: Users
  },
  {
    id: 'sensitive',
    label: '自动发送敏感词',
    description: '自动发送消息前的本地敏感词拦截规则，命中即转人工处理',
    icon: ShieldAlert
  },
  {
    id: 'diagnostics',
    label: '运行日志与诊断',
    description: '查看最近运行日志、打开日志目录与一键导出脱敏诊断日志包',
    icon: FileText
  },
  {
    id: 'update',
    label: '应用版本与在线更新',
    description: '查看当前应用版本、在线检测更新、自动检测开关与自定义更新源',
    icon: Sparkles
  }
];

interface FieldSpec {
  key: string;
  group: string;
  label: string;
  type: string;
  options?: string[] | null;
  placeholder?: string;
  help?: string;
}

interface MemberBinding {
  projectId: string;
  projectName: string;
  userId: string;
  name: string;
  aliases: string[];
}

interface KeyStatusInfo {
  configured: boolean;
  source: string;
  masked: string;
  encryptionAvailable: boolean;
}

interface LlmStatusInfo extends KeyStatusInfo {
  fallback?: KeyStatusInfo;
  failover?: {
    enabled: boolean;
    ready: boolean;
    activeRoute: 'primary' | 'fallback';
    primaryCooldownUntil: number;
    primaryLastError: string;
    fallbackBaseUrl: string;
    fallbackModel: string;
  };
}

export function SettingsView() {
  const { notify, refreshStatus, settingsSection, setSettingsSection } = useAppStore();
  const {
    info: updaterInfo,
    busy: updaterBusy,
    loadState: loadUpdaterState,
    checkForUpdates,
    openModal: openUpdateModal,
    installNow: installUpdateNow,
    clearIgnored: clearIgnoredUpdate,
    openReleases: openUpdateReleases
  } = useUpdaterStore();
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [fallbackKeyInput, setFallbackKeyInput] = useState('');
  const [keyStatus, setKeyStatus] = useState<LlmStatusInfo | null>(null);
  const [probing, setProbing] = useState(false);
  const [probingFallback, setProbingFallback] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchingFallbackModels, setFetchingFallbackModels] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [fallbackRemoteModels, setFallbackRemoteModels] = useState<string[]>([]);
  const [patchInfo, setPatchInfo] = useState<any>(null);
  const [patchError, setPatchError] = useState('');
  const [patchBusy, setPatchBusy] = useState('');
  const [patchLoading, setPatchLoading] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [fields, setFields] = useState<FieldSpec[]>([]);
  const [values, setValues] = useState<Record<string, any>>({});
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [bindings, setBindings] = useState<MemberBinding[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [newBinding, setNewBinding] = useState({ projectId: '', name: '', aliases: '' });
  const [sensitiveText, setSensitiveText] = useState('');
  const [saving, setSaving] = useState(false);
  const [projectsRefreshKey, setProjectsRefreshKey] = useState(0);
  const [oaWidgetState, setOaWidgetState] = useState<any>(null);
  const [logInfo, setLogInfo] = useState<{ logFile: string; exists: boolean; size: number; mtime: number; tail: string } | null>(null);
  const [logExpanded, setLogExpanded] = useState(false);
  const [logBusy, setLogBusy] = useState('');
  const patchLoadedRef = useRef(false);
  const lastInspectedClientDirRef = useRef<string | null>(null);
  const logLoadedRef = useRef(false);

  const loadLogInfo = async (lines = 150) => {
    try {
      const res = await invoke<any>('diagnostics.getLogInfo', { lines });
      setLogInfo(res || null);
    } catch {
      /* ignore */
    }
  };

  const handleExportDiagnostics = async () => {
    setLogBusy('export');
    try {
      const res = await invoke<{ canceled?: boolean; path?: string }>('diagnostics.exportBundle');
      if (res && !res.canceled && res.path) {
        notify('success', `已导出脱敏诊断日志：${res.path}`);
      }
    } catch (e) {
      notify('error', `导出诊断日志失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLogBusy('');
    }
  };

  const handleOpenLogDir = async () => {
    try {
      await invoke('diagnostics.openLogDir');
    } catch (e) {
      notify('error', `打开日志目录失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const loadOaWidgetState = async () => {
    try {
      const state = await invoke<any>('oaWidget.getState');
      setOaWidgetState(state);
    } catch {
      setOaWidgetState(null);
    }
  };

  const loadAll = async (): Promise<string> => {
    try {
      const [ks, st] = await Promise.all([
        invoke<any>('llm.getStatus'),
        invoke<any>('getSettings')
      ]);
      setKeyStatus(ks);
      setFields(st?.fields || []);
      setValues(st?.values || {});
      setPaths(st?.paths || {});
      setBindings(st?.memberBindings || []);
      setProjects(st?.projects || []);
      setSensitiveText((st?.sensitiveWords || []).join('\n'));
      return String(st?.values?.clientDir || '');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
      return '';
    }
  };

  const loadPatch = async (clientDirOverride?: string) => {
    const targetDir = clientDirOverride !== undefined ? clientDirOverride : values.clientDir;
    const normalizedDir = String(targetDir || '');
    patchLoadedRef.current = true;
    lastInspectedClientDirRef.current = normalizedDir;
    setPatchLoading(true);
    try {
      setPatchError('');
      const info = await invoke<any>('patch.inspect', normalizedDir ? { clientDir: normalizedDir } : {});
      setPatchInfo(info);
    } catch (e) {
      setPatchError(e instanceof Error ? e.message : String(e));
    } finally {
      setPatchLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      await loadAll();
      if (active) {
        setSettingsLoaded(true);
      }
    })();
    loadOaWidgetState();
    loadUpdaterState();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (settingsSection !== 'patch' || !settingsLoaded) return;
    const currentClientDir = String(values.clientDir || '');
    if (patchLoadedRef.current && lastInspectedClientDirRef.current === currentClientDir) return;
    void loadPatch(currentClientDir);
  }, [settingsSection, settingsLoaded, values.clientDir]);

  useEffect(() => {
    if (settingsSection !== 'diagnostics' || logLoadedRef.current) return;
    logLoadedRef.current = true;
    void loadLogInfo(150);
  }, [settingsSection]);

  const syncModelConfig = async () => {
    const modelPatch = {
      llmBaseUrl: values.llmBaseUrl ?? 'https://api.deepseek.com',
      llmModel: values.llmModel || 'deepseek-chat',
      llmReasoningEffort: values.llmReasoningEffort || 'low'
    };
    const cfgRes = await invoke<any>('updateConfig', { values: modelPatch });
    if (cfgRes?.ok === false) {
      throw new Error(cfgRes.error || '模型配置保存失败');
    }
  };

  const syncFallbackModelConfig = async (overrideEnabled?: boolean) => {
    const fallbackPatch = {
      llmFallbackEnabled: overrideEnabled !== undefined ? overrideEnabled : Boolean(values.llmFallbackEnabled),
      llmFallbackBaseUrl: String(values.llmFallbackBaseUrl || '').trim(),
      llmFallbackModel: String(values.llmFallbackModel || '').trim(),
      llmFallbackReasoningEffort: values.llmFallbackReasoningEffort || 'low'
    };
    const cfgRes = await invoke<any>('updateConfig', { values: fallbackPatch });
    if (cfgRes?.ok === false) {
      throw new Error(cfgRes.error || '备选模型配置保存失败');
    }
  };

  const handleSaveFallbackKey = async () => {
    try {
      await syncFallbackModelConfig();
      const res = await invoke<LlmStatusInfo>('llm.saveApiKey', {
        apiKey: fallbackKeyInput,
        target: 'fallback'
      });
      setKeyStatus(res);
      setFallbackKeyInput('');
      await refreshStatus();
      notify('success', '备选模型 API Key 与接口配置已保存');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleProbeFallback = async () => {
    setProbingFallback(true);
    try {
      await syncFallbackModelConfig();
      if (fallbackKeyInput.trim()) {
        const saved = await invoke<LlmStatusInfo>('llm.saveApiKey', {
          apiKey: fallbackKeyInput.trim(),
          target: 'fallback'
        });
        setKeyStatus(saved);
        setFallbackKeyInput('');
      }
      await refreshStatus();
      const res = await invoke<any>('llm.probe', {
        baseUrl: String(values.llmFallbackBaseUrl || '').trim(),
        model: String(values.llmFallbackModel || '').trim(),
        target: 'fallback'
      });
      if (res?.ok) {
        notify('success', `备选模型连通正常（${res.latencyMs}ms · ${res.selection?.model || ''}）：${res.reply}`);
      } else {
        notify('warning', res?.error || '备选模型探测未通过');
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setProbingFallback(false);
    }
  };

  const handleFetchFallbackModels = async () => {
    setFetchingFallbackModels(true);
    try {
      await syncFallbackModelConfig();
      if (fallbackKeyInput.trim()) {
        const saved = await invoke<LlmStatusInfo>('llm.saveApiKey', {
          apiKey: fallbackKeyInput.trim(),
          target: 'fallback'
        });
        setKeyStatus(saved);
        setFallbackKeyInput('');
        await refreshStatus();
      }
      const res = await invoke<{ models: string[]; endpoint: string }>('llm.listModels', {
        baseUrl: String(values.llmFallbackBaseUrl || '').trim(),
        target: 'fallback'
      });
      const list = res?.models || [];
      setFallbackRemoteModels(list);
      if (!list.length) {
        notify('warning', '备选网关返回了空的模型列表');
        return;
      }
      if (!list.includes(values.llmFallbackModel)) {
        setValues((v) => ({ ...v, llmFallbackModel: list[0] }));
        notify('success', `备选网关拉取到 ${list.length} 个模型，已自动填入 ${list[0]}`);
      } else {
        notify('success', `备选网关拉取到 ${list.length} 个可用模型`);
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setFetchingFallbackModels(false);
    }
  };

  const handleSaveKey = async () => {
    try {
      await syncModelConfig();
      const res = await invoke<any>('llm.saveApiKey', { apiKey: apiKeyInput });
      setKeyStatus(res);
      setApiKeyInput('');
      await refreshStatus();
      notify('success', 'API Key 与当前接口配置已保存');
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      await syncModelConfig();
      if (apiKeyInput.trim()) {
        const saved = await invoke<any>('llm.saveApiKey', { apiKey: apiKeyInput.trim() });
        setKeyStatus(saved);
        setApiKeyInput('');
      }
      await refreshStatus();
      const res = await invoke<any>('llm.probe', {
        baseUrl: values.llmBaseUrl || 'https://api.deepseek.com',
        model: values.llmModel || 'deepseek-chat'
      });
      if (res?.ok) {
        notify('success', `连通正常（${res.latencyMs}ms · ${res.selection?.model || ''}）：${res.reply}`);
      } else {
        notify('warning', res?.error || '模型探测未通过');
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setProbing(false);
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    try {
      await syncModelConfig();
      if (apiKeyInput.trim()) {
        const saved = await invoke<any>('llm.saveApiKey', { apiKey: apiKeyInput.trim() });
        setKeyStatus(saved);
        setApiKeyInput('');
        await refreshStatus();
      }
      const res = await invoke<{ models: string[]; endpoint: string }>('llm.listModels', {
        baseUrl: values.llmBaseUrl || 'https://api.deepseek.com'
      });
      const list = res?.models || [];
      setRemoteModels(list);
      if (!list.length) {
        notify('warning', '网关返回了空的模型列表');
        return;
      }
      if (!list.includes(values.llmModel)) {
        setValues((v) => ({ ...v, llmModel: list[0] }));
        notify('success', `拉取到 ${list.length} 个模型，已自动切换为 ${list[0]}`);
      } else {
        notify('success', `拉取到 ${list.length} 个可用模型`);
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      // 剔除由独立卡片管理的数组配置与忽略版本字段，避免用旧快照覆写
      const {
        projects: _projects,
        customAgents: _customAgents,
        followupTemplates: _templates,
        ignoredUpdateVersion: _ignoredUpdateVersion,
        ...scalarValues
      } = values;
      const res = await invoke<any>('updateConfig', { values: scalarValues });
      if (res?.ok === false) {
        notify('error', res.error || '保存失败');
      } else {
        notify('success', res?.restart?.length ? `已保存（${res.restart.join('、')} 需重启应用生效）` : '运行配置已热生效');
        await refreshStatus();
        if (settingsSection === 'patch') {
          await loadPatch(scalarValues.clientDir || '');
        } else if (
          lastInspectedClientDirRef.current !== null &&
          lastInspectedClientDirRef.current !== String(scalarValues.clientDir || '')
        ) {
          patchLoadedRef.current = false;
        }
        await loadOaWidgetState();
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  /** 立即打开/隐藏 OA 桌面待办小工具浮窗（按总开关状态联动）。 */
  const handleToggleOaWidget = async () => {
    try {
      if (values.oaWidgetEnabled !== true) {
        await invoke<any>('oaWidget.hide');
        await loadOaWidgetState();
        notify('info', '当前总开关未启用；开启并保存后即可打开浮窗');
        return;
      }
      const current = oaWidgetState || (await invoke<any>('oaWidget.getState'));
      if (current?.visible) {
        const state = await invoke<any>('oaWidget.hide');
        setOaWidgetState(state);
        notify('success', 'OA 桌面待办小工具已隐藏');
      } else {
        // 先保存总开关，确保主进程允许拉起浮窗
        const res = await invoke<any>('updateConfig', { values: { oaWidgetEnabled: true } });
        if (res?.ok === false) {
          notify('error', res.error || '保存 OA 小工具总开关失败');
          return;
        }
        const state = await invoke<any>('oaWidget.show');
        setOaWidgetState(state);
        if (state?.ok === false) {
          notify('warning', state.error || '浮窗打开失败');
        } else {
          notify('success', 'OA 桌面待办小工具已打开');
        }
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveBindings = async (next: MemberBinding[]) => {
    try {
      const res = await invoke<any>('saveMemberBindings', { bindings: next });
      setBindings(res?.bindings || res?.memberBindings || next);
      setProjectsRefreshKey((n) => n + 1);
      const updatedCount = res?.backfill?.updated ?? res?.reassigned?.updated ?? 0;
      notify('success', `人员与项目绑定已保存（回填 ${updatedCount} 条事项）`);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveSensitive = async () => {
    const words = sensitiveText
      .split(/[\n,，]+/)
      .map((w) => w.trim())
      .filter(Boolean);
    try {
      await invoke('updateSensitiveWords', { words });
      notify('success', `已保存 ${words.length} 个敏感词`);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const pickDir = async (key: string) => {
    const res = await invoke<{ canceled: boolean; path: string }>('dialog.pickDirectory', {
      defaultPath: values[key] || paths[key] || ''
    });
    if (!res.canceled && res.path) {
      setValues((v) => ({ ...v, [key]: res.path }));
      if (key === 'clientDir') {
        if (settingsSection === 'patch') {
          await loadPatch(res.path);
        } else {
          patchLoadedRef.current = false;
        }
      }
    }
  };

  const pickFile = async (key: string) => {
    const res = await invoke<{ canceled: boolean; path: string }>('dialog.pickFile', {
      defaultPath: values[key] || ''
    });
    if (!res.canceled && res.path) {
      setValues((v) => ({ ...v, [key]: res.path }));
    }
  };

  const currentSectionMeta =
    SETTINGS_SECTIONS.find((item) => item.id === settingsSection) || SETTINGS_SECTIONS[0];
  const mainSections = SETTINGS_SECTIONS.slice(0, -1);
  const bottomSection = SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1];
  const updateHasAction =
    updaterInfo?.status === 'available' ||
    updaterInfo?.status === 'downloading' ||
    updaterInfo?.status === 'downloaded';
  const updateMenuBadge =
    updaterInfo?.status === 'downloaded'
      ? '待重启'
      : updaterInfo?.status === 'downloading'
        ? `${Math.round(updaterInfo.progress?.percent || 0)}%`
        : updaterInfo?.status === 'available'
          ? '有更新'
          : '';

  const renderSectionButton = (item: SettingsNavItem) => {
    const Icon = item.icon;
    const active = settingsSection === item.id;
    const isUpdateItem = item.id === 'update';
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => setSettingsSection(item.id)}
        aria-current={active ? 'page' : undefined}
        className="w-full h-9 px-2.5 rounded-lg flex items-center gap-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
        style={{
          backgroundColor: active ? 'var(--brand-soft)' : 'transparent',
          color: active ? 'var(--brand)' : 'var(--text-secondary)'
        }}
      >
        <Icon className="w-4 h-4 shrink-0" />
        <span className="text-[12.5px] font-medium truncate flex-1">{item.label}</span>
        {isUpdateItem && updateHasAction ? (
          <span
            className="px-1.5 h-[18px] rounded-full text-[10px] font-semibold flex items-center justify-center text-white shrink-0"
            style={{
              backgroundColor: updaterInfo?.status === 'downloaded' ? 'var(--success)' : 'var(--brand)'
            }}
          >
            {updateMenuBadge}
          </span>
        ) : null}
      </button>
    );
  };

  return (
    <div className="flex-1 min-w-0 min-h-0 flex overflow-hidden">
      {/* 左侧设置二级菜单 */}
      <nav
        aria-label="系统设置菜单"
        className="w-[208px] shrink-0 h-full overflow-y-auto border-r flex flex-col py-3 px-2.5 select-none"
        style={{ backgroundColor: 'var(--bg-base)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="px-2.5 pb-2 mb-1">
          <div className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            系统设置
          </div>
          <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
            桌面版独立运行配置
          </div>
        </div>

        <div className="flex flex-col gap-0.5">
          {mainSections.map(renderSectionButton)}
        </div>

        <div
          className="mt-auto pt-2.5 border-t"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {renderSectionButton(bottomSection)}
        </div>
      </nav>

      {/* 右侧当前激活配置区 */}
      <div className="flex-1 min-w-0 overflow-y-auto">
        <div className="p-6 space-y-5 max-w-5xl mx-auto w-full">
          <div className="flex items-start justify-between gap-4 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="min-w-0">
              <h1 className="text-[18px] font-semibold">{currentSectionMeta.label}</h1>
              <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                {currentSectionMeta.description}
              </p>
              <p className="text-[11px] mt-1 truncate font-mono" style={{ color: 'var(--text-muted)' }}>
                数据库：{paths.dbPath || '~/.epoint-chat-desktop/panel.db'}
              </p>
            </div>
            <button
              onClick={handleSaveConfig}
              disabled={saving}
              className="flex items-center gap-1.5 px-3.5 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer whitespace-nowrap shrink-0"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? '保存中…' : '保存运行配置'}</span>
            </button>
          </div>

      {/* 应用本体检测与在线更新 */}
      {settingsSection === 'update' ? (
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} />
            <span className="font-semibold text-[14px]">应用版本与在线更新</span>
            <span
              className="px-2 py-0.5 rounded font-mono text-[11px]"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
            >
              当前本体 v{updaterInfo?.currentVersion || '—'}
            </span>
            {updaterInfo?.status === 'downloaded' ? (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
              >
                v{updaterInfo.latestVersion} 已就绪，待重启安装
              </span>
            ) : updaterInfo?.status === 'available' ? (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
              >
                发现新版本 v{updaterInfo.latestVersion}
              </span>
            ) : updaterInfo?.status === 'downloading' ? (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}
              >
                下载中 {Math.round(updaterInfo.progress?.percent || 0)}%
              </span>
            ) : updaterInfo?.status === 'not-available' ? (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full"
                style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
              >
                已是最新版本
              </span>
            ) : updaterInfo?.status === 'unsupported' ? (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
              >
                开发调试模式
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {updaterInfo?.status === 'downloaded' ? (
              <button
                onClick={installUpdateNow}
                className="flex items-center gap-1.5 px-3 h-7 rounded text-[12px] font-medium text-white cursor-pointer"
                style={{ backgroundColor: 'var(--success)' }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>立即重启并更新</span>
              </button>
            ) : null}
            {updaterInfo?.status === 'available' || updaterInfo?.status === 'downloading' ? (
              <button
                onClick={openUpdateModal}
                className="flex items-center gap-1.5 px-3 h-7 rounded text-[12px] font-medium text-white cursor-pointer"
                style={{ backgroundColor: 'var(--brand)' }}
              >
                <Download className="w-3.5 h-3.5" />
                <span>{updaterInfo.status === 'downloading' ? '查看下载进度' : '查看更新内容'}</span>
              </button>
            ) : null}
            <button
              onClick={async () => {
                // 检测前先将最新的更新源/自动检测配置落盘生效
                try {
                  const res = await invoke<any>('updateConfig', {
                    values: {
                      autoCheckUpdate: values.autoCheckUpdate !== false,
                      updateFeedUrl: String(values.updateFeedUrl || '').trim()
                    }
                  });
                  if (res?.ok === false) {
                    notify('error', res.error || '更新源配置无效');
                    return;
                  }
                } catch (e) {
                  notify('error', e instanceof Error ? e.message : String(e));
                  return;
                }
                await checkForUpdates(true);
              }}
              disabled={updaterBusy || updaterInfo?.status === 'checking' || updaterInfo?.status === 'downloading'}
              className="flex items-center gap-1 px-3 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${updaterBusy || updaterInfo?.status === 'checking' ? 'animate-spin' : ''}`} />
              <span>{updaterBusy || updaterInfo?.status === 'checking' ? '检测中…' : '检测更新'}</span>
            </button>
            <button
              onClick={openUpdateReleases}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              <ExternalLink className="w-3 h-3" />
              <span>发布页</span>
            </button>
          </div>
        </div>

        {/* 下载进度条 */}
        {updaterInfo?.status === 'downloading' ? (
          <div
            className="p-2.5 rounded-lg border space-y-1.5"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between text-[11px]">
              <span>正在下载 v{updaterInfo.latestVersion}（{(updaterInfo.progress?.percent || 0).toFixed(1)}%）</span>
              <span className="font-mono" style={{ color: 'var(--text-muted)' }}>
                {updaterInfo.progress?.bytesPerSecond
                  ? `${(updaterInfo.progress.bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`
                  : ''}
              </span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-hover)' }}>
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{ width: `${Math.min(100, Math.max(0, updaterInfo.progress?.percent || 0))}%`, backgroundColor: 'var(--brand)' }}
              />
            </div>
          </div>
        ) : null}

        {/* 错误提示 */}
        {updaterInfo?.status === 'error' && updaterInfo.error ? (
          <div
            className="p-2.5 rounded-lg border text-[12px] flex items-start gap-2"
            style={{ backgroundColor: 'var(--danger-soft)', borderColor: 'var(--danger)' }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
            <span className="break-words">{updaterInfo.error}</span>
          </div>
        ) : null}

        {/* 已忽略版本提示 */}
        {updaterInfo?.ignoredVersion ? (
          <div
            className="px-3 py-2 rounded-lg border text-[12px] flex items-center justify-between gap-2"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>
              已忽略版本 <span className="font-mono">v{updaterInfo.ignoredVersion}</span> 的自动弹窗提醒（手动点「检测更新」仍可下载）
            </span>
            <button
              onClick={clearIgnoredUpdate}
              className="px-2.5 h-6 rounded text-[11px] border hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              恢复提醒
            </button>
          </div>
        ) : null}

        {/* 自动检测开关与自定义更新源 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <label
            className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border cursor-pointer"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="min-w-0">
              <div className="text-[12px] font-medium">启动时自动检测更新</div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                发现新版本先弹窗展示更新内容，由你决定下载或忽略
              </div>
            </div>
            <input
              type="checkbox"
              checked={values.autoCheckUpdate !== false}
              onChange={(e) => setValues((v) => ({ ...v, autoCheckUpdate: e.target.checked }))}
              className="w-4 h-4 accent-[var(--brand)] shrink-0 cursor-pointer"
            />
          </label>

          <div
            className="px-3 py-2 rounded-lg border space-y-1"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-[12px] font-medium">自定义更新源 URL（可选）</div>
            <input
              type="text"
              value={values.updateFeedUrl || ''}
              onChange={(e) => setValues((v) => ({ ...v, updateFeedUrl: e.target.value }))}
              placeholder="留空默认：腾讯云加速源 → GitHub Releases 自动回退"
              className="w-full h-7 px-2.5 rounded border text-[11.5px] font-mono outline-none"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--success)' }} />
            <span>静默覆盖安装仅更新程序本体，不会覆盖本地配置、API Key 与数据库（~/.epoint-chat-desktop）。</span>
          </span>
          <span>
            {updaterInfo?.checkedAt
              ? `上次检测：${new Date(updaterInfo.checkedAt).toLocaleString('zh-CN', { hour12: false })}`
              : '尚未检测'}
            {updaterInfo?.activeFeed ? ` · 通道：${updaterInfo.activeFeed.label}` : ''}
          </span>
        </div>
      </section>
      ) : null}

      {/* 运行日志与问题诊断 */}
      {settingsSection === 'diagnostics' ? (
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} />
            <span className="font-semibold text-[14px]">运行日志与问题诊断</span>
            {logInfo?.exists ? (
              <span
                className="px-2 py-0.5 rounded font-mono text-[11px]"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                {(logInfo.size / 1024).toFixed(1)} KB
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              onClick={async () => {
                const next = !logExpanded;
                setLogExpanded(next);
                if (next) {
                  setLogBusy('view');
                  await loadLogInfo(200);
                  setLogBusy('');
                }
              }}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <RefreshCw className={`w-3 h-3 ${logBusy === 'view' ? 'animate-spin' : ''}`} />
              <span>{logExpanded ? '收起日志' : '查看最近日志'}</span>
            </button>
            <button
              onClick={handleOpenLogDir}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>打开日志目录</span>
            </button>
            <button
              onClick={handleExportDiagnostics}
              disabled={logBusy === 'export'}
              className="flex items-center gap-1.5 px-3 h-7 rounded text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>{logBusy === 'export' ? '导出中…' : '导出诊断日志'}</span>
            </button>
          </div>
        </div>

        <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
          遇到离线、同步失败或报错时，点击「导出诊断日志」生成单份已自动脱敏的诊断文件（含版本、脱敏配置、补丁与 MCP 状态、工作台及 MSG 日志）发给维护人员即可快速定位。
        </div>

        {logExpanded ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span className="font-mono truncate">{logInfo?.logFile || '~/.epoint-chat-desktop/desktop.log'}</span>
              <button
                onClick={() => loadLogInfo(200)}
                className="px-2 py-0.5 rounded border hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                刷新
              </button>
            </div>
            <pre
              className="p-3 rounded-lg border text-[11px] font-mono overflow-auto max-h-64 whitespace-pre-wrap break-all"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)'
              }}
            >
              {logInfo?.tail || '(暂无日志内容)'}
            </pre>
          </div>
        ) : null}
      </section>
      ) : null}

      {/* DeepSeek 官方 API Key */}
      {settingsSection === 'model' ? (
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-[14px]">
            <KeyRound className="w-4 h-4" style={{ color: 'var(--brand)' }} />
            <span>DeepSeek 官方 API 配置</span>
          </div>
          {keyStatus?.configured ? (
            <span className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full" style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}>
              <CheckCircle2 className="w-3 h-3" /> 已配置 ({keyStatus.masked})
            </span>
          ) : (
            <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}>
              未配置
            </span>
          )}
        </div>

        <div className="flex gap-2">
          <input
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder="输入 sk-...（将通过系统 safeStorage 加密存储在本地）"
            className="flex-1 h-8 px-3 rounded-md border text-[12px] outline-none"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          />
          <button
            onClick={handleSaveKey}
            className="px-3 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer"
            style={{ backgroundColor: 'var(--brand)' }}
          >
            保存 Key
          </button>
          <button
            onClick={handleProbe}
            disabled={probing}
            className="flex items-center gap-1 px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Play className="w-3 h-3" /> {probing ? '测试中…' : '测试连通'}
          </button>
          {keyStatus?.source === 'storage' ? (
            <button
              onClick={async () => {
                const next = await invoke<any>('llm.clearApiKey');
                setKeyStatus(next);
                await refreshStatus();
                notify('info', '已清除本地加密保存的 API Key');
              }}
              className="px-2.5 h-8 rounded-md text-[12px] border hover:bg-[var(--danger-soft)] text-[var(--danger)] cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              清除
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-3 gap-3 pt-1">
          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>模型名称</label>
            <div className="flex gap-1.5">
              <input
                list="epcp-model-presets"
                value={values.llmModel || 'deepseek-chat'}
                onChange={(e) => setValues((v) => ({ ...v, llmModel: e.target.value }))}
                placeholder="deepseek-chat"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-md border text-[12px]"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="button"
                onClick={handleFetchModels}
                disabled={fetchingModels}
                title="从当前 API 地址拉取可用模型列表"
                className="flex items-center gap-1 px-2.5 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <RefreshCw className={`w-3 h-3 ${fetchingModels ? 'animate-spin' : ''}`} />
                <span>{fetchingModels ? '拉取中' : '拉取'}</span>
              </button>
            </div>
            <datalist id="epcp-model-presets">
              {(remoteModels.length ? remoteModels : ['deepseek-chat', 'deepseek-reasoner']).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {remoteModels.length ? (
              <div className="mt-1 flex flex-wrap gap-1">
                {remoteModels.slice(0, 8).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setValues((v) => ({ ...v, llmModel: m }))}
                    className="px-1.5 py-0.5 rounded text-[10px] border cursor-pointer"
                    style={{
                      backgroundColor: values.llmModel === m ? 'var(--brand-soft)' : 'var(--bg-elevated)',
                      borderColor: values.llmModel === m ? 'var(--brand)' : 'var(--border-subtle)',
                      color: values.llmModel === m ? 'var(--brand)' : 'var(--text-secondary)'
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>推理档位</label>
            <select
              value={values.llmReasoningEffort || 'low'}
              onChange={(e) => setValues((v) => ({ ...v, llmReasoningEffort: e.target.value }))}
              className="w-full h-8 px-2 rounded-md border text-[12px]"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="none">none</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>API 地址</label>
            <input
              value={values.llmBaseUrl || 'https://api.deepseek.com'}
              onChange={(e) => setValues((v) => ({ ...v, llmBaseUrl: e.target.value }))}
              className="w-full h-8 px-2.5 rounded-md border text-[12px]"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
          </div>
        </div>

        {/* 备选模型配置（主模型不通时自动故障转移） */}
        <div className="pt-3 border-t space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="font-medium text-[13px]">备选模型（主模型不通时自动切换）</span>
              {keyStatus?.failover?.activeRoute === 'fallback' ? (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
                >
                  当前由备选模型接管
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-3">
              {values.llmFallbackEnabled ? (
                keyStatus?.fallback?.configured &&
                String(values.llmFallbackBaseUrl || '').trim() &&
                String(values.llmFallbackModel || '').trim() ? (
                  <span
                    className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full"
                    style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
                  >
                    <CheckCircle2 className="w-3 h-3" /> 已就绪 ({keyStatus.fallback.masked})
                  </span>
                ) : (
                  <span
                    className="text-[11px] px-2 py-0.5 rounded-full"
                    style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
                  >
                    已启用 · 待补全地址/模型/Key
                  </span>
                )
              ) : (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                >
                  未启用
                </span>
              )}
              <label className="flex items-center gap-1.5 text-[12px] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={Boolean(values.llmFallbackEnabled)}
                  onChange={async (e) => {
                    const checked = e.target.checked;
                    setValues((v) => ({ ...v, llmFallbackEnabled: checked }));
                    try {
                      await syncFallbackModelConfig(checked);
                      const ks = await invoke<LlmStatusInfo>('llm.getStatus');
                      setKeyStatus(ks);
                      await refreshStatus();
                    } catch (err) {
                      notify('error', err instanceof Error ? err.message : String(err));
                    }
                  }}
                />
                <span>启用自动故障转移</span>
              </label>
            </div>
          </div>

          <div className="flex gap-2">
            <input
              type="password"
              value={fallbackKeyInput}
              onChange={(e) => setFallbackKeyInput(e.target.value)}
              placeholder={
                keyStatus?.fallback?.configured
                  ? `已加密保存（${keyStatus.fallback.masked}），输入新 Key 可覆盖`
                  : '输入备选模型 API Key（sk-...，将通过系统 safeStorage 加密存储在本地）'
              }
              className="flex-1 h-8 px-3 rounded-md border text-[12px] outline-none"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="button"
              onClick={handleSaveFallbackKey}
              className="px-3 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer whitespace-nowrap shrink-0"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              保存备选 Key
            </button>
            <button
              type="button"
              onClick={handleProbeFallback}
              disabled={probingFallback}
              className="flex items-center gap-1 px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Play className="w-3 h-3" /> {probingFallback ? '测试中…' : '测试备选连通'}
            </button>
            {keyStatus?.fallback?.source === 'storage' ? (
              <button
                type="button"
                onClick={async () => {
                  const next = await invoke<LlmStatusInfo>('llm.clearApiKey', { target: 'fallback' });
                  setKeyStatus(next);
                  await refreshStatus();
                  notify('info', '已清除本地加密保存的备选模型 API Key');
                }}
                className="px-2.5 h-8 rounded-md text-[12px] border hover:bg-[var(--danger-soft)] text-[var(--danger)] cursor-pointer whitespace-nowrap shrink-0"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                清除
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                备选模型名称
              </label>
              <div className="flex gap-1.5">
                <input
                  list="epcp-fallback-model-presets"
                  value={values.llmFallbackModel || ''}
                  onChange={(e) => setValues((v) => ({ ...v, llmFallbackModel: e.target.value }))}
                  placeholder="例如 deepseek-chat"
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-md border text-[12px]"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                />
                <button
                  type="button"
                  onClick={handleFetchFallbackModels}
                  disabled={fetchingFallbackModels}
                  title="从备选 API 地址拉取可用模型列表"
                  className="flex items-center gap-1 px-2.5 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0 cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <RefreshCw className={`w-3 h-3 ${fetchingFallbackModels ? 'animate-spin' : ''}`} />
                  <span>{fetchingFallbackModels ? '拉取中' : '拉取'}</span>
                </button>
              </div>
              <datalist id="epcp-fallback-model-presets">
                {(fallbackRemoteModels.length ? fallbackRemoteModels : ['deepseek-chat', 'deepseek-reasoner']).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              {fallbackRemoteModels.length ? (
                <div className="mt-1 flex flex-wrap gap-1">
                  {fallbackRemoteModels.slice(0, 8).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setValues((v) => ({ ...v, llmFallbackModel: m }))}
                      className="px-1.5 py-0.5 rounded text-[10px] border cursor-pointer"
                      style={{
                        backgroundColor: values.llmFallbackModel === m ? 'var(--brand-soft)' : 'var(--bg-elevated)',
                        borderColor: values.llmFallbackModel === m ? 'var(--brand)' : 'var(--border-subtle)',
                        color: values.llmFallbackModel === m ? 'var(--brand)' : 'var(--text-secondary)'
                      }}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                备选推理档位
              </label>
              <select
                value={values.llmFallbackReasoningEffort || 'low'}
                onChange={(e) => setValues((v) => ({ ...v, llmFallbackReasoningEffort: e.target.value }))}
                className="w-full h-8 px-2 rounded-md border text-[12px]"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="none">none</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                备选 API 地址
              </label>
              <input
                value={values.llmFallbackBaseUrl || ''}
                onChange={(e) => setValues((v) => ({ ...v, llmFallbackBaseUrl: e.target.value }))}
                placeholder="例如 https://api.deepseek.com"
                className="w-full h-8 px-2.5 rounded-md border text-[12px]"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
          </div>

          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            当主模型（如公司内网模型）连接失败、超时或返回异常时自动改用备选模型；网络不通时 2 分钟内直连备选模型避免重复超时，之后自动探测主模型恢复。
          </p>
        </div>
      </section>
      ) : null}

      {/* OA 消息归纳与桌面待办小工具 */}
      {settingsSection === 'oa' ? (
      <section className="p-4 rounded-xl border space-y-4" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 font-semibold text-[14px]">
            <Bell className="w-4 h-4" style={{ color: 'var(--brand)' }} />
            <span>OA 消息归纳与桌面待办小工具</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="text-[11px] px-2 py-0.5 rounded-full"
              style={{
                backgroundColor: values.oaWidgetEnabled ? 'var(--success-soft)' : 'var(--bg-elevated)',
                color: values.oaWidgetEnabled ? 'var(--success)' : 'var(--text-muted)'
              }}
            >
              {values.oaWidgetEnabled ? '总开关已启用' : '总开关已关闭'}
            </span>
            <button
              onClick={handleToggleOaWidget}
              className="flex items-center gap-1.5 px-3 h-8 rounded-md text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              <Monitor className="w-3.5 h-3.5" />
              {oaWidgetState?.visible ? '隐藏浮窗' : '立即打开浮窗'}
            </button>
          </div>
        </div>

        <label
          className="flex items-center justify-between gap-4 p-3 rounded-lg border cursor-pointer"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium">启用桌面待办小工具（oaWidgetEnabled）</div>
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              开启后按轮询间隔通过本机 EpointMsg MCP 只读拉取消息中心并归纳待办；关闭时立即隐藏浮窗且后台不发起任何轮询请求
            </div>
          </div>
          <input
            type="checkbox"
            checked={values.oaWidgetEnabled === true}
            onChange={(e) => setValues((v) => ({ ...v, oaWidgetEnabled: e.target.checked }))}
            className="w-4 h-4 accent-[var(--brand)] cursor-pointer shrink-0"
          />
        </label>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>轮询间隔（秒）</label>
            <input
              type="number"
              min={30}
              max={3600}
              value={values.oaPollIntervalSec ?? 120}
              onChange={(e) => setValues((v) => ({ ...v, oaPollIntervalSec: Number(e.target.value) }))}
              className="w-full h-8 px-2.5 rounded-md border text-[12px]"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
          </div>
          <label
            className="flex items-center justify-between gap-2 px-2.5 rounded-md border cursor-pointer"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div>
              <div className="text-[12px] font-medium">基础脱敏</div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>AI 研判前脱敏（oaMaskSensitive）</div>
            </div>
            <input
              type="checkbox"
              checked={values.oaMaskSensitive !== false}
              onChange={(e) => setValues((v) => ({ ...v, oaMaskSensitive: e.target.checked }))}
              className="w-4 h-4 accent-[var(--brand)] cursor-pointer shrink-0"
            />
          </label>
          <label
            className="flex items-center justify-between gap-2 px-2.5 rounded-md border cursor-pointer"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div>
              <div className="text-[12px] font-medium">离线模拟回放</div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>测试用样本回放（oaUseMock）</div>
            </div>
            <input
              type="checkbox"
              checked={values.oaUseMock === true}
              onChange={(e) => setValues((v) => ({ ...v, oaUseMock: e.target.checked }))}
              className="w-4 h-4 accent-[var(--brand)] cursor-pointer shrink-0"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label
            className="flex items-center justify-between gap-2 p-2.5 rounded-lg border cursor-pointer"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div>
              <div className="text-[12px] font-medium">启用邮件深度解析（正文 / 主送抄送 / 反馈@我）</div>
              <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                oaMailDeepFetchEnabled · 后台静音读取完整正文与反馈（读取后 OA 邮件会变为已读，每封仅读一次）
              </div>
            </div>
            <input
              type="checkbox"
              checked={values.oaMailDeepFetchEnabled !== false}
              onChange={(e) => setValues((v) => ({ ...v, oaMailDeepFetchEnabled: e.target.checked }))}
              className="w-4 h-4 accent-[var(--brand)] cursor-pointer shrink-0"
            />
          </label>
          <div className="p-2.5 rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
              单轮邮件深度解析上限（oaMailDeepFetchLimit）
            </label>
            <input
              type="number"
              min={1}
              max={50}
              value={values.oaMailDeepFetchLimit ?? 15}
              onChange={(e) => setValues((v) => ({ ...v, oaMailDeepFetchLimit: Number(e.target.value) }))}
              className="w-full h-8 px-2.5 rounded-md border text-[12px]"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            />
          </div>
        </div>

        <div className="p-3 rounded-lg border space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12.5px] font-medium">勿扰时段（oaDndEnabled / oaDndStart / oaDndEnd）</div>
            <label className="flex items-center gap-1.5 text-[11.5px] cursor-pointer">
              <input
                type="checkbox"
                checked={values.oaDndEnabled === true}
                onChange={(e) => setValues((v) => ({ ...v, oaDndEnabled: e.target.checked }))}
                className="w-4 h-4 accent-[var(--brand)] cursor-pointer"
              />
              启用勿扰
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>开始时间（HH:MM）</label>
              <input
                value={values.oaDndStart ?? '22:00'}
                onChange={(e) => setValues((v) => ({ ...v, oaDndStart: e.target.value }))}
                placeholder="22:00"
                className="w-full h-8 px-2.5 rounded-md border text-[12px]"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>结束时间（HH:MM）</label>
              <input
                value={values.oaDndEnd ?? '08:00'}
                onChange={(e) => setValues((v) => ({ ...v, oaDndEnd: e.target.value }))}
                placeholder="08:00"
                className="w-full h-8 px-2.5 rounded-md border text-[12px]"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            勿扰时段内暂缓 P0 弹窗与日程提醒，离开勿扰时段后补发一次；支持跨午夜（如 22:00 至次日 08:00）。
          </div>
        </div>

        <div
          className="p-3 rounded-lg border space-y-3"
          style={{ backgroundColor: 'var(--danger-soft)', borderColor: 'var(--danger)' }}
        >
          <div className="flex items-start gap-2 text-[12px]" style={{ color: 'var(--danger)' }}>
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">自动办理：任务接收确认</div>
              <div className="text-[11px] mt-0.5">
                开启「启用自动办理」并取消勾选「仅演练（Dry-Run）」后，系统将在后台自动对「任务接收确认」执行：有设计评分则点 5 星 → 点击接收确认 → 校验「接收成功」回执。
              </div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <label
              className="flex items-center justify-between gap-2 p-2.5 rounded-md border cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <div className="text-[12px] font-medium">启用自动办理</div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>oaAutoHandleEnabled（默认关）</div>
              </div>
              <input
                type="checkbox"
                checked={values.oaAutoHandleEnabled === true}
                onChange={(e) => setValues((v) => ({ ...v, oaAutoHandleEnabled: e.target.checked }))}
                className="w-4 h-4 accent-[var(--danger)] cursor-pointer shrink-0"
              />
            </label>
            <label
              className="flex items-center justify-between gap-2 p-2.5 rounded-md border cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <div className="text-[12px] font-medium">仅演练（Dry-Run）</div>
                <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>oaAutoHandleDryRun（默认开）</div>
              </div>
              <input
                type="checkbox"
                checked={values.oaAutoHandleDryRun !== false}
                onChange={(e) => setValues((v) => ({ ...v, oaAutoHandleDryRun: e.target.checked }))}
                className="w-4 h-4 accent-[var(--brand)] cursor-pointer shrink-0"
              />
            </label>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                每日上限（oaAutoHandleDailyLimit）
              </label>
              <input
                type="number"
                min={1}
                max={200}
                value={values.oaAutoHandleDailyLimit ?? 20}
                onChange={(e) => setValues((v) => ({ ...v, oaAutoHandleDailyLimit: Number(e.target.value) }))}
                className="w-full h-8 px-2.5 rounded-md border text-[12px]"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
          </div>
        </div>

        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          OA 模块的 AI 研判直接复用「模型与 API 配置」中的主/备选模型配置，无需单独配置模型；渲染进程不接触任何 OA 令牌或 Cookie。
        </div>
      </section>
      ) : null}

      {/* 路径与运行参数 */}
      {settingsSection === 'params' ? (
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="font-semibold text-[14px]">路径与排查参数</div>
        <div className="grid grid-cols-2 gap-3">
          {fields
            .filter((f) => ['clientDir', 'dataDir', 'preferredIde', 'ideExecPath', 'mcpHost', 'mcpPort', 'syncIntervalSec', 'analysisIntervalSec', 'investReplyDebounceSec', 'investMaxRounds', 'investEngine', 'investClaudePath', 'investClaudeAllowedTools', 'investClaudeModel', 'investClaudeTimeoutSec', 'investClaudeDailyLimit', 'investClaudeConcurrency'].includes(f.key))
            .map((field) => (
              <div key={field.key}>
                <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>{field.label}</label>
                <div className="flex gap-1.5">
                  {field.type === 'select' ? (
                    <select
                      value={values[field.key] ?? (field.options?.[0] || '')}
                      onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
                      className="flex-1 h-8 px-2.5 rounded-md border text-[12px]"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      {(field.options || []).map((opt) => (
                        <option key={opt} value={opt}>
                          {opt === 'vscode'
                            ? 'VSCode'
                            : opt === 'idea'
                              ? 'IntelliJ IDEA'
                              : opt === 'cursor'
                                ? 'Cursor'
                                : opt === 'eclipse'
                                  ? 'Eclipse'
                                  : opt === 'system'
                                    ? '系统默认'
                                    : opt === 'auto'
                                      ? '自动（优先 Claude Code）'
                                      : opt === 'claude-code'
                                        ? 'Claude Code'
                                        : opt === 'quick'
                                          ? '内置检索'
                                          : opt}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={field.type === 'number' ? 'number' : 'text'}
                      value={values[field.key] ?? ''}
                      placeholder={field.placeholder || ''}
                      onChange={(e) => setValues((v) => ({ ...v, [field.key]: field.type === 'number' ? Number(e.target.value) : e.target.value }))}
                      className="flex-1 h-8 px-2.5 rounded-md border text-[12px]"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    />
                  )}
                  {field.key === 'clientDir' || field.key === 'dataDir' ? (
                    <button
                      onClick={() => pickDir(field.key)}
                      className="px-2 h-8 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      title="浏览文件夹"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  ) : field.key === 'ideExecPath' || field.key === 'investClaudePath' ? (
                    <button
                      onClick={() => pickFile(field.key)}
                      className="px-2 h-8 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      title="选择 IDE 可执行文件"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
        </div>
      </section>
      ) : null}

      {/* EpointMsg 客户端发送补丁向导 */}
      {settingsSection === 'patch' ? (
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-[14px]">
            <Wrench className="w-4 h-4" style={{ color: 'var(--brand)' }} />
            <span>EpointMsg 客户端发送补丁</span>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              onClick={() => loadPatch(values.clientDir || '')}
              disabled={patchLoading}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <RefreshCw className={`w-3 h-3 ${patchLoading ? 'animate-spin' : ''}`} /> {patchLoading ? '检测中…' : '刷新检测'}
            </button>
            <button
              onClick={async () => {
                setPatchBusy('dry');
                try {
                  const res = await invoke<any>('patch.apply', {
                    clientDir: values.clientDir || patchInfo?.clientDir || '',
                    dryRun: true
                  });
                  notify('success', res?.message || '演练校验通过');
                } catch (e) {
                  notify('error', e instanceof Error ? e.message : String(e));
                } finally {
                  setPatchBusy('');
                }
              }}
              disabled={Boolean(patchBusy) || !patchInfo?.detected}
              className="px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {patchBusy === 'dry' ? '校验中…' : '演练校验'}
            </button>
            <button
              onClick={async () => {
                if (!window.confirm('应用补丁会先自动备份 app.asar；若客户端正在运行将尝试结束进程。确认继续？')) return;
                setPatchBusy('apply');
                try {
                  const res = await invoke<any>('patch.apply', {
                    clientDir: values.clientDir || patchInfo?.clientDir || '',
                    dryRun: false,
                    force: true
                  });
                  notify('success', res?.message || '补丁已应用');
                  await loadPatch(values.clientDir || patchInfo?.clientDir || '');
                } catch (e) {
                  notify('error', e instanceof Error ? e.message : String(e));
                } finally {
                  setPatchBusy('');
                }
              }}
              disabled={Boolean(patchBusy) || !patchInfo?.detected}
              className="px-2.5 h-7 rounded text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              {patchBusy === 'apply' ? '应用中…' : patchInfo?.needsUpgrade ? '升级补丁' : '一键打补丁'}
            </button>
            {patchInfo?.backups?.length ? (
              <button
                onClick={async () => {
                  if (!window.confirm('确定从最近一次备份恢复 app.asar？（需先关闭客户端）')) return;
                  setPatchBusy('revert');
                  try {
                    const res = await invoke<any>('patch.revert', {
                      clientDir: values.clientDir || patchInfo?.clientDir || ''
                    });
                    notify('success', res?.message || '已回滚');
                    await loadPatch(values.clientDir || patchInfo?.clientDir || '');
                  } catch (e) {
                    notify('error', e instanceof Error ? e.message : String(e));
                  } finally {
                    setPatchBusy('');
                  }
                }}
                disabled={Boolean(patchBusy)}
                className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--danger-soft)] text-[var(--danger)] cursor-pointer whitespace-nowrap shrink-0"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <RotateCcw className="w-3 h-3" /> 回滚
              </button>
            ) : null}
          </div>
        </div>

        {patchError ? (
          <div className="text-[12px]" style={{ color: 'var(--danger)' }}>
            补丁检测失败：{patchError}
          </div>
        ) : patchLoading && !patchInfo ? (
          <div className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>正在检测 EpointMsg 客户端目录与补丁状态…</span>
          </div>
        ) : !patchInfo?.detected ? (
          <div className="flex items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            <span>未检测到 EpointMsg 安装目录（需包含 resources/app.asar），可点击右侧手动选择安装目录。</span>
            <button
              onClick={async () => {
                try {
                  const picked = await invoke<{ canceled: boolean; path: string }>('dialog.pickDirectory', {
                    title: '选择 EpointMsg 客户端安装目录',
                    defaultPath: values.clientDir || paths.clientDir || ''
                  });
                  if (picked.canceled || !picked.path) return;
                  setValues((v) => ({ ...v, clientDir: picked.path }));
                  const res = await invoke<any>('updateConfig', { values: { clientDir: picked.path } });
                  if (res?.ok === false) {
                    throw new Error(res.error || '保存客户端目录失败');
                  }
                  await loadPatch(picked.path);
                } catch (e) {
                  notify('error', e instanceof Error ? e.message : String(e));
                }
              }}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            >
              <FolderOpen className="w-3.5 h-3.5" /> 选择安装目录
            </button>
          </div>
        ) : (
          <div className="space-y-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-3" style={{ color: 'var(--text-secondary)' }}>
              <span>目录：{patchInfo.clientDir}</span>
              <span>·</span>
              <span>状态：{patchInfo.running ? '客户端运行中' : '未运行'}</span>
              <span>·</span>
              <span>
                本机 MCP 服务：
                <span
                  style={{
                    color:
                      patchInfo.mcpEnabled === true
                        ? 'var(--success)'
                        : patchInfo.mcpEnabled === false
                          ? 'var(--warning)'
                          : 'var(--text-muted)',
                    fontWeight: 500
                  }}
                >
                  {patchInfo.mcpEnabled === true
                    ? '已开启'
                    : patchInfo.mcpEnabled === false
                      ? '未开启（打补丁时将自动开启）'
                      : '未知'}
                </span>
              </span>
              <span>·</span>
              <span>备份数：{patchInfo.backups?.length || 0}</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(patchInfo.items || []).map((it: any) => (
                <div
                  key={it.file}
                  className="p-2 rounded border text-[11px]"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="font-mono truncate">{it.file}</div>
                  <div
                    className="mt-0.5 font-medium"
                    style={{ color: it.state === 'applied' && !it.upgrade ? 'var(--success)' : 'var(--warning)' }}
                  >
                    {it.detail}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
      ) : null}

      {/* 项目管理：目录、Agent 启动目录、导入 */}
      {settingsSection === 'projects' ? (
        <ProjectsSection onSaved={loadAll} refreshKey={projectsRefreshKey} />
      ) : null}

      {/* Agent 自动检测（只读） */}
      {settingsSection === 'agents' ? <AgentsSection /> : null}

      {/* 人员与项目归属 */}
      {settingsSection === 'bindings' ? (
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between">
          <div className="font-semibold text-[14px]">人员与项目归属 ({bindings.length})</div>
          <div className="flex items-center gap-2 text-[12px]">
            <select
              value={newBinding.projectId || projects[0]?.id || ''}
              onChange={(e) => setNewBinding((b) => ({ ...b, projectId: e.target.value }))}
              className="h-7 px-2 rounded border"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <input
              value={newBinding.name}
              onChange={(e) => setNewBinding((b) => ({ ...b, name: e.target.value }))}
              placeholder="姓名或 userId"
              className="h-7 px-2 rounded border w-32"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <button
              onClick={() => {
                if (!newBinding.name.trim()) return;
                const targetId = newBinding.projectId || projects[0]?.id || '';
                if (!targetId) {
                  notify('warning', '请先在「项目管理」中添加项目');
                  return;
                }
                const proj = projects.find((p) => p.id === targetId);
                const next = [
                  ...bindings,
                  {
                    projectId: targetId,
                    projectName: proj?.name || targetId,
                    userId: '',
                    name: newBinding.name.trim(),
                    aliases: newBinding.aliases.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
                  }
                ];
                setNewBinding((b) => ({ ...b, name: '', aliases: '' }));
                handleSaveBindings(next);
              }}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-white cursor-pointer"
              style={{ backgroundColor: 'var(--brand)' }}
            >
              <Plus className="w-3.5 h-3.5" /> 添加
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {bindings.map((b, i) => (
            <div
              key={`${b.projectId}-${b.name}-${i}`}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[12px]"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span className="font-medium" style={{ color: 'var(--brand)' }}>{b.projectName || b.projectId}</span>
              <span>· {b.name || b.userId}</span>
              <button
                onClick={() => handleSaveBindings(bindings.filter((_, idx) => idx !== i))}
                className="hover:text-[var(--danger)] cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
          {!bindings.length ? <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>暂无人员绑定</div> : null}
        </div>
      </section>
      ) : null}

      {/* 自动发送敏感词 */}
      {settingsSection === 'sensitive' ? (
      <section className="p-4 rounded-xl border space-y-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between">
          <div className="font-semibold text-[14px]">自动发送敏感词（每行一个，命中即拦截转人工）</div>
          <button
            onClick={handleSaveSensitive}
            className="px-3 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            保存敏感词
          </button>
        </div>
        <textarea
          rows={4}
          value={sensitiveText}
          onChange={(e) => setSensitiveText(e.target.value)}
          className="w-full p-2.5 rounded-md border text-[12px] font-mono"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        />
      </section>
      ) : null}
        </div>
      </div>
    </div>
  );
}
