import { useEffect, useState } from 'react';
import { FolderOpen, Plus, Save, Trash2, Upload, RefreshCw, FileCheck2, AlertTriangle, FileQuestion } from 'lucide-react';
import { invoke } from '../../lib/ipc';
import { useAppStore } from '../../stores/appStore';

interface Detection {
  ok?: boolean;
  path: string;
  source: string;
  markers: string[];
  kinds: string[];
  hasClaudeMd: boolean;
  candidates?: Array<{ path: string; markers: string[]; hasClaudeMd: boolean }>;
  warning?: string;
}

interface ProjectDraft {
  /** 仅前端：稳定渲染 key，编辑 id 时不导致组件重建失焦。 */
  _uid: string;
  id: string;
  name: string;
  aliases: string[];
  keywords: string[];
  /** 仅前端受控输入文本，确保导入 JSON 覆盖后 DOM 立即同步。 */
  aliasesText: string;
  keywordsText: string;
  writableModulesText: string;
  members?: unknown[];
  owner?: string;
  repoProject: string;
  repoProvince: string | null;
  repoProduct: string | null;
  agentCwdMode: 'auto' | 'manual';
  agentCwd: string;
  writableModules: string[];
  claudeMdPath?: string;
  codegraphIndex?: string;
  /** 仅前端：当前检测结果。 */
  detection?: Detection | null;
  /** 仅前端：是否通过 JSON 导入显式携带了 members（普通编辑不提交 members，避免覆写「人员与项目归属」）。 */
  importedMembers?: boolean;
}

const inputStyle = { backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' } as const;
const splitList = (text: string) => text.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean);
let uidSeed = 0;
const nextUid = () => `proj-uid-${Date.now().toString(36)}-${++uidSeed}`;

function newProject(): ProjectDraft {
  return {
    _uid: nextUid(),
    id: `p${Date.now().toString(36)}`,
    name: '',
    aliases: [],
    keywords: [],
    aliasesText: '',
    keywordsText: '',
    writableModulesText: '',
    repoProject: '',
    repoProvince: null,
    repoProduct: null,
    agentCwdMode: 'auto',
    agentCwd: '',
    writableModules: [],
    detection: null
  };
}

function normalizeLoaded(raw: any): ProjectDraft {
  const aliases = Array.isArray(raw.aliases) ? raw.aliases : [];
  const keywords = Array.isArray(raw.keywords) ? raw.keywords : [];
  const writableModules = Array.isArray(raw.writableModules) ? raw.writableModules : [];
  return {
    ...raw,
    _uid: raw._uid || nextUid(),
    aliases,
    keywords,
    writableModules,
    aliasesText: aliases.join('，'),
    keywordsText: keywords.join('，'),
    writableModulesText: writableModules.join('，'),
    repoProvince: raw.repoProvince || null,
    repoProduct: raw.repoProduct || null,
    agentCwdMode: raw.agentCwdMode === 'manual' ? 'manual' : 'auto',
    agentCwd: raw.agentCwd || '',
    detection: raw.agent?.detection || null
  };
}

export function ProjectsSection({ onSaved, refreshKey = 0 }: { onSaved?: () => void; refreshKey?: number } = {}) {
  const { notify, refreshStatus } = useAppStore();
  const [list, setList] = useState<ProjectDraft[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const res = await invoke<{ projects: any[] }>('projects.list');
      setList((res?.projects || []).map(normalizeLoaded));
      setDirty(false);
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!refreshKey) return;
    if (!dirty) {
      load();
    }
  }, [refreshKey]);

  const patch = (index: number, change: Partial<ProjectDraft>) => {
    setList((prev) => prev.map((p, i) => (i === index ? { ...p, ...change } : p)));
    setDirty(true);
  };

  const detect = async (index: number, dir: string) => {
    if (!dir.trim()) {
      patch(index, { detection: null });
      return;
    }
    try {
      const detection = await invoke<Detection>('projects.detectCwd', { dir });
      patch(index, { detection });
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const pickDir = async (index: number, field: 'repoProject' | 'repoProvince' | 'repoProduct' | 'agentCwd') => {
    const current = list[index];
    const res = await invoke<{ canceled: boolean; path: string }>('dialog.pickDirectory', {
      defaultPath: (current[field] as string) || current.repoProject || ''
    });
    if (res.canceled || !res.path) return;
    patch(index, { [field]: res.path } as Partial<ProjectDraft>);
    if (field === 'repoProject') await detect(index, res.path);
  };

  const handleImport = async () => {
    try {
      const picked = await invoke<{ canceled: boolean; path: string }>('dialog.pickFile', {
        title: '选择项目配置 JSON',
        kind: 'json'
      });
      if (picked.canceled || !picked.path) return;
      const res = await invoke<{ projects: any[] }>('projects.readImportFile', { path: picked.path });
      const incoming = (res.projects || [])
        .filter((p) => p && p.id)
        .map((p) => ({
          ...normalizeLoaded(p),
          importedMembers: Array.isArray(p.members) && p.members.length > 0
        }));
      if (!incoming.length) {
        notify('warning', '文件里没有可导入的项目（每项需要 id）');
        return;
      }
      let added = 0;
      let updated = 0;
      setList((prev) => {
        const next = [...prev];
        for (const item of incoming) {
          const at = next.findIndex((p) => p.id === item.id);
          if (at >= 0) {
            // 若导入的 JSON 未提供非空 members，保留现有项目的人员归属；保留原 _uid 避免抖动
            const merged: ProjectDraft = { ...next[at], ...item, _uid: next[at]._uid };
            if (!item.importedMembers) {
              merged.members = next[at].members;
              merged.importedMembers = Boolean(next[at].importedMembers);
            }
            next[at] = merged;
            updated += 1;
          } else {
            next.push(item);
            added += 1;
          }
        }
        return next;
      });
      setDirty(true);
      notify('success', `已读入 ${incoming.length} 个项目（新增 ${added}，覆盖同 id ${updated}），确认无误后点“保存项目”`);
      // 为导入项补做检测
      incoming.forEach((item) => {
        if (item.repoProject) {
          invoke<Detection>('projects.detectCwd', { dir: item.repoProject })
            .then((detection) => setList((prev) => prev.map((p) => (p.id === item.id ? { ...p, detection } : p))))
            .catch(() => undefined);
        }
      });
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    }
  };

  const handleSave = async () => {
    const ids = new Set<string>();
    for (const p of list) {
      if (!p.name.trim()) return notify('warning', '请填写每个项目的名称');
      if (!p.id.trim()) return notify('warning', '项目 id 不能为空');
      if (ids.has(p.id)) return notify('warning', `项目 id 重复：${p.id}`);
      ids.add(p.id);
    }
    setSaving(true);
    try {
      const projects = list.map(
        ({ _uid, aliasesText, keywordsText, writableModulesText, detection, importedMembers, members, ...rest }) => {
          const payload: Record<string, unknown> = {
            ...rest,
            aliases: splitList(aliasesText),
            keywords: splitList(keywordsText),
            writableModules: splitList(writableModulesText),
            agentCwd: rest.agentCwdMode === 'manual' ? rest.agentCwd : ''
          };
          // 仅当通过 JSON 导入显式携带了非空 members 时才提交 members；
          // 否则不传 members 字段，由后端自动保留该项目在「人员与项目归属」里已保存的成员。
          if (importedMembers) {
            payload.members = members || [];
          }
          return payload;
        }
      );
      const res = await invoke<any>('updateConfig', { values: { projects } });
      if (res?.ok === false) {
        notify('error', res.error || '保存失败');
        return;
      }
      notify('success', `已保存 ${projects.length} 个项目${res?.reassigned ? `，重算 ${res.reassigned} 个事项归属` : ''}`);
      await refreshStatus();
      await load();
      onSaved?.();
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = (index: number) => {
    const p = list[index];
    if (!window.confirm(`删除项目「${p.name || p.id}」？（保存后生效；该项目下已绑定的人员配置也会一并移除）`)) return;
    setList((prev) => prev.filter((_, i) => i !== index));
    setDirty(true);
  };

  return (
    <section className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-[14px]">项目管理 ({list.length})</div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            项目目录填你平时运行 Claude Code 的目录；排查时将在该目录启动 Agent，自动加载其 CLAUDE.md 等配置。
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleImport}
            className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Upload className="w-3.5 h-3.5 shrink-0" /> 导入 JSON
          </button>
          <button
            onClick={() => {
              setList((prev) => [...prev, newProject()]);
              setDirty(true);
            }}
            className="flex items-center gap-1 px-2.5 h-7 rounded text-[12px] border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Plus className="w-3.5 h-3.5 shrink-0" /> 添加项目
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !dirty}
            className="flex items-center gap-1 px-3 h-7 rounded text-[12px] font-medium text-white disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            style={{ backgroundColor: 'var(--brand)' }}
          >
            <Save className="w-3.5 h-3.5 shrink-0" /> {saving ? '保存中…' : dirty ? '保存项目' : '已保存'}
          </button>
        </div>
      </div>

      {!list.length ? (
        <div className="p-4 rounded-lg border border-dashed text-[12px] text-center" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
          尚未配置任何项目。点击“添加项目”手动填写，或“导入 JSON”（可参考 examples/projects.example.json）。
        </div>
      ) : null}

      {list.map((p, index) => {
        const effective = p.agentCwdMode === 'manual' ? p.agentCwd : p.detection?.path || p.repoProject;
        return (
          <div key={p._uid} className="p-3 rounded-lg border space-y-2.5" style={inputStyle}>
            <div className="flex items-center gap-2">
              <input
                value={p.name}
                onChange={(e) => patch(index, { name: e.target.value })}
                placeholder="项目名称（如：某某项目）"
                className="flex-1 h-8 px-2.5 rounded-md border text-[12px] font-medium"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
              <input
                value={p.id}
                onChange={(e) => patch(index, { id: e.target.value.trim() })}
                title="项目 id（唯一，修改会影响已关联的事项）"
                className="w-32 h-8 px-2 rounded-md border text-[11px] font-mono"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
              <button onClick={() => remove(index)} className="px-2 h-8 rounded-md border hover:bg-[var(--danger-soft)] text-[var(--danger)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }} title="删除项目">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                别名（逗号分隔）
                <input
                  value={p.aliasesText}
                  onChange={(e) => patch(index, { aliasesText: e.target.value, aliases: splitList(e.target.value) })}
                  className="mt-1 w-full h-8 px-2.5 rounded-md border text-[12px]"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
              </label>
              <label className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                关键词（逗号分隔，如项目编号前缀）
                <input
                  value={p.keywordsText}
                  onChange={(e) => patch(index, { keywordsText: e.target.value, keywords: splitList(e.target.value) })}
                  className="mt-1 w-full h-8 px-2.5 rounded-md border text-[12px]"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
              </label>
            </div>

            {/* 项目目录 + 检测结果 */}
            <div>
              <div className="text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>项目目录（代码根目录）</div>
              <div className="flex gap-1.5">
                <input
                  value={p.repoProject}
                  onChange={(e) => patch(index, { repoProject: e.target.value })}
                  onBlur={(e) => detect(index, e.target.value)}
                  placeholder="例如 D:/workspace/my-project"
                  className="flex-1 h-8 px-2.5 rounded-md border text-[12px] font-mono"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                />
                <button onClick={() => pickDir(index, 'repoProject')} className="px-2 h-8 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }} title="浏览">
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="p-2.5 rounded-md border space-y-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium">
                  Agent 启动目录
                  <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ backgroundColor: 'var(--brand-soft)', color: 'var(--brand)' }}>
                    {p.agentCwdMode === 'manual' ? '手动指定' : '自动检测'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {p.agentCwdMode === 'manual' ? (
                    <button onClick={() => patch(index, { agentCwdMode: 'auto', agentCwd: '' })} className="text-[11px] px-2 h-6 rounded border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
                      恢复自动
                    </button>
                  ) : (
                    <button
                      onClick={() => patch(index, { agentCwdMode: 'manual', agentCwd: p.detection?.path || p.repoProject })}
                      className="text-[11px] px-2 h-6 rounded border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      手动修改
                    </button>
                  )}
                  <button onClick={() => detect(index, p.repoProject)} className="flex items-center gap-1 text-[11px] px-2 h-6 rounded border hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
                    <RefreshCw className="w-3 h-3 shrink-0" /> 重新检测
                  </button>
                </div>
              </div>

              {p.agentCwdMode === 'manual' ? (
                <div className="flex gap-1.5">
                  <input
                    value={p.agentCwd}
                    onChange={(e) => patch(index, { agentCwd: e.target.value })}
                    placeholder="你平时运行 claude 的目录"
                    className="flex-1 h-8 px-2.5 rounded-md border text-[12px] font-mono"
                    style={inputStyle}
                  />
                  <button onClick={() => pickDir(index, 'agentCwd')} className="px-2 h-8 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className="h-8 px-2.5 rounded-md border text-[12px] font-mono flex items-center truncate" style={inputStyle}>
                  {effective || '（请先配置项目目录）'}
                </div>
              )}

              {p.agentCwdMode === 'auto' ? <DetectionBadge detection={p.detection} /> : <ManualHint cwd={p.agentCwd} />}

              {p.agentCwdMode === 'auto' && p.detection?.candidates?.length ? (
                <div className="space-y-1">
                  {p.detection.candidates.map((c) => (
                    <button
                      key={c.path}
                      onClick={() => patch(index, { agentCwdMode: 'manual', agentCwd: c.path })}
                      className="w-full text-left text-[11px] px-2 py-1 rounded border hover:bg-[var(--bg-hover)] cursor-pointer font-mono truncate"
                      style={{ borderColor: 'var(--border-subtle)' }}
                      title="选用此目录"
                    >
                      {c.path} · {c.markers.join(', ')}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <details>
              <summary className="text-[11px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>更多：关联代码库、可写模块</summary>
              <div className="grid grid-cols-2 gap-2 mt-2">
                {(['repoProvince', 'repoProduct'] as const).map((field) => (
                  <label key={field} className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {field === 'repoProvince' ? '省级/上层代码库（可选，排查时只读附加）' : '产品代码库（可选，排查时只读附加）'}
                    <div className="flex gap-1.5 mt-1">
                      <input
                        value={p[field] || ''}
                        onChange={(e) => patch(index, { [field]: e.target.value || null } as Partial<ProjectDraft>)}
                        className="flex-1 min-w-0 h-8 px-2.5 rounded-md border text-[12px] font-mono"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                      <button onClick={() => pickDir(index, field)} className="px-2 h-8 rounded-md border hover:bg-[var(--bg-hover)] cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </label>
                ))}
                <label className="block text-[11px] col-span-2" style={{ color: 'var(--text-muted)' }}>
                  可写模块（逗号分隔；留空表示全部只读）
                  <input
                    value={p.writableModulesText}
                    onChange={(e) =>
                      patch(index, { writableModulesText: e.target.value, writableModules: splitList(e.target.value) })
                    }
                    className="mt-1 w-full h-8 px-2.5 rounded-md border text-[12px]"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                  />
                </label>
              </div>
            </details>
          </div>
        );
      })}
    </section>
  );
}

function DetectionBadge({ detection }: { detection?: Detection | null }) {
  if (!detection) {
    return <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>填写项目目录后自动检测。</div>;
  }
  if (detection.source === 'missing') {
    return (
      <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--danger)' }}>
        <AlertTriangle className="w-3 h-3" /> {detection.warning}
      </div>
    );
  }
  if (detection.hasClaudeMd) {
    const where = detection.source === 'ancestor' ? '（上级目录）' : detection.source === 'descendant' ? '（子目录）' : '';
    return (
      <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--success)' }}>
        <FileCheck2 className="w-3 h-3" /> 已检测到 CLAUDE.md{where}：{detection.markers.join('、')}
      </div>
    );
  }
  if (detection.markers.length) {
    return (
      <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--warning)' }}>
        <FileQuestion className="w-3 h-3" /> 仅检测到 {detection.markers.join('、')}，未发现 CLAUDE.md
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
      <FileQuestion className="w-3 h-3" /> {detection.warning || '未发现 Agent 配置，使用所选目录'}
    </div>
  );
}

function ManualHint({ cwd }: { cwd: string }) {
  return (
    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
      {cwd ? '已手动指定，不会被自动检测覆盖；点“恢复自动”可还原。' : '请填写启动目录。'}
    </div>
  );
}
