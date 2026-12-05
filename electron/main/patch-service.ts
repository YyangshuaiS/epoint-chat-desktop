/**
 * EpointMsg 客户端 app.asar 补丁 GUI 服务封装。
 * 复用 scripts/patch-mcp/{asar,patches,client-detect,validate}.js。
 */
import { renameSync, unlinkSync, copyFileSync } from 'node:fs';
import { readAsar, writeAsar, readText, backupAsar, listBackups, exists } from '../../scripts/patch-mcp/asar.js';
import { PATCHES, applyEdit } from '../../scripts/patch-mcp/patches.js';
import { detectClient, inspectClientRunning, stopClient } from '../../scripts/patch-mcp/client-detect.js';
import { validateAsar } from '../../scripts/patch-mcp/validate.js';

function normalizeEol(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { work: text.replace(/\r\n/g, '\n'), eol };
}

function getClient(configuredDir?: string) {
  return detectClient(configuredDir || process.env.EPOINT_MSG_DIR);
}

export async function inspectPatch(configuredDir?: string) {
  const client = getClient(configuredDir);
  if (!client) {
    return {
      detected: false,
      clientDir: '',
      asar: '',
      asarSize: 0,
      entries: 0,
      running: false,
      pids: [] as number[],
      backups: [] as string[],
      items: [] as Array<{ file: string; state: string; upgrade: boolean; detail: string }>,
      allApplied: false,
      needsUpgrade: false
    };
  }

  const asar = readAsar(client.asar);
  const items: Array<{ file: string; state: string; upgrade: boolean; detail: string }> = [];
  let allApplied = true;
  let needsUpgrade = false;

  for (const patch of PATCHES) {
    const entry = asar.entries.find((item: { path: string }) => item.path === patch.file);
    if (!entry) {
      allApplied = false;
      items.push({ file: patch.file, state: 'missing', upgrade: false, detail: '客户端版本不同，找不到该文件' });
      continue;
    }
    const text = readText(asar, entry);
    const applied = patch.applied(text);
    const upgraded = applied && patch.upgraded ? patch.upgraded(text) : true;
    if (!applied) allApplied = false;
    if (applied && !upgraded) needsUpgrade = true;
    items.push({
      file: patch.file,
      state: applied ? 'applied' : 'pending',
      upgrade: Boolean(applied && !upgraded),
      detail: applied ? (upgraded ? '已就绪' : '已打补丁（可升级）') : '未打补丁'
    });
  }

  const running = await inspectClientRunning();
  const backups = listBackups(client.dir);

  return {
    detected: true,
    clientDir: client.dir,
    asar: client.asar,
    asarSize: client.size,
    entries: asar.entries.length,
    running: running.running,
    pids: running.pids || [],
    backups,
    items,
    allApplied,
    needsUpgrade
  };
}

export async function applyPatch({
  configuredDir,
  dryRun = false,
  force = false
}: {
  configuredDir?: string;
  dryRun?: boolean;
  force?: boolean;
}) {
  const client = getClient(configuredDir);
  if (!client) throw new Error('未找到 EpointMsg 客户端安装目录（需要 resources/app.asar）');

  const running = await inspectClientRunning();
  if (running.running && !dryRun) {
    if (!force) {
      throw new Error('EpointMsg 客户端正在运行中，请先退出客户端或勾选强制关闭后重试');
    }
    await stopClient();
    await new Promise((r) => setTimeout(r, 800));
  }

  const asar = readAsar(client.asar);
  const edits: Array<{ path: string; newText: string }> = [];
  const logs: string[] = [];

  for (const patch of PATCHES) {
    const entry = asar.entries.find((item: { path: string }) => item.path === patch.file);
    if (!entry) throw new Error(`找不到 ${patch.file}，当前客户端版本可能不兼容`);
    const raw = readText(asar, entry);
    const { work, eol } = normalizeEol(raw);
    const result = applyEdit(work, patch);
    if (result.skipped) {
      logs.push(`跳过 ${patch.file}（已是最新版本）`);
      continue;
    }
    edits.push({ path: patch.file, newText: result.text.replace(/\n/g, eol) });
    logs.push(`已修改 ${patch.file}`);
  }

  if (!edits.length) {
    return { ok: true, dryRun, changed: 0, logs, message: '补丁已是最新，无需更新' };
  }

  const staging = `${client.asar}.tmp.${process.pid}`;
  writeAsar(asar, edits, staging);
  try {
    const check = validateAsar(staging, PATCHES, { expectedEntries: asar.entries.length });
    if (!check.ok) {
      throw new Error(`补丁产物校验失败：${check.errors.join('；')}`);
    }
    if (dryRun) {
      return { ok: true, dryRun: true, changed: edits.length, logs, message: '演练校验通过（未修改真实客户端）' };
    }
    const backupPath = backupAsar(client.asar, client.dir);
    try {
      renameSync(staging, client.asar);
    } catch {
      copyFileSync(staging, client.asar);
    }
    return {
      ok: true,
      dryRun: false,
      changed: edits.length,
      backupPath,
      logs,
      message: '补丁已应用，重新启动 EpointMsg 客户端即可生效'
    };
  } finally {
    if (exists(staging)) {
      try {
        unlinkSync(staging);
      } catch {
        /* ignore */
      }
    }
  }
}

export async function revertPatch(configuredDir?: string) {
  const client = getClient(configuredDir);
  if (!client) throw new Error('未找到 EpointMsg 客户端安装目录');

  const running = await inspectClientRunning();
  if (running.running) {
    throw new Error('回滚前请先完全退出 EpointMsg 客户端');
  }

  const backups = listBackups(client.dir);
  if (!backups.length) {
    throw new Error('未找到可回滚的 app.asar 备份文件');
  }
  const latest = backups[0];
  copyFileSync(latest, client.asar);
  return { ok: true, restoredFrom: latest, message: '已从最近备份恢复 app.asar' };
}
