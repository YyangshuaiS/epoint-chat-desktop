/**
 * M4 + M6 自测：持久化提醒调度器、白名单自动办理框架与 M3 复核边界修复。
 *
 * 覆盖：
 * - M3 边界修复：消息变为已读后 oaVerdictMeta 的 autoHandleCandidate 被清理；
 *               ignored 后 rescue 重建 oa_schedules pending 日程
 * - M4 调度器：到期触发并标记 fired（不重复触发）；重启/休眠补发一次；
 *             勿扰时段（含跨午夜 22:00–08:00）暂缓提醒，出勿扰后补发；
 *             已完成/忽略消息自动取消日程；P0 首次通知不重复；
 *             持久化日程查询；bulkCleanup 三种批量归档模式
 * - M6 自动办理：默认关闭直接跳过；开启后默认 dry-run 只记 oa_auto_logs 不真提交；
 *              高风险流程（审批/资金/人事/发文）无条件硬拒绝；
 *              超过每日上限停止处理；页面指纹不符/网络异常/无执行器时中止并降级 P1 人工待办；
 *              AI 无法触发自动办理；可选白名单条件过滤
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../core/store/db.js';
import { resolveConfig } from '../core/config.js';
import { OaService } from '../core/oa/service.js';
import { MockOaAdapter } from '../core/oa/mock-adapter.js';
import { OaScheduler, isDndTime } from '../core/oa/scheduler.js';
import {
  OaAutoHandler,
  HIGH_RISK_PATTERNS,
  matchHighRisk,
  TASK_CONFIRM_FINGERPRINT,
  TASK_CONFIRM_PLUGIN,
  TASK_CONFIRM_SELECTORS,
  planTaskConfirmSteps,
  buildTaskConfirmPageScript
} from '../core/oa/auto-handler.js';

const workDir = mkdtempSync(join(tmpdir(), 'epcp-oa-m4m6-'));
const logger = {
  warnings: [],
  info() {},
  warn(...args) {
    this.warnings.push(args.map((a) => String(a)).join(' '));
  },
  error(...args) {
    this.warnings.push(args.map((a) => String(a)).join(' '));
  }
};

function isoTime(ts) {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
}

function insertMessage(
  store,
  {
    guid,
    title,
    content = '',
    from = '发件人',
    typeName = '系统提醒',
    typeGuid = 'type-sys-remind',
    isRead = false,
    sendTime = Date.now(),
    linkUrl = ''
  }
) {
  store.run(
    `INSERT INTO oa_messages (
      message_guid, type_guid, type_name, title, content_html, content_text,
      from_user, send_time, send_time_raw, is_read, link_url,
      content_hash, template_key, raw_json, synced_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    guid,
    typeGuid,
    typeName,
    title,
    content,
    content,
    from,
    sendTime,
    '',
    isRead ? 1 : 0,
    linkUrl,
    `hash-${guid}`,
    '',
    '',
    sendTime,
    sendTime
  );
}

function insertVerdict(
  store,
  {
    guid,
    priority = 'P1',
    followupStatus = 'new',
    ddlAt = 0,
    reason = '',
    category = 'remind',
    source = 'rule',
    actionSummary = ''
  }
) {
  store.run(
    `INSERT INTO oa_verdicts (
      message_guid, priority, category, reason, ddl_at, action_summary,
      confidence, source, followup_status, merged_key, analyzed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    guid,
    priority,
    category,
    reason,
    ddlAt,
    actionSummary,
    0.9,
    source,
    followupStatus,
    '',
    Date.now(),
    Date.now()
  );
}

function insertSchedule(
  store,
  { id, guid, triggerAt, kind = 'ddl_1h', status = 'pending', firedAt = 0, createdAt = Date.now() }
) {
  store.run(
    `INSERT INTO oa_schedules (id, message_guid, trigger_at, kind, status, fired_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    guid,
    triggerAt,
    kind,
    status,
    firedAt,
    createdAt
  );
}

try {
  // ================================================================ M3 边界修复
  {
    const store = await openStore(join(workDir, 'm3-fix.db'));
    const clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const config = resolveConfig({ oaUseMock: true, oaWidgetEnabled: true });
    const fixtures = [
      {
        messageguid: 'm3-fix-confirm',
        typeguid: 'type-task-remind',
        typeName: '任务提醒',
        title: '【任务接收确认】请确认接收开发任务',
        messagecontent: '<p>项目组指派任务 #2048，请点击确认接收。</p>',
        fromusername: '任务管理平台',
        sendtime: isoTime(clock - 3600 * 1000),
        status: 0,
        linkurl: 'https://oa.example.com/task/confirm?guid=m3-fix-confirm'
      },
      {
        messageguid: 'm3-fix-meeting',
        typeguid: 'type-sys-remind',
        typeName: '系统提醒',
        title: '会议提醒：明天 14:00 季度评审会',
        messagecontent: '<p>请准时参会。</p>',
        fromusername: '会议系统',
        sendtime: isoTime(clock - 3600 * 1000),
        status: 0,
        linkurl: 'https://oa.example.com/meeting/1'
      }
    ];
    const adapter = new MockOaAdapter(fixtures);
    const oa = new OaService({ store, config, bridge: null, adapter, logger, now: () => clock });

    await oa.syncOnce();
    await oa.triage({ limit: 20 });
    assert.equal(oa.readVerdictMeta()['m3-fix-confirm'].autoHandleCandidate, 'task_confirm');

    // 1) 消息变为已读后重新研判：oaVerdictMeta 中旧候选标记必须被清理
    adapter.fixtures = fixtures.map((m) => (m.messageguid === 'm3-fix-confirm' ? { ...m, status: 1 } : m));
    const syncRes = await oa.syncOnce();
    assert.equal(syncRes.updated, 1, 'is_read 变化应触发更新');
    const triAgain = await oa.triage({ limit: 20 });
    assert.equal(triAgain.processed, 1, '内容哈希变化后应重新研判');
    const meta = oa.readVerdictMeta();
    assert.equal(meta['m3-fix-confirm'], undefined, '变为已读后必须删除 oaVerdictMeta 旧记录');
    const listItem = oa.listMessages({ keyword: '任务接收确认' }).items.find((x) => x.messageGuid === 'm3-fix-confirm');
    assert.ok(listItem);
    assert.equal(listItem.autoHandleCandidate, undefined, '列表不应再展示残留自动办理候选标');

    // 2) ignored 取消日程后，rescue 恢复跟进应重建 pending 日程
    const beforeSched = store.get("SELECT * FROM oa_schedules WHERE message_guid = 'm3-fix-meeting'");
    assert.ok(beforeSched, '含未来 ddl 的提醒应已写入日程');
    assert.equal(beforeSched.status, 'pending');
    const ignored = oa.updateVerdict({ messageGuid: 'm3-fix-meeting', action: 'ignored' });
    assert.equal(ignored.verdict.followupStatus, 'ignored');
    const cancelled = store.get("SELECT * FROM oa_schedules WHERE message_guid = 'm3-fix-meeting'");
    assert.equal(cancelled.status, 'cancelled', 'ignored 后 pending 日程应取消');
    const rescued = oa.updateVerdict({ messageGuid: 'm3-fix-meeting', action: 'rescue' });
    assert.equal(rescued.verdict.followupStatus, 'tracking');
    const rebuilt = store.get("SELECT * FROM oa_schedules WHERE message_guid = 'm3-fix-meeting'");
    assert.equal(rebuilt.status, 'pending', 'rescue 后应重建 pending 日程');
    assert.ok(Number(rebuilt.trigger_at) > clock, '重建的 trigger_at 应在未来');
    assert.equal(Number(rebuilt.fired_at), 0);

    // tracking / setPriority 同样应重建被取消的日程
    oa.updateVerdict({ messageGuid: 'm3-fix-meeting', action: 'ignored' });
    assert.equal(store.get("SELECT status FROM oa_schedules WHERE message_guid = 'm3-fix-meeting'").status, 'cancelled');
    oa.updateVerdict({ messageGuid: 'm3-fix-meeting', action: 'setPriority', priority: 'P0' });
    const rebuilt2 = store.get("SELECT * FROM oa_schedules WHERE message_guid = 'm3-fix-meeting'");
    assert.equal(rebuilt2.status, 'pending', 'setPriority 非 filtered 后应重建 pending 日程');

    store.close();
  }

  // ================================================================ M4 调度器：到期/去重/取消/P0
  {
    const store = await openStore(join(workDir, 'm4-tick.db'));
    const clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const config = resolveConfig({ oaWidgetEnabled: true, oaUseMock: true, oaDndEnabled: false });
    const events = [];
    const emit = (type, payload) => events.push({ type, payload });

    insertMessage(store, { guid: 'm4-due', title: '周会提醒：提交汇报材料', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'm4-due', priority: 'P1', followupStatus: 'tracking', ddlAt: clock + 1800e3 });
    insertSchedule(store, { id: 'sched-m4-due', guid: 'm4-due', triggerAt: clock - 1000 });

    insertMessage(store, { guid: 'm4-ignored', title: '已忽略提醒', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'm4-ignored', priority: 'P1', followupStatus: 'ignored', ddlAt: clock + 1800e3 });
    insertSchedule(store, { id: 'sched-m4-ignored', guid: 'm4-ignored', triggerAt: clock - 1000 });

    insertMessage(store, { guid: 'm4-done', title: '已完成提醒', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'm4-done', priority: 'P1', followupStatus: 'done', ddlAt: clock + 1800e3 });
    insertSchedule(store, { id: 'sched-m4-done', guid: 'm4-done', triggerAt: clock - 1000 });

    insertMessage(store, { guid: 'm4-archived', title: '已归档提醒', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'm4-archived', priority: 'P2', followupStatus: 'archived', ddlAt: clock + 1800e3 });
    insertSchedule(store, { id: 'sched-m4-archived', guid: 'm4-archived', triggerAt: clock - 1000 });

    insertMessage(store, { guid: 'm4-p0', title: '【特大异常】核心库即将爆满', sendTime: clock - 600e3 });
    insertVerdict(store, { guid: 'm4-p0', priority: 'P0', followupStatus: 'new', ddlAt: 0, reason: '严重告警' });

    const scheduler = new OaScheduler({ store, config, logger, emit, now: () => clock });
    const first = scheduler.tick();
    assert.equal(first.skipped, false);
    assert.equal(first.fired, 1, '到期提醒应触发一次');
    assert.equal(first.cancelled, 3, 'done/ignored/archived 的 pending 日程应自动取消');
    assert.equal(first.p0Alerts, 1, '未读 P0 首次应触发一次弹窗事件');

    // 核对 oa:remind 事件字段
    const remind = events.find((e) => e.type === 'oa:remind');
    assert.ok(remind);
    assert.equal(remind.payload.messageGuid, 'm4-due');
    assert.equal(remind.payload.title, '周会提醒：提交汇报材料');
    assert.equal(remind.payload.priority, 'P1');
    assert.equal(remind.payload.ddlAt, clock + 1800e3);
    assert.equal(remind.payload.kind, 'ddl_1h');

    // 核对 oa:p0_alert 事件字段
    const p0Alert = events.find((e) => e.type === 'oa:p0_alert');
    assert.ok(p0Alert);
    assert.equal(p0Alert.payload.messageGuid, 'm4-p0');
    assert.equal(p0Alert.payload.priority, 'P0');
    assert.equal(p0Alert.payload.kind, 'p0_alert');

    // 核对数据库状态：fired 记录 fired_at；终态记录 cancelled
    const dueRow = store.get("SELECT * FROM oa_schedules WHERE id = 'sched-m4-due'");
    assert.equal(dueRow.status, 'fired');
    assert.equal(Number(dueRow.fired_at), clock);
    for (const id of ['sched-m4-ignored', 'sched-m4-done', 'sched-m4-archived']) {
      assert.equal(store.get('SELECT status FROM oa_schedules WHERE id = ?', id).status, 'cancelled');
    }

    // 再次 tick：绝不重复触发 / 重复弹窗
    events.length = 0;
    const second = scheduler.tick();
    assert.equal(second.fired, 0, '已 fired 的日程不得重复触发');
    assert.equal(second.cancelled, 0);
    assert.equal(second.p0Alerts, 0, '已通知的 P0 不得重复弹窗');
    assert.equal(events.length, 0);

    // 日程查询
    const pending = scheduler.listSchedules({ status: 'pending' });
    assert.equal(pending.total, 0);
    const fired = scheduler.listSchedules({ status: 'fired' });
    assert.equal(fired.total, 1);
    assert.equal(fired.items[0].messageGuid, 'm4-due');
    assert.equal(fired.items[0].title, '周会提醒：提交汇报材料');

    store.close();
  }

  // ================================================================ M4 调度器：重启/休眠补发 + 勿扰时段
  {
    // 纯函数勿扰边界：跨午夜 22:00–08:00
    const at = (h, m = 0) => new Date(2026, 11, 18, h, m, 0).getTime();
    const opts = { enabled: true, start: '22:00', end: '08:00' };
    assert.equal(isDndTime(at(21, 59), opts), false);
    assert.equal(isDndTime(at(22, 0), opts), true);
    assert.equal(isDndTime(at(23, 30), opts), true);
    assert.equal(isDndTime(at(0, 0), opts), true);
    assert.equal(isDndTime(at(7, 59), opts), true);
    assert.equal(isDndTime(at(8, 0), opts), false);
    assert.equal(isDndTime(at(13, 0), { enabled: true, start: '12:00', end: '14:00' }), true);
    assert.equal(isDndTime(at(14, 0), { enabled: true, start: '12:00', end: '14:00' }), false);
    assert.equal(isDndTime(at(23, 30), { ...opts, enabled: false }), false);

    const dbFile = join(workDir, 'm4-restart.db');
    const clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const config = resolveConfig({ oaWidgetEnabled: true, oaUseMock: true, oaDndEnabled: false });
    let store = await openStore(dbFile);
    insertMessage(store, { guid: 'm4-sleep', title: '休眠期间错过的日程', sendTime: clock - 6 * 3600e3 });
    insertVerdict(store, { guid: 'm4-sleep', priority: 'P1', followupStatus: 'tracking', ddlAt: clock + 2 * 3600e3 });
    // trigger_at 远早于当前时间，模拟系统休眠/重启错过触发点
    insertSchedule(store, { id: 'sched-m4-sleep', guid: 'm4-sleep', triggerAt: clock - 3 * 3600e3 });
    store.close();

    // 模拟重启：重新打开同一 SQLite 文件并新建调度器实例
    store = await openStore(dbFile);
    const events = [];
    const emit = (type, payload) => events.push({ type, payload });
    const restarted = new OaScheduler({ store, config, logger, emit, now: () => clock });
    const catchUp = restarted.tick();
    assert.equal(catchUp.fired, 1, '重启后应补发一次错过的提醒');
    assert.equal(events.filter((e) => e.type === 'oa:remind').length, 1);
    assert.equal(store.get("SELECT status FROM oa_schedules WHERE id = 'sched-m4-sleep'").status, 'fired');
    const again = restarted.tick();
    assert.equal(again.fired, 0, '补发后不得重复触发');

    // 勿扰时段：跨午夜 22:00–08:00 暂缓提醒与 P0 弹窗，不标记 fired
    config.oaDndEnabled = true;
    config.oaDndStart = '22:00';
    config.oaDndEnd = '08:00';
    const dndClock = new Date(2026, 11, 18, 23, 30, 0).getTime();
    insertMessage(store, { guid: 'm4-dnd', title: '勿扰期间的会议提醒', sendTime: dndClock - 3600e3 });
    insertVerdict(store, { guid: 'm4-dnd', priority: 'P1', followupStatus: 'tracking', ddlAt: dndClock + 2 * 3600e3 });
    insertSchedule(store, { id: 'sched-m4-dnd', guid: 'm4-dnd', triggerAt: dndClock - 1000 });
    insertMessage(store, { guid: 'm4-dnd-p0', title: '【严重】勿扰期间 P0 告警', sendTime: dndClock - 600e3 });
    insertVerdict(store, { guid: 'm4-dnd-p0', priority: 'P0', followupStatus: 'new', ddlAt: 0 });

    const dndEvents = [];
    let current = dndClock;
    const dndScheduler = new OaScheduler({
      store,
      config,
      logger,
      emit: (type, payload) => dndEvents.push({ type, payload }),
      now: () => current
    });
    const inDnd = dndScheduler.tick();
    assert.equal(inDnd.skipped, true);
    assert.equal(inDnd.reason, 'dnd');
    assert.equal(inDnd.fired, 0);
    assert.equal(inDnd.p0Alerts, 0);
    assert.equal(dndEvents.length, 0, '勿扰时段不应弹窗');
    assert.equal(store.get("SELECT status FROM oa_schedules WHERE id = 'sched-m4-dnd'").status, 'pending', '勿扰期间保持 pending');

    // 次日 07:59 仍处于跨午夜勿扰时段
    current = new Date(2026, 11, 19, 7, 59, 0).getTime();
    assert.equal(dndScheduler.tick().skipped, true);
    assert.equal(store.get("SELECT status FROM oa_schedules WHERE id = 'sched-m4-dnd'").status, 'pending');

    // 08:01 离开勿扰：补发一次提醒与 P0 弹窗
    current = new Date(2026, 11, 19, 8, 1, 0).getTime();
    const afterDnd = dndScheduler.tick();
    assert.equal(afterDnd.skipped, false);
    assert.equal(afterDnd.fired, 1, '离开勿扰后应补发一次');
    assert.equal(afterDnd.p0Alerts, 1, '离开勿扰后应补发一次 P0 弹窗');
    assert.equal(dndEvents.filter((e) => e.type === 'oa:remind').length, 1);
    assert.equal(dndEvents.filter((e) => e.type === 'oa:p0_alert').length, 1);
    assert.equal(store.get("SELECT status FROM oa_schedules WHERE id = 'sched-m4-dnd'").status, 'fired');

    const repeat = dndScheduler.tick();
    assert.equal(repeat.fired, 0);
    assert.equal(repeat.p0Alerts, 0);

    store.close();
  }

  // ================================================================ M4 批量归并 / 一键清理
  {
    const store = await openStore(join(workDir, 'm4-cleanup.db'));
    const clock = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const config = resolveConfig({ oaWidgetEnabled: true, oaUseMock: true });
    const oa = new OaService({ store, config, bridge: null, adapter: new MockOaAdapter(), logger, now: () => clock });

    insertMessage(store, { guid: 'old-p2', title: '历史低优通知', sendTime: clock - 48 * 3600e3 });
    insertVerdict(store, { guid: 'old-p2', priority: 'P2', followupStatus: 'new', ddlAt: clock + 3600e3 });
    insertSchedule(store, { id: 'sched-old-p2', guid: 'old-p2', triggerAt: clock + 1800e3 });

    insertMessage(store, { guid: 'recent-p2', title: '刚到的 P2 通知', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'recent-p2', priority: 'P2', followupStatus: 'new' });

    insertMessage(store, { guid: 'old-p1', title: '历史 P1 待办', sendTime: clock - 48 * 3600e3 });
    insertVerdict(store, { guid: 'old-p1', priority: 'P1', followupStatus: 'new' });

    insertMessage(store, { guid: 'read-mail', title: '已读邮件', isRead: true, sendTime: clock - 48 * 3600e3 });
    insertVerdict(store, { guid: 'read-mail', priority: 'P1', followupStatus: 'tracking', category: 'mail' });

    insertMessage(store, { guid: 'bot-broadcast', title: '【系统检测】每日巡检播报', from: '系统机器人', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'bot-broadcast', priority: 'P2', followupStatus: 'tracking' });

    insertMessage(store, { guid: 'bot-p0', title: '【系统检测】严重告警', from: '系统机器人', sendTime: clock - 3600e3 });
    insertVerdict(store, { guid: 'bot-p0', priority: 'P0', followupStatus: 'new' });

    // 1) archive_old_p2：仅归档 24 小时前的 P2
    const r1 = oa.bulkCleanup({ mode: 'archive_old_p2', olderThanHours: 24 });
    assert.equal(r1.updated, 1);
    assert.deepEqual(r1.messageGuids, ['old-p2']);
    assert.equal(store.get("SELECT followup_status FROM oa_verdicts WHERE message_guid = 'old-p2'").followup_status, 'archived');
    assert.equal(store.get("SELECT status FROM oa_schedules WHERE id = 'sched-old-p2'").status, 'cancelled');
    assert.equal(store.get("SELECT followup_status FROM oa_verdicts WHERE message_guid = 'recent-p2'").followup_status, 'new');
    assert.equal(store.get("SELECT followup_status FROM oa_verdicts WHERE message_guid = 'old-p1'").followup_status, 'new');
    const auditRow = store.get("SELECT * FROM audit WHERE action = 'oa.bulkCleanup' ORDER BY created_at DESC LIMIT 1");
    assert.ok(auditRow, 'bulkCleanup 应写审计日志');

    // 2) archive_all_read：归档全部已读未终结消息
    const r2 = oa.bulkCleanup({ mode: 'archive_all_read' });
    assert.equal(r2.updated, 1);
    assert.deepEqual(r2.messageGuids, ['read-mail']);
    assert.equal(store.get("SELECT followup_status FROM oa_verdicts WHERE message_guid = 'read-mail'").followup_status, 'archived');

    // 3) mute_bot_broadcast：静音非 P0 系统机器人广播
    const r3 = oa.bulkCleanup({ mode: 'mute_bot_broadcast' });
    assert.equal(r3.updated, 1);
    assert.deepEqual(r3.messageGuids, ['bot-broadcast']);
    const muted = store.get("SELECT priority, followup_status FROM oa_verdicts WHERE message_guid = 'bot-broadcast'");
    assert.equal(muted.priority, 'filtered');
    assert.equal(muted.followup_status, 'filtered');
    assert.equal(store.get("SELECT priority FROM oa_verdicts WHERE message_guid = 'bot-p0'").priority, 'P0', 'P0 广播不得被静音');

    store.close();
  }

  // ================================================================ M6 默认关闭 / dry-run / AI 不触发
  {
    const store = await openStore(join(workDir, 'm6-basic.db'));
    const clock = Date.now();
    const fixtures = [
      {
        messageguid: 'm6-confirm',
        typeguid: 'type-task-remind',
        typeName: '任务提醒',
        title: '【任务接收确认】请确认接收开发任务',
        messagecontent: '<p>项目组指派任务 #4096，请点击确认接收。</p>',
        fromusername: '任务管理平台',
        sendtime: isoTime(clock - 3600e3),
        status: 0,
        linkurl: 'https://oa.example.com/task/confirm?guid=m6-confirm'
      },
      {
        messageguid: 'm6-ai-mail',
        typeguid: 'type-mail-notice',
        typeName: '邮件通知',
        title: '接口联调安排通知',
        messagecontent: '<p>请确认本周联调时间。</p>',
        fromusername: '李工',
        sendtime: isoTime(clock - 1800e3),
        status: 0,
        linkurl: 'https://oa.example.com/mail/1'
      }
    ];
    const mockLlm = {
      available: () => true,
      async complete() {
        // 模拟 AI 试图夹带自动办理字段，必须被白名单过滤
        return JSON.stringify({
          priority: 'P1',
          category: 'mail',
          reason: '需确认联调时间',
          ddlAt: 0,
          actionSummary: '确认联调时间',
          confidence: 0.88,
          autoHandleCandidate: 'task_confirm',
          action: 'submit',
          execute: true
        });
      }
    };
    const config = resolveConfig({ oaUseMock: true, oaWidgetEnabled: true });
    const adapter = new MockOaAdapter(fixtures);
    const oa = new OaService({ store, config, bridge: null, adapter, llm: mockLlm, logger, now: () => clock });

    await oa.syncOnce();
    const tri = await oa.triage({ limit: 20 });
    const byGuid = new Map(tri.items.map((v) => [v.messageGuid, v]));
    assert.equal(byGuid.get('m6-confirm').autoHandleCandidate, 'task_confirm');
    assert.equal(byGuid.get('m6-ai-mail').autoHandleCandidate, undefined, 'AI 不得产生自动办理候选');
    assert.equal(oa.readVerdictMeta()['m6-ai-mail'], undefined, 'AI 消息不得写入 oaVerdictMeta');

    // 1) 默认关闭：直接跳过，不写日志
    assert.equal(config.oaAutoHandleEnabled, false);
    assert.equal(config.oaAutoHandleDryRun, true);
    const disabled = await oa.runAutoHandle();
    assert.equal(disabled.skipped, true);
    assert.equal(disabled.reason, 'disabled');
    assert.equal(disabled.processed, 0);
    assert.equal(Number(store.get('SELECT COUNT(*) AS c FROM oa_auto_logs').c), 0);

    // 2) 开启总开关（默认仍是 dry-run）：只记录审计日志，不真提交
    config.oaAutoHandleEnabled = true;
    const dry = await oa.runAutoHandle();
    assert.equal(dry.skipped, false);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.processed, 1);
    assert.equal(dry.degraded, false);
    assert.equal(dry.logs.length, 1);
    assert.equal(dry.logs[0].messageGuid, 'm6-confirm');
    assert.equal(dry.logs[0].pluginId, 'task_confirm');
    assert.equal(dry.logs[0].mode, 'dry_run');
    assert.equal(dry.logs[0].status, 'dry_run_matched');
    assert.ok(dry.logs[0].reason.includes('dry-run'));
    assert.equal(dry.logs[0].linkUrl, 'https://oa.example.com/task/confirm?guid=m6-confirm');
    assert.equal(dry.logs[0].pageFingerprint, TASK_CONFIRM_FINGERPRINT);

    const logList = oa.listAutoLogs({});
    assert.equal(logList.total, 1);
    assert.equal(logList.items[0].status, 'dry_run_matched');
    assert.equal(logList.items[0].messageTitle, '【任务接收确认】请确认接收开发任务');

    // 原 OA 消息与研判保持不变，适配器未收到任何写/打开请求
    const msgRow = store.get("SELECT is_read FROM oa_messages WHERE message_guid = 'm6-confirm'");
    assert.equal(Number(msgRow.is_read), 0, 'dry-run 不得修改 OA 消息状态');
    const verdictRow = store.get("SELECT priority, followup_status FROM oa_verdicts WHERE message_guid = 'm6-confirm'");
    assert.equal(verdictRow.priority, 'P1');
    assert.equal(verdictRow.followup_status, 'new');
    assert.equal(adapter.openedUrls.length, 0, 'dry-run 不得发起任何外部写请求');

    // 3) AI 消息绝不被处理
    assert.equal(oa.listAutoLogs({ messageGuid: 'm6-ai-mail' }).total, 0);
    const secondRun = await oa.runAutoHandle();
    assert.equal(secondRun.processed, 0, '已演练消息不应重复处理');

    // 4) 白名单条件过滤：来源/标题不匹配时不命中
    assert.equal(TASK_CONFIRM_PLUGIN.match({ autoHandleCandidate: 'task_confirm', isRead: false, title: '【任务接收确认】', contentText: '', fromUser: '任务管理平台', typeName: '任务提醒' }, []), true);
    assert.equal(TASK_CONFIRM_PLUGIN.match({ autoHandleCandidate: 'task_confirm', isRead: false, title: '【任务接收确认】', contentText: '', fromUser: '任务管理平台', typeName: '任务提醒' }, [{ fromUser: '其他系统' }]), false);
    assert.equal(TASK_CONFIRM_PLUGIN.match({ autoHandleCandidate: 'task_confirm', isRead: false, title: '【任务接收确认】', contentText: '', fromUser: '任务管理平台', typeName: '任务提醒' }, [{ fromUser: '任务管理平台', titleKeyword: '接收确认' }]), true);

    store.close();
  }

  // ================================================================ M6 高风险硬拒绝
  {
    const store = await openStore(join(workDir, 'm6-risk.db'));
    const clock = Date.now();
    const config = resolveConfig({ oaUseMock: true, oaWidgetEnabled: true, oaAutoHandleEnabled: true });
    const oa = new OaService({ store, config, bridge: null, adapter: new MockOaAdapter([]), logger, now: () => clock });

    assert.ok(HIGH_RISK_PATTERNS.length >= 4, '高风险硬编码清单应覆盖四类');
    assert.equal(matchHighRisk('', '请点击确认接收'), null);

    const risky = [
      { guid: 'risk-approval', title: '关于项目验收审批通过的通知', content: '请确认接收。' },
      { guid: 'risk-finance', title: '【任务接收确认】付款申请', content: '报销金额 5000 元，待付款确认接收。' },
      { guid: 'risk-hr', title: '【任务接收确认】人事通知', content: '请确认聘用与调薪信息。' },
      { guid: 'risk-doc', title: '【任务接收确认】正式发文用印', content: '请对正式发文盖章后确认接收。' }
    ];
    const meta = {};
    for (const item of risky) {
      insertMessage(store, { guid: item.guid, title: item.title, content: item.content, sendTime: clock - 600e3 });
      insertVerdict(store, { guid: item.guid, priority: 'P1', followupStatus: 'new' });
      meta[item.guid] = { autoHandleCandidate: 'task_confirm' };
    }
    oa.writeSetting('oaVerdictMeta', JSON.stringify(meta));

    // 取消高风险关键词硬拦截后，含业务词（如支付/审批/合同）的开发任务接收确认可正常命中
    const res = await oa.runAutoHandle();
    assert.equal(res.skipped, false);
    assert.equal(res.processed, 4);
    assert.equal(res.logs.length, 4);
    for (const log of res.logs) {
      assert.equal(log.status, 'dry_run_matched', `${log.messageGuid} 应正常命中 dry_run_matched`);
    }
    assert.equal(oa.listAutoLogs({ status: 'dry_run_matched' }).total, 4);

    // 显式关闭 dry-run 后，真实执行器可执行并回写 is_read=1 / followup_status=done
    config.oaAutoHandleDryRun = false;
    const nextMeta = { 'risk-live-approval': { autoHandleCandidate: 'task_confirm' } };
    insertMessage(store, { guid: 'risk-live-approval', title: '【任务接收确认】支付接口优化', content: '请确认接收。', sendTime: clock - 300e3, linkUrl: 'https://oa.epoint.com.cn/OA9/task/confirm?taskguid=live-1' });
    insertVerdict(store, { guid: 'risk-live-approval', priority: 'P1', followupStatus: 'new' });
    oa.writeSetting('oaVerdictMeta', JSON.stringify(nextMeta));
    const liveRisk = await oa.runAutoHandle({ messageGuid: 'risk-live-approval' });
    assert.equal(liveRisk.processed, 1);
    assert.equal(liveRisk.logs[0].status, 'live_success');
    assert.equal(liveRisk.logs[0].mode, 'live');
    assert.equal(store.get("SELECT is_read FROM oa_messages WHERE message_guid = 'risk-live-approval'").is_read, 1);
    assert.equal(store.get("SELECT followup_status FROM oa_verdicts WHERE message_guid = 'risk-live-approval'").followup_status, 'done');

    // 分级高风险红线 1：task_confirm 遇到高风险流程类型（typeName 命中审批/报销/人事/发文）无条件硬拒绝
    insertMessage(store, {
      guid: 'risk-typename-approval',
      title: '【任务接收确认】请处理流程',
      content: '请确认接收。',
      typeName: '审批待办',
      sendTime: clock - 200e3
    });
    insertVerdict(store, { guid: 'risk-typename-approval', priority: 'P1', followupStatus: 'new' });
    oa.writeSetting('oaVerdictMeta', JSON.stringify({ 'risk-typename-approval': { autoHandleCandidate: 'task_confirm' } }));
    const blockedByType = await oa.runAutoHandle({ messageGuid: 'risk-typename-approval' });
    assert.equal(blockedByType.processed, 1);
    assert.equal(blockedByType.logs[0].status, 'rejected_high_risk', 'task_confirm 遇到高风险 typeName 必须硬拒绝');
    assert.equal(store.get("SELECT is_read FROM oa_messages WHERE message_guid = 'risk-typename-approval'").is_read, 0);

    // 分级高风险红线 2：非 task_confirm 插件遇到正文/标题含高风险词无条件硬拒绝且不执行
    let customExecuted = false;
    const customHandler = new OaAutoHandler({
      store,
      config,
      logger,
      now: () => clock,
      plugins: [
        {
          id: 'custom_ack',
          name: '测试自定义插件',
          candidateKey: 'custom_ack',
          expectedFingerprint: 'custom-fp',
          match: () => true,
          async executeDryRun() {
            customExecuted = true;
            return { ok: true, status: 'dry_run_matched', reason: 'should not run' };
          },
          async executeLive() {
            customExecuted = true;
            return { ok: true, status: 'live_success', reason: 'should not run' };
          }
        }
      ]
    });
    insertMessage(store, {
      guid: 'risk-custom-finance',
      title: '付款申请确认',
      content: '合同金额 10000 元，请付款。',
      typeName: '系统提醒',
      sendTime: clock - 100e3
    });
    insertVerdict(store, { guid: 'risk-custom-finance', priority: 'P1', followupStatus: 'new' });
    oa.writeSetting('oaVerdictMeta', JSON.stringify({ 'risk-custom-finance': { autoHandleCandidate: 'custom_ack' } }));
    const blockedCustom = await customHandler.run({ messageGuid: 'risk-custom-finance' });
    assert.equal(blockedCustom.processed, 1);
    assert.equal(blockedCustom.logs[0].status, 'rejected_high_risk', '非 task_confirm 插件遇到高风险文本必须硬拒绝');
    assert.equal(customExecuted, false, '高风险消息绝不能进入插件执行');

    store.close();
  }

  // ================================================================ M6 每日上限
  {
    const store = await openStore(join(workDir, 'm6-limit.db'));
    const clock = Date.now();
    const config = resolveConfig({
      oaUseMock: true,
      oaWidgetEnabled: true,
      oaAutoHandleEnabled: true,
      oaAutoHandleDailyLimit: 2
    });
    const oa = new OaService({ store, config, bridge: null, adapter: new MockOaAdapter([]), logger, now: () => clock });
    const meta = {};
    for (let i = 1; i <= 4; i += 1) {
      const guid = `limit-${i}`;
      insertMessage(store, { guid, title: `【任务接收确认】任务 ${i}`, content: '请点击确认接收任务。', sendTime: clock - 600e3 + i });
      insertVerdict(store, { guid, priority: 'P1', followupStatus: 'new' });
      meta[guid] = { autoHandleCandidate: 'task_confirm' };
    }
    oa.writeSetting('oaVerdictMeta', JSON.stringify(meta));

    const res = await oa.runAutoHandle();
    assert.equal(res.stoppedByDailyLimit, true, '超过每日上限应停止处理');
    assert.equal(res.processed, 2, '每日上限为 2 时最多处理 2 条');
    assert.equal(Number(store.get('SELECT COUNT(*) AS c FROM oa_auto_logs').c), 2);
    const loggedGuids = new Set(oa.listAutoLogs({}).items.map((l) => l.messageGuid));
    const untouched = Object.keys(meta).filter((g) => !loggedGuids.has(g));
    assert.equal(untouched.length, 2, '剩余消息不得被处理');

    store.close();
  }

  // ================================================================ M6 降级：指纹不符 / 网络异常 / 无执行器
  {
    const store = await openStore(join(workDir, 'm6-degrade.db'));
    const clock = Date.now();
    const config = resolveConfig({ oaUseMock: true, oaWidgetEnabled: true, oaAutoHandleEnabled: true });
    const oa = new OaService({ store, config, bridge: null, adapter: new MockOaAdapter([]), logger, now: () => clock });

    // 1) 页面指纹不符：中止 + 写 degraded 日志 + 降级 P1 人工待办
    insertMessage(store, { guid: 'fp-1', title: '【任务接收确认】请确认接收任务', content: '请点击确认接收。', sendTime: clock - 600e3 });
    insertVerdict(store, { guid: 'fp-1', priority: 'P1', followupStatus: 'new', reason: '未读任务接收确认：仅打标' });
    oa.writeSetting('oaVerdictMeta', JSON.stringify({ 'fp-1': { autoHandleCandidate: 'task_confirm' } }));

    const fpRes = await oa.runAutoHandle({ pageFingerprint: 'task-confirm-v2:page=task-confirm;fields=confirm-btn+reason' });
    assert.equal(fpRes.processed, 1);
    assert.equal(fpRes.degraded, true, '指纹不符应立即中止');
    const fpLog = fpRes.logs[0];
    assert.equal(fpLog.status, 'degraded');
    assert.equal(fpLog.mode, 'dry_run');
    assert.equal(fpLog.pageFingerprint, 'task-confirm-v2:page=task-confirm;fields=confirm-btn+reason');
    assert.ok(fpLog.reason.includes('指纹'));
    assert.ok(fpLog.reason.includes('降级'));
    const fpVerdict = store.get("SELECT * FROM oa_verdicts WHERE message_guid = 'fp-1'");
    assert.equal(fpVerdict.priority, 'P1', '降级后应为 P1 人工待办');
    assert.ok(fpVerdict.reason.includes('自动办理降级'), 'reason 应标明降级原因');
    assert.ok(fpVerdict.reason.includes('页面指纹校验失败'));
    assert.equal(oa.readVerdictMeta()['fp-1'], undefined, '降级后应清除自动办理候选标，避免重复触发');

    // 2) 网络/登录异常：中止 + degraded 日志 + 降级 P1
    insertMessage(store, { guid: 'net-1', title: '【任务接收确认】请确认接收任务', content: '请点击确认接收。', sendTime: clock - 500e3 });
    insertVerdict(store, { guid: 'net-1', priority: 'P1', followupStatus: 'new', reason: '未读任务接收确认：仅打标' });
    const netMeta = oa.readVerdictMeta();
    netMeta['net-1'] = { autoHandleCandidate: 'task_confirm' };
    oa.writeSetting('oaVerdictMeta', JSON.stringify(netMeta));
    const throwingHandler = new OaAutoHandler({
      store,
      config,
      logger,
      now: () => clock,
      plugins: [
        {
          id: 'task_confirm',
          name: '网络异常测试插件',
          candidateKey: 'task_confirm',
          expectedFingerprint: TASK_CONFIRM_FINGERPRINT,
          match: () => true,
          async executeDryRun() {
            throw new Error('网络异常：登录状态已失效');
          }
        }
      ]
    });
    const netRes = await throwingHandler.run({ messageGuid: 'net-1' });
    assert.equal(netRes.degraded, true);
    assert.equal(netRes.logs[0].status, 'degraded');
    assert.ok(netRes.logs[0].reason.includes('网络异常'));
    const netVerdict = store.get("SELECT * FROM oa_verdicts WHERE message_guid = 'net-1'");
    assert.equal(netVerdict.priority, 'P1');
    assert.ok(netVerdict.reason.includes('自动办理降级'));

    // 3) 显式关闭 dry-run 但未配置有效执行器：绝不真实提交，返回降级说明
    const liveStore = await openStore(join(workDir, 'm6-live.db'));
    const liveConfig = resolveConfig({
      oaUseMock: true,
      oaWidgetEnabled: true,
      oaAutoHandleEnabled: true,
      oaAutoHandleDryRun: false
    });
    assert.equal(liveConfig.oaAutoHandleDryRun, false);
    const liveOa = new OaService({ store: liveStore, config: liveConfig, bridge: null, adapter: new MockOaAdapter([]), logger, now: () => clock, autoExecutor: null });
    insertMessage(liveStore, { guid: 'live-1', title: '【任务接收确认】请确认接收任务', content: '请点击确认接收。', sendTime: clock - 600e3 });
    insertVerdict(liveStore, { guid: 'live-1', priority: 'P1', followupStatus: 'new', reason: '未读任务接收确认：仅打标' });
    liveOa.writeSetting('oaVerdictMeta', JSON.stringify({ 'live-1': { autoHandleCandidate: 'task_confirm' } }));
    const liveRes = await liveOa.runAutoHandle();
    assert.equal(liveRes.processed, 1);
    assert.equal(liveRes.dryRun, false);
    assert.equal(liveRes.degraded, true);
    assert.equal(liveRes.logs[0].mode, 'live');
    assert.equal(liveRes.logs[0].status, 'degraded');
    assert.ok(liveRes.logs[0].reason.includes('执行器') || liveRes.logs[0].reason.includes('dry-run'));
    assert.equal(liveOa.listAutoLogs({ status: 'live_success' }).total, 0, '未配置执行器不得真实提交');
    const liveVerdict = liveStore.get("SELECT * FROM oa_verdicts WHERE message_guid = 'live-1'");
    assert.equal(liveVerdict.priority, 'P1');
    assert.ok(liveVerdict.reason.includes('自动办理降级'));

    liveStore.close();
    store.close();
  }

  // ================================================================ M6 任务接收确认动作计划（设计评分 5 星 + 接收确认）
  {
    const withRating = planTaskConfirmSteps({
      taskStatus: '待接收',
      hasDesignRating: true,
      currentRating: 0,
      hasConfirmButton: true,
      hasUnknownRequiredFields: false
    });
    assert.equal(withRating.ok, true);
    assert.equal(withRating.steps.length, 2);
    assert.equal(withRating.steps[0].action, 'rate_design');
    assert.equal(withRating.steps[0].stars, 5);
    assert.equal(withRating.steps[1].action, 'click_confirm');

    const noRating = planTaskConfirmSteps({
      taskStatus: '待接收',
      hasDesignRating: false,
      hasConfirmButton: true,
      hasUnknownRequiredFields: false
    });
    assert.equal(noRating.ok, true);
    assert.equal(noRating.steps.length, 1);
    assert.equal(noRating.steps[0].action, 'click_confirm');

    const alreadyAccepted = planTaskConfirmSteps({ taskStatus: '已接收', hasConfirmButton: false });
    assert.equal(alreadyAccepted.ok, true);
    assert.equal(alreadyAccepted.skip, true);
    assert.equal(alreadyAccepted.steps.length, 0);

    const unknownField = planTaskConfirmSteps({
      taskStatus: '待接收',
      hasDesignRating: true,
      hasConfirmButton: true,
      hasUnknownRequiredFields: true
    });
    assert.equal(unknownField.ok, false);
    assert.ok(unknownField.degradeReason.includes('必填'));

    // 选择器与页面脚本校验
    assert.equal(TASK_CONFIRM_SELECTORS.confirmBtn, '#btnReceive');
    assert.equal(TASK_CONFIRM_SELECTORS.designScoreRow, '#divsjscore');
    assert.equal(TASK_CONFIRM_SELECTORS.designStarFifth, '#sjstar span[data-index="4"]');
    const dryScript = buildTaskConfirmPageScript({ dryRun: true });
    assert.ok(dryScript.includes('#btnReceive') && dryScript.includes('#divsjscore'));
    assert.ok(dryScript.includes("mode: 'dry_run'"));
    const liveScript = buildTaskConfirmPageScript({ dryRun: false });
    assert.ok(liveScript.indexOf('fifthStar.click()') < liveScript.indexOf('btn.click()'), '应先点设计评分 5 星再点接收确认');
  }

  console.log('[PASS] selftest-oa-m4-m6');
} finally {
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* Windows 下 SQLite 句柄释放可能略有延迟，临时目录清理失败不影响自测结果 */
  }
}
