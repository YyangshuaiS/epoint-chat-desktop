/**
 * 主进程与核心层防卡死（P0 + P1）专项回归自测。
 *
 * 覆盖：
 * 1. SQLite v9 迁移与全部性能索引；
 * 2. createTokenProvider 缓存命中（不重复调用 resolvePath）与 mtime 变化刷新、异步 resolvePath；
 * 3. detectClientDirFast 快速返回、绝不同步拉起 PowerShell；
 * 4. searchCodeAsync 与 searchCode 结果一致，且向事件循环让出执行权；
 * 5. TodoEngine.list() 批量预加载与单条 decorate 字段完全一致 + DigestEngine.listConversations() 批量预加载；
 * 6. Syncer.enrichNames() 在冷却期内 added=0 跳过、added>0 时在事务内更新 sender_name；
 * 7. probeClaudeAsync 返回结构化状态且带缓存、不抛异常。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openStore, SCHEMA_VERSION } from '../core/store/db.js';
import { createTokenProvider } from '../core/bridge/token.js';
import { detectClientDirFast } from '../core/paths.js';
import { clearClientDetectCache } from '../scripts/patch-mcp/client-detect.js';
import { searchCode, searchCodeAsync } from '../core/case/code-search.js';
import { TodoEngine } from '../core/engine/todo.js';
import { DigestEngine } from '../core/engine/digest.js';
import { Syncer } from '../core/sync/syncer.js';
import { probeClaudeAsync, clearClaudeProbeCache } from '../core/engines/claude-code.js';

const root = mkdtempSync(join(tmpdir(), 'epcp-perf-test-'));
let failures = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    (ok ? 'PASS  ' : 'FAIL  ') +
      name +
      (ok ? '' : `  期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`)
  );
}

function checkTruthy(name, condition, detail = '') {
  const ok = Boolean(condition);
  if (!ok) failures += 1;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : detail ? `  ${detail}` : ''));
}

let store = null;
try {
  // 1. SQLite v9 schema & indexes
  checkTruthy('SCHEMA_VERSION >= 9', SCHEMA_VERSION >= 9, `实际 ${SCHEMA_VERSION}`);
  const dbFile = join(root, 'panel.db');
  store = await openStore(dbFile);
  const indexRows = store.all("SELECT name FROM sqlite_master WHERE type = 'index'");
  const indexNames = new Set(indexRows.map((row) => String(row.name)));
  for (const idx of [
    'idx_msg_sender',
    'idx_msg_conv_sender',
    'idx_todo_conv_status',
    'idx_cases_todo_time',
    'idx_msg_synced'
  ]) {
    checkTruthy(`v9 索引存在: ${idx}`, indexNames.has(idx));
  }

  // 2. createTokenProvider caching & mtime refresh
  const settingFile = join(root, 'setting_rong.json');
  writeFileSync(settingFile, JSON.stringify({ mcpToken: 'token-alpha-001' }), 'utf8');
  let resolveCount = 0;
  const getToken = createTokenProvider(() => {
    resolveCount += 1;
    return settingFile;
  });
  check('token 首次读取', getToken(), 'token-alpha-001');
  check('token 首次调用 resolvePath 次数为 1', resolveCount, 1);
  check('token 二次命中缓存', getToken(), 'token-alpha-001');
  check('token 缓存命中不重复调用 resolvePath', resolveCount, 1);

  // 修改文件内容并显式推进 mtime，验证自动刷新且无需再调 resolvePath
  writeFileSync(settingFile, JSON.stringify({ mcpToken: 'token-beta-002' }), 'utf8');
  const future = new Date(Date.now() + 5000);
  utimesSync(settingFile, future, future);
  check('token mtime 变更后自动刷新', getToken(), 'token-beta-002');
  check('token mtime 刷新时仍不重复调用 resolvePath', resolveCount, 1);

  // invalidate 后应重新调用 resolvePath
  getToken.invalidate();
  check('token invalidate 后重新解析', getToken(), 'token-beta-002');
  check('token invalidate 后 resolvePath 次数为 2', resolveCount, 2);

  // 异步 resolvePath 支持
  let asyncResolveCount = 0;
  const getTokenAsync = createTokenProvider(async () => {
    asyncResolveCount += 1;
    return settingFile;
  });
  check('async token 首次解析', await getTokenAsync(), 'token-beta-002');
  check('async token 二次命中缓存', await getTokenAsync(), 'token-beta-002');
  check('async token 缓存命中不重复调用 resolvePath', asyncResolveCount, 1);

  // 3. detectClientDirFast does not spawn PowerShell
  clearClientDetectCache();
  const fastStart = Date.now();
  const fastResult = detectClientDirFast(join(root, 'nonexistent-epoint-dir'), { mcpPort: 59999 });
  const fastCostMs = Date.now() - fastStart;
  checkTruthy('detectClientDirFast 快速返回（< 150ms，不同步拉起 PowerShell）', fastCostMs < 150, `实际耗时 ${fastCostMs}ms`);
  // 若本机恰好在静态候选路径安装了 EpointMsg，fastResult 允许为对象或 null，只验证不抛错且类型合法
  checkTruthy(
    'detectClientDirFast 返回结构合法',
    fastResult === null || (typeof fastResult.dir === 'string' && typeof fastResult.asar === 'string')
  );

  // 4. searchCodeAsync matches searchCode AND yields to event loop
  const codeRoot = join(root, 'repo');
  const javaDir = join(codeRoot, 'src', 'main', 'java', 'com', 'demo');
  mkdirSync(javaDir, { recursive: true });
  for (let i = 0; i < 60; i += 1) {
    const content =
      i % 15 === 0
        ? `public class DemoService${i} {\n  // InvoiceCreditCodeFix target ${i}\n  public void run() {}\n}\n`
        : `public class Helper${i} {\n  public int value = ${i};\n}\n`;
    writeFileSync(join(javaDir, `File${i}.java`), content, 'utf8');
  }
  const roots = [{ label: 'project', path: codeRoot, writable: true }];
  const syncRes = searchCode(roots, { pattern: 'InvoiceCreditCodeFix', limit: 20 });
  let timerFiredDuringSearch = false;
  const searchPromise = searchCodeAsync(roots, { pattern: 'InvoiceCreditCodeFix', limit: 20 });
  setTimeout(() => {
    timerFiredDuringSearch = true;
  }, 0);
  const asyncRes = await searchPromise;
  check('searchCodeAsync 命中数与 searchCode 一致', asyncRes.hits.length, syncRes.hits.length);
  check('searchCodeAsync 命中内容与 searchCode 完全一致', asyncRes.hits, syncRes.hits);
  check('searchCodeAsync 扫描文件数与 searchCode 一致', asyncRes.scanned, syncRes.scanned);
  checkTruthy('searchCodeAsync 在检索期间向事件循环让出执行权', timerFiredDuringSearch);

  // 5. TodoEngine.list() batch preload matches single-row get()
  const now = Date.now();
  store.run(
    `INSERT INTO conversations (id, conversation_type, target_id, title, unread, is_top, notification_status, last_msg_time, updated_at)
     VALUES ('3_grp1', 3, 'grp1', '开发联调群', 2, 0, 0, ?, ?)`,
    now,
    now
  );
  store.run(
    `INSERT INTO conversations (id, conversation_type, target_id, title, unread, is_top, notification_status, last_msg_time, updated_at)
     VALUES ('1_u2', 1, 'u2', '张三', 0, 0, 1, ?, ?)`,
    now,
    now
  );
  store.run(
    `INSERT INTO todos (id, conversation_id, title, summary, project_id, category, priority, status, ask, confidence,
       source_msg_uids, created_at, updated_at, due_at, topic_key, responsibility, first_source_at, last_activity_at,
       needs_action_since, analysis_status, version)
     VALUES ('t1', '3_grp1', '修复导出报错', '导出提示空指针', 'proj-a', 'bug', 'high', 'open', '帮忙看下', 0.9,
       '["m1","m2"]', ?, ?, 0, 'topic-1', 'direct', ?, ?, ?, 'ready', 2)`,
    now - 60000,
    now - 30000,
    now - 60000,
    now - 30000,
    now - 60000
  );
  store.run(
    `INSERT INTO todos (id, conversation_id, title, summary, project_id, category, priority, status, ask, confidence,
       source_msg_uids, created_at, updated_at, due_at, topic_key, responsibility, first_source_at, last_activity_at,
       needs_action_since, analysis_status, version)
     VALUES ('t2', '1_u2', '确认发布时间', '明天发版吗', '', 'question', 'normal', 'open', '', 0.8,
       '["m3"]', ?, ?, 0, 'topic-2', 'possible', ?, ?, ?, 'idle', 1)`,
    now - 50000,
    now - 20000,
    now - 50000,
    now - 20000,
    now - 50000
  );
  store.run(
    `INSERT INTO cases (id, todo_id, title, project_id, status, context_json, created_at, invest_status, round)
     VALUES ('c1-old', 't1', '修复导出报错', 'proj-a', 'open', '{}', ?, 'idle', 1)`,
    now - 40000
  );
  store.run(
    `INSERT INTO cases (id, todo_id, title, project_id, status, context_json, created_at, invest_status, round)
     VALUES ('c1-new', 't1', '修复导出报错', 'proj-a', 'open', '{}', ?, 'awaiting_reply', 3)`,
    now - 10000
  );
  store.run(
    `INSERT INTO todo_messages (todo_id, message_uid, relation, sent_time, created_at) VALUES
     ('t1', 'm1', 'source', ?, ?),
     ('t1', 'm2', 'supplement', ?, ?),
     ('t1', 'm_ctx', 'context', ?, ?),
     ('t2', 'm3', 'source', ?, ?)`,
    now - 60000, now - 60000,
    now - 30000, now - 30000,
    now - 90000, now - 90000,
    now - 50000, now - 50000
  );

  const logger = { info() {}, warn() {}, error() {} };
  const config = { projects: [{ id: 'proj-a', name: '示例项目A', keywords: ['导出'] }] };
  const todoEngine = new TodoEngine({ store, config, llm: null, logger, syncer: null, items: null });
  const listed = todoEngine.list({ status: 'open' });
  check('TodoEngine.list 返回 2 条事项', listed.length, 2);
  const byId = new Map(listed.map((item) => [item.id, item]));
  const t1Listed = byId.get('t1');
  const t1Single = todoEngine.get('t1');
  check('TodoEngine.list t1 conversationTitle', t1Listed.conversationTitle, '开发联调群');
  check('TodoEngine.list t1 investStatus（取最新 case）', t1Listed.investStatus, 'awaiting_reply');
  check('TodoEngine.list t1 investRound（取最新 case）', t1Listed.investRound, 3);
  check('TodoEngine.list t1 messageCount（排除 context）', t1Listed.messageCount, 2);
  check('TodoEngine.list t1 supplementCount', t1Listed.supplementCount, 1);
  check('TodoEngine.list t1 hasUpdate', t1Listed.hasUpdate, true);
  // 忽略 waitingMinutes 可能跨分钟的细微抖动，其余字段逐一比对与单条 decorate 完全一致
  const stripTimeJitter = (obj) => {
    const copy = { ...obj };
    delete copy.waitingMinutes;
    return copy;
  };
  check('TodoEngine.list t1 与单条 get() 字段完全一致', stripTimeJitter(t1Listed), stripTimeJitter(t1Single));
  check('TodoEngine.list t2 与单条 get() 字段完全一致', stripTimeJitter(byId.get('t2')), stripTimeJitter(todoEngine.get('t2')));

  // Bonus: DigestEngine.listConversations() batch loading
  store.run(
    `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction, message_type,
       content_raw, content_text, sent_time, is_read, raw_json, synced_at) VALUES
     ('dm1', 1, '3_grp1', 'user_long_0001', 'user_lon', 2, 'RC:TxtMsg', '{}', '导出报表报错空指针', ?, 1, '{}', ?),
     ('dm2', 2, '3_grp1', 'user_long_0001', 'user_lon', 2, 'RC:TxtMsg', '{}', '导出报表再次复现报错', ?, 1, '{}', ?)`,
    now - 20000, now,
    now - 10000, now
  );
  const digest = new DigestEngine({ store, config, llm: null, logger });
  const convCards = digest.listConversations({ from: now - 100000, to: now + 1000 });
  check('DigestEngine.listConversations 返回 1 个会话卡片', convCards.length, 1);
  checkTruthy('DigestEngine 卡片包含 preview', typeof convCards[0].preview === 'string' && convCards[0].preview.includes('导出报表再次复现报错'));
  checkTruthy('DigestEngine 卡片包含 participants 数组', Array.isArray(convCards[0].participants) && convCards[0].participants.length === 1);
  checkTruthy('DigestEngine 卡片包含 keywords 数组', Array.isArray(convCards[0].keywords) && convCards[0].keywords.includes('导出报表'));

  // 6. Syncer.enrichNames() cooldown & transactional update
  let profileApiCalls = 0;
  const mockBridge = {
    async profiles(items) {
      profileApiCalls += 1;
      return items.map((item) => ({
        targetId: item.targetId,
        conversationType: 1,
        name: item.targetId === 'user_long_0001' ? '李四' : '未知'
      }));
    }
  };
  let txCount = 0;
  const origTx = store.transaction.bind(store);
  store.transaction = (fn) => {
    txCount += 1;
    return origTx(fn);
  };
  const syncer = new Syncer({ bridge: mockBridge, store, config, logger });

  const firstEnrich = await syncer.enrichNames({ added: 2 });
  check('Syncer.enrichNames added>0 解析 1 个用户', firstEnrich.resolved, 1);
  checkTruthy('Syncer.enrichNames 使用了 store.transaction 批量写入', txCount >= 1, `txCount=${txCount}`);
  const updatedMsg = store.get("SELECT sender_name FROM messages WHERE message_uid = 'dm1'");
  check('Syncer.enrichNames 正确更新 messages.sender_name', updatedMsg.sender_name, '李四');

  const callsAfterFirst = profileApiCalls;
  const secondEnrich = await syncer.enrichNames({ added: 0 });
  check('Syncer.enrichNames 冷却期内 added=0 跳过', Boolean(secondEnrich.skipped), true);
  check('Syncer.enrichNames 跳过时不调用 bridge.profiles', profileApiCalls, callsAfterFirst);

  // 7. probeClaudeAsync structured & cached
  clearClaudeProbeCache();
  const missingProbe = await probeClaudeAsync(join(root, 'no-such-claude-bin.exe'));
  check('probeClaudeAsync 缺失路径返回 available=false', missingProbe.available, false);
  checkTruthy('probeClaudeAsync 缺失路径带 error 说明', typeof missingProbe.error === 'string' && missingProbe.error.length > 0);

  // 用 node 可执行文件模拟一个可响应 --version 的可执行路径，验证异步探测与缓存命中
  const nodeProbe1 = await probeClaudeAsync(process.execPath, { force: true, timeoutMs: 5000 });
  check('probeClaudeAsync 有效可执行文件返回 available=true', nodeProbe1.available, true);
  checkTruthy('probeClaudeAsync 返回版本号', typeof nodeProbe1.version === 'string' && nodeProbe1.version.startsWith('v'));
  const tCache = Date.now();
  const nodeProbe2 = await probeClaudeAsync(process.execPath, { timeoutMs: 5000 });
  const cacheMs = Date.now() - tCache;
  check('probeClaudeAsync 二次命中缓存返回一致版本', nodeProbe2.version, nodeProbe1.version);
  checkTruthy('probeClaudeAsync 缓存命中极速返回（< 20ms）', cacheMs < 20, `实际 ${cacheMs}ms`);
} finally {
  if (store) {
    try {
      store.close();
    } catch {
      /* ignore */
    }
  }
  rmSync(root, { recursive: true, force: true });
}

assert.equal(failures, 0, `${failures} 个断言失败`);
console.log('\nPASS  selftest-perf-unresponsive 全部通过');
