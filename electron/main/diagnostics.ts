/**
 * 运行日志脱敏、读取与一键诊断报告导出。
 * 所有输出在落盘与导出前均经过敏感信息脱敏（API Key / Bearer Token / mcpToken / v1 密文）。
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { inspectPatch } from './patch-service.js';
import { inspectMcpEnabledSetting } from '../../scripts/patch-mcp/client-detect.js';
import type { DesktopRuntime } from './bootstrap.js';

export function sanitizeLogText(input: string): string {
  return String(input || '')
    // Bearer token
    .replace(/(Bearer\s+)[A-Za-z0-9._\-:=+/]{8,}/gi, '$1***REDACTED***')
    // OpenAI / DeepSeek / Anthropic sk- keys
    .replace(/\bsk-[A-Za-z0-9_\-]{12,}/g, 'sk-***REDACTED***')
    // EpointMsg v1:<iv>:<ct> token envelope
    .replace(/\bv1:[A-Za-z0-9+/=]{12,}:[A-Za-z0-9+/=]{12,}/g, 'v1:***REDACTED***')
    // JSON / query sensitive fields
    .replace(
      /("(?:apiKey|fallbackApiKey|mcpToken|mcp_token|access_token|aes_token|token|password|secret|authorization)"\s*:\s*")([^"]*)(")/gi,
      '$1***REDACTED***$3'
    )
    .replace(/([?&](?:token|access_token|api_key|apikey|key)=)([^&\s]+)/gi, '$1***REDACTED***');
}

function readTailLines(filePath: string, maxLines: number, maxBytes = 512 * 1024): string {
  if (!filePath || !existsSync(filePath)) return '';
  let fd: number | null = null;
  try {
    const stat = statSync(filePath);
    if (stat.size <= 0) return '';
    const readLen = Math.min(stat.size, maxBytes);
    const startOffset = Math.max(0, stat.size - readLen);
    const buf = Buffer.allocUnsafe(readLen);
    fd = openSync(filePath, 'r');
    let offset = 0;
    while (offset < readLen) {
      const bytesRead = readSync(fd, buf, offset, readLen - offset, startOffset + offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const raw = buf.subarray(0, offset).toString('utf8');
    const lines = raw.split(/\r?\n/);
    if (startOffset > 0 && lines.length > 1) lines.shift();
    return sanitizeLogText(lines.slice(-maxLines).join('\n'));
  } catch (error) {
    return `(读取失败: ${error instanceof Error ? error.message : String(error)})`;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export function getDiagnosticsLogInfo(logFile: string, tailLines = 150) {
  if (!logFile || !existsSync(logFile)) {
    return {
      logFile: logFile || '',
      exists: false,
      size: 0,
      mtime: 0,
      tail: ''
    };
  }
  try {
    const st = statSync(logFile);
    return {
      logFile,
      exists: true,
      size: st.size,
      mtime: st.mtimeMs,
      tail: readTailLines(logFile, tailLines)
    };
  } catch {
    return {
      logFile,
      exists: false,
      size: 0,
      mtime: 0,
      tail: ''
    };
  }
}

function readLatestEpointMsgLog(maxLines = 80): { file: string; content: string } {
  const appData = process.env.APPDATA || '';
  if (!appData) return { file: '', content: '' };
  const logDir = join(appData, 'EpointMsg', 'logs');
  if (!existsSync(logDir)) return { file: '', content: '' };
  try {
    const files = readdirSync(logDir)
      .filter((name) => /\.log$/i.test(name))
      .map((name) => {
        const full = join(logDir, name);
        return { full, mtime: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
    if (!files.length) return { file: '', content: '' };
    return {
      file: files[0].full,
      content: readTailLines(files[0].full, maxLines, 256 * 1024)
    };
  } catch {
    return { file: '', content: '' };
  }
}

export async function buildDiagnosticsReport({
  runtime,
  appVersion
}: {
  runtime: DesktopRuntime;
  appVersion: string;
}): Promise<string> {
  const cfg = runtime.config || {};
  const mcpHost = String(cfg.mcpHost || '127.0.0.1');
  const mcpPort = Number(cfg.mcpPort) || 9527;
  const clientDir = String(cfg.clientDir || '');
  const settingPath = String(cfg.settingPath || '');

  let pingResult: Record<string, unknown> = { ok: false, error: 'bridge 不可用' };
  try {
    if (runtime.bridge && typeof runtime.bridge.ping === 'function') {
      pingResult = await runtime.bridge.ping();
    }
  } catch (error) {
    pingResult = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  let patchInfo: Record<string, unknown> = {};
  try {
    patchInfo = await inspectPatch(clientDir, mcpPort, settingPath);
  } catch (error) {
    patchInfo = { error: error instanceof Error ? error.message : String(error) };
  }

  const mcpSetting = inspectMcpEnabledSetting(
    String((patchInfo as any).clientDir || clientDir),
    settingPath
  );

  const safeConfig = {
    mcpHost,
    mcpPort,
    clientDir: clientDir || '(自动探测)',
    settingPath: settingPath || '(自动探测)',
    dataDir: String(cfg.dataDir || '(默认)'),
    llmBaseUrl: String(cfg.llmBaseUrl || ''),
    llmModel: String(cfg.llmModel || ''),
    fallbackLlmEnabled: Boolean(cfg.fallbackLlmEnabled),
    fallbackLlmBaseUrl: String(cfg.fallbackLlmBaseUrl || ''),
    fallbackLlmModel: String(cfg.fallbackLlmModel || ''),
    syncIntervalSec: Number(cfg.syncIntervalSec || 60),
    investEngine: String(cfg.investEngine || 'auto'),
    oaWidgetEnabled: Boolean(cfg.oaWidgetEnabled),
    oaUseMock: Boolean(cfg.oaUseMock),
    oaAutoHandleEnabled: Boolean(cfg.oaAutoHandleEnabled),
    oaAutoHandleDryRun: cfg.oaAutoHandleDryRun !== false
  };

  const desktopTail = readTailLines(runtime.logFile, 500);
  const rotatedFile = `${runtime.logFile}.1`;
  const rotatedTail = existsSync(rotatedFile) ? readTailLines(rotatedFile, 120) : '';
  const msgLog = readLatestEpointMsgLog(80);

  const sections = [
    '============================================================',
    '新点通讯工作台 · 诊断日志报告（已自动脱敏）',
    '============================================================',
    `导出时间: ${new Date().toISOString()}`,
    `应用版本: v${appVersion || 'unknown'}`,
    `系统平台: ${process.platform} ${process.arch} (${os.release()})`,
    `运行环境: Electron ${process.versions.electron || '-'} / Node ${process.versions.node || '-'}`,
    `日志文件: ${runtime.logFile}`,
    '',
    '--- [1] 脱敏运行配置 ---',
    JSON.stringify(safeConfig, null, 2),
    '',
    '--- [2] MCP 实时连通性探测 ---',
    JSON.stringify(pingResult, null, 2),
    '',
    '--- [3] EpointMsg 客户端补丁与配置状态 ---',
    JSON.stringify({ patchInfo, mcpSetting }, null, 2),
    '',
    '--- [4] 工作台运行日志 (desktop.log 最近 500 行) ---',
    desktopTail || '(暂无日志)',
    rotatedTail ? `\n--- [4.1] 轮转日志 (desktop.log.1 尾部 120 行) ---\n${rotatedTail}` : '',
    '',
    `--- [5] EpointMsg 客户端日志 (${msgLog.file || '未找到'}) ---`,
    msgLog.content || '(未找到或无内容)',
    ''
  ].filter((part) => part !== '');

  return sanitizeLogText(sections.join('\n'));
}
