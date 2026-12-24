/**
 * EpointMsg 客户端 app.asar 补丁 GUI 服务封装。
 * 复用 scripts/patch-mcp/{asar,patches,client-detect,validate}.js。
 */
import { renameSync, unlinkSync, copyFileSync } from '../../scripts/patch-mcp/raw-fs.js';
import { readAsar, writeAsar, readText, backupAsar, listBackups, exists } from '../../scripts/patch-mcp/asar.js';
import { PATCHES, applyEdit } from '../../scripts/patch-mcp/patches.js';
import {
  detectClientAsync,
  inspectClientRunning,
  stopClient,
  startClient,
  inspectMcpEnabledSetting,
  ensureMcpEnabledSetting
} from '../../scripts/patch-mcp/client-detect.js';
import { validateAsar } from '../../scripts/patch-mcp/validate.js';

function normalizeEol(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { work: text.replace(/\r\n/g, '\n'), eol };
}

function getClient(configuredDir?: string, mcpPort?: number) {
  return detectClientAsync(configuredDir || process.env.EPOINT_MSG_DIR, { mcpPort });
}

export async function inspectPatch(configuredDir?: string, mcpPort?: number, settingPath?: string) {
  const client = await getClient(configuredDir, mcpPort);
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
      needsUpgrade: false,
      mcpEnabled: null as boolean | null,
      settingPath: ''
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

  const running = await inspectClientRunning({ clientDir: client.dir, mcpPort });
  const backups = listBackups(client.dir);
  const mcpSetting = inspectMcpEnabledSetting(client.dir, settingPath);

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
    needsUpgrade,
    mcpEnabled: mcpSetting.mcpEnabled,
    settingPath: mcpSetting.path
  };
}

export async function applyPatch({
  configuredDir,
  mcpPort,
  settingPath,
  dryRun = false,
  force = false
}: {
  configuredDir?: string;
  mcpPort?: number;
  settingPath?: string;
  dryRun?: boolean;
  force?: boolean;
}) {
  const client = await getClient(configuredDir, mcpPort);
  if (!client) throw new Error('未找到 EpointMsg 客户端安装目录（需要 resources/app.asar）');

  const running = await inspectClientRunning({ clientDir: client.dir, mcpPort });
  const wasRunning = running.running;
  if (wasRunning && !dryRun) {
    if (!force) {
      throw new Error('EpointMsg 客户端正在运行中，请先退出客户端或勾选强制关闭后重试');
    }
    await stopClient({ clientDir: client.dir, mcpPort });
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline && (await inspectClientRunning({ clientDir: client.dir, mcpPort })).running) {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  const asar = readAsar(client.asar);
  const overrides = new Map<string, Buffer>();
  const logs: string[] = [];

  for (const patch of PATCHES) {
    const entry = asar.entries.find((item: { path: string }) => item.path === patch.file);
    if (!entry) throw new Error(`找不到 ${patch.file}，当前客户端版本可能不兼容`);
    const raw = readText(asar, entry);
    const alreadyApplied = patch.applied(raw);
    const alreadyUpgraded = alreadyApplied && patch.upgraded ? patch.upgraded(raw) : alreadyApplied;
    if (alreadyApplied && alreadyUpgraded) {
      logs.push(`跳过 ${patch.file}（已是最新版本）`);
      continue;
    }
    const { work, eol } = normalizeEol(raw);
    let text = work;
    const appliedEdits: string[] = [];
    for (const edit of patch.edits || []) {
      const result = applyEdit(text, edit);
      if (!result.ok) {
        throw new Error(`补丁锚点缺失（${patch.file} · ${edit.name}），当前客户端版本可能已升级`);
      }
      if (result.skipped) continue;
      if (result.text === text) {
        throw new Error(`补丁写入无效（${patch.file} · ${edit.name}）`);
      }
      text = result.text;
      appliedEdits.push(edit.name);
    }
    const restored = eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
    overrides.set(patch.file, Buffer.from(restored, 'utf8'));
    logs.push(`已修改 ${patch.file}（${appliedEdits.join('、')}）`);
  }

  if (!overrides.size) {
    if (!dryRun) {
      const enabledRes = ensureMcpEnabledSetting(client.dir, settingPath);
      if (enabledRes.changed) {
        logs.push(`已自动启用本机 MCP 服务（${enabledRes.path}）`);
        const restarted = wasRunning ? startClient(client.dir) : { started: false, exe: '' };
        return {
          ok: true,
          dryRun,
          changed: 0,
          mcpEnabledChanged: true,
          restarted: restarted.started,
          logs,
          message: restarted.started
            ? '补丁已是最新，已自动开启本机 MCP 服务并重启 EpointMsg 客户端'
            : '补丁已是最新，已自动开启本机 MCP 服务，重新启动 EpointMsg 客户端即可生效'
        };
      }
    }
    return { ok: true, dryRun, changed: 0, logs, message: '补丁已是最新，无需更新' };
  }

  const staging = `${client.asar}.tmp.${process.pid}`;
  writeAsar(staging, overrides, client.asar);
  try {
    const check = validateAsar(staging, {
      expectEntries: asar.entries.length,
      patchMarks: [
        { file: '/src/modules/mcp/mcp-tools.js', marks: ["name: 'send_message'", 'executePanelSendMessage', 'mcp:panel-send-message', "name: 'get_oa_message_types'", "name: 'get_oa_messages'", "name: 'open_oa_url'", "name: 'execute_oa_task_confirm'", "name: 'fetch_oa_mail_detail'"] },
        { file: '/src/modules/mcp/mcp.render.js', marks: ['sendMessageFromSDK', 'mcp:panel-send-message', 'getOaMessageTypesFromSDK', 'getOaMessagesFromSDK', 'openOaUrlFromSDK', 'buildOaSsoUrlFromSDK'] },
        { file: '/src/modules/mcp/mcp-allowlist.js', marks: ['isSendAllowed', 'mcpSendAllowlist'] }
      ]
    });
    if (!check.ok) {
      throw new Error(`补丁产物校验失败：${(check.errors || []).join('；')}`);
    }
    if (dryRun) {
      return { ok: true, dryRun: true, changed: overrides.size, logs, message: '演练校验通过（未修改真实客户端）' };
    }
    const backupPath = backupAsar(client.asar, client.dir);
    try {
      renameSync(staging, client.asar);
    } catch {
      copyFileSync(staging, client.asar);
    }
    const enabledRes = ensureMcpEnabledSetting(client.dir, settingPath);
    if (enabledRes.changed) {
      logs.push(`已自动启用本机 MCP 服务（${enabledRes.path}）`);
    }
    const restarted = wasRunning ? startClient(client.dir) : { started: false, exe: '' };
    const mcpTip = enabledRes.changed ? '并已开启本机 MCP 服务，' : '';
    return {
      ok: true,
      dryRun: false,
      changed: overrides.size,
      mcpEnabledChanged: enabledRes.changed,
      backupPath,
      restarted: restarted.started,
      logs,
      message: restarted.started
        ? `补丁已应用${mcpTip ? `，${mcpTip}` : '，'}已自动重新启动 EpointMsg 客户端`
        : `补丁已应用${mcpTip ? `，${mcpTip}` : '，'}重新启动 EpointMsg 客户端即可生效`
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

export async function revertPatch(configuredDir?: string, mcpPort?: number) {
  const client = await getClient(configuredDir, mcpPort);
  if (!client) throw new Error('未找到 EpointMsg 客户端安装目录');

  const running = await inspectClientRunning({ clientDir: client.dir, mcpPort });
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
