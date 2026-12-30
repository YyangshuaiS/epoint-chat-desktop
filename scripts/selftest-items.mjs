/**
 * 事项引擎自检夹具（重设计 13.1 / 13.2 的自动化部分）。
 *
 * 用临时库 + 受控 mock 模型跑一遍关键路径：
 *   同群补充合并、同群独立请求并存、免打扰矩阵、关键词误判、重复分析、
 *   历史过期、回复后进入等待、完成后可恢复。
 *
 * 运行：node scripts/selftest-items.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { openStore } from '../core/store/db.js';
import { ItemEngine, synthesizeFallbackTodo } from '../core/engine/item-engine.js';
import { TodoEngine } from '../core/engine/todo.js';
import { matchSuppression, mentionsMe } from '../core/engine/rules.js';

const dir = mkdtempSync(join(tmpdir(), 'epcp-items-'));
const store = await openStore(join(dir, 'test.db'));
const myUserId = 'u_me';
store.run("INSERT INTO settings (key, value) VALUES ('myUserId', ?)", myUserId);
store.run("INSERT INTO settings (key, value) VALUES ('selfName', ?)", '张工');

const config = {
  projects: [{ id: 'demo-a', name: '示例项目 A', aliases: ['示例项目 A'], keywords: ['DEMOA001'] }],
  historyWeakHours: 24,
  historyDirectHours: 72,
  idleExpireDays: 7,
  privateUnreadDelayMin: 15,
  privateReplyDelayMin: 30,
  llmBatchSize: 8
};

/** 受控模型：按文本标记决定决策，方便断言。 */
const llm = {
  calls: 0,
  async completeJson({ prompt }) {
    this.calls += 1;
    const start = prompt.indexOf('[');
    const payload = JSON.parse(prompt.slice(start));
    return payload.map((item, index) => {
      const text = String(item.message.text || '');
      const first = item.candidates && item.candidates[0];
      if (text.includes('[merge]') && first) {
        return { index, decision: 'merge', todoId: first.id, confidence: 0.9 };
      }
      if (text.includes('[resolved]') && first) {
        return { index, decision: 'resolved', todoId: first.id, confidence: 0.9 };
      }
      if (text.includes('[noaction]')) {
        return { index, decision: 'no_action', confidence: 0.9 };
      }
      return {
        index,
        decision: 'new',
        title: text.replace(/\[[a-z]+\]/gi, '').trim().slice(0, 20),
        summary: text.slice(0, 80),
        category: 'bug',
        priority: 'normal',
        confidence: 0.85,
        requestIndex: 0
      };
    });
  }
};

const logger = { info() {}, warn: (...args) => console.log('[warn]', ...args), error: (...args) => console.log('[error]', ...args) };
const syncer = { myUserId: () => myUserId };
const items = new ItemEngine({ store, config, llm, logger, syncer });
const todos = new TodoEngine({ store, config, llm, logger, syncer, items });

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`}`);
}

function addConversation({ id, type, title, notificationStatus = 0, unread = 0 }) {
  const [t, targetId] = id.split('_');
  store.run(
    `INSERT INTO conversations (id, conversation_type, target_id, title, unread, is_top, notification_status,
       last_msg_time, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    id, Number(t), targetId, title, unread, notificationStatus, Date.now(), Date.now()
  );
}

/** 一轮完整的队列消费：登记 + 分析（相当于一次 todo.scan）。 */
async function drain() {
  const queued = items.enqueue({ limit: 400 });
  const analyzed = await items.analyze({ limit: 40 });
  return Object.assign({ queued: queued.queued, late: queued.late }, analyzed);
}

let seq = 0;
function addMessage({ conversationId, text, sentTime, direction = 0, senderName = '李工', mentionedIds = '', mentionedAll = 0 }) {
  const uid = `msg-${++seq}`;
  store.run(
    `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction,
       message_type, content_raw, content_text, sent_time, is_read, raw_json, mentioned_ids, mentioned_all, refer_user_id, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, 'TextMessage', '{}', ?, ?, 1, '{}', ?, ?, '', ?)`,
    uid, seq, conversationId, `u_${seq}`, senderName, direction, text, sentTime, mentionedIds, mentionedAll, Date.now()
  );
  return uid;
}

const now = Date.now();
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// ---- 1. 普通群 @我：直接找我，建卡 ----
addConversation({ id: '3_g1', title: '示例项目 A项目组' });
addMessage({
  conversationId: '3_g1',
  text: '@张工 上传附件报 500，看一下',
  sentTime: now - 1 * HOUR,
  mentionedIds: myUserId
});

let result = await drain();
check('普通群@我创建 1 张卡', result.created, 1);
let card = todos.list({ status: 'open' })[0];
check('责任级别为直接找我', card && card.responsibility, 'direct');
check('卡片带来源消息数', card && card.messageCount, 1);

// ---- 2. 同一问题的补充消息：并入原卡 ----
addMessage({ conversationId: '3_g1', text: '[merge] 补充截图和页面地址', sentTime: now - 50 * 60000 });
addMessage({ conversationId: '3_g1', text: '[merge] 还是同一个页面，点保存就报错', sentTime: now - 40 * 60000 });
addMessage({ conversationId: '3_g1', text: '[merge] 报错原文：NullPointerException', sentTime: now - 30 * 60000 });
result = await drain();
check('补充消息不新建卡', result.created, 0);
check('补充消息合并 3 条', result.merged, 3);
let open = todos.list({ status: 'open' });
check('同群仍然只有 1 张活跃卡', open.length, 1);
check('时间线累计 4 条有序记录', open[0].messageCount, 4);
const detail = todos.open(open[0].id);
check('详情消息按 sent_time 升序', detail.messages.map((m) => m.sentTime).sort((a, b) => a - b).join(','), detail.messages.map((m) => m.sentTime).join(','));

// ---- 3. 同群独立请求：允许并存 ----
addMessage({ conversationId: '3_g1', text: '[new] 示例项目 B标段登录一直转圈，麻烦看下', sentTime: now - 20 * 60000 });
result = await drain();
check('独立请求新建第 2 张卡', result.created, 1);
check('同群两张活跃卡并存', todos.list({ status: 'open' }).length, 2);

// ---- 4. 免打扰群 @我：仍然建卡，只降提醒 ----
addConversation({ id: '3_g2', title: '运维值班群', notificationStatus: 1 });
addMessage({ conversationId: '3_g2', text: '@张工 麻烦确认下这个配置', sentTime: now - 10 * 60000, mentionedIds: myUserId });
result = await drain();
check('免打扰群@我仍然建卡', result.created, 1);
const quietCard = todos.list({ status: 'open' }).find((item) => item.conversationId === '3_g2');
check('卡片标记免打扰', quietCard && quietCard.quiet, true);

// ---- 5. 免打扰群普通求助：只进关注摘要 ----
addMessage({ conversationId: '3_g2', text: '这个接口好像有点慢，有人知道怎么回事吗？', sentTime: now - 5 * 60000 });
result = await drain();
check('免打扰群普通求助不建卡', result.created, 0);
check('进入关注摘要', result.attention, 1);
const attention = todos.attention({});
check('关注摘要按会话聚合', attention.length, 1);

// ---- 6. 普通群里只有关键词、没有请求上下文：不建卡 ----
addConversation({ id: '3_g3', title: '技术交流群' });
addMessage({ conversationId: '3_g3', text: '今天讨论接口和 500 报错的处理规范', sentTime: now - 8 * 60000 });
result = await drain();
check('无请求上下文的关键词不建卡', result.created, 0);

// ---- 7. 重复分析：同一消息不重复建卡 ----
const before = todos.list({ status: 'all' }).length;
const again = items.enqueue({ limit: 200 });
check('已分析消息不重新入队', again.queued, 0);
result = await drain();
check('重复分析不新增卡', todos.list({ status: 'all' }).length, before);

// ---- 8. 迟到 8 天的消息：只记过期 ----
addMessage({ conversationId: '3_g3', text: '@张工 请问这个单子怎么走流程', sentTime: now - 8 * DAY, mentionedIds: myUserId });
result = await drain();
check('超历史窗口不建卡', result.created, 0);
check('记为过期', result.late, 1);

// ---- 9. 我在面板发送后：事项进入等待，对方回复后唤醒 ----
const target = todos.list({ status: 'open', sort: 'recent' })[0];
todos.updateStatus(target.id, 'waiting', { by: 'test' });
check('手动进入等待', todos.get(target.id).status, 'waiting');
addMessage({ conversationId: target.conversationId, text: '[merge] 我又试了下，还是有同样的问题', sentTime: now - 1 * 60000 });
result = await drain();
check('对方回复唤醒同一事项', todos.get(target.id).status, 'open');
check('没有为回复新建卡', result.created, 0);

// ---- 10. 过期与恢复 ----
store.run("UPDATE todos SET last_activity_at = ? WHERE id = ?", now - 9 * DAY, target.id);
const expired = items.expire({ now });
check('长期无活动自动过期', expired.expired >= 1, true);
check('过期后状态为 expired', todos.get(target.id).status, 'expired');
todos.restore(target.id);
check('恢复回到待处理', todos.get(target.id).status, 'open');
check('恢复不写抑制规则', todos.listSuppressions().length, 0);

// ---- 11. 完成与稍后 ----
todos.complete(target.id);
check('完成后状态为 done', todos.get(target.id).status, 'done');
todos.restore(target.id);
todos.snooze(target.id, { minutes: 30 });
check('稍后状态为 snoozed', todos.get(target.id).status, 'snoozed');
store.run("UPDATE todos SET snoozed_until = ? WHERE id = ?", Date.now() - 1000, target.id);
todos.list({ status: 'open' });
check('到点后自动回到待处理', todos.get(target.id).status, 'open');

// ---- 12. 候选事项数量与队列顺序 ----
const queue = todos.list({ status: 'open' });
check('队列按责任与等待时长排序', queue[0].responsibility, 'direct');
check('计数接口可用', typeof todos.counts().open, 'number');


// ---- 13. 私聊/群组分类与单事项快捷忽略 ----
addConversation({ id: '1_private', title: '张三' });
addMessage({ conversationId: '1_private', text: '麻烦帮我看下这个样式问题', sentTime: now - 2 * HOUR });
addConversation({ id: '3_quick', title: '示例项目 B档案沟通群' });
addMessage({ conversationId: '3_quick', text: '@张工 上传电子件的 SQL 麻烦看下', sentTime: now - 2 * HOUR, mentionedIds: myUserId });
result = await drain();
const privateCard = todos.list({ status: 'all' }).find((item) => item.conversationId === '1_private');
const quickCard = todos.list({ status: 'all' }).find((item) => item.conversationId === '3_quick');
check('私聊夹具已生成事项', Boolean(privateCard), true);
check('群组快捷忽略夹具已生成事项', Boolean(quickCard), true);

const dismissed = todos.dismiss(quickCard.id, { scope: 'todo', days: 0, reason: '列表快捷忽略' });
check('快捷忽略只更新当前事项状态', dismissed.todo.status, 'dismissed');
check('快捷忽略记录单事项范围', dismissed.suppression.scope, 'todo');
check('忽略规则显示事项与来源名', todos.listSuppressions().find((item) => item.id === dismissed.suppression.id).targetLabel.includes('示例项目 B档案沟通群'), true);
const quickRule = store.get('SELECT * FROM todo_suppressions WHERE id = ?', dismissed.suppression.id);
check('单事项规则按 todoId 匹配', Boolean(matchSuppression([quickRule], { conversationId: quickCard.conversationId, todoId: quickCard.id })), true);
check('单事项规则不按 conversationId 误匹配', matchSuppression([quickRule], { conversationId: quickCard.id, todoId: 'another-todo' }), null);

addMessage({ conversationId: '3_quick', text: '[new] 另一个独立问题，请帮忙确认', sentTime: now - 30 * 60000, mentionedIds: myUserId });
result = await drain();
check('忽略当前事项不屏蔽同群新事项', result.created, 1);

todos.restore(quickCard.id);
check('撤销后当前事项恢复待处理', todos.get(quickCard.id).status, 'open');
check('撤销后清理单事项忽略规则', todos.listSuppressions().some((item) => item.id === dismissed.suppression.id), false);
const dismissedAgain = todos.dismiss(quickCard.id, { scope: 'todo', days: 0, reason: '测试规则页恢复' });
todos.deleteSuppression(dismissedAgain.suppression.id);
check('从忽略规则撤销会恢复对应事项', todos.get(quickCard.id).status, 'open');

const privateOnly = todos.list({ status: 'all', conversationType: 1 });
const groupOnly = todos.list({ status: 'all', conversationType: 3 });
check('私聊分类有数据且类型全部正确', privateOnly.length > 0 && privateOnly.every((item) => Number(item.conversationType) === 1), true);
check('群组分类有数据且类型全部正确', groupOnly.length > 0 && groupOnly.every((item) => Number(item.conversationType) === 3), true);

// ---- 14. 建卡时保留同会话历史上下文（页面地址不能丢） ----
addConversation({ id: '3_ctx', title: '示例项目 A客服交流群' });
const historyUid = addMessage({
  conversationId: '3_ctx',
  text: '申请发票页面不显示信用代码，页面地址 https://ggzy.example/fapiao/SanFangKaiPiao',
  sentTime: now - 12 * 60000,
  senderName: '陆洁'
});
addMessage({
  conversationId: '3_ctx',
  text: '[图片](https://im.example/screenshot1.png)',
  sentTime: now - 11 * 60000,
  senderName: '陆洁'
});
addMessage({
  conversationId: '3_ctx',
  text: '[图片](https://im.example/screenshot2.png)',
  sentTime: now - 10.5 * 60000,
  senderName: '陆洁'
});
addMessage({
  conversationId: '3_ctx',
  text: '@张工 刘远洋请看下这个申请发票问题',
  sentTime: now - 10 * 60000,
  senderName: '刘远洋',
  mentionedIds: myUserId
});
result = await drain();
const contextCard = todos.list({ status: 'all' }).find((item) => item.conversationId === '3_ctx');
check('历史上下文夹具已建卡', Boolean(contextCard), true);
const contextDetail = todos.open(contextCard.id);
check('建卡时挂入历史上下文消息', contextDetail.messages.some((message) => message.uid === historyUid), true);
check('关键消息保留页面地址', contextDetail.keyMessages.some((message) => message.text.includes('https://ggzy.example/fapiao')), true);
check('历史上下文不计入来源消息数', todos.get(contextCard.id).messageCount, 1);
store.run("DELETE FROM todo_messages WHERE todo_id = ? AND relation = 'context'", contextCard.id);
check('模拟旧卡缺少历史上下文', todos.open(contextCard.id).messages.length, 1);
const backfilled = items.backfillContext();
check('旧卡补齐历史上下文', todos.open(contextCard.id).messages.some((message) => message.text.includes('https://ggzy.example/fapiao')), true);
check('上下文补齐有实际写入', backfilled.linked > 0, true);
check('上下文补齐可重复执行', items.backfillContext().linked, 0);

// ---- 15. 纯 @我 / 极短指代语 / 装饰符通知的降级兜底与模型恢复自动精炼 ----
check(
  '引用原文里的 @我 不应被文本兜底误判为新消息 @我',
  mentionsMe(
    { text: '[引用 李万庆: @张工 帮忙配个处理人] 忽略，走另一个菜单', mentioned: { userIds: [], all: false } },
    { myUserId, selfNames: ['张工'] }
  ),
  false
);

const mentionOnlySynth = synthesizeFallbackTodo({
  message: {
    uid: 'u-at-1',
    senderId: 'u_li',
    senderName: '李万庆',
    text: '@张工 @陈超(交易上海分公司) ',
    sentTime: now - 10 * 60000
  },
  conversation: { id: '3_at', title: '淮安项目保障群', conversation_type: 3 },
  contextMessages: [
    {
      message_uid: 'u-at-0',
      sender_id: 'u_li',
      sender_name: '李万庆',
      direction: 0,
      message_type: 'ImageMessage',
      text: '[图片](https://im.example/1.png)',
      sent_time: now - 10 * 60000 - 11000
    },
    {
      message_uid: 'u-at-2',
      sender_id: 'u_li',
      sender_name: '李万庆',
      direction: 0,
      message_type: 'TextMessage',
      text: '麻烦点一下更新流程',
      sent_time: now - 10 * 60000 + 6000
    }
  ]
});
check('纯 @我 兜底标题提取紧邻诉求而非显示 @我', mentionOnlySynth.title, '麻烦点一下更新流程');
check('纯 @我 兜底摘要包含发送人与截图提示', mentionOnlySynth.summary.includes('李万庆@我') && mentionOnlySynth.summary.includes('附截图'), true);

const deicticSynth = synthesizeFallbackTodo({
  message: {
    uid: 'u-deictic-2',
    senderId: 'u_chen',
    senderName: '陈超(交易上海分公司)',
    text: '这个看下',
    sentTime: now - 8 * 60000
  },
  conversation: { id: '1_chen', title: '陈超(交易上海分公司)', conversation_type: 1 },
  contextMessages: [
    {
      message_uid: 'u-deictic-1',
      sender_id: 'u_chen',
      sender_name: '陈超(交易上海分公司)',
      direction: 0,
      message_type: 'TextMessage',
      text: '@幸运骑士\u2005@包子\u2005场地预约已经完成审核，但是没推到苏采云，请核实',
      sent_time: now - 8 * 60000 - 5000
    }
  ]
});
check('极短指代语兜底融合紧邻上下文正文', deicticSynth.title.includes('场地预约已经完成审核'), true);

const decoratedSynth = synthesizeFallbackTodo({
  message: {
    uid: 'u-dec-1',
    senderId: 'bot_dev',
    senderName: '应用集成开发平台',
    text: '======测试应用批量重启结果通知=====\n2026年12月18日，公司总部下发安全整改。\n您负责的应用中存在1个重启失败',
    sentTime: now - 6 * 60000
  },
  conversation: { id: '1_bot', title: '应用集成开发平台', conversation_type: 1 },
  contextMessages: []
});
check('装饰符通知标题去掉等号分隔符', decoratedSynth.title, '测试应用批量重启结果通知');
check('装饰符通知摘要不重复标题且无标点拼接冲突', decoratedSynth.summary.startsWith('2026年12月18日') && !decoratedSynth.summary.includes('。；'), true);

// 模拟模型短暂故障 -> 规则兜底落库 -> 本地修复 + 模型恢复自动精炼
addConversation({ id: '3_degraded', title: '示例项目 A保障群' });
const degSender = 'u_deg_sender';
store.run(
  `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction,
     message_type, content_raw, content_text, sent_time, is_read, raw_json, mentioned_ids, mentioned_all, refer_user_id, synced_at)
   VALUES ('deg-img', 9001, '3_degraded', ?, '王工', 0, 'ImageMessage', '{}', '[图片](https://im.example/x.png)', ?, 1, '{}', '', 0, '', ?)`,
  degSender, now - 5 * 60000 - 10000, Date.now()
);
store.run(
  `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction,
     message_type, content_raw, content_text, sent_time, is_read, raw_json, mentioned_ids, mentioned_all, refer_user_id, synced_at)
   VALUES ('deg-at', 9002, '3_degraded', ?, '王工', 0, 'TextMessage', '{}', '@张工 ', ?, 1, '{}', ?, 0, '', ?)`,
  degSender, now - 5 * 60000, myUserId, Date.now()
);
store.run(
  `INSERT INTO messages (message_uid, message_id, conversation_id, sender_id, sender_name, direction,
     message_type, content_raw, content_text, sent_time, is_read, raw_json, mentioned_ids, mentioned_all, refer_user_id, synced_at)
   VALUES ('deg-body', 9003, '3_degraded', ?, '王工', 0, 'TextMessage', '{}', '请帮忙把测试环境审批流点一下', ?, 1, '{}', '', 0, '', ?)`,
  degSender, now - 5 * 60000 + 5000, Date.now()
);

const origCompleteJson = llm.completeJson.bind(llm);
llm.completeJson = async () => {
  throw new Error('fetch failed');
};
const degradedRes = await drain();
check('模型离线时纯 @我 直接找我仍建兜底卡', degradedRes.created, 1);
const degCard = todos.list({ status: 'open' }).find((item) => item.conversationId === '3_degraded');
check('兜底卡标记为 degraded 待精炼', degCard && degCard.analysisStatus, 'degraded');
check('兜底卡标题已自动补全具体诉求', degCard && degCard.title, '请帮忙把测试环境审批流点一下');
check('decorate 补齐 projectName 与 sourceCount', typeof degCard.sourceCount === 'number' && degCard.projectName === '示例项目 A', true);

// 模拟存量旧兜底卡被错误写成 "@张工 "，验证 repairDegradedTodos 零模型修复
store.run("UPDATE todos SET title = '@张工 ', summary = '@张工 ', analysis_status = 'idle' WHERE id = ?", degCard.id);
const repaired = items.repairDegradedTodos();
check('repairDegradedTodos 修复存量 @我 兜底卡', repaired.repaired >= 1, true);
const afterRepair = todos.get(degCard.id);
check('修复后标题不再是 @我', afterRepair.title, '请帮忙把测试环境审批流点一下');
check('修复后标记 degraded 等模型恢复', afterRepair.analysisStatus, 'degraded');

// 模型恢复后，下一轮 drain 自动精炼降级卡并切回 idle
llm.completeJson = async ({ prompt }) => {
  const start = prompt.indexOf('[');
  const payload = JSON.parse(prompt.slice(start));
  return payload.map((item, index) => ({
    index,
    decision: 'new',
    title: '点选测试环境审批流程',
    summary: '王工@我并附截图，请帮忙点一下测试环境审批流。',
    category: 'ops',
    priority: 'normal',
    confidence: 0.88,
    requestIndex: 0
  }));
};
const upgradedRes = await drain();
check('模型恢复后自动精炼降级卡', upgradedRes.upgraded, 1);
const afterUpgrade = todos.get(degCard.id);
check('精炼后标题更新为 AI 标题', afterUpgrade.title, '点选测试环境审批流程');
check('精炼后类别更新为 ops 且状态回到 idle', afterUpgrade.category === 'ops' && afterUpgrade.analysisStatus === 'idle', true);
llm.completeJson = origCompleteJson;

// ---- 16. 私聊祈使句/陈述句派活识别 + 旧版误判迁移 + recent 排序 ----
addConversation({ id: '1_wei', title: '魏爱文' });
addMessage({ conversationId: '1_wei', text: '写sql', sentTime: now - 2 * HOUR, senderName: '魏爱文' });
addMessage({ conversationId: '1_wei', text: '查土地和产权的 交易数据的', sentTime: now - 2 * HOUR + 1000, senderName: '魏爱文' });
addMessage({ conversationId: '1_wei', text: '哈哈哈好的', sentTime: now - 2 * HOUR + 2000, senderName: '魏爱文' });
result = await drain();
const weiSqlTodo = todos.list({ status: 'open' }).find((item) => item.conversationId === '1_wei');
check('私聊陈述句/祈使句派活（写sql/查数据）能正常建卡', Boolean(weiSqlTodo), true);
const chatRow = store.get("SELECT decision, responsibility FROM message_analysis ma JOIN messages m ON m.message_uid = ma.message_uid WHERE m.conversation_id = '1_wei' AND m.content_text = '哈哈哈好的'");
check('私聊纯寒暄（哈哈哈好的）仍判为 discussion/attention', chatRow && chatRow.decision === 'attention' && chatRow.responsibility === 'discussion', true);

// 模拟旧版 items-v3 误判的私聊工作消息，验证 requeueUpgradedPrivateMessages 幂等捞回
addConversation({ id: '1_wei_old', title: '老私聊' });
const oldWorkUid = addMessage({ conversationId: '1_wei_old', text: '你写我那个sql', sentTime: now - 1 * HOUR, senderName: '魏爱文' });
const oldChatUid = addMessage({ conversationId: '1_wei_old', text: '哦哦哦', sentTime: now - 1 * HOUR + 1000, senderName: '魏爱文' });
store.run(
  `INSERT INTO message_analysis (message_uid, conversation_id, decision, responsibility, analyzed_at, error, created_at, generator_version)
   VALUES (?, '1_wei_old', 'attention', 'discussion', ?, '仅讨论，保留消息即可', ?, 'items-v3')`,
  oldWorkUid, now, now
);
store.run(
  `INSERT INTO message_analysis (message_uid, conversation_id, decision, responsibility, analyzed_at, error, created_at, generator_version)
   VALUES (?, '1_wei_old', 'attention', 'discussion', ?, '仅讨论，保留消息即可', ?, 'items-v3')`,
  oldChatUid, now, now
);
const mig1 = items.requeueUpgradedPrivateMessages();
check('旧版误判私聊工作消息被重新入队', mig1.requeued, 1);
const mig2 = items.requeueUpgradedPrivateMessages();
check('旧版迁移幂等不重复入队', mig2.requeued, 0);
const oldChatAfter = store.get('SELECT decision FROM message_analysis WHERE message_uid = ?', oldChatUid);
check('旧版纯寒暄不误入队', oldChatAfter && oldChatAfter.decision, 'attention');
const afterMigScan = await todos.scan({ immediate: true });
check('捞回的旧版私聊工作消息成功建卡', afterMigScan.created, 1);

// 验证 recent 排序：置顶 > 最新活跃倒序
const recentBeforePin = todos.list({ status: 'open', sort: 'recent' });
check(
  'recent 排序默认按最新活跃时间倒序',
  recentBeforePin.length >= 2 && recentBeforePin[0].lastActivityAt >= recentBeforePin[1].lastActivityAt,
  true
);
const oldestOpen = recentBeforePin[recentBeforePin.length - 1];
store.run('UPDATE todos SET is_pinned = 1 WHERE id = ?', oldestOpen.id);
const recentAfterPin = todos.list({ status: 'open', sort: 'recent' });
check('recent 排序下置顶事项优先于非置顶', recentAfterPin[0].id, oldestOpen.id);

// ---- 17. decide 分块刷新候选 + fallback 同会话连发防碎卡 + upgradeDegraded 链式合并 ----
addConversation({ id: '1_burst', title: '连发测试' });
addMessage({ conversationId: '1_burst', text: '写sql查询数据A', sentTime: now - 5 * 60000, senderName: '连发测试' });
addMessage({ conversationId: '1_burst', text: '查土地和产权的 交易数据的B', sentTime: now - 5 * 60000 + 2000, senderName: '连发测试' });
addMessage({ conversationId: '1_burst', text: '统计字段包含出让面积和挂牌金额C', sentTime: now - 5 * 60000 + 4000, senderName: '连发测试' });
const savedLlm = llm.completeJson;
llm.completeJson = async () => {
  throw new Error('DeepSeek 返回空内容（finish_reason=length）');
};
const burstFallback = await todos.scan({ immediate: true });
check('模型失败兜底时连发 3 条只建 1 张卡', burstFallback.created, 1);
check('模型失败兜底时其余 2 条自动归并', burstFallback.merged, 2);
check('连发会话只有 1 张活跃降级卡', todos.list({ status: 'open' }).filter((x) => x.conversationId === '1_burst').length, 1);
llm.completeJson = savedLlm;

// 链式合并：A -> B -> C，其中 B 先被合入 C，随后 A 指向 B 时应自动追踪到存活的 C
addConversation({ id: '1_chain', title: '链式合并测试' });
const uidC = addMessage({ conversationId: '1_chain', text: '查土地和产权数据', sentTime: now - 30 * 60000, senderName: '链式合并测试' });
const uidB = addMessage({ conversationId: '1_chain', text: '写sql', sentTime: now - 29 * 60000, senderName: '链式合并测试' });
const uidA = addMessage({ conversationId: '1_chain', text: '国土 select a from t', sentTime: now - 28 * 60000, senderName: '链式合并测试' });
const mkDeg = (id, uid, title, t) => {
  store.run(
    `INSERT INTO todos (id, conversation_id, title, summary, project_id, category, priority, status, ask, confidence,
       source_msg_uids, created_at, updated_at, topic_key, responsibility, first_source_at, last_activity_at,
       needs_action_since, analysis_status, version, notification_status, last_message_uid, anchor_message_uid, request_index)
     VALUES (?, '1_chain', ?, ?, '', 'other', 'normal', 'open', '', 0.4, ?, ?, ?, ?, 'direct', ?, ?, ?, 'degraded', 1, 0, ?, ?, 0)`,
    id, title, title, JSON.stringify([uid]), t, t, `deg:${id}`, t, t, t, uid, uid
  );
  store.run(
    "INSERT OR REPLACE INTO message_analysis (message_uid, conversation_id, decision, todo_id, responsibility, analyzed_at, created_at, generator_version) VALUES (?, '1_chain', 'created', ?, 'direct', ?, ?, 'items-v4')",
    uid, id, t, t
  );
};
mkDeg('todo-chain-c', uidC, '查土地和产权数据', now - 30 * 60000);
mkDeg('todo-chain-b', uidB, '写sql', now - 29 * 60000);
mkDeg('todo-chain-a', uidA, '国土', now - 28 * 60000);
// 让 B 先合并进 C，A 在同批或后批里仍指向 B
store.run("UPDATE todos SET analysis_status = 'idle' WHERE id = 'todo-chain-c'");
llm.completeJson = async ({ prompt }) => {
  const payload = JSON.parse(prompt.slice(prompt.indexOf('[')));
  return payload.map((item, idx) => {
    const text = String(item.message.text || '');
    if (text.includes('写sql')) return { index: idx, decision: 'merge', todoId: 'todo-chain-c', confidence: 0.9 };
    if (text.includes('国土')) return { index: idx, decision: 'merge', todoId: 'todo-chain-b', confidence: 0.9 };
    return { index: idx, decision: 'new', title: text.slice(0, 16), summary: text, category: 'other', priority: 'normal', confidence: 0.9 };
  });
};
// 让 B 排在 A 前面被处理（last_activity_at 降序：把 B 调得比 A 新一点以确保同批 B 先合并进 C）
store.run('UPDATE todos SET last_activity_at = ? WHERE id = ?', now - 27 * 60000, 'todo-chain-b');
await items.upgradeDegraded({ limit: 10 });
const chainOpen = todos.list({ status: 'open' }).filter((x) => x.conversationId === '1_chain');
const chainARow = store.get('SELECT status, merged_into FROM todos WHERE id = ?', 'todo-chain-a');
check('链式合并 A->B->C 后仅保留 1 张存活卡 C', chainOpen.length === 1 && chainOpen[0].id === 'todo-chain-c', true);
check('链式合并把 A 正确归并到最终目标 C', chainARow && chainARow.merged_into === 'todo-chain-c' && chainARow.status === 'done', true);
llm.completeJson = savedLlm;

// 验证 decide 按小块分批调用并跨块刷新候选
const savedBatchSize = config.llmBatchSize;
config.llmBatchSize = 2;
addConversation({ id: '1_chunk', title: '分块测试' });
addMessage({ conversationId: '1_chunk', text: '写sql统计1', sentTime: now - 2 * 60000, senderName: '分块测试' });
addMessage({ conversationId: '1_chunk', text: '[merge] 写sql统计2', sentTime: now - 2 * 60000 + 1000, senderName: '分块测试' });
addMessage({ conversationId: '1_chunk', text: '[merge] 写sql统计3', sentTime: now - 2 * 60000 + 2000, senderName: '分块测试' });
const callsBeforeChunk = llm.calls;
const chunkRes = await todos.scan({ immediate: true });
check('3 条消息在 batchSize=2 时拆为 2 次模型调用', llm.calls - callsBeforeChunk, 2);
check('跨块刷新候选后第 3 条直接合并进第 1 块建出的卡', chunkRes.merged >= 1, true);
config.llmBatchSize = savedBatchSize;

console.log(`\n共 ${failures} 项失败`);
store.close();
rmSync(dir, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
