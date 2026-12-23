/**
 * 评审缺陷修复回归自测（匿名化夹具）。
 *
 * 覆盖：
 * - H2：client-detect.js 无 PowerShell / cmd 字符串拼接注入，走 execFileSync + 环境变量
 *
 * 运行：node scripts/selftest-bugfix-regressions.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectClientRunning } from './patch-mcp/client-detect.js';
import { openStore } from '../core/store/db.js';
import { Syncer } from '../core/sync/syncer.js';
import { mentionedOf, normalizeMessage } from '../core/parse/message.js';
import { Sender } from '../core/send/sender.js';
import { createApi } from '../core/api/routes.js';
import { resolveConfig } from '../core/config.js';
import { OaAutoHandler } from '../core/oa/auto-handler.js';
import { ItemEngine } from '../core/engine/item-engine.js';
import { TodoEngine } from '../core/engine/todo.js';
import { CaseRunner } from '../core/case/runner.js';
import { Investigator } from '../core/case/investigator.js';

const repoRoot = join(import.meta.dirname, '..');
const workDir = mkdtempSync(join(tmpdir(), 'epcp-bugfix-reg-'));

try {
  // ================================================================ H2: client-detect 命令注入防护
  {
    const src = readFileSync(join(repoRoot, 'scripts/patch-mcp/client-detect.js'), 'utf8');
    assert.ok(!src.includes('execSync('), 'client-detect.js 不应使用 execSync 拼接命令行');
    assert.ok(src.includes("execFileSync('powershell'"), 'client-detect.js 应使用 execFileSync 调用 powershell');
    assert.ok(src.includes('EPOINT_CLIENT_DIR'), 'client-detect.js 应通过环境变量传递 clientDir');

    // 传入含双引号、$()、& 的恶意路径时，不应执行外部命令也不应抛异常
    const markerFile = join(workDir, 'injected-marker.txt');
    const maliciousDir = `C:\\nonexistent\\$(New-Item '${markerFile}')\\" & echo pwned > "${markerFile}"`;
    const res = await inspectClientRunning({ clientDir: maliciousDir, mcpPort: 59999 });
    assert.equal(typeof res.running, 'boolean');
    assert.ok(Array.isArray(res.pids));
    assert.equal(existsSync(markerFile), false, '恶意 clientDir 绝不能触发任意命令执行');
    console.log('PASS  [H2] client-detect.js 命令注入防护');
  }

  // ================================================================ H3 & L2: Syncer complete=1 跳过向上翻页 + enrichNames 去 N+1
  {
    const store = await openStore(join(workDir, 'syncer.db'));
    const historyCalls = [];
    const bridge = {
      async history(params) {
        historyCalls.push(params);
        if (params.before === false) {
          return {
            hasMore: false,
            list: [
              {
                messageUId: 'uid-new-1',
                messageId: 102,
                conversationType: 3,
                targetId: 'grp-demo',
                senderUserId: 'user-long-id-0001',
                messageDirection: 2,
                messageType: 'TextMessage',
                content: { content: '新增一条测试消息' },
                sentTime: 3000
              }
            ]
          };
        }
        return { hasMore: true, list: [] };
      },
      async profiles(list) {
        return list.map((item) => ({ ...item, name: `成员-${item.targetId.slice(-4)}` }));
      }
    };
    const logger = { info() {}, warn() {}, error() {} };
    const syncer = new Syncer({ store, bridge, config: {}, logger });
    store.run(
      `INSERT INTO conversations (id, conversation_type, target_id, title, unread, is_top, notification_status, last_msg_time, updated_at)
       VALUES ('3_grp-demo', 3, 'grp-demo', '示例测试群', 1, 0, 0, 3000, 3000)`
    );
    store.run(
      `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction, message_type, content_raw, content_text, sent_time, is_read, raw_json, synced_at)
       VALUES ('uid-old-1', 101, '3_grp-demo', 'user-long-id-0002', '', 2, 'TextMessage', '{}', '历史消息', 2000, 1, '{}', 2000)`
    );
    store.run(
      `INSERT INTO sync_state (conversation_id, oldest_loaded, newest_loaded, complete, updated_at)
       VALUES ('3_grp-demo', 1000, 2000, 1, 2000)`
    );

    try {
      const added = await syncer.syncConversation({ conversationType: 3, targetId: 'grp-demo' });
      assert.equal(added, 1, '增量向下同步应写入 1 条新消息');
      assert.equal(
        historyCalls.filter((c) => c.before === true).length,
        0,
        'complete=1 时绝不能调用 before:true 向上翻页'
      );
      const stateAfter = store.get("SELECT complete, newest_loaded FROM sync_state WHERE conversation_id = '3_grp-demo'");
      assert.equal(Number(stateAfter.complete), 1);
      assert.equal(Number(stateAfter.newest_loaded), 3000);

      // 验证 enrichNames 不再对每个 sender 重复查询 profileNames()
      let profileQueries = 0;
      const origProfileNames = syncer.profileNames.bind(syncer);
      syncer.profileNames = () => {
        profileQueries += 1;
        return origProfileNames();
      };
      const enriched = await syncer.enrichNames();
      assert.equal(enriched.resolved, 2);
      assert.equal(profileQueries, 1, 'enrichNames 应仅查询一次 profileNames()');
    } finally {
      store.close();
    }
    console.log('PASS  [H3/L2] Syncer complete=1 跳过向上历史翻页 & enrichNames 去 N+1');
  }

  // ================================================================ M1: updateConfig 校验失败返回外层 ok: false
  {
    const store = await openStore(join(workDir, 'routes-m1.db'));
    try {
      const config = resolveConfig({});
      const logger = { info() {}, warn() {}, error() {} };
      const dispatch = createApi({ config, store, logger });
      const bad = await dispatch({ op: 'updateConfig', args: { values: { mcpPort: 'not-a-number' } } });
      assert.equal(bad.ok, false, 'updateConfig 校验失败必须返回外层 ok: false');
      assert.ok(String(bad.error || '').includes('MCP 端口'));
      const halfModel = await dispatch({ op: 'updateConfig', args: { values: { llmProvider: 'deepseek', llmModel: '' } } });
      assert.equal(halfModel.ok, false, '只填 llmProvider 不填 llmModel 必须返回外层 ok: false');
    } finally {
      store.close();
    }
    console.log('PASS  [M1] updateConfig 校验失败外层 ok: false');
  }

  // ================================================================ M4: mentionedOf 不把消息体本身当作 @对象
  {
    const cardMsg = { messageUId: 'u-card', messageType: 'CardMessage', conversationType: 0, targetId: 't-demo', content: { type: 1, userId: 'u_owner', name: '演示名片' } };
    assert.deepEqual(mentionedOf(cardMsg, cardMsg.content), { userIds: [], all: false }, '普通消息含 type:1/userId 不应误判为 @');
    const realAll = { content: { mentionedInfo: { type: 1 } } };
    assert.deepEqual(mentionedOf(realAll, realAll.content), { userIds: [], all: true }, '标准 mentionedInfo.type=1 应识别为 @所有人');
    const realUsers = { content: { mentionInfo: { userIdList: ['u_a', 'u_b'] } } };
    assert.deepEqual(mentionedOf(realUsers, realUsers.content), { userIds: ['u_a', 'u_b'], all: false });
    const norm = normalizeMessage(cardMsg);
    assert.equal(norm.conversationType, 1, 'conversationType=0 应与 conversationId 统一兜底为 1');
    assert.equal(norm.conversationId, '1_t-demo');
    console.log('PASS  [M4] mentionedOf 精准解析与 conversationType 归一化');
  }

  // ================================================================ M5: Sender.deliver 内存 in-flight 并发锁
  {
    const store = await openStore(join(workDir, 'sender-m5.db'));
    try {
      let sendCount = 0;
      const bridge = {
        async sendMessage() {
          sendCount += 1;
          await new Promise((r) => setTimeout(r, 60));
          return { ok: true, messageUId: `m-${sendCount}`, messageId: sendCount };
        }
      };
      const sender = new Sender({ bridge, store, config: {}, logger: { info() {}, warn() {}, error() {} } });
      const payload = { conversationType: 3, targetId: 'grp-1', conversationId: '3_grp-1', text: '并发测试回复', kind: 'manual' };
      const [r1, r2] = await Promise.all([sender.deliver(payload), sender.deliver(payload)]);
      assert.equal(sendCount, 1, '并发发送相同内容时底层 sendMessage 只能调用 1 次');
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, false);
      assert.equal(r2.code, 'IN_FLIGHT');
    } finally {
      store.close();
    }
    console.log('PASS  [M5] Sender.deliver 内存 inFlight 并发锁');
  }

  // ================================================================ L1: SQLite busy_timeout 与嵌套 SAVEPOINT 事务
  {
    const store = await openStore(join(workDir, 'db-l1.db'));
    try {
      const timeoutRow = store.get('PRAGMA busy_timeout');
      const timeoutVal = Number(timeoutRow && (timeoutRow.timeout ?? Object.values(timeoutRow)[0]));
      assert.equal(timeoutVal, 5000, 'busy_timeout 应为 5000ms');

      store.transaction(() => {
        store.run("INSERT INTO settings (key, value) VALUES ('outer_k', '1')");
        store.transaction(() => {
          store.run("INSERT INTO settings (key, value) VALUES ('inner_ok', '2')");
        });
        let innerCaught = false;
        try {
          store.transaction(() => {
            store.run("INSERT INTO settings (key, value) VALUES ('inner_rollback', '3')");
            throw new Error('rollback inner');
          });
        } catch {
          innerCaught = true;
        }
        assert.equal(innerCaught, true);
      });
      assert.equal(store.get("SELECT value FROM settings WHERE key = 'outer_k'")?.value, '1');
      assert.equal(store.get("SELECT value FROM settings WHERE key = 'inner_ok'")?.value, '2');
      assert.equal(store.get("SELECT value FROM settings WHERE key = 'inner_rollback'"), undefined);
    } finally {
      store.close();
    }
    console.log('PASS  [L1] SQLite busy_timeout 与嵌套 SAVEPOINT 事务');
  }

  // ================================================================ 静态契约校验：H4/M2/M3/M6/M7/H5/H7/M11
  {
    const mainIdx = readFileSync(join(repoRoot, 'electron/main/index.ts'), 'utf8');
    assert.ok(mainIdx.includes('if (gotLock)'), 'H4: app.whenReady 必须包裹在 if (gotLock) 中');
    assert.ok(mainIdx.includes('.catch((error)'), 'M3: app.whenReady 必须带 .catch()');
    assert.ok(mainIdx.includes("mainWindow.on('closed'"), 'M3: mainWindow 必须监听 closed 置空');

    const oaWidget = readFileSync(join(repoRoot, 'electron/main/oa-widget.ts'), 'utf8');
    assert.ok(oaWidget.includes('if (this.runtime.config?.oaWidgetEnabled !== true)'), 'M7: setMode 必须先校验 oaWidgetEnabled');

    const llmSrc = readFileSync(join(repoRoot, 'electron/main/deepseek-llm.ts'), 'utf8');
    assert.ok(llmSrc.includes('if (request.signal?.aborted)'), 'M6: 必须先判断外部主动取消再报超时');

    const wbStore = readFileSync(join(repoRoot, 'src/stores/workbenchStore.ts'), 'utf8');
    assert.ok(wbStore.includes('detailReqSeq'), 'H5: workbenchStore 必须维护 detailReqSeq 防止竞态');
    assert.ok(wbStore.includes('detail.todo?.id !== todoId'), 'H5: sendDraft 必须强校验 detail.todo.id === todoId');

    const mainTsx = readFileSync(join(repoRoot, 'src/main.tsx'), 'utf8');
    assert.ok(mainTsx.includes('<ErrorBoundary'), 'H7: 渲染进程入口必须挂载 ErrorBoundary');

    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    assert.ok(pkg.scripts.typecheck.includes('tsconfig.node.json') && pkg.scripts.typecheck.includes('tsconfig.web.json'), 'M11: typecheck 必须检查 node 和 web 两份 tsconfig');
    console.log('PASS  [H4/H5/H7/M2/M3/M6/M7/M11] 主进程与前端安全/竞态契约校验');
  }

  // ================================================================ 二轮 #1: forceDryRun 在真实模式下必须强制演练
  {
    const store = await openStore(join(workDir, 'auto-dryrun.db'));
    try {
      const now = Date.now();
      let liveCalled = false;
      const config = resolveConfig({
        oaWidgetEnabled: true,
        oaAutoHandleEnabled: true,
        oaAutoHandleDryRun: false
      });
      store.run(
        `INSERT INTO oa_messages (message_guid, type_guid, type_name, title, content_html, content_text, from_user, send_time, send_time_raw, is_read, link_url, content_hash, template_key, raw_json, synced_at, updated_at)
         VALUES ('g-force-dry', 't1', '任务提醒', '【任务接收确认】演示任务', '', '请确认接收任务', '系统', ?, '', 0, 'https://oa.example.com/t/1', 'h1', '', '', ?, ?)`,
        now, now, now
      );
      store.run(
        `INSERT INTO oa_verdicts (message_guid, priority, category, followup_status, reason, ddl_at, source, confidence, updated_at)
         VALUES ('g-force-dry', 'P1', 'todo', 'new', '', 0, 'rule', 1, ?)`,
        now
      );
      store.run(
        "INSERT INTO settings (key, value) VALUES ('oaVerdictMeta', ?)",
        JSON.stringify({ 'g-force-dry': { autoHandleCandidate: 'task_confirm' } })
      );
      const handler = new OaAutoHandler({
        store,
        config,
        logger: { info() {}, warn() {}, error() {} },
        executor: async () => {
          liveCalled = true;
          return { ok: true };
        }
      });
      const res = await handler.run({ messageGuid: 'g-force-dry', forceDryRun: true });
      assert.equal(res.dryRun, true, 'forceDryRun=true 时即使配置关闭 dry-run 也必须强制 dryRun=true');
      assert.equal(liveCalled, false, 'forceDryRun=true 绝不能调用真实 executor');
      assert.equal(res.logs[0]?.status, 'dry_run_matched');
    } finally {
      store.close();
    }
    console.log('PASS  [二轮 #1] forceDryRun 强制演练不触发真实提交');
  }

  // ================================================================ 二轮 #2 & #3: 项目名归一 ID + pinned 最高优先级不被覆盖
  {
    const store = await openStore(join(workDir, 'proj-pinned.db'));
    try {
      const now = Date.now();
      const projects = [
        { id: 'proj-alpha', name: '示例项目甲', aliases: ['甲项目'], keywords: ['ALPHA'], members: [{ name: '王工' }] },
        { id: 'proj-beta', name: '示例项目乙', aliases: ['乙项目'], keywords: ['BETA'], members: [] }
      ];
      const config = resolveConfig({ projects });
      const logger = { info() {}, warn() {}, error() {} };
      const syncer = { myUserId: () => 'u_me' };
      const items = new ItemEngine({ store, config, llm: null, logger, syncer });
      const todoEngine = new TodoEngine({ store, config, llm: null, logger, syncer, items });
      const runner = new CaseRunner({ store, config, llm: null, logger, syncer });

      // 1) LLM 返回项目显示名时，createTodo 必须归一化为 project.id 落库
      store.run(
        `INSERT INTO conversations (id, conversation_type, target_id, title, unread, is_top, notification_status, last_msg_time, updated_at, pinned_project_id)
         VALUES ('3_grp_norm', 3, 'grp_norm', '普通测试群', 0, 0, 0, ?, ?, '')`,
        now, now
      );
      const convNorm = store.get("SELECT * FROM conversations WHERE id = '3_grp_norm'");
      const created = items.createTodo(
        {
          conversation: convNorm,
          message: { uid: 'm-norm-1', text: '页面报错排查', sentTime: now, senderId: 'u_other', senderName: '赵工' },
          classified: { level: 'direct', quiet: false },
          route: { priority: 'normal' },
          project: null,
          projectSource: '',
          contextMessages: []
        },
        { title: '页面报错排查', summary: '测试', project: '示例项目乙', category: 'bug', priority: 'normal', requestIndex: 0 },
        0.9
      );
      const todoNorm = store.get('SELECT project_id, project_source FROM todos WHERE id = ?', created.id);
      assert.equal(todoNorm.project_id, 'proj-beta', '模型返回的项目显示名应归一为 project.id 落库');
      // 历史按项目名存储的记录也能被 todoEngine.list 按 id 筛到
      store.run("UPDATE todos SET project_id = '示例项目乙' WHERE id = ?", created.id);
      const filtered = todoEngine.list({ project: 'proj-beta', group: 'active' });
      assert.ok(filtered.some((x) => x.id === created.id), '按 project.id 筛选应兼容历史按项目名落库的记录');

      // 2) 会话固定绑定 pinned_project_id 时，backfillProjectByPeople 绝不能覆盖为 member，CaseRunner 也应最高优先取 pinned
      store.run(
        `INSERT INTO conversations (id, conversation_type, target_id, title, unread, is_top, notification_status, last_msg_time, updated_at, pinned_project_id)
         VALUES ('3_grp_pin', 3, 'grp_pin', '固定绑定测试群', 0, 0, 0, ?, ?, 'proj-beta')`,
        now, now
      );
      store.run(
        `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction, message_type, content_raw, content_text, sent_time, is_read, raw_json, synced_at)
         VALUES ('m-pin-1', 1, '3_grp_pin', 'u_wang', '王工', 2, 'TextMessage', '{}', '请帮忙看一下接口', ?, 1, '{}', ?)`,
        now, now
      );
      const convPin = store.get("SELECT * FROM conversations WHERE id = '3_grp_pin'");
      const pinnedCreated = items.createTodo(
        {
          conversation: convPin,
          message: { uid: 'm-pin-1', text: '请帮忙看一下接口', sentTime: now, senderId: 'u_wang', senderName: '王工' },
          classified: { level: 'direct', quiet: false },
          route: { priority: 'normal' },
          project: projects[1],
          projectSource: 'pinned',
          contextMessages: []
        },
        { title: '接口排查', summary: '测试', project: '示例项目甲', category: 'bug', priority: 'normal', requestIndex: 0 },
        0.9
      );
      const pinRowBefore = store.get('SELECT project_id, project_source FROM todos WHERE id = ?', pinnedCreated.id);
      assert.equal(pinRowBefore.project_id, 'proj-beta', 'pinned 锁定项目不得被模型覆盖');
      assert.equal(pinRowBefore.project_source, 'pinned');
      items.backfillProjectByPeople({ limit: 50 });
      const pinRowAfter = store.get('SELECT project_id, project_source FROM todos WHERE id = ?', pinnedCreated.id);
      assert.equal(pinRowAfter.project_id, 'proj-beta', 'backfillProjectByPeople 不得覆盖 pinned 绑定');
      assert.equal(pinRowAfter.project_source, 'pinned');
      const resolved = runner.resolveProjectFor({ conversation: convPin, text: 'ALPHA 报错', todoRow: pinRowAfter });
      assert.equal(resolved.project?.id, 'proj-beta', 'CaseRunner.resolveProjectFor 必须以 pinned 为最高优先级');
      assert.equal(resolved.source, 'pinned');
    } finally {
      store.close();
    }
    console.log('PASS  [二轮 #2/#3] 项目名归一 ID 兼容历史数据 & pinned 绑定最高优先级保护');
  }

  // ================================================================ 二轮 #6 & #7 & #4/#5/#8/#9/#10/#11 契约校验
  {
    const store = await openStore(join(workDir, 'routes-inv.db'));
    try {
      const customDir = join(workDir, 'custom-data');
      const config = resolveConfig({ dataDir: customDir });
      const logger = { info() {}, warn() {}, error() {} };
      const dispatch = createApi({
        config,
        store,
        logger,
        bridge: { ping: async () => ({ ok: true }) },
        patchStatus: async () => ({ ok: true }),
        todo: { counts: () => ({}), running: false },
        syncer: { status: () => ({ running: false }), messageCount: () => 0, lastSyncAt: 0, myUserId: () => 'u_me' },
        llm: { selection: () => ({}), available: () => true }
      });
      const st = await dispatch({ op: 'status' });
      assert.equal(st.ok, true);
      assert.equal(st.data.paths.dataDir, customDir, 'status.paths.dataDir 应尊重 config.dataDir');

      // #7: Investigator.dispose() 中止全部 running aborts
      const inv = new Investigator({ store, config, llm: null, logger, caseRunner: null, sender: null });
      const ctrl = new AbortController();
      inv.aborts.set('case-demo-1', ctrl);
      inv.dispose();
      assert.equal(ctrl.signal.aborted, true, 'Investigator.dispose() 必须中止运行中的 AbortController');
      assert.equal(inv.aborts.size, 0);
      assert.equal(inv.cancelled.has('case-demo-1'), true);
    } finally {
      store.close();
    }

    const wbStoreSrc = readFileSync(join(repoRoot, 'src/stores/workbenchStore.ts'), 'utf8');
    assert.ok(wbStoreSrc.includes('stoppingInvestigation'), '#4: stopInvestigation 应使用独立状态位不受 busyOp=investigate 阻塞');
    assert.ok(wbStoreSrc.includes('listReqSeq'), '#11-a: loadList 应带请求序号守卫');

    const oaViewSrc = readFileSync(join(repoRoot, 'src/features/oa/OaView.tsx'), 'utf8');
    assert.ok(oaViewSrc.includes('if (oa.loading) return'), '#11-c: OaView 加载中不得清空 nav:openOa 选中的消息');

    const ideSrc = readFileSync(join(repoRoot, 'electron/main/ide-opener.ts'), 'utf8');
    assert.ok(ideSrc.includes('resolveAgentCwd') && ideSrc.includes("child.on('error'"), '#5: ide-opener 应纳入 agentCwd 并监听子进程 error');

    const claudeSrc = readFileSync(join(repoRoot, 'core/engines/claude-code.js'), 'utf8');
    assert.ok(claudeSrc.includes('_wakeNext'), '#8: Gate 唤醒后取消应接力唤醒下一个等待者');

    console.log('PASS  [二轮 #4/#5/#6/#7/#8/#9/#10/#11] 路由数据目录、子进程中止与前后端契约校验');
  }

  console.log('\nAll bugfix regression checks passed!');
} finally {
  try {
    rmSync(workDir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup EPERM on Windows */
  }
}
