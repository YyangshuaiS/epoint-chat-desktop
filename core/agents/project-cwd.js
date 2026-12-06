/**
 * Agent 启动目录（agentCwd）的自动检测与解析。
 *
 * 约定：项目配置里的「Agent 启动目录」应等同于用户平时运行 Claude Code / Codex 的目录，
 * 排查时直接在该目录启动 Agent，原生加载其 CLAUDE.md / AGENTS.md / .claude / .mcp.json。
 *
 * 取值优先级：手动指定（agentCwdMode = manual）→ 自动检测 → repoProject。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';

/** 判定「这是某个 Agent 的项目根」的标记，kind 用于界面徽标与后续引擎选择。 */
export const AGENT_MARKERS = [
  { name: 'CLAUDE.md', kind: 'claude', strong: true },
  { name: '.claude', kind: 'claude', strong: true },
  { name: '.mcp.json', kind: 'claude', strong: false },
  { name: 'AGENTS.md', kind: 'codex', strong: false },
  { name: '.codex', kind: 'codex', strong: false },
  { name: 'GEMINI.md', kind: 'gemini', strong: false },
  { name: '.cursorrules', kind: 'cursor', strong: false },
  { name: '.cursor', kind: 'cursor', strong: false }
];

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'target', 'build', 'dist', 'out', '.idea', '.vscode', '.svn',
  '.gradle', '.mvn', 'bin', 'obj', '__pycache__', '.codegraph'
]);

const MAX_ANCESTOR_LEVELS = 8;
const MAX_DESCEND_DEPTH = 2;
const MAX_DESCEND_DIRS = 300;

function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function sameDir(a, b) {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

/** 读取目录下命中的 Agent 标记。 */
export function markersIn(dir) {
  const found = [];
  for (const marker of AGENT_MARKERS) {
    if (existsSync(join(dir, marker.name))) found.push(marker);
  }
  return found;
}

function describe(dir, source, markers) {
  return {
    path: dir,
    source,
    markers: markers.map((marker) => marker.name),
    kinds: [...new Set(markers.map((marker) => marker.kind))],
    hasClaudeMd: markers.some((marker) => marker.name === 'CLAUDE.md')
  };
}

/**
 * 从用户选定的项目目录出发检测 Agent 启动目录。
 * 1) 目录自身有标记；2) 向上找（遇 .git 根或用户主目录就停，用户级配置不算项目）；
 * 3) 向下扫 1–2 层，多个命中时只给候选不自动猜；4) 都没有则回落所选目录。
 * @returns {{ ok: boolean, path: string, source: string, markers: string[], kinds: string[], hasClaudeMd: boolean, candidates: object[], warning?: string }}
 */
export function detectAgentCwd(startDir) {
  const start = String(startDir || '').trim();
  if (!start) {
    return { ok: false, path: '', source: 'none', markers: [], kinds: [], hasClaudeMd: false, candidates: [], warning: '未配置项目目录' };
  }
  if (!isDir(start)) {
    return { ok: false, path: start, source: 'missing', markers: [], kinds: [], hasClaudeMd: false, candidates: [], warning: '目录不存在或不可访问' };
  }

  const home = homedir();

  // 1) 自身
  const selfMarkers = markersIn(start);
  if (selfMarkers.length && !sameDir(start, home)) {
    return { ok: true, ...describe(start, 'self', selfMarkers), candidates: [] };
  }

  // 2) 向上：与 Claude Code 向上查找 CLAUDE.md 的行为一致，但跳过用户主目录与磁盘根
  let current = start;
  for (let level = 0; level < MAX_ANCESTOR_LEVELS && !existsSync(join(start, '.git')); level += 1) {
    const parent = dirname(current);
    if (!parent || sameDir(parent, current) || sameDir(parent, parse(parent).root) || sameDir(parent, home)) break;
    const markers = markersIn(parent);
    if (markers.length) {
      return { ok: true, ...describe(parent, 'ancestor', markers), candidates: [] };
    }
    if (existsSync(join(parent, '.git'))) break;
    current = parent;
  }

  // 3) 向下
  const candidates = [];
  const budget = { dirs: 0 };
  scanDown(start, 0, candidates, budget);
  if (candidates.length === 1) {
    const [only] = candidates;
    return { ok: true, ...only, source: 'descendant', candidates: [] };
  }
  if (candidates.length > 1) {
    candidates.sort((a, b) => Number(b.hasClaudeMd) - Number(a.hasClaudeMd) || a.path.length - b.path.length);
    return {
      ok: true,
      path: start,
      source: 'ambiguous',
      markers: [],
      kinds: [],
      hasClaudeMd: false,
      candidates: candidates.slice(0, 12),
      warning: `在子目录中发现 ${candidates.length} 处 Agent 配置，请手动选择启动目录`
    };
  }

  // 4) 回落
  return {
    ok: true,
    path: start,
    source: 'none',
    markers: [],
    kinds: [],
    hasClaudeMd: false,
    candidates: [],
    warning: '未发现 CLAUDE.md / AGENTS.md 等 Agent 配置，将使用所选目录；建议先在该目录运行 /init'
  };
}

function scanDown(dir, depth, out, budget) {
  if (depth >= MAX_DESCEND_DEPTH || budget.dirs >= MAX_DESCEND_DIRS) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    budget.dirs += 1;
    if (budget.dirs > MAX_DESCEND_DIRS) return;
    const full = join(dir, entry.name);
    const markers = markersIn(full);
    if (markers.length) {
      out.push(describe(full, 'descendant', markers));
      continue;
    }
    scanDown(full, depth + 1, out, budget);
  }
}

/**
 * 解析某项目实际使用的 Agent 启动目录。
 * @returns {{ path: string, mode: 'manual'|'auto', source: string, detection: object|null }}
 */
export function resolveAgentCwd(project) {
  if (!project) return { path: '', mode: 'auto', source: 'none', detection: null };
  const manual = String(project.agentCwd || '').trim();
  if (project.agentCwdMode === 'manual' && manual) {
    return { path: manual, mode: 'manual', source: 'manual', detection: null };
  }
  const detection = detectAgentCwd(project.repoProject);
  if (detection.path) return { path: detection.path, mode: 'auto', source: detection.source, detection };
  return { path: String(project.repoProject || '').trim(), mode: 'auto', source: 'none', detection };
}

/** 项目的 CLAUDE.md 路径：显式覆盖优先，其次启动目录，最后 repoProject。 */
export function claudeMdPathOf(project) {
  if (!project) return '';
  const explicit = String(project.claudeMdPath || '').trim();
  if (explicit) return explicit;
  const cwd = resolveAgentCwd(project).path;
  if (cwd && existsSync(join(cwd, 'CLAUDE.md'))) return join(cwd, 'CLAUDE.md');
  const repo = String(project.repoProject || '').trim();
  return repo ? join(repo, 'CLAUDE.md') : '';
}

/** 启动前快速校验（供后续 Claude Code 引擎使用）。 */
export function validateAgentCwd(project) {
  const resolved = resolveAgentCwd(project);
  if (!resolved.path) return { ok: false, ...resolved, error: '项目未配置目录，请先到设置 → 项目管理中配置' };
  if (!isDir(resolved.path)) return { ok: false, ...resolved, error: `启动目录不存在：${resolved.path}` };
  return { ok: true, ...resolved, hasClaudeMd: existsSync(join(resolved.path, 'CLAUDE.md')) };
}
