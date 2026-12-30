/**
 * Electron Main 进程核心服务装配器。
 *
 * 替代原 DSH 插件的 index.js：
 * - 初始化独立本地 SQLite（~/.epoint-chat-desktop/panel.db）
 * - 装配 McpBridge / Syncer / DigestEngine / ItemEngine / TodoEngine / ReportEngine / CaseRunner / Sender / Investigator
 * - 注入独立 DeepSeekLlm
 * - 启动 5 个后台调度循环（同步、队列分析、批量解决复核、排查超时巡检、OA 消息轮询）
 * - 向 IPC 广播实时事件
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { appendFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveConfig, applyConfigPatch } from '../../core/config.js';
import { dbPath, detectClientDirAsync, detectClientDirFast, detectSettingPath, dataDir } from '../../core/paths.js';
import { openStore } from '../../core/store/db.js';
import { McpBridge } from '../../core/bridge/mcp.js';
import { Syncer } from '../../core/sync/syncer.js';
import { DigestEngine } from '../../core/engine/digest.js';
import { ItemEngine } from '../../core/engine/item-engine.js';
import { TodoEngine } from '../../core/engine/todo.js';
import { ReportEngine } from '../../core/engine/report.js';
import { CaseRunner } from '../../core/case/runner.js';
import { Investigator } from '../../core/case/investigator.js';
import { Sender } from '../../core/send/sender.js';
import { OaService } from '../../core/oa/service.js';
import { createApi, createPatchStatus } from '../../core/api/routes.js';
import { DeepSeekLlm } from './deepseek-llm.js';
import { sanitizeLogText } from './diagnostics.js';

export interface PanelEvent {
  id: string;
  type: string;
  payload: unknown;
  at: number;
}

export interface Logger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const LOG_MAX_QUEUE = 2000;

function createLogger(dir: string): { logger: Logger; logFile: string; flushSync: () => void } {
  const prefix = '[epoint-chat-desktop]';
  const logFile = join(dir || dataDir(), 'desktop.log');
  const queue: string[] = [];
  let flushing = false;
  let flushPromise: Promise<void> = Promise.resolve();

  const drainAsync = async () => {
    try {
      while (queue.length > 0) {
        const batch = queue.splice(0, 200).join('');
        try {
          const info = await stat(logFile);
          if (info.size > LOG_ROTATE_BYTES) {
            const rotated = `${logFile}.1`;
            try {
              await rm(rotated, { force: true });
            } catch {
              /* ignore */
            }
            await rename(logFile, rotated);
          }
        } catch {
          /* 日志文件尚不存在或轮转失败时继续追加 */
        }
        try {
          await appendFile(logFile, batch, 'utf8');
        } catch {
          /* 日志落盘失败不影响主流程 */
        }
      }
    } finally {
      flushing = false;
      if (queue.length > 0) scheduleFlush();
    }
  };

  const scheduleFlush = () => {
    if (flushing || queue.length === 0) return;
    flushing = true;
    flushPromise = flushPromise.then(drainAsync, drainAsync);
  };

  const flushSync = () => {
    if (queue.length === 0) return;
    const batch = queue.splice(0, queue.length).join('');
    try {
      try {
        if (statSync(logFile).size > LOG_ROTATE_BYTES) {
          const rotated = `${logFile}.1`;
          try {
            rmSync(rotated, { force: true });
          } catch {
            /* ignore */
          }
          renameSync(logFile, rotated);
        }
      } catch {
        /* ignore */
      }
      appendFileSync(logFile, batch, 'utf8');
    } catch {
      /* 日志落盘失败不影响退出 */
    }
  };

  const write = (level: 'info' | 'warn' | 'error', args: unknown[]) => {
    const rawText = args
      .map((arg) => {
        if (arg instanceof Error) return `${arg.message}\n${arg.stack || ''}`;
        if (typeof arg === 'object' && arg !== null) {
          try {
            return JSON.stringify(arg);
          } catch {
            return String(arg);
          }
        }
        return String(arg);
      })
      .join(' ');
    const text = sanitizeLogText(rawText);
    const line = `${new Date().toISOString()} [${level}] ${text}\n`;
    const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
    console[method](prefix, text);
    if (queue.length >= LOG_MAX_QUEUE) {
      queue.shift();
    }
    queue.push(line);
    scheduleFlush();
  };

  return {
    logFile,
    flushSync,
    logger: {
      info: (...args) => write('info', args),
      warn: (...args) => write('warn', args),
      error: (...args) => write('error', args)
    }
  };
}

export interface DesktopRuntime {
  config: Record<string, unknown>;
  logger: Logger;
  logFile: string;
  store: any;
  bridge: any;
  syncer: any;
  digest: any;
  items: any;
  todo: any;
  report: any;
  caseRunner: any;
  investigator: any;
  oa: any;
  sender: any;
  llm: DeepSeekLlm;
  dispatch: (payload: { op: string; args?: Record<string, unknown> }) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
  onEvent: (listener: (event: PanelEvent) => void) => () => void;
  emit: (type: string, payload?: unknown) => void;
  dispose: () => void;
}

export async function createDesktopRuntime(): Promise<DesktopRuntime> {
  const config = resolveConfig({}) as Record<string, unknown>;
  const rootDir = dataDir(String(config.dataDir || ''));
  mkdirSync(rootDir, { recursive: true });
  const { logger, logFile, flushSync } = createLogger(rootDir);
  logger.info(`桌面版开始初始化（数据目录 ${rootDir}）`);

  const listeners = new Set<(event: PanelEvent) => void>();
  const emit = (type: string, payload: unknown = {}) => {
    const event: PanelEvent = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type,
      payload,
      at: Date.now()
    };
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        /* 监听者异常不阻断主流程 */
      }
    }
  };

  const store = await openStore(dbPath(String(config.dbPath || ''), String(config.dataDir || '')));

  // 回读面板保存的运行配置
  const savedRuntime = store.get("SELECT value FROM settings WHERE key = 'runtimeConfig'");
  if (savedRuntime && savedRuntime.value) {
    try {
      const parsed = JSON.parse(String(savedRuntime.value));
      const outcome = applyConfigPatch(config, parsed || {});
      const keys = Object.keys(outcome.applied || {});
      if (keys.length) logger.info(`已应用保存的运行配置：${keys.join('、')}`);
      if (outcome.errors?.length) logger.warn(`运行配置部分无效：${outcome.errors.join('；')}`);
    } catch (error) {
      logger.warn(`运行配置解析失败，使用默认值：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // 回读敏感词
  const savedWords = store.get("SELECT value FROM settings WHERE key = 'sensitiveWords'");
  if (savedWords && savedWords.value) {
    try {
      const words = JSON.parse(String(savedWords.value));
      if (Array.isArray(words) && words.length) config.sensitiveWords = words;
    } catch {
      /* 忽略损坏值 */
    }
  }

  // 回读时效阈值
  const savedThresholds = store.get("SELECT value FROM settings WHERE key = 'thresholds'");
  if (savedThresholds && savedThresholds.value) {
    try {
      const parsed = JSON.parse(String(savedThresholds.value));
      if (parsed && typeof parsed === 'object') {
        for (const key of ['historyWeakHours', 'historyDirectHours', 'idleExpireDays']) {
          if (Number(parsed[key]) > 0) config[key] = Number(parsed[key]);
        }
      }
    } catch {
      /* 忽略损坏值 */
    }
  }

  const resolvePaths = async () => {
    const configuredSetting = String(config.settingPath || '');
    const configuredClient = String(config.clientDir || '');
    const mcpPort = Number(config.mcpPort) || 9527;
    // 优先直接探测 %APPDATA%\EpointMsg\setting_rong.json，无需触发客户端目录探测
    const directSetting = detectSettingPath(configuredSetting, null);
    if (directSetting) {
      const fastClient = detectClientDirFast(configuredClient, { mcpPort });
      return {
        clientDir: fastClient ? fastClient.dir : null,
        settingPath: directSetting
      };
    }
    const fastClient = detectClientDirFast(configuredClient, { mcpPort });
    if (fastClient) {
      const fastSetting = detectSettingPath(configuredSetting, fastClient.dir);
      if (fastSetting) {
        return { clientDir: fastClient.dir, settingPath: fastSetting };
      }
    }
    const client = await detectClientDirAsync(configuredClient, { mcpPort });
    return {
      clientDir: client ? client.dir : null,
      settingPath: detectSettingPath(configuredSetting, client ? client.dir : null)
    };
  };

  const bridge = new McpBridge(config, resolvePaths);
  const llm = new DeepSeekLlm({ store, logger, config });
  const syncer = new Syncer({
    bridge,
    store,
    config,
    logger,
    onProgress: (progress: unknown) => emit('sync:progress', progress)
  });
  const digest = new DigestEngine({ store, config, llm, logger });
  const items = new ItemEngine({ store, config, llm, logger, syncer });

  try {
    const backfilled = items.backfillContext();
    if (backfilled.linked) {
      logger.info(`已为 ${backfilled.repaired} 个事项补齐 ${backfilled.linked} 条历史上下文`);
    }
  } catch (error) {
    logger.warn(`历史上下文补齐失败：${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    const reassigned = items.backfillProjectByPeople();
    if (reassigned.updated) {
      logger.info(`已按人员配置纠正 ${reassigned.updated} 个事项的项目归属`);
    }
  } catch (error) {
    logger.warn(`项目归属回填失败：${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    const repaired = items.repairDegradedTodos();
    if (repaired.repaired) {
      logger.info(`已按上下文修复 ${repaired.repaired} 个降级兜底事项的展示内容`);
    }
  } catch (error) {
    logger.warn(`降级事项内容修复失败：${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    const requeued = items.requeueUpgradedPrivateMessages();
    if (requeued.requeued) {
      logger.info(`规则升级迁移：已重新入队 ${requeued.requeued} 条近期私聊消息`);
    }
  } catch (error) {
    logger.warn(`私聊规则升级迁移失败：${error instanceof Error ? error.message : String(error)}`);
  }

  const todo = new TodoEngine({ store, config, llm, logger, syncer, items });
  const report = new ReportEngine({ store, config, llm, logger });
  const caseRunner = new CaseRunner({ store, config, llm, logger, syncer });
  const sender = new Sender({ bridge, store, config, logger, caseRunner });
  const investigator = new Investigator({
    store,
    config,
    llm,
    logger,
    caseRunner,
    sender,
    emit: (type: string, payload: unknown) => {
      // 统一将核心引擎事件转为冒号风格并广播到渲染进程（避免双发点号事件）
      const normalized = type.replace(/\./g, ':');
      emit(normalized, payload);
    }
  });
  (items as any).investigator = investigator;
  const oa = new OaService({
    store,
    config,
    bridge,
    logger,
    llm,
    emit: (type: string, payload: unknown) => emit(type, payload)
  } as any);

  try {
    const verified = oa.backfillVerifiedMailTemplates();
    if (verified.updated) {
      logger.info(`已为 ${verified.updated} 封已缓存正文邮件回填正文指纹聚合键`);
    }
  } catch (error) {
    logger.warn(`邮件正文聚合键回填失败：${error instanceof Error ? error.message : String(error)}`);
  }

  const patchStatus = createPatchStatus(config);
  const dispatch = createApi({
    ctx: null,
    config,
    store,
    bridge,
    syncer,
    digest,
    todo,
    items,
    report,
    caseRunner,
    sender,
    investigator,
    oa,
    llm,
    patchStatus,
    logger
  });

  // ---- 后台定时调度 ----
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const later = (fn: () => void, delayMs: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    timers.add(timer);
    return timer;
  };

  const loop = (label: string, run: () => Promise<unknown> | unknown, key: string, minSec: number) => {
    const schedule = () => {
      if (stopped) return;
      const sec = Math.max(minSec, Number(config[key]) || minSec);
      later(tick, sec * 1000);
    };
    const tick = () => {
      if (stopped) return;
      Promise.resolve()
        .then(run)
        .catch((error) => logger.warn(`${label}失败：${error instanceof Error ? error.message : String(error)}`))
        .finally(schedule);
    };
    schedule();
  };

  const drainQueue = async (reason: string) => {
    if (stopped) return null;
    try {
      const result = await todo.scan();
      if (result && (result.created || result.merged || result.resolved || result.upgraded || result.waiting)) {
        emit('item:updated', {
          created: result.created || 0,
          merged: result.merged || 0,
          resolved: result.resolved || 0,
          upgraded: result.upgraded || 0,
          waiting: result.waiting || 0,
          attention: result.attention || 0,
          expired: result.expired || 0
        });
      }
      return result;
    } catch (error) {
      logger.warn(`${reason}失败：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  loop(
    '定时同步',
    async () => {
      if (syncer.running) return null;
      const result = await syncer.run({ incremental: true }).catch((error: Error) => {
        logger.warn(`定时同步失败：${error.message}`);
        return null;
      });
      if (result && result.added) await drainQueue('同步后队列分析');
      return result;
    },
    'syncIntervalSec',
    15
  );

  loop('队列分析', () => drainQueue('队列分析'), 'analysisIntervalSec', 30);

  loop(
    '批量解决复核',
    async () => {
      const result = await investigator.reviewResolutions({ limit: 10 });
      if (result && (result.resolved || result.suspected)) {
        emit('item:updated', {
          kind: 'resolution',
          resolved: result.resolved || 0,
          suspected: result.suspected || 0
        });
      }
      return result;
    },
    'resolveCheckIntervalSec',
    300
  );

  loop(
    '排查等待超时巡检',
    async () => {
      const result = investigator.checkAwaitingTimeout();
      if (result && result.notified) {
        emit('invest:timeout', { notified: result.notified });
      }
      return result;
    },
    'analysisIntervalSec',
    60
  );

  // OA 消息中心：轮询（总开关关闭时不发任何请求）→ 自动增量研判 → 通知渲染进程
  loop(
    'OA 消息轮询',
    async () => {
      if (config.oaWidgetEnabled !== true) return null;
      const poll: Record<string, any> | null = await oa.pollOnce();
      const triage = await oa.triage({ limit: 50 });
      const autoHandle = config.oaAutoHandleEnabled === true ? await oa.runAutoHandle({ limit: 20 }) : null;
      if (!poll || !poll.skipped || poll.error || (triage && triage.processed) || (autoHandle && autoHandle.processed)) {
        emit('oa:updated', {
          poll: poll
            ? {
                skipped: Boolean(poll.skipped),
                reason: poll.reason || '',
                fullSync: Boolean(poll.fullSync),
                changedTypes: poll.changedTypes || [],
                inserted: poll.inserted || 0,
                updated: poll.updated || 0,
                error: poll.error || ''
              }
            : null,
          triage: triage
            ? {
                processed: triage.processed || 0,
                aiCalls: triage.aiCalls || 0,
                fallback: triage.fallback || 0
              }
            : null
        });
      }
      return { poll, triage };
    },
    'oaPollIntervalSec',
    30
  );

  // OA 提醒调度（每 30 秒）：检查持久化日程并补发错过的提醒，同时清理超期事项
  loop(
    'OA 提醒调度',
    async () => {
      if (config.oaWidgetEnabled !== true) return null;
      const schedules = await oa.tickSchedules();
      const overdue = oa.cleanupOverdue();
      if (
        schedules && !schedules.skipped
        && ((schedules.fired || 0) > 0
          || (schedules.cancelled || 0) > 0
          || (schedules.p0Alerts || 0) > 0
          || (overdue && (overdue.updated || 0) > 0))
      ) {
        emit('oa:updated', {
          schedules: {
            fired: schedules.fired || 0,
            cancelled: schedules.cancelled || 0,
            p0Alerts: schedules.p0Alerts || 0
          },
          overdue: overdue ? overdue.updated || 0 : 0
        });
      }
      return { schedules, overdue };
    },
    'oaScheduleTickSec',
    30
  );

  // 启动后 10 秒执行一次 OA 轮询与增量深度研判，避免重启后空等一个完整轮询周期
  later(() => {
    if (stopped || config.oaWidgetEnabled !== true) return;
    (async () => {
      const poll: Record<string, any> | null = await oa.pollOnce();
      const triage = await oa.triage({ limit: 50 });
      const autoHandle = config.oaAutoHandleEnabled === true ? await oa.runAutoHandle({ limit: 20 }) : null;
      if (!poll || !poll.skipped || poll.error || (triage && triage.processed) || (autoHandle && autoHandle.processed)) {
        emit('oa:updated', {
          poll: poll
            ? {
                skipped: Boolean(poll.skipped),
                reason: poll.reason || '',
                fullSync: Boolean(poll.fullSync),
                changedTypes: poll.changedTypes || [],
                inserted: poll.inserted || 0,
                updated: poll.updated || 0,
                error: poll.error || ''
              }
            : null,
          triage: triage
            ? {
                processed: triage.processed || 0,
                aiCalls: triage.aiCalls || 0,
                fallback: triage.fallback || 0
              }
            : null
        });
      }
    })().catch((error) => {
      logger.warn(`启动后 OA 首次轮询失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, 10000);

  // 启动后 6 秒做一次轻量同步，并顺带消化待分析队列 / 精炼存量降级事项
  later(() => {
    if (stopped) return;
    const afterSync = () => drainQueue('首次同步后分析');
    if (syncer.running) {
      afterSync();
      return;
    }
    syncer
      .run({ incremental: true })
      .catch(() => {
        /* 首次同步失败交由定时器重试 */
      })
      .finally(() => {
        if (!stopped) afterSync();
      });
  }, 6000);

  const dispose = () => {
    if (stopped) return;
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    try {
      investigator.dispose();
    } catch {
      /* ignore */
    }
    try {
      store.close();
    } catch {
      /* ignore */
    }
    logger.info('桌面版后台服务已安全关闭');
    flushSync();
  };

  return {
    config,
    logger,
    logFile,
    store,
    bridge,
    syncer,
    digest,
    items,
    todo,
    report,
    caseRunner,
    investigator,
    oa,
    sender,
    llm,
    dispatch,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit,
    dispose
  };
}
