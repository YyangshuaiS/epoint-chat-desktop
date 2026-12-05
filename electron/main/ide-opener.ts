/**
 * 在本地 IDE（IntelliJ IDEA / VSCode / Cursor / Eclipse / 系统默认）中一键打开排查命中的文件与行号。
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { shell } from 'electron';

interface ProjectLike {
  id?: string;
  repoProject?: string;
  repoProvince?: string | null;
  repoProduct?: string | null;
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

  const candidates = [
    'C:\\eclipse\\eclipse.exe',
    'D:\\eclipse\\eclipse.exe',
    'C:\\eclipse4.15.20200908\\eclipse4.15\\eclipse\\eclipse.exe'
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return '';
}

function spawnDetached(execPath: string, args: string[]) {
  const child = spawn(execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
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
    ...projects.filter((p) => p.id === projectId),
    ...projects.filter((p) => p.id !== projectId)
  ];

  const candidateRoots: string[] = [];
  for (const p of ordered) {
    if (p.repoProject) candidateRoots.push(p.repoProject);
    if (p.repoProvince) candidateRoots.push(p.repoProvince);
    if (p.repoProduct) candidateRoots.push(p.repoProduct);
  }

  let resolvedAbs = '';
  if (isAbsolute(rawPath) && existsSync(rawPath)) {
    resolvedAbs = rawPath;
  } else {
    for (const root of candidateRoots) {
      const candidate = join(root, cleanRel);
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
  const lineArg = targetLine > 0 ? targetLine : 1;

  if (targetIde === 'vscode') {
    if (customExec && existsSync(customExec)) {
      spawnDetached(customExec, ['--goto', `${resolvedAbs}:${lineArg}`]);
    } else {
      await shell.openExternal(`vscode://file/${normalized}:${lineArg}`);
    }
    return { ok: true, ide: targetIde, absPath: resolvedAbs, line: lineArg };
  }

  if (targetIde === 'cursor') {
    if (customExec && existsSync(customExec)) {
      spawnDetached(customExec, ['--goto', `${resolvedAbs}:${lineArg}`]);
    } else {
      await shell.openExternal(`cursor://file/${normalized}:${lineArg}`);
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
