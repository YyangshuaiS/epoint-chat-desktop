/**
 * Main ↔ Renderer IPC 分发与实时事件推送。
 */
import { randomUUID } from 'node:crypto';
import { app, ipcMain, dialog, shell, BrowserWindow } from 'electron';
import type { DesktopRuntime } from './bootstrap.js';
import { openCodeLocation } from './ide-opener.js';
import { inspectPatch, applyPatch, revertPatch } from './patch-service.js';
import { getDiagnosticsLogInfo, buildDiagnosticsReport } from './diagnostics.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { detectAgentCwd, resolveAgentCwd } from '../../core/agents/project-cwd.js';
import { scanAgents, readAgentFile } from '../../core/agents/discover.js';
import { probeClaudeAsync } from '../../core/engines/claude-code.js';
import { dataDir } from '../../core/paths.js';
import type { OaWidgetManager } from './oa-widget.js';
import type { DesktopUpdater } from './updater.js';

const BLOCKED_OPEN_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.msp', '.ps1', '.psm1',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.scr', '.pif', '.lnk', '.hta', '.reg'
]);

const INTERACTIVE_DIALOG_OPS = new Set([
  'dialog.pickDirectory',
  'dialog.pickFile',
  'diagnostics.exportBundle'
]);

const LONG_RUNNING_OPS = new Set([
  'updater.download',
  'updater.check',
  'startInvestigation',
  'analyzeCase',
  'analyzeTodo',
  'generateReport',
  'regenerateReportDay',
  'sync',
  'oaSync',
  'oaTriage',
  'oaRunAutoHandle',
  'oaFetchMailDetail',
  'scanTodos',
  'reviewResolution',
  'reviewResolutions',
  'summarizeConversations',
  'llm.probe',
  'llm.listModels',
  'patch.apply',
  'patch.revert'
]);

let lastIpcOp = '(none)';

export function getLastIpcOp(): string {
  return lastIpcOp;
}

function isWithinAllowedRoot(targetAbs: string, roots: string[]): boolean {
  const normTarget = resolve(targetAbs);
  for (const root of roots) {
    if (!root) continue;
    const normRoot = resolve(root);
    const rel = relative(normRoot, normTarget);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
      return true;
    }
  }
  return false;
}

function collectAllowedOpenRoots(config: Record<string, unknown>): string[] {
  const roots: string[] = [];
  try {
    const d = dataDir(String(config.dataDir || ''));
    if (d) roots.push(d);
  } catch {
    /* ignore */
  }
  if (config.clientDir) roots.push(String(config.clientDir));
  const projects = Array.isArray(config.projects) ? (config.projects as Array<Record<string, unknown>>) : [];
  for (const p of projects) {
    for (const key of ['repoProject', 'repoProvince', 'repoProduct', 'agentCwd']) {
      const v = String(p?.[key] || '').trim();
      if (v) roots.push(v);
    }
  }
  return roots;
}

export function registerIpc({
  runtime,
  getWindow,
  oaWidget,
  updater,
  onConfigChanged
}: {
  runtime: DesktopRuntime;
  getWindow: () => BrowserWindow | null;
  oaWidget?: OaWidgetManager | null;
  updater?: DesktopUpdater | null;
  onConfigChanged?: () => void;
}) {
  const desktopHandlers: Record<string, (args: Record<string, unknown>) => Promise<unknown> | unknown> = {
    'llm.getStatus': () => runtime.llm.getApiKeyStatus(),
    'llm.saveApiKey': (args) =>
      runtime.llm.saveApiKey(String(args.apiKey || ''), args.target === 'fallback' ? 'fallback' : 'primary'),
    'llm.clearApiKey': (args) =>
      runtime.llm.clearApiKey(args?.target === 'fallback' ? 'fallback' : 'primary'),
    'llm.probe': (args) =>
      runtime.llm.probe({
        prompt: args.prompt ? String(args.prompt) : undefined,
        baseUrl: args.baseUrl ? String(args.baseUrl) : undefined,
        model: args.model ? String(args.model) : undefined,
        apiKey: args.apiKey ? String(args.apiKey) : undefined,
        target: args.target === 'fallback' ? 'fallback' : 'primary'
      }),
    'llm.listModels': (args) =>
      runtime.llm.listRemoteModels({
        baseUrl: args.baseUrl ? String(args.baseUrl) : undefined,
        apiKey: args.apiKey ? String(args.apiKey) : undefined,
        target: args.target === 'fallback' ? 'fallback' : 'primary'
      }),

    /** 覆盖 core/routes.js 中的 llmCatalog，返回 DeepSeek 官方模型目录。 */
    llmCatalog: () => ({
      ok: true,
      groups: [
        {
          id: 'deepseek',
          name: 'DeepSeek 官方 API',
          models: [
            {
              id: 'deepseek-chat',
              name: 'deepseek-chat（日常分流与通用处理）',
              efforts: [
                { id: 'none', name: '不推理' },
                { id: 'low', name: '默认' }
              ]
            },
            {
              id: 'deepseek-reasoner',
              name: 'deepseek-reasoner（深度排查与复杂推理）',
              efforts: [
                { id: 'low', name: '低推理' },
                { id: 'medium', name: '中推理' },
                { id: 'high', name: '高推理' }
              ]
            }
          ]
        }
      ],
      failures: [],
      default: runtime.llm.selection(),
      fetchedAt: Date.now()
    }),

    'dialog.pickDirectory': async (args) => {
      const win = getWindow();
      const liveWin = win && !win.isDestroyed() ? win : null;
      const opts = {
        title: String(args.title || '选择目录'),
        defaultPath: args.defaultPath ? String(args.defaultPath) : undefined,
        properties: ['openDirectory'] as Array<'openDirectory'>
      };
      const result = liveWin ? await dialog.showOpenDialog(liveWin, opts) : await dialog.showOpenDialog(opts);
      if (result.canceled || !result.filePaths.length) return { canceled: true, path: '' };
      return { canceled: false, path: result.filePaths[0] };
    },

    'dialog.pickFile': async (args) => {
      const win = getWindow();
      const liveWin = win && !win.isDestroyed() ? win : null;
      const filters =
        args.kind === 'json'
          ? [{ name: 'JSON', extensions: ['json'] }, { name: '所有文件', extensions: ['*'] }]
          : [{ name: '可执行文件', extensions: ['exe', 'cmd', 'bat'] }, { name: '所有文件', extensions: ['*'] }];
      const opts = {
        title: String(args.title || '选择文件'),
        defaultPath: args.defaultPath ? String(args.defaultPath) : undefined,
        properties: ['openFile'] as Array<'openFile'>,
        filters
      };
      const result = liveWin ? await dialog.showOpenDialog(liveWin, opts) : await dialog.showOpenDialog(opts);
      if (result.canceled || !result.filePaths.length) return { canceled: true, path: '' };
      return { canceled: false, path: result.filePaths[0] };
    },

    /** 本机 Agent 自动检测（只读、已脱敏）。 */
    'agents.scan': () => ({
      agents: scanAgents({ customAgents: (runtime.config.customAgents as any) || [] } as any),
      scannedAt: Date.now()
    }),

    /** 预览已发现的 Agent 配置文件（路径受限、内容脱敏）。 */
    'agents.readFile': (args) =>
      readAgentFile(String(args.path || ''), { customAgents: (runtime.config.customAgents as any) || [] } as any),

    /** claude 是否可用及版本，以及今日已用排查次数。 */
    'agents.claudeStatus': async (args) => {
      const status = await probeClaudeAsync(String(runtime.config.investClaudePath || ''), {
        force: Boolean(args?.force)
      });
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const key = `claudeRuns:${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const row = runtime.store.get('SELECT value FROM settings WHERE key = ?', key);
      return { ...status, runsToday: row ? Number(row.value) || 0 : 0, dailyLimit: Number(runtime.config.investClaudeDailyLimit) || 0 };
    },

    /** 项目列表（含路径）与当前生效的 Agent 启动目录。 */
    'projects.list': () => ({
      projects: ((runtime.config.projects as any[]) || []).map((project: any) => ({
        ...project,
        agent: resolveAgentCwd(project)
      }))
    }),

    /** 对任意目录重新检测 Agent 启动目录（选目录、点“重新检测”时调用）。 */
    'projects.detectCwd': (args) => detectAgentCwd(String(args.dir || '')),

    /** 读取 JSON 文件作为待导入项目（仅预览，不保存）。文件可以是数组或 { projects: [] }。 */
    'projects.readImportFile': (args) => {
      const file = String(args.path || '').trim();
      if (!file) throw new Error('缺少文件路径');
      let parsed: any;
      try {
        parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      } catch (error) {
        throw new Error('无法解析 JSON：' + (error instanceof Error ? error.message : String(error)));
      }
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.projects) ? parsed.projects : null;
      if (!list) throw new Error('JSON 必须是项目数组，或包含 projects 数组的对象');
      return { projects: list };
    },

    'desktop.openExternal': async (args) => {
      const target = String(args.target || '').trim();
      if (!target) throw new Error('目标路径或链接不能为空');
      if (/^https?:\/\//i.test(target) || /^vscode:\/\//i.test(target)) {
        await shell.openExternal(target);
        return { ok: true };
      }
      if (/^\\\\/.test(target)) {
        throw new Error('安全限制：禁止直接打开 UNC 网络路径');
      }
      const resolvedTarget = resolve(target);
      const ext = extname(resolvedTarget).toLowerCase();
      if (ext && BLOCKED_OPEN_EXTS.has(ext)) {
        throw new Error(`安全限制：禁止通过外部打开直接执行 ${ext} 文件`);
      }
      const allowedRoots = collectAllowedOpenRoots(runtime.config);
      if (!isWithinAllowedRoot(resolvedTarget, allowedRoots)) {
        throw new Error('安全限制：目标路径不在数据目录或已配置项目目录范围内');
      }
      const err = await shell.openPath(resolvedTarget);
      if (err) throw new Error(err);
      return { ok: true };
    },

    'shell.showItemInFolder': (args) => {
      const target = String(args.path || '').trim();
      if (!target) throw new Error('文件路径不能为空');
      shell.showItemInFolder(target);
      return { ok: true };
    },

    'todo.setPin': (args) => {
      const todoId = String(args.todoId || '').trim();
      if (!todoId) throw new Error('缺少 todoId');
      const pinned = args.pinned ? 1 : 0;
      runtime.store.run('UPDATE todos SET is_pinned = ? WHERE id = ?', pinned, todoId);
      runtime.emit('item:updated', { todoId, pinned: Boolean(pinned) });
      return { ok: true, todoId, pinned: Boolean(pinned) };
    },

    'todo.setDue': (args) => {
      const todoId = String(args.todoId || '').trim();
      if (!todoId) throw new Error('缺少 todoId');
      const dueAt = Number(args.dueAt) || 0;
      runtime.store.run('UPDATE todos SET due_at = ? WHERE id = ?', dueAt, todoId);
      runtime.emit('item:updated', { todoId, dueAt });
      return { ok: true, todoId, dueAt };
    },

    'invest.flushDebounce': async (args) => {
      const todoId = String(args.todoId || '').trim();
      if (!todoId) throw new Error('缺少 todoId');
      return runtime.investigator.flushDebounce(todoId);
    },

    'ide.openLocation': (args) =>
      openCodeLocation({
        config: runtime.config,
        projectId: args.projectId ? String(args.projectId) : undefined,
        relativePath: String(args.relativePath || ''),
        line: args.line ? Number(args.line) : undefined,
        ide: args.ide ? (String(args.ide) as any) : undefined
      }),

    'patch.inspect': (args) =>
      inspectPatch(
        args.clientDir ? String(args.clientDir) : String(runtime.config.clientDir || ''),
        Number(runtime.config.mcpPort) || 9527,
        String(runtime.config.settingPath || '')
      ),

    'patch.apply': async (args) => {
      const targetDir = args.clientDir ? String(args.clientDir) : String(runtime.config.clientDir || '');
      const dryRun = Boolean(args.dryRun);
      const force = Boolean(args.force);
      runtime.logger.info(`[patch] 开始${dryRun ? '演练校验' : '应用/升级补丁'}（dir=${targetDir || '自动探测'}, force=${force}）`);
      try {
        const res = await applyPatch({
          configuredDir: targetDir,
          mcpPort: Number(runtime.config.mcpPort) || 9527,
          settingPath: String(runtime.config.settingPath || ''),
          dryRun,
          force
        });
        runtime.logger.info(`[patch] 完成：${res.message}`, res.logs || []);
        return res;
      } catch (err) {
        runtime.logger.error('[patch] 失败：', err);
        throw err;
      }
    },

    'patch.revert': async (args) => {
      const targetDir = args.clientDir ? String(args.clientDir) : String(runtime.config.clientDir || '');
      runtime.logger.info(`[patch] 开始回滚补丁（dir=${targetDir || '自动探测'}）`);
      try {
        const res = await revertPatch(targetDir, Number(runtime.config.mcpPort) || 9527);
        runtime.logger.info(`[patch] 回滚完成：${res.message}`);
        return res;
      } catch (err) {
        runtime.logger.error('[patch] 回滚失败：', err);
        throw err;
      }
    },

    /** 诊断日志信息与最近日志预览（已脱敏）。 */
    'diagnostics.getLogInfo': (args) => {
      const lines = Math.min(Math.max(Number(args?.lines) || 150, 20), 600);
      return getDiagnosticsLogInfo(runtime.logFile, lines);
    },

    /** 在资源管理器中定位 desktop.log（或打开其所在目录）。 */
    'diagnostics.openLogDir': async () => {
      if (runtime.logFile && existsSync(runtime.logFile)) {
        shell.showItemInFolder(runtime.logFile);
        return { ok: true, path: runtime.logFile };
      }
      const dir = dataDir(String(runtime.config.dataDir || ''));
      const err = await shell.openPath(dir);
      if (err) throw new Error(err);
      return { ok: true, path: dir };
    },

    /** 一键导出脱敏诊断报告（含版本、配置摘要、补丁状态、MCP 连通探测、desktop.log 与 MSG 日志尾部）。 */
    'diagnostics.exportBundle': async () => {
      const win = getWindow();
      const liveWin = win && !win.isDestroyed() ? win : null;
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const defaultName = `epoint-chat-diagnostics-${stamp}.txt`;
      const saveOpts = {
        title: '导出诊断日志报告（已自动脱敏）',
        defaultPath: resolve(dataDir(String(runtime.config.dataDir || '')), defaultName),
        filters: [{ name: '诊断文本日志', extensions: ['txt', 'log'] }]
      };
      const picked = liveWin ? await dialog.showSaveDialog(liveWin, saveOpts) : await dialog.showSaveDialog(saveOpts);
      if (picked.canceled || !picked.filePath) {
        return { canceled: true, path: '' };
      }
      const report = await buildDiagnosticsReport({
        runtime,
        appVersion: app.getVersion()
      });
      writeFileSync(picked.filePath, report, 'utf8');
      runtime.logger.info(`[diagnostics] 已导出脱敏诊断报告：${picked.filePath}`);
      shell.showItemInFolder(picked.filePath);
      return { canceled: false, ok: true, path: picked.filePath };
    },

    /** 前端全局未捕获异常上报到 desktop.log。 */
    'diagnostics.logClientError': (args) => {
      const source = String(args?.source || 'renderer').slice(0, 60);
      const message = String(args?.message || '').slice(0, 1000);
      const stack = String(args?.stack || '').slice(0, 2000);
      if (message) {
        runtime.logger.error(`[renderer:${source}] ${message}${stack ? `\n${stack}` : ''}`);
      }
      return { ok: true };
    },

    'conversation.bindProject': (args) => {
      const conversationId = String(args.conversationId || '').trim();
      const projectId = String(args.projectId || '').trim();
      if (!conversationId) throw new Error('缺少 conversationId');
      runtime.store.run('UPDATE conversations SET pinned_project_id = ? WHERE id = ?', projectId, conversationId);
      if (projectId) {
        runtime.store.run(
          "UPDATE todos SET project_id = ?, project_source = 'pinned', project_member = '' WHERE conversation_id = ? AND status IN ('open','waiting','snoozed')",
          projectId,
          conversationId
        );
      } else {
        runtime.store.run(
          "UPDATE todos SET project_source = '' WHERE conversation_id = ? AND project_source = 'pinned'",
          conversationId
        );
      }
      runtime.store.run(
        'INSERT INTO audit (id, action, target, payload, result, operator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        randomUUID(),
        'conversation.bindProject',
        conversationId,
        JSON.stringify({ projectId }),
        'ok',
        'user',
        Date.now()
      );
      runtime.emit('item:updated', { conversationId, projectId });
      return { ok: true, conversationId, projectId };
    },

    'report.adoptConclusion': (args) => {
      const todoId = String(args.todoId || '').trim();
      if (!todoId) throw new Error('缺少 todoId');
      const todo = runtime.store.get('SELECT * FROM todos WHERE id = ?', todoId);
      if (!todo) throw new Error('事项不存在');
      const caseRow = runtime.store.get('SELECT * FROM cases WHERE todo_id = ? ORDER BY created_at DESC LIMIT 1', todoId);
      let conclusion: { problem?: string; cause?: string; solution?: string } | null = null;
      try {
        conclusion = caseRow?.conclusion_json ? JSON.parse(String(caseRow.conclusion_json)) : null;
      } catch {
        conclusion = null;
      }
      if (!conclusion) throw new Error('该事项尚未生成排查结论');

      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const day = String(args.day || `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
      let report = runtime.store.get(
        'SELECT * FROM task_reports WHERE from_date <= ? AND to_date >= ? ORDER BY created_at DESC LIMIT 1',
        day,
        day
      );
      let reportId = report ? String(report.id) : '';
      if (!reportId) {
        reportId = randomUUID();
        runtime.store.run(
          'INSERT INTO task_reports (id, from_date, to_date, params_json, status, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          reportId,
          day,
          day,
          JSON.stringify({ perDay: Number(runtime.config.perDayTasks) || 5, includeWeekend: true, adopted: true }),
          'draft',
          1,
          Date.now()
        );
      }

      const maxRow = runtime.store.get(
        'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM task_items WHERE report_id = ? AND day = ?',
        reportId,
        day
      );
      const seq = Number(maxRow?.maxSeq || 0) + 1;
      const msgRows = runtime.store.all(
        "SELECT message_uid FROM todo_messages WHERE todo_id = ? AND relation <> 'context' LIMIT 10",
        todoId
      );
      const uids = msgRows.map((r: { message_uid: string }) => String(r.message_uid)).filter(Boolean);
      const title = String(todo.title || '排查事项').slice(0, 30);
      const content = [conclusion.problem, conclusion.cause, conclusion.solution].filter(Boolean).join('；').slice(0, 220);

      runtime.store.run(
        'INSERT INTO task_items (id, report_id, day, seq, title, content, source_msg_uids, edited) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
        randomUUID(),
        reportId,
        day,
        seq,
        title,
        content,
        JSON.stringify({ v: 1, uids })
      );
      runtime.store.run(
        'INSERT INTO audit (id, action, target, payload, result, operator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        randomUUID(),
        'report.adoptConclusion',
        todoId,
        JSON.stringify({ reportId, day, title }),
        'ok',
        'user',
        Date.now()
      );
      return { ok: true, reportId, day, title };
    },

    'window.minimize': () => {
      const win = getWindow();
      if (win && !win.isDestroyed()) win.minimize();
      return { ok: true };
    },

    'window.toggleMaximize': () => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return { maximized: false };
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return { maximized: win.isMaximized() };
    },

    'window.isMaximized': () => {
      const win = getWindow();
      return { maximized: Boolean(win && !win.isDestroyed() && win.isMaximized()) };
    },

    'window.close': () => {
      const win = getWindow();
      if (win && !win.isDestroyed()) win.hide();
      return { ok: true };
    },

    // ---- OA 桌面待办小工具独立浮窗（M5） ----
    'oaWidget.show': () => {
      if (!oaWidget) throw new Error('OA 浮窗管理器未初始化');
      return oaWidget.show();
    },

    'oaWidget.hide': () => {
      if (!oaWidget) return { ok: false, visible: false, error: 'OA 浮窗管理器未初始化' };
      return oaWidget.hide();
    },

    'oaWidget.toggle': () => {
      if (!oaWidget) throw new Error('OA 浮窗管理器未初始化');
      return oaWidget.toggle();
    },

    'oaWidget.setMode': (args) => {
      if (!oaWidget) throw new Error('OA 浮窗管理器未初始化');
      return oaWidget.setMode(String(args.mode || ''));
    },

    'oaWidget.getState': () =>
      oaWidget
        ? oaWidget.getState()
        : {
            enabled: false,
            exists: false,
            visible: false,
            mode: 'pin',
            dockEdge: 'right',
            dockExpanded: true,
            bounds: { x: 0, y: 0, width: 380, height: 640 }
          },

    'oaWidget.openMain': (args) => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return { ok: false, error: '主窗口不存在' };
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      const targetTab = args?.tab === 'workbench' ? 'workbench' : 'oa';
      if (targetTab === 'workbench') {
        win.webContents.send('epcp:event', {
          id: `nav-${Date.now()}`,
          type: 'nav:openTodo',
          payload: { todoId: String(args?.todoId || '') },
          at: Date.now()
        });
      } else {
        win.webContents.send('epcp:event', {
          id: `nav-${Date.now()}`,
          type: 'nav:openOa',
          payload: { messageGuid: String(args?.messageGuid || '') },
          at: Date.now()
        });
      }
      return { ok: true };
    },

    'updater.getState': () => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.getState();
    },

    'updater.check': (args) => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.checkForUpdates({ manual: args?.manual !== false });
    },

    'updater.download': () => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.downloadUpdate();
    },

    'updater.ignore': (args) => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.ignoreVersion(args?.version ? String(args.version) : undefined);
    },

    'updater.clearIgnored': () => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.clearIgnoredVersion();
    },

    'updater.install': () => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.installNow();
    },

    'updater.openReleases': () => {
      if (!updater) throw new Error('在线更新服务未初始化');
      return updater.openReleasesPage();
    }
  };

  ipcMain.handle('epcp:invoke', async (_event, payload: { op?: string; args?: Record<string, unknown> }) => {
    const op = payload && typeof payload.op === 'string' ? payload.op : '';
    const args = (payload && payload.args) || {};
    lastIpcOp = op || '(empty)';
    const t0 = Date.now();
    try {
      const desktopHandler = desktopHandlers[op];
      if (desktopHandler) {
        try {
          const data = await desktopHandler(args);
          return { ok: true, data: data === undefined ? null : data };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          runtime.logger.warn(`桌面操作 ${op} 失败：${message}`);
          return { ok: false, error: message };
        }
      }

      // status 补充返回 DeepSeek API Key 状态
      const result = await runtime.dispatch({ op, args });
      if (op === 'status' && result.ok && result.data && typeof result.data === 'object') {
        (result.data as Record<string, unknown>).apiKey = runtime.llm.getApiKeyStatus();
      }
      // updateConfig 修改 oaWidgetEnabled 后即时拉起或关闭浮窗，并同步托盘状态
      if (op === 'updateConfig' && result.ok && (result.data as { ok?: boolean } | null)?.ok !== false) {
        if (oaWidget) {
          try {
            oaWidget.syncWithConfig();
          } catch (error) {
            runtime.logger.warn(`OA 浮窗联动失败：${error instanceof Error ? error.message : String(error)}`);
          }
        }
        onConfigChanged?.();
      }
      return result;
    } finally {
      const costMs = Date.now() - t0;
      if (costMs > 500 && !INTERACTIVE_DIALOG_OPS.has(op)) {
        if (LONG_RUNNING_OPS.has(op)) {
          runtime.logger.info(`[perf] 长耗时 IPC ${op} 耗时 ${costMs}ms`);
        } else {
          runtime.logger.warn(`[perf] 慢 IPC ${op} 耗时 ${costMs}ms`);
        }
      }
    }
  });

  // 实时推送核心事件到渲染进程（同时广播给 OA 桌面浮窗）
  const unsubscribe = runtime.onEvent((event) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('epcp:event', event);
    }
    oaWidget?.sendEvent(event);
  });

  return () => {
    ipcMain.removeHandler('epcp:invoke');
    unsubscribe();
  };
}
