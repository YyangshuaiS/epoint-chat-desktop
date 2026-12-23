/**
 * 在本地 IDE（IntelliJ IDEA / VSCode / Cursor / Eclipse / 系统默认）中一键打开排查命中的文件与行号。
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, isAbsolute, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { shell } from 'electron';
import { resolveAgentCwd } from '../../core/agents/project-cwd.js';

interface ProjectLike {
  id?: string;
  name?: string;
  repoProject?: string;
  repoProvince?: string | null;
  repoProduct?: string | null;
  agentCwd?: string;
  agentCwdMode?: string;
}

export type IdeKind = 'vscode' | 'idea' | 'cursor' | 'eclipse' | 'system';

function findIdeaExecutable(customPath?: string): string {
  const custom = String(customPath || '').trim();
  if (custom && existsSync(custom)) return custom;

  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const roots = [
    join(programFiles, 'JetBrains'),
    'D:\\Program Files\\JetBrains',
    'E:\\Program Files\\JetBrains',
    localAppData ? join(localAppData, 'Programs') : '',
    localAppData ? join(localAppData, 'JetBrains', 'Toolbox', 'apps') : ''
  ].filter(Boolean);

  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
      for (const d of dirs) {
        if (!/idea/i.test(d.name)) continue;
        const c1 = join(root, d.name, 'bin', 'idea64.exe');
        if (existsSync(c1)) return c1;
        const c2 = join(root, d.name, 'bin', 'idea.exe');
        if (existsSync(c2)) return c2;
      }
    } catch {
      /* ignore */
    }
  }
  return '';
}

function findEclipseExecutable(customPath?: string): string {
  const custom = String(customPath || '').trim();
  if (custom && existsSync(custom)) return custom;

  const eclipseHome = String(process.env.ECLIPSE_HOME || '').trim();
  const candidates = [
    eclipseHome ? join(eclipseHome, 'eclipse.exe') : '',
    'C:\\eclipse\\eclipse.exe',
    'D:\\eclipse\\eclipse.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return '';
}

function isInsideRoot(targetAbs: string, rootDir: string): boolean {
  const normRoot = resolve(rootDir);
  const normTarget = resolve(targetAbs);
  const rel = relative(normRoot, normTarget);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function encodeIdeFileUriPath(normalizedPath: string): string {
  return normalizedPath
    .split('/')
    .map((segment, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/');
}

function spawnDetached(execPath: string, args: string[]) {
  let command = execPath;
  let spawnArgs = args;
  let verbatim = false;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(execPath)) {
    // .cmd/.bat 必须经 cmd.exe 执行；拒绝可被 cmd 解释的参数，避免注入与路径破坏。
    const safeExec = /^[a-zA-Z]:\\$/.test(execPath) ? execPath : execPath.replace(/\\+$/, '');
    const quotedArgs = args.map((arg) => {
      if (/["%\r\n\0]/.test(arg)) throw new Error(`非法参数：${arg}`);
      return `"${arg}"`;
    }).join(' ');
    const inner = `"${safeExec}"${quotedArgs ? ` ${quotedArgs}` : ''}`;
    command = process.env.ComSpec || 'cmd.exe';
    spawnArgs = ['/d', '/s', '/c', `"${inner}"`];
    verbatim = true;
  }
  const child = spawn(command, spawnArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    windowsVerbatimArguments: verbatim
  });
  child.on('error', (err) => {
    console.warn('[ide-opener] 启动 IDE 失败：', err?.message || err);
  });
  child.unref();
}

export async function openCodeLocation({
  config,
  projectId,
  relativePath,
  line,
  ide
}: {
  config: Record<string, unknown>;
  projectId?: string;
  relativePath: string;
  line?: number;
  ide?: IdeKind;
}) {
  let rawPath = String(relativePath || '').trim();
  if (!rawPath) throw new Error('文件路径不能为空');

  let targetLine = Number(line || 0);
  const inlineMatch = /^(.+?):(\d+)(?::\d+)?$/.exec(rawPath);
  if (inlineMatch) {
    rawPath = inlineMatch[1].trim();
    if (!targetLine) targetLine = Number(inlineMatch[2]);
  }
  const cleanRel = rawPath.replace(/^[/\\]+/, '');

  const projects = (Array.isArray(config.projects) ? config.projects : []) as ProjectLike[];
  const ordered = [
    ...projects.filter((p) => p.id === projectId || p.name === projectId),
    ...projects.filter((p) => p.id !== projectId && p.name !== projectId)
  ];

  const candidateRoots: string[] = [];
  for (const p of ordered) {
    if (p.repoProject) candidateRoots.push(p.repoProject);
    if (p.repoProvince) candidateRoots.push(p.repoProvince);
    if (p.repoProduct) candidateRoots.push(p.repoProduct);
    const agentCwd = resolveAgentCwd(p)?.path;
    if (agentCwd) candidateRoots.push(agentCwd);
  }

  let resolvedAbs = '';
  if (isAbsolute(rawPath)) {
    const absCandidate = resolve(rawPath);
    if (candidateRoots.some((root) => isInsideRoot(absCandidate, root)) && existsSync(absCandidate)) {
      resolvedAbs = absCandidate;
    } else {
      throw new Error(`安全限制：文件路径不在已配置的项目仓库范围内：${rawPath}`);
    }
  } else {
    for (const root of candidateRoots) {
      const candidate = resolve(root, cleanRel);
      if (!isInsideRoot(candidate, root)) continue;
      if (existsSync(candidate)) {
        resolvedAbs = candidate;
        break;
      }
    }
  }

  if (!resolvedAbs) {
    throw new Error(`未在已配置的项目仓库中找到文件：${cleanRel}`);
  }

  const targetIde = (ide || String(config.preferredIde || 'vscode').trim() || 'vscode') as IdeKind;
  const customExec = String(config.ideExecPath || '').trim();
  const normalized = resolvedAbs.replace(/\\/g, '/');
  const encodedUriPath = encodeIdeFileUriPath(normalized);
  const lineArg = targetLine > 0 ? targetLine : 1;

  if (targetIde === 'vscode') {
    if (customExec && existsSync(customExec)) {
      spawnDetached(customExec, ['--goto', `${resolvedAbs}:${lineArg}`]);
    } else {
      await shell.openExternal(`vscode://file/${encodedUriPath}:${lineArg}`);
    }
    return { ok: true, ide: targetIde, absPath: resolvedAbs, line: lineArg };
  }

  if (targetIde === 'cursor') {
    if (customExec && existsSync(customExec)) {
      spawnDetached(customExec, ['--goto', `${resolvedAbs}:${lineArg}`]);
    } else {
      await shell.openExternal(`cursor://file/${encodedUriPath}:${lineArg}`);
    }
    return { ok: true, ide: targetIde, absPath: resolvedAbs, line: lineArg };
  }

  if (targetIde === 'idea') {
    const ideaExec = findIdeaExecutable(customExec);
    if (ideaExec) {
      spawnDetached(ideaExec, ['--line', String(lineArg), resolvedAbs]);
      return { ok: true, ide: targetIde, absPath: resolvedAbs, line: lineArg };
    }
    try {
      await shell.openExternal(`idea://open?file=${encodeURIComponent(normalized)}&line=${lineArg}`);
      return { ok: true, ide: targetIde, absPath: resolvedAbs, line: lineArg };
    } catch {
      throw new Error('未找到 IntelliJ IDEA 可执行文件，请在设置中指定 idea64.exe 路径');
    }
  }

  if (targetIde === 'eclipse') {
    const eclipseExec = findEclipseExecutable(customExec);
    if (!eclipseExec) {
      throw new Error('未找到 Eclipse 可执行文件，请在设置中指定 eclipse.exe 路径');
    }
    spawnDetached(eclipseExec, ['--launcher.openFile', resolvedAbs]);
    return { ok: true, ide: targetIde, absPath: resolvedAbs, line: lineArg };
  }

  const err = await shell.openPath(resolvedAbs);
  if (err) throw new Error(err);
  return { ok: true, ide: 'system', absPath: resolvedAbs, line: lineArg };
}
