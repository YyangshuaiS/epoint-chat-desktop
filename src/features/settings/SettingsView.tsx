import { useEffect, useState } from 'react';
import { KeyRound, FolderOpen, CheckCircle2, Trash2, Plus, Save, Play, RefreshCw, Wrench, RotateCcw } from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { useAppStore } from '../../stores/appStore';
import { ProjectsSection } from './ProjectsSection';
import { AgentsSection } from './AgentsSection';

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

export function SettingsView() {
  const { notify, refreshStatus } = useAppStore();
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [keyStatus, setKeyStatus] = useState<{ configured: boolean; source: string; masked: string; encryptionAvailable: boolean } | null>(null);
  const [probing, setProbing] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [patchInfo, setPatchInfo] = useState<any>(null);
  const [patchError, setPatchError] = useState('');
  const [patchBusy, setPatchBusy] = useState('');
  const [fields, setFields] = useState<FieldSpec[]>([]);
  const [values, setValues] = useState<Record<string, any>>({});
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [bindings, setBindings] = useState<MemberBinding[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [newBinding, setNewBinding] = useState({ projectId: '', name: '', aliases: '' });
  const [sensitiveText, setSensitiveText] = useState('');
  const [saving, setSaving] = useState(false);
  const [projectsRefreshKey, setProjectsRefreshKey] = useState(0);

  const loadAll = async () => {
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
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const loadPatch = async (clientDirOverride?: string) => {
    try {
      setPatchError('');
      const targetDir = clientDirOverride !== undefined ? clientDirOverride : values.clientDir;
      const info = await invoke<any>('patch.inspect', targetDir ? { clientDir: targetDir } : {});
      setPatchInfo(info);
    } catch (e) {
      setPatchError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    loadAll();
    loadPatch();
  }, []);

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
      // 剔除由独立卡片管理的数组配置，避免用旧快照覆写「项目管理」「人员与项目归属」「自定义 Agent」
      const { projects: _projects, customAgents: _customAgents, followupTemplates: _templates, ...scalarValues } = values;
      const res = await invoke<any>('updateConfig', { values: scalarValues });
      if (res?.ok === false) {
        notify('error', res.error || '保存失败');
      } else {
        notify('success', res?.restart?.length ? `已保存（${res.restart.join('、')} 需重启应用生效）` : '运行配置已热生效');
        await refreshStatus();
        await loadPatch(scalarValues.clientDir || '');
      }
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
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
        await loadPatch(res.path);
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

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="p-6 space-y-6 max-w-6xl mx-auto w-full">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-[18px] font-semibold">系统设置</h1>
            <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
              桌面版独立运行配置 · 数据库：{paths.dbPath || '~/.epoint-chat-desktop/panel.db'}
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

      {/* DeepSeek 官方 API Key */}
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
      </section>

      {/* 路径与运行参数 */}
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

      {/* EpointMsg 客户端发送补丁向导 */}
      <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-[14px]">
            <Wrench className="w-4 h-4" style={{ color: 'var(--brand)' }} />
            <span>EpointMsg 客户端发送补丁</span>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              onClick={() => loadPatch(values.clientDir || '')}
              className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <RefreshCw className="w-3 h-3" /> 刷新检测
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
        ) : !patchInfo?.detected ? (
          <div className="flex items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            <span>未检测到 EpointMsg 安装目录（需包含 resources/app.asar），可点击右侧手动选择安装目录。</span>
            <button
              onClick={async () => {
                const picked = await invoke<{ canceled: boolean; path: string }>('dialog.pickDirectory', {
                  title: '选择 EpointMsg 客户端安装目录',
                  defaultPath: values.clientDir || paths.clientDir || ''
                });
                if (picked.canceled || !picked.path) return;
                setValues((v) => ({ ...v, clientDir: picked.path }));
                await invoke<any>('updateConfig', { values: { clientDir: picked.path } });
                await loadPatch(picked.path);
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

      {/* 项目管理：目录、Agent 启动目录、导入 */}
      <ProjectsSection onSaved={loadAll} refreshKey={projectsRefreshKey} />

      {/* Agent 自动检测（只读） */}
      <AgentsSection />

      {/* 人员与项目归属 */}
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

      {/* 自动发送敏感词 */}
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
      </div>
    </div>
  );
}
