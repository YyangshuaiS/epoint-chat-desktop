/**
 * 事项引擎（重设计 2026-12-01 第 4 / 5 / 6 / 7 章）。
 *
 * 职责：消费「未分析消息队列」，把一条消息判定为
 *   噪声 / 关注摘要 / 并入事项 / 新建事项 / 已解决 / 等待重试，
 * 并把判定结果以事务写入 todos、todo_messages、todo_events、message_analysis。
 *
 * 与旧扫描的关键差异：
 *   - 不再每轮重扫全部历史；定时器只处理 pending / waiting_retry 队列；
 *   - 每条消息只有一次自动分析终态（message_analysis 主键兜底）；
 *   - 事项身份由「锚点消息 + 请求序号」生成 topic_key，并发重复建卡被唯一索引拦下；
 *   - 免打扰只降提醒，@我/明确指派/私聊仍然建卡；
 *   - 历史消息只记 expired，不写抑制，不影响以后的新事项。
 */
import { randomUUID } from 'node:crypto';
import {
  classifyMessage,
  routeOf,
  historicalGate,
  privateDelayPassed,
  matchSuppression,
  isNoiseMessage,
  looksLikeSupplement,
  isResolutionSignal,
  RESPONSIBILITY
} from './rules.js';
import { resolveProjectForMessage, resolveProjectByPeople } from './project-people.js';

export const GENERATOR_VERSION = 'items-v4';

const ITEM_SYSTEM = `你是开发者的工作助理，正在判断即时通讯里的一条消息该不该变成"我要推进的事项"。
一个事项 = 一件需要我推进的事，不等于一条消息、一轮扫描或一个会话。

判断原则：
1. 只有确实需要我回复或处理的消息才建卡；闲聊、通知、别人之间的讨论一律不建。
2. 同一件事的补充截图、报错、复现步骤、对方追问都属于原事项，用 merge。
3. 只有出现可区分的新责任主题（不同项目/标段、不同模块且无上下文承接）才用 new。
4. 如果候选事项已经覆盖这条消息，必须 merge 并给出该事项 id；禁止编造 id。
5. 消息明显表示"已解决/已处理完"时用 resolved，并给出事项 id。对方说"好了""解决了""可以了""没问题了""搞定""已修复"这类短确认，只要指向某个候选事项，就用 resolved；但"还是不行""没解决""又报错"是否定表达，不是 resolved。
6. 不确定时优先 merge 或 no_action，不要为了多建卡而拆事项。
7. 若输入里 projectLocked 为 true，说明这条消息已按「配置的人员」归属到项目，project 必须原样沿用，禁止改成别的项目或给空字符串。
8. 若当前消息只有 @某人（如"@杨帅(沈阳分公司)"）或极短指代语（如"这个看下""报错了""麻烦看下"），禁止把"@某人"或指代语原样当作 title 或 summary，必须结合 context 中同一发送人或紧邻前后消息的实际诉求/截图/链接概括出具体事项；若 context 显示对方随后已取消/忽略或问题已解决，返回 no_action 或 resolved。

输出 JSON 数组，每个输入 index 一项，字段：
- index: 输入里的 index（整数，必须唯一，一项输入一项决策）
- decision: "new" | "merge" | "resolved" | "no_action"
- todoId: decision 为 merge / resolved 时必填，只能取候选事项里的 id
- title: decision 为 new 时必填，不超过 20 字的动宾短语
- summary: 不超过 80 字的事实摘要，只写消息里出现的内容
- project: 只能取「已配置项目」名称之一（见 system 末尾的列表），无法判断或未配置任何项目时给空字符串
- category: bug/question/requirement/ops/other 之一
- priority: high/normal/low
- topicKey: 事项主题的简短英文或拼音标识（如 upload-error、login-timeout），同主题保持一致
- requestIndex: 一条消息里含多个独立请求时从 0 开始编号，否则 0
- confidence: 0 到 1 的小数
不要编造消息里没有的项目编号、报错内容或人名。`;

export class ItemEngine {
  constructor({ store, config, llm, logger, syncer }) {
    this.store = store;
    this.config = config;
    this.llm = llm;
    this.logger = logger;
    this.syncer = syncer;
    this.running = false;
    /** 会话成员键缓存：批量分析时同一会话只扫一次消息。 */
    this.memberCache = new Map();
  }

  // ---------------------------------------------------------------- 队列登记

  /** 把尚未分析的接收消息登记进队列（自己发的消息单独标记，用于推导"等待"）。 */
  enqueue({ limit = 400 } = {}) {
    const now = Date.now();
    const horizonHours = Math.max(
      Number(this.config.historyDirectHours) || 72,
      Number(this.config.historyWeakHours) || 24
    );
    const horizon = now - (horizonHours + 24) * 3600 * 1000;
    const rows = this.store.all(
      `SELECT m.message_uid AS uid, m.conversation_id AS conversationId,
              m.sent_time AS sentTime, m.direction AS direction
       FROM messages m
       WHERE m.sent_time > ?
         AND NOT EXISTS (SELECT 1 FROM message_analysis ma WHERE ma.message_uid = m.message_uid)
       ORDER BY m.sent_time DESC
       LIMIT ?`,
      horizon,
      Math.min(Math.max(Number(limit) || 400, 1), 5000)
    );
    let queued = 0;
    let late = 0;
    this.store.transaction(() => {
      // 迟到入库的历史消息：只记过期，绝不建卡，也不写抑制
      const lateRows = this.store.all(
        `SELECT m.message_uid AS uid, m.conversation_id AS conversationId
         FROM messages m
         WHERE m.synced_at > ? AND m.sent_time <= ? AND m.direction <> 1
           AND NOT EXISTS (SELECT 1 FROM message_analysis ma WHERE ma.message_uid = m.message_uid)
         LIMIT 200`,
        now - 30 * 60 * 1000,
        horizon
      );
      for (const row of lateRows) {
        const changes = this.store.run(
          "INSERT OR IGNORE INTO message_analysis (message_uid, conversation_id, decision, analyzed_at, error, created_at) VALUES (?, ?, 'expired', ?, ?, ?)",
          row.uid,
          row.conversationId,
          now,
          `超过历史窗口（${horizonHours} 小时）的迟到消息`,
          now
        );
        if (changes && Number(changes.changes || 0) > 0) late += 1;
      }
      for (const row of rows) {
        const decision = Number(row.direction) === 1 ? 'self' : 'pending';
        const changes = this.store.run(
          'INSERT OR IGNORE INTO message_analysis (message_uid, conversation_id, decision, created_at) VALUES (?, ?, ?, ?)',
          row.uid,
          row.conversationId,
          decision,
          now
        );
        if (changes && Number(changes.changes || 0) > 0) queued += 1;
      }
    });
    return { queued, late, scanned: rows.length };
  }

  /**
   * 规则升级迁移（幂等）：把历史窗口内由旧版规则误判为 discussion/attention 的私聊消息，
   * 用当前规则重新预检；命中 direct 的重置为 pending 重新入队分析，其余原地升级版本号。
   */
  requeueUpgradedPrivateMessages({ limit = 400 } = {}) {
    const now = Date.now();
    const hours = Number(this.config.historyDirectHours) || 72;
    const horizon = now - hours * 3600 * 1000;
    const rows = this.store.all(
      `SELECT ma.message_uid AS uid, ma.conversation_id AS conversationId,
              m.sender_id AS senderId, m.sender_name AS senderName, m.direction AS direction,
              m.message_type AS type, m.content_text AS text, m.sent_time AS sentTime,
              m.mentioned_ids AS mentionedIds, m.mentioned_all AS mentionedAll, m.refer_user_id AS referUserId,
              c.conversation_type AS conversationType, c.title AS convTitle, c.notification_status AS notificationStatus
       FROM message_analysis ma
       JOIN messages m ON m.message_uid = ma.message_uid
       JOIN conversations c ON c.id = ma.conversation_id
       WHERE c.conversation_type = 1
         AND m.direction <> 1
         AND m.sent_time > ?
         AND ma.decision = 'attention'
         AND ma.responsibility = 'discussion'
         AND COALESCE(ma.generator_version, '') <> ?
       ORDER BY m.sent_time DESC
       LIMIT ?`,
      horizon,
      GENERATOR_VERSION,
      Math.min(Math.max(Number(limit) || 400, 1), 1000)
    );
    if (!rows.length) return { scanned: 0, requeued: 0 };

    let requeued = 0;
    const myUserId = this.syncer ? this.syncer.myUserId() : '';
    const selfNames = this.selfNames();
    this.store.transaction(() => {
      for (const row of rows) {
        const message = {
          uid: row.uid,
          conversationId: row.conversationId,
          senderId: row.senderId,
          senderName: row.senderName,
          direction: Number(row.direction),
          type: row.type,
          text: row.text,
          sentTime: Number(row.sentTime),
          mentioned: {
            userIds: String(row.mentionedIds || '').split(',').filter(Boolean),
            all: Number(row.mentionedAll) === 1
          },
          referUserId: row.referUserId || ''
        };
        const conversation = {
          id: row.conversationId,
          conversation_type: Number(row.conversationType || 1),
          title: row.convTitle || '',
          notification_status: Number(row.notificationStatus || 0)
        };
        const classified = classifyMessage({
          message,
          conversation,
          context: { myUserId, selfNames, project: null, laterMessages: [], now }
        });
        if (classified.level === RESPONSIBILITY.direct) {
          this.store.run(
            `UPDATE message_analysis
             SET decision = 'pending', responsibility = ?, next_retry_at = 0, error = '', generator_version = ?
             WHERE message_uid = ?`,
            classified.level,
            GENERATOR_VERSION,
            row.uid
          );
          requeued += 1;
        } else {
          this.store.run(
            'UPDATE message_analysis SET generator_version = ? WHERE message_uid = ?',
            GENERATOR_VERSION,
            row.uid
          );
        }
      }
    });
    return { scanned: rows.length, requeued };
  }

  /** 队列统计：面板上要能看出"还有多少没分析"。 */
  queueStats() {
    const now = Date.now();
    const row = this.store.get(
      `SELECT
         SUM(CASE WHEN decision IN ('pending','waiting_retry') THEN 1 ELSE 0 END) AS queued,
         SUM(CASE WHEN decision IN ('pending','waiting_retry') AND next_retry_at <= ? THEN 1 ELSE 0 END) AS ready,
         SUM(CASE WHEN decision = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM message_analysis`,
      now
    );
    return {
      queued: Number((row && row.queued) || 0),
      ready: Number((row && row.ready) || 0),
      failed: Number((row && row.failed) || 0)
    };
  }

  // ---------------------------------------------------------------- 主流程

  /**
   * 处理一轮队列。
   * @param {{limit?: number}} options
   */
  async analyze({ limit = 24, immediate = false } = {}) {
    if (this.running) return { skipped: true, reason: 'already-running' };
    this.running = true;
    const stats = {
      processed: 0,
      created: 0,
      merged: 0,
      resolved: 0,
      upgraded: 0,
      waiting: 0,
      attention: 0,
      noise: 0,
      expired: 0,
      retry: 0,
      failed: 0,
      llmFailed: false
    };
    try {
      this.applySelfReplies(stats);
      const rows = this.pickQueue(limit, immediate);
      if (rows.length) {
        const batch = [];
        for (const row of rows) {
          const entry = this.prepare(row, stats, immediate);
          if (entry) batch.push(entry);
        }
        if (batch.length) await this.decide(batch, stats);
      }
      if (!stats.llmFailed) {
        await this.upgradeDegraded({ limit: Math.min(12, Math.max(8, Math.floor(limit / 2))) }, stats);
      }
      return stats;
    } finally {
      this.running = false;
    }
  }

  pickQueue(limit, immediate = false) {
    const now = Date.now();
    return this.store.all(
      `SELECT ma.message_uid AS uid, ma.conversation_id AS conversationId, ma.attempts AS attempts,
              ma.decision AS decision, ma.next_retry_at AS nextRetryAt,
              m.sender_id AS senderId, m.sender_name AS senderName, m.direction AS direction,
              m.message_type AS type, m.content_text AS text, m.sent_time AS sentTime,
              m.mentioned_ids AS mentionedIds, m.mentioned_all AS mentionedAll, m.refer_user_id AS referUserId
       FROM message_analysis ma
       JOIN messages m ON m.message_uid = ma.message_uid
       WHERE ma.decision IN ('pending','waiting_retry')
         AND (ma.next_retry_at <= ? OR (? = 1 AND ma.decision = 'pending'))
       ORDER BY m.sent_time ASC
       LIMIT ?`,
      now,
      immediate ? 1 : 0,
      Math.min(Math.max(Number(limit) || 24, 1), 80)
    );
  }

  /** 规则预判：噪声、时效、抑制、路由都在这里决定，只有要入队的才问模型。 */
  prepare(row, stats, immediate = false) {
    const conversation = this.store.get('SELECT * FROM conversations WHERE id = ?', row.conversationId);
    if (!conversation) {
      this.recordDecision(row.uid, { decision: 'noise', responsibility: RESPONSIBILITY.noise, error: '会话不存在' });
      stats.noise += 1;
      return null;
    }
    const message = {
      uid: row.uid,
      conversationId: row.conversationId,
      senderId: row.senderId,
      senderName: row.senderName,
      direction: Number(row.direction),
      type: row.type,
      text: row.text,
      sentTime: Number(row.sentTime),
      mentioned: {
        userIds: String(row.mentionedIds || '').split(',').filter(Boolean),
        all: Number(row.mentionedAll) === 1
      },
      referUserId: row.referUserId || ''
    };

    if (Number(message.direction) === 1) {
      this.recordDecision(row.uid, { decision: 'self' });
      return null;
    }
    if (isNoiseMessage(message.text, message.type)) {
      this.recordDecision(row.uid, { decision: 'noise', responsibility: RESPONSIBILITY.noise, error: '' });
      stats.noise += 1;
      return null;
    }

    // 项目归属：项目配置的人员优先（配置即事实），其次文本关键词；模型只在两者都没命中时补充判断
    const resolved = resolveProjectForMessage({
      projects: this.config.projects,
      conversation,
      message,
      store: this.store,
      cache: this.memberCache,
      byMember: this.config.projectByMember !== false
    });
    const context = {
      myUserId: this.syncer ? this.syncer.myUserId() : '',
      selfNames: this.selfNames(),
      project: resolved ? resolved.project : null,
      laterMessages: this.laterMessages(message),
      now: Date.now()
    };
    const classified = classifyMessage({ message, conversation, context });

    // 抑制表：用户明确说过不要处理
    const suppressed = matchSuppression(this.store.all('SELECT * FROM todo_suppressions'), {
      conversationId: conversation.id,
      title: conversation.title,
      text: message.text,
      senderId: message.senderId
    });
    if (suppressed) {
      this.recordDecision(row.uid, {
        decision: 'suppressed',
        responsibility: classified.level,
        error: `命中忽略规则（${suppressed.scope}）`
      });
      return null;
    }

    // 私聊时序：刚收到不打断；手动「分析新消息」属于用户主动要求，立即处理
    if (!immediate && classified.level === RESPONSIBILITY.direct && Number(conversation.conversation_type) === 1) {
      const delay = privateDelayPassed({ conversation, message, now: Date.now(), config: this.config });
      if (!delay.passed) {
        const nextRetry = message.sentTime + delay.need * 60000;
        this.store.run(
          "UPDATE message_analysis SET decision = 'pending', next_retry_at = ?, responsibility = ? WHERE message_uid = ?",
          nextRetry,
          classified.level,
          row.uid
        );
        return null;
      }
    }

    // 历史时效：迟到消息只记过期，不进主队列
    const gate = historicalGate({ sentTime: message.sentTime, level: classified.level, now: Date.now(), config: this.config });
    if (gate.stale) {
      this.recordDecision(row.uid, {
        decision: 'expired',
        responsibility: classified.level,
        error: `超过 ${gate.hours} 小时历史窗口（${gate.ageHours} 小时前）`
      });
      stats.expired += 1;
      return null;
    }

    const activeItems = this.store.all(
      "SELECT id, title, summary, status FROM todos WHERE conversation_id = ? AND status IN ('open','waiting') AND merged_into IS NULL ORDER BY last_activity_at DESC LIMIT 5",
      conversation.id
    );
    let route = routeOf({
      level: classified.level,
      quiet: classified.quiet,
      unresponded: classified.unresponded,
      projectMatched: Boolean(context.project)
    });

    // 同一事项的补充消息（截图/报错/复现/页面地址）要能更新原卡，而不是当讨论丢掉。
    // 只在同会话已有活跃事项时这么做，避免把普通闲聊送进模型。
    if (!route.toQueue && classified.level !== RESPONSIBILITY.noise && activeItems.length && looksLikeSupplement(message.text)) {
      route = {
        toQueue: true,
        toAttention: false,
        priority: 'low',
        reason: '疑似同一事项的补充消息，交给模型判断合并'
      };
    }

    // 解决确认信号（2026-12-03 P1）：对方说"好了/解决了"往往很短，群里不 @我 时会被
    // 路由判为无需处理而漏判。有活跃事项时强制送模型做 merge/resolved 判定。
    if (!route.toQueue && classified.level !== RESPONSIBILITY.noise && activeItems.length && isResolutionSignal(message.text)) {
      route = {
        toQueue: true,
        toAttention: false,
        priority: 'low',
        reason: '疑似问题已解决的确认消息，交给模型判断是否收尾'
      };
    }

    if (!route.toQueue) {
      this.recordDecision(row.uid, {
        decision: route.toAttention ? 'attention' : 'no_action',
        responsibility: classified.level,
        error: route.reason
      });
      if (route.toAttention) stats.attention += 1;
      return null;
    }

    return {
      row,
      message,
      conversation,
      classified,
      route,
      project: context.project,
      projectSource: resolved ? resolved.source : '',
      projectMember: resolved ? String(resolved.memberLabel || '') : '',
      projectDetail: resolved ? String(resolved.detail || '') : '',
      candidates: activeItems,
      contextMessages: this.contextMessages(conversation.id, message.sentTime)
    };
  }

  /** 我发过消息 → 同会话当前推进中的事项进入「等待」。 */
  applySelfReplies(stats) {
    const rows = this.store.all(
      `SELECT ma.message_uid AS uid, ma.conversation_id AS conversationId,
              m.sent_time AS sentTime
       FROM message_analysis ma
       JOIN messages m ON m.message_uid = ma.message_uid
       WHERE ma.decision = 'self' AND m.sent_time > ?
       ORDER BY m.sent_time ASC
       LIMIT 200`,
      Date.now() - 7 * 24 * 3600 * 1000
    );
    for (const row of rows) {
      const todo = this.store.get(
        `SELECT * FROM todos
         WHERE conversation_id = ? AND status = 'open' AND merged_into IS NULL
           AND last_activity_at <= ?
         ORDER BY last_activity_at DESC LIMIT 1`,
        row.conversationId,
        Number(row.sentTime)
      );
      if (todo) {
        this.updateTodo(todo.id, {
          status: 'waiting',
          needs_action_since: 0,
          last_activity_at: Math.max(Number(todo.last_activity_at) || 0, Number(row.sentTime) || 0)
        });
        this.addEvent(todo.id, 'replied', { messageUid: row.uid, at: row.sentTime, source: 'im' });
        this.linkMessage(todo.id, row.uid, 'reply', row.sentTime);
        stats.waiting += 1;
      }
      this.recordDecision(row.uid, { decision: 'self' });
    }
  }

  // ---------------------------------------------------------------- 模型决策

  async decide(batch, stats) {
    const chunkSize = Math.min(Math.max(Number(this.config.llmBatchSize) || 5, 1), 8);
    const projectNames = (this.config.projects || []).map((entry) => entry.name).filter(Boolean);
    const system = ITEM_SYSTEM + `\n\n已配置项目：${projectNames.length ? projectNames.join(' / ') : '（无）'}`;

    for (let offset = 0; offset < batch.length; offset += chunkSize) {
      const chunk = batch.slice(offset, offset + chunkSize);
      // 每块实时刷新同会话候选事项：前一块刚建出的卡，后一块紧邻连发消息可直接 merge
      if (offset > 0) {
        for (const entry of chunk) {
          entry.candidates = this.store.all(
            "SELECT id, title, summary, status, last_activity_at FROM todos WHERE conversation_id = ? AND status IN ('open','waiting') AND merged_into IS NULL ORDER BY last_activity_at DESC LIMIT 5",
            entry.conversation.id
          );
        }
      }

      const payload = chunk.map((entry, index) => ({
        index,
        conversation: entry.conversation.title,
        type: Number(entry.conversation.conversation_type) === 1 ? '私聊' : '群聊',
        quiet: entry.classified.quiet ? '免打扰' : '正常提醒',
        responsibility: entry.classified.level,
        responsibilityReason: entry.classified.reason,
        unresponded: entry.classified.unresponded,
        project: entry.project ? entry.project.name : '',
        projectLocked: entry.projectSource === 'pinned' || entry.projectSource === 'member',
        projectDetail: entry.projectSource === 'pinned' && entry.project
          ? `${entry.project.id}（会话固定绑定）`
          : entry.projectSource === 'member'
            ? `${entry.project.id}（按人员 ${entry.projectMember || entry.projectDetail}）`
            : entry.project ? `${entry.project.id}（${entry.projectDetail || 'text'}）` : '',
        candidates: entry.candidates.map((item) => ({
          id: item.id,
          title: item.title,
          summary: item.summary,
          status: item.status,
          lastActivityAt: item.last_activity_at
        })),
        message: {
          from: entry.message.senderName || entry.message.senderId,
          time: entry.message.sentTime,
          text: String(entry.message.text || '').slice(0, 300)
        },
        context: entry.contextMessages.slice(-10).map((item) => ({
          from: Number(item.direction) === 1 ? '我' : item.sender_name || item.sender_id,
          time: item.sent_time,
          text: String(item.text || '').slice(0, 180)
        }))
      }));

      let results = [];
      try {
        const prompt = `下面每条都是需要我处理的即时通讯消息。请逐条判断并直接输出 JSON 数组（不要长篇推理，必须为每个 index 输出且只输出一项）：\n\n${JSON.stringify(payload, null, 2)}`;
        const parsed = await this.llm.completeJson({ system, prompt, maxTokens: 8192 });
        results = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.items) ? parsed.items : [];
        if (!results.length) throw new Error('模型没有返回数组');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        stats.llmFailed = true;
        this.logger.warn(`事项决策失败，按责任级别兜底：${message}`);
        for (const entry of chunk) {
          this.fallback(entry, message, stats);
        }
        continue;
      }

      // 一项输入一项决策：重复 index 只认第一条，缺失的走兜底
      const seen = new Map();
      for (const result of results) {
        const index = Number(result && result.index);
        if (!Number.isInteger(index) || index < 0 || index >= chunk.length) continue;
        if (seen.has(index)) continue;
        seen.set(index, result);
      }
      for (let index = 0; index < chunk.length; index += 1) {
        const entry = chunk[index];
        const result = seen.get(index);
        if (!result) {
          this.fallback(entry, '模型没有为这条消息给出决策', stats);
          continue;
        }
        try {
          this.apply(entry, result, stats);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(`写入事项失败：${message}`);
          this.retryLater(entry, message, stats);
        }
      }
    }
  }

  apply(entry, result, stats) {
    const decision = String(result.decision || 'no_action');
    const confidence = Number(result.confidence || 0.5);
    const candidates = entry.candidates || [];
    const candidate = result.todoId ? candidates.find((item) => item.id === String(result.todoId)) : null;

    if (decision === 'merge' || decision === 'resolved') {
      if (!candidate) {
        // 模型给了不存在的 id：绝不新建，先记为待重试
        this.retryLater(entry, '模型给出的事项 id 不在候选里', stats);
        return;
      }
      if (decision === 'resolved') {
        this.resolveTodo(candidate, entry, result);
        stats.resolved += 1;
        this.recordDecision(entry.row.uid, {
          decision: 'resolved',
          todoId: candidate.id,
          responsibility: entry.classified.level,
          decisions_json: result
        });
        stats.processed += 1;
        return;
      }
      this.mergeTodo(candidate, entry, result);
      stats.merged += 1;
      this.recordDecision(entry.row.uid, {
        decision: 'merged',
        todoId: candidate.id,
        responsibility: entry.classified.level,
        decisions_json: result
      });
      stats.processed += 1;
      return;
    }

    if (decision === 'new') {
      // 数据库兜底：同一条消息已归属活跃事项时，改走合并
      const owner = this.activeOwner(entry.row.uid);
      if (owner) {
        const existing = this.store.get('SELECT * FROM todos WHERE id = ?', owner);
        if (existing) {
          this.mergeTodo(existing, entry, result);
          stats.merged += 1;
          this.recordDecision(entry.row.uid, { decision: 'merged', todoId: existing.id, decisions_json: result });
          stats.processed += 1;
          return;
        }
      }
      const created = this.createTodo(entry, result, confidence);
      if (!created.id) {
        this.retryLater(entry, '同主题已有活跃事项，等待人工分诊', stats);
        return;
      }
      stats.created += 1;
      this.recordDecision(entry.row.uid, {
        decision: 'created',
        todoId: created.id,
        responsibility: entry.classified.level,
        decisions_json: result
      });
      stats.processed += 1;
      return;
    }

    // no_action：低置信或模型认为不需要处理
    this.recordDecision(entry.row.uid, {
      decision: 'no_action',
      responsibility: entry.classified.level,
      decisions_json: result
    });
    stats.processed += 1;
  }

  /** 模型不可用：直接找我的走规则兜底卡（同会话 15 分钟内连发自动并入同一张降级卡，避免批量造碎卡）。 */
  fallback(entry, reason, stats) {
    if (entry.classified.level === RESPONSIBILITY.direct) {
      const sentTime = Number(entry.message.sentTime || Date.now());
      const recentDegraded = this.store.get(
        `SELECT * FROM todos
         WHERE conversation_id = ? AND status IN ('open','waiting') AND merged_into IS NULL
           AND analysis_status = 'degraded'
           AND ABS(COALESCE(last_activity_at, created_at) - ?) <= ?
         ORDER BY last_activity_at DESC LIMIT 1`,
        entry.conversation.id,
        sentTime,
        15 * 60 * 1000
      );
      if (recentDegraded) {
        this.mergeTodo(recentDegraded, entry, { confidence: 0.4 });
        stats.merged += 1;
        this.recordDecision(entry.row.uid, {
          decision: 'merged',
          todoId: recentDegraded.id,
          responsibility: entry.classified.level,
          error: `模型不可用，归并至近期兜底卡：${reason}`
        });
        stats.processed += 1;
        return;
      }

      const synth = synthesizeFallbackTodo({
        message: entry.message,
        conversation: entry.conversation,
        contextMessages: entry.contextMessages
      });
      const created = this.createTodo(entry, {
        decision: 'new',
        title: synth.title,
        summary: synth.summary,
        project: '',
        category: 'other',
        priority: 'normal',
        topicKey: '',
        requestIndex: 0,
        confidence: 0.4
      }, 0.4, { degraded: true });
      if (created.id) {
        stats.created += 1;
        this.recordDecision(entry.row.uid, {
          decision: 'created',
          todoId: created.id,
          responsibility: entry.classified.level,
          error: `模型不可用，规则兜底：${reason}`
        });
        stats.processed += 1;
        return;
      }
    }
    this.retryLater(entry, reason, stats);
  }

  retryLater(entry, reason, stats) {
    const attempts = Number(entry.row.attempts || 0) + 1;
    const backoff = Math.min(2 ** attempts * 2, 120) * 60 * 1000;
    const decision = attempts >= 5 ? 'failed' : 'waiting_retry';
    this.store.run(
      `UPDATE message_analysis
       SET decision = ?, attempts = ?, next_retry_at = ?, error = ?, responsibility = ?, analyzed_at = ?
       WHERE message_uid = ?`,
      decision,
      attempts,
      Date.now() + backoff,
      String(reason).slice(0, 500),
      entry.classified.level,
      Date.now(),
      entry.row.uid
    );
    if (decision === 'failed') stats.failed += 1;
    else stats.retry += 1;
  }

  // ---------------------------------------------------------------- 事项写入

  createTodo(entry, result, confidence, options = {}) {
    const conversation = entry.conversation;
    const message = entry.message;
    const requestIndex = Number(result.requestIndex || 0);
    const topicKey = `a:${message.uid}:${requestIndex}`;
    const id = randomUUID();
    const now = Date.now();
    // 固定绑定/人员归属的项目是配置事实，模型不得覆盖；否则才用模型给的项目，再退回文本匹配
    const isLocked = (entry.projectSource === 'pinned' || entry.projectSource === 'member') && entry.project;
    const projectId = isLocked
      ? entry.project.id
      : normalizeProjectId(this.config.projects, result.project || (entry.project ? entry.project.id : '') || '');
    const projectSource = isLocked
      ? entry.projectSource
      : String(result.project || '').trim() ? 'model' : entry.project ? 'text' : '';
    const projectMember = isLocked && entry.projectSource === 'member' ? String(entry.projectMember || '') : '';
    const analysisStatus = options.degraded ? 'degraded' : 'idle';
    try {
      this.store.run(
        `INSERT INTO todos (id, conversation_id, title, summary, project_id, category, priority, status, ask,
           confidence, source_msg_uids, created_at, updated_at, due_at,
           topic_key, responsibility, first_source_at, last_activity_at, needs_action_since,
           snoozed_until, expired_at, analysis_status, version, notification_status,
           last_message_uid, anchor_message_uid, request_index, project_source, project_member)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, NULL,
           ?, ?, ?, ?, ?, 0, 0, ?, 1, ?, ?, ?, ?, ?, ?)`,
        id,
        conversation.id,
        String(result.title || message.text || '待处理事项').slice(0, 60),
        String(result.summary || message.text || '').slice(0, 500),
        projectId,
        String(result.category || 'other'),
        normalizePriority(result.priority, entry.route.priority),
        String(result.ask || ''),
        Number(confidence || 0.5),
        JSON.stringify([message.uid]),
        now,
        now,
        topicKey,
        entry.classified.level,
        Number(message.sentTime) || now,
        Number(message.sentTime) || now,
        Number(message.sentTime) || now,
        analysisStatus,
        Number(conversation.notification_status || 0) ? 1 : 0,
        message.uid,
        message.uid,
        requestIndex,
        projectSource,
        projectMember
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/UNIQUE|constraint/i.test(text)) {
        const existing = this.store.get(
          "SELECT id FROM todos WHERE conversation_id = ? AND topic_key = ? AND status IN ('open','waiting')",
          conversation.id,
          topicKey
        );
        return { id: '', merged: true, existingId: existing ? existing.id : '' };
      }
      throw error;
    }
    this.linkMessage(id, message.uid, 'source', message.sentTime);
    this.linkContextMessages(id, entry, message);
    this.addEvent(id, 'created', {
      messageUid: message.uid,
      responsibility: entry.classified.level,
      quiet: entry.classified.quiet,
      degraded: Boolean(options.degraded),
      generatorVersion: GENERATOR_VERSION,
      project: projectId,
      projectSource,
      projectMember
    });
    return { id, merged: false };
  }

  mergeTodo(todo, entry, result) {
    const message = entry.message;
    const now = Date.now();
    const patch = {
      last_activity_at: Math.max(Number(todo.last_activity_at) || 0, Number(message.sentTime) || now),
      last_message_uid: message.uid,
      version: (Number(todo.version) || 1) + 1
    };
    if (todo.status === 'waiting' || todo.status === 'expired') {
      patch.status = 'open';
      patch.needs_action_since = Number(todo.needs_action_since) || Number(message.sentTime) || now;
      patch.expired_at = 0;
    }
    if (!Number(todo.needs_action_since)) patch.needs_action_since = Number(message.sentTime) || now;
    // 固定绑定/人员归属是配置事实：可以把文本/模型判错的项目纠正过来；已是 pinned 的绝不被覆盖
    const todoSource = String(todo.project_source || '');
    const lockedProject = (entry.projectSource === 'pinned' || entry.projectSource === 'member') && entry.project
      ? entry.project
      : null;
    if (lockedProject) {
      if (entry.projectSource === 'pinned') {
        if (todoSource !== 'pinned') {
          patch.project_id = lockedProject.id;
          patch.project_source = 'pinned';
          patch.project_member = '';
        }
      } else if (todoSource !== 'pinned' && todoSource !== 'member' && todo.project_id !== lockedProject.id) {
        patch.project_id = lockedProject.id;
        patch.project_source = 'member';
        patch.project_member = String(entry.projectMember || '');
      }
    } else if (todoSource !== 'pinned' && !todo.project_id && result.project) {
      patch.project_id = normalizeProjectId(this.config.projects, result.project);
      patch.project_source = 'model';
    }
    this.updateTodo(todo.id, patch);
    this.linkMessage(todo.id, message.uid, 'supplement', message.sentTime);
    this.linkContextMessages(todo.id, entry, message);
    this.addEvent(todo.id, 'updated', {
      messageUid: message.uid,
      relation: 'supplement',
      confidence: Number(result.confidence || 0.5),
      project: patch.project_id || todo.project_id || '',
      projectSource: patch.project_source || String(todo.project_source || '')
    });
    // 排查闭环钩子：对方在"等待回复"期间发来的消息，防抖后自动续轮
    if (this.investigator && Number(message.direction) !== 1) {
      try {
        this.investigator.scheduleReplyCheck(todo.id, message);
      } catch (error) {
        this.logger.warn(`排查续轮调度失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return todo.id;
  }

  resolveTodo(todo, entry, result) {
    const message = entry.message;
    this.updateTodo(todo.id, {
      status: 'done',
      needs_action_since: 0,
      last_activity_at: Math.max(Number(todo.last_activity_at) || 0, Number(message.sentTime) || 0),
      version: (Number(todo.version) || 1) + 1
    });
    this.linkMessage(todo.id, message.uid, 'resolve', message.sentTime);
    this.addEvent(todo.id, 'resolved', {
      messageUid: message.uid,
      summary: String(result.summary || '').slice(0, 200)
    });
    // 排查闭环钩子：事项已解决，排查会话同步收尾
    if (this.investigator) {
      try {
        this.investigator.concludeByResolution(todo.id, String(result.summary || ''));
      } catch (error) {
        this.logger.warn(`排查收尾失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** 直接改字段的小工具：status / needs_action_since 等状态迁移统一走这里。 */
  updateTodo(todoId, patch) {
    const fields = [];
    const params = [];
    for (const [key, value] of Object.entries(patch)) {
      fields.push(`${key} = ?`);
      params.push(value);
    }
    if (!fields.length) return;
    fields.push('updated_at = ?');
    params.push(Date.now());
    params.push(todoId);
    this.store.run(`UPDATE todos SET ${fields.join(', ')} WHERE id = ?`, ...params);
  }

  addEvent(todoId, type, payload) {
    this.store.run(
      'INSERT INTO todo_events (id, todo_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?)',
      randomUUID(),
      todoId,
      type,
      JSON.stringify(payload || {}),
      Date.now()
    );
  }

  /** 把触发消息之前（以及紧随其后的同发送人补充）同会话记录挂到事项，供详情和草稿使用；不增加来源消息计数。 */
  linkContextMessages(todoId, entry, anchorMessage) {
    const anchorTime = Number(anchorMessage.sentTime) || 0;
    const anchorSender = String(anchorMessage.senderId || '');
    for (const context of entry.contextMessages || []) {
      const uid = context.message_uid;
      if (!uid || uid === anchorMessage.uid) continue;
      const sentTime = Number(context.sent_time) || 0;
      const isBefore = sentTime <= anchorTime;
      const isCloseSameSenderAfter = sentTime > anchorTime
        && sentTime - anchorTime <= 3 * 60 * 1000
        && anchorSender
        && String(context.sender_id || '') === anchorSender;
      if (!isBefore && !isCloseSameSenderAfter) continue;
      this.linkMessage(todoId, uid, 'context', sentTime, { preserveExisting: true });
    }
  }

  /**
   * 离线/零模型消耗修复存量降级兜底卡（幂等）。
   *
   * 把之前模型不可用时落库成"@我"、截断标题或纯指代语的兜底卡，结合同会话紧邻上下文
   * 重写为可读标题与摘要，并标记 analysis_status = 'degraded'，待模型恢复后自动 AI 精炼。
   */
  repairDegradedTodos({ limit = 200 } = {}) {
    const rows = this.store.all(
      `SELECT t.*
       FROM todos t
       WHERE t.merged_into IS NULL AND t.status IN ('open','waiting','snoozed')
         AND (
           t.analysis_status = 'degraded'
           OR (t.confidence <= 0.45 AND t.category = 'other')
           OR EXISTS (
             SELECT 1 FROM todo_events te
             WHERE te.todo_id = t.id AND te.type = 'created' AND te.payload LIKE '%"degraded":true%'
           )
         )
       ORDER BY COALESCE(t.last_activity_at, t.updated_at, t.created_at) DESC
       LIMIT ?`,
      Math.min(Math.max(Number(limit) || 200, 1), 1000)
    );
    let scanned = 0;
    let repaired = 0;
    for (const row of rows) {
      scanned += 1;
      const anchorUid = row.anchor_message_uid || row.last_message_uid;
      if (!anchorUid) continue;
      const anchor = this.store.get(
        `SELECT message_uid AS uid, conversation_id AS conversationId, sender_id AS senderId,
                sender_name AS senderName, direction, message_type AS type,
                content_text AS text, sent_time AS sentTime
         FROM messages WHERE message_uid = ?`,
        anchorUid
      );
      if (!anchor) continue;
      const conversation = this.store.get('SELECT * FROM conversations WHERE id = ?', row.conversation_id);
      const contextMessages = this.contextMessages(row.conversation_id, anchor.sentTime);
      const synth = synthesizeFallbackTodo({
        message: anchor,
        conversation: conversation || { id: row.conversation_id, title: '', conversation_type: 1 },
        contextMessages
      });
      const nextTitle = String(synth.title || row.title || '待处理事项').slice(0, 60);
      const nextSummary = String(synth.summary || row.summary || '').slice(0, 500);
      const changed = nextTitle !== String(row.title || '')
        || nextSummary !== String(row.summary || '')
        || String(row.analysis_status || '') !== 'degraded';
      if (!changed) continue;
      this.store.run(
        `UPDATE todos SET title = ?, summary = ?, analysis_status = 'degraded' WHERE id = ?`,
        nextTitle,
        nextSummary,
        row.id
      );
      this.linkContextMessages(row.id, { contextMessages }, anchor);
      repaired += 1;
    }
    return { scanned, repaired };
  }

  /**
   * 模型恢复后自动精炼存量降级兜底卡（analysis_status = 'degraded'）。
   *
   * 仅更新/合并/收尾已存在的降级卡，绝不造重复卡；若模型仍不可用，保持 degraded 等下一轮。
   */
  async upgradeDegraded({ limit = 8 } = {}, stats = null) {
    if (!this.llm || (typeof this.llm.available === 'function' && !this.llm.available())) {
      return { upgraded: 0 };
    }
    const rows = this.store.all(
      `SELECT * FROM todos
       WHERE merged_into IS NULL AND status IN ('open','waiting') AND analysis_status = 'degraded'
       ORDER BY COALESCE(last_activity_at, updated_at, created_at) DESC
       LIMIT ?`,
      Math.min(Math.max(Number(limit) || 8, 1), 20)
    );
    if (!rows.length) return { upgraded: 0 };

    const entries = [];
    for (const row of rows) {
      const anchorUid = row.anchor_message_uid || row.last_message_uid;
      if (!anchorUid) continue;
      const anchor = this.store.get(
        `SELECT message_uid AS uid, conversation_id AS conversationId, sender_id AS senderId,
                sender_name AS senderName, direction, message_type AS type,
                content_text AS text, sent_time AS sentTime,
                mentioned_ids AS mentionedIds, mentioned_all AS mentionedAll, refer_user_id AS referUserId
         FROM messages WHERE message_uid = ?`,
        anchorUid
      );
      const conversation = this.store.get('SELECT * FROM conversations WHERE id = ?', row.conversation_id);
      if (!anchor || !conversation) continue;
      const contextMessages = this.contextMessages(conversation.id, anchor.sentTime);
      const matchedProject = (this.config.projects || []).find(
        (p) => p && (p.id === row.project_id || p.name === row.project_id)
      ) || null;
      entries.push({
        todo: row,
        message: anchor,
        conversation,
        contextMessages,
        project: matchedProject,
        projectLocked: (String(row.project_source || '') === 'pinned' || String(row.project_source || '') === 'member') && Boolean(matchedProject)
      });
    }
    if (!entries.length) return { upgraded: 0 };

    const CHUNK_SIZE = 3;
    const projectNames = (this.config.projects || []).map((entry) => entry.name).filter(Boolean);
    const system = ITEM_SYSTEM + `\n\n已配置项目：${projectNames.length ? projectNames.join(' / ') : '（无）'}`;
    let upgraded = 0;

    for (let offset = 0; offset < entries.length; offset += CHUNK_SIZE) {
      const chunk = entries.slice(offset, offset + CHUNK_SIZE);
      // 每批实时查候选，避免跨批互相 merge 导致两条卡都被标成 merged_into
      for (const entry of chunk) {
        entry.candidates = this.store.all(
          `SELECT id, title, summary, status, last_activity_at FROM todos
           WHERE conversation_id = ? AND id <> ? AND status IN ('open','waiting') AND merged_into IS NULL
           ORDER BY last_activity_at DESC LIMIT 5`,
          entry.conversation.id,
          entry.todo.id
        );
      }
      const payload = chunk.map((entry, index) => ({
        index,
        conversation: entry.conversation.title,
        type: Number(entry.conversation.conversation_type) === 1 ? '私聊' : '群聊',
        quiet: Number(entry.conversation.notification_status || 0) ? '免打扰' : '正常提醒',
        responsibility: entry.todo.responsibility || 'direct',
        project: entry.project ? entry.project.name : (entry.todo.project_id || ''),
        projectLocked: entry.projectLocked,
        candidates: entry.candidates.map((item) => ({
          id: item.id,
          title: item.title,
          summary: item.summary,
          status: item.status,
          lastActivityAt: item.last_activity_at
        })),
        message: {
          from: entry.message.senderName || entry.message.senderId,
          time: Number(entry.message.sentTime) || 0,
          text: String(entry.message.text || '').slice(0, 300)
        },
        context: entry.contextMessages.slice(-8).map((item) => ({
          from: Number(item.direction) === 1 ? '我' : item.sender_name || item.sender_id,
          time: item.sent_time,
          text: String(item.text || '').slice(0, 180)
        }))
      }));

      let results = [];
      try {
        const prompt = `下面每条都是之前模型离线时先生成的兜底待办，请结合上下文精炼判断并直接输出 JSON 数组（每个 index 输出且只输出一项，不要长篇推理）：\n\n${JSON.stringify(payload, null, 2)}`;
        const parsed = await this.llm.completeJson({ system, prompt, maxTokens: 8192 });
        results = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.items) ? parsed.items : [];
        if (!results.length) continue;
      } catch (error) {
        if (stats) stats.llmFailed = true;
        this.logger.warn(`降级事项自动精炼暂缓（模型仍不可用）：${error instanceof Error ? error.message : String(error)}`);
        break;
      }

      const seen = new Map();
      for (const result of results) {
        const index = Number(result && result.index);
        if (!Number.isInteger(index) || index < 0 || index >= chunk.length) continue;
        if (!seen.has(index)) seen.set(index, result);
      }

      for (let index = 0; index < chunk.length; index += 1) {
        const entry = chunk[index];
        const result = seen.get(index);
        if (!result) continue;
        const decision = String(result.decision || 'new');
        const candidate = result.todoId ? entry.candidates.find((c) => c.id === String(result.todoId)) : null;

        if (decision === 'merge' && candidate) {
          // 沿 merged_into 链追踪最终存活目标卡（解决 A->B->C 链式合并漏合，同时严防自环）
          const liveTarget = this.resolveLiveMergeTarget(candidate.id, entry.todo.id);
          if (liveTarget) {
            this.store.run(
              "UPDATE todos SET merged_into = ?, status = 'done', analysis_status = 'idle', updated_at = ? WHERE id = ?",
              liveTarget.id,
              Date.now(),
              entry.todo.id
            );
            this.linkMessage(liveTarget.id, entry.message.uid, 'supplement', entry.message.sentTime);
            this.updateTodo(liveTarget.id, {
              last_activity_at: Math.max(Number(liveTarget.last_activity_at) || 0, Number(entry.message.sentTime) || 0)
            });
            this.addEvent(entry.todo.id, 'upgraded.merged', { targetTodoId: liveTarget.id });
            if (entry.message.uid) {
              this.recordDecision(entry.message.uid, {
                decision: 'merged',
                todoId: liveTarget.id,
                responsibility: entry.todo.responsibility || 'direct',
                decisions_json: result,
                error: ''
              });
            }
            if (stats) stats.merged += 1;
            upgraded += 1;
            continue;
          }
          // 链上已无任何存活目标卡时，原地保留并精炼当前卡（绝不把两条都丢掉）
        }

        if (decision === 'resolved') {
          if (candidate) {
            this.updateTodo(candidate.id, {
              status: 'done',
              needs_action_since: 0,
              last_activity_at: Math.max(Number(candidate.last_activity_at) || 0, Number(entry.message.sentTime) || 0)
            });
            this.addEvent(candidate.id, 'resolved', { messageUid: entry.message.uid, summary: String(result.summary || '').slice(0, 200) });
          }
          this.updateTodo(entry.todo.id, {
            status: 'done',
            needs_action_since: 0,
            analysis_status: 'idle',
            confidence: Number(result.confidence || 0.75)
          });
          this.addEvent(entry.todo.id, 'upgraded.resolved', { targetTodoId: candidate ? candidate.id : '' });
          if (stats) stats.resolved += 1;
          upgraded += 1;
          continue;
        }

        if (decision === 'no_action') {
          this.updateTodo(entry.todo.id, {
            status: 'dismissed',
            needs_action_since: 0,
            analysis_status: 'idle',
            confidence: Number(result.confidence || 0.75)
          });
          this.addEvent(entry.todo.id, 'upgraded.dismissed', { reason: String(result.summary || '模型判定无需建卡').slice(0, 200) });
          upgraded += 1;
          continue;
        }

        // decision === 'new'：原地精炼当前兜底卡
        const patch = {
          analysis_status: 'idle',
          category: String(result.category || entry.todo.category || 'other'),
          priority: normalizePriority(result.priority, entry.todo.priority || 'normal'),
          confidence: Number(result.confidence || 0.75)
        };
        if (String(result.title || '').trim()) patch.title = String(result.title).trim().slice(0, 60);
        if (String(result.summary || '').trim()) patch.summary = String(result.summary).trim().slice(0, 500);
        if (!entry.projectLocked && String(result.project || '').trim()) {
          const matched = (this.config.projects || []).find(
            (p) => p && (p.name === String(result.project).trim() || p.id === String(result.project).trim())
          );
          patch.project_id = matched ? matched.id : String(result.project).trim();
          patch.project_source = 'model';
        }
        this.updateTodo(entry.todo.id, patch);
        this.addEvent(entry.todo.id, 'upgraded', { title: patch.title || entry.todo.title, category: patch.category });
        if (entry.message.uid) {
          this.recordDecision(entry.message.uid, {
            decision: 'created',
            todoId: entry.todo.id,
            responsibility: entry.todo.responsibility || 'direct',
            decisions_json: result,
            error: ''
          });
        }
        upgraded += 1;
      }
    }
    if (stats) stats.upgraded += upgraded;
    return { upgraded };
  }

  /**
   * 按人员配置纠正存量事项的项目归属（幂等）。
   *
   * 用户刚给项目配好 members 时，历史事项的项目还是按文本/模型判的；
   * 这里只处理活跃事项，人员能判定就改成 member 归属并留一条事件，
   * 不动 version（避免无谓地让已有草稿失效），也不动 updated_at（不改变列表排序）。
   */
  backfillProjectByPeople({ limit = 500 } = {}) {
    if (this.config.projectByMember === false) return { scanned: 0, updated: 0 };
    const rows = this.store.all(
      `SELECT id, conversation_id, project_id, project_source, project_member FROM todos
       WHERE merged_into IS NULL AND status IN ('open','waiting','snoozed','expired')
       ORDER BY COALESCE(last_activity_at, updated_at, created_at) DESC LIMIT ?`,
      Math.min(Math.max(Number(limit) || 500, 1), 2000)
    );
    let scanned = 0;
    let updated = 0;
    for (const row of rows) {
      const conversation = this.store.get('SELECT * FROM conversations WHERE id = ?', row.conversation_id);
      if (!conversation) continue;
      // 会话固定绑定/已固定归属的事项绝不被人员配置回填覆盖
      if (String(row.project_source || '') === 'pinned' || String(conversation.pinned_project_id || '').trim()) continue;
      scanned += 1;
      const people = resolveProjectByPeople({
        projects: this.config.projects,
        conversation,
        message: null,
        store: this.store,
        cache: this.memberCache
      });
      if (!people) continue;
      const nextMember = String(people.memberLabel || '');
      const same = row.project_id === people.project.id
        && String(row.project_source || '') === 'member'
        && String(row.project_member || '') === nextMember;
      if (same) continue;
      this.store.run(
        'UPDATE todos SET project_id = ?, project_source = ?, project_member = ? WHERE id = ?',
        people.project.id,
        'member',
        nextMember,
        row.id
      );
      this.addEvent(row.id, 'project.reassigned', {
        from: row.project_id || '',
        fromSource: String(row.project_source || ''),
        to: people.project.id,
        member: nextMember,
        detail: people.detail || ''
      });
      updated += 1;
    }
    return { scanned, updated };
  }

  /** 旧事项缺少上下文时，按最后一条消息向前补 12 条；幂等，可安全重复执行。 */
  backfillContext({ limit = 300 } = {}) {
    const todos = this.store.all(
      `SELECT t.id AS id, t.conversation_id AS conversationId,
              COALESCE(NULLIF(t.last_message_uid, ''), t.anchor_message_uid) AS anchorUid
       FROM todos t
       WHERE t.status IN ('open','waiting') AND t.merged_into IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM todo_messages tm WHERE tm.todo_id = t.id AND tm.relation = 'context'
         )
       ORDER BY COALESCE(t.last_activity_at, t.updated_at, t.created_at) DESC
       LIMIT ?`
      , Math.min(Math.max(Number(limit) || 300, 1), 1000)
    );
    let linked = 0;
    let repaired = 0;
    for (const todo of todos) {
      if (!todo.anchorUid) continue;
      const anchor = this.store.get(
        'SELECT sent_time AS sentTime FROM messages WHERE message_uid = ? AND conversation_id = ?',
        todo.anchorUid,
        todo.conversationId
      );
      if (!anchor) continue;
      const contexts = this.store.all(
        `SELECT message_uid AS uid, sent_time AS sentTime FROM messages
         WHERE conversation_id = ? AND sent_time < ?
         ORDER BY sent_time DESC LIMIT 12`,
        todo.conversationId,
        Number(anchor.sentTime) || 0
      ).reverse();
      let count = 0;
      for (const context of contexts) {
        if (this.linkMessage(todo.id, context.uid, 'context', context.sentTime, { preserveExisting: true })) count += 1;
      }
      if (count) {
        linked += count;
        repaired += 1;
        this.addEvent(todo.id, 'context.backfilled', { count });
      }
    }
    return { todos: todos.length, repaired, linked };
  }

  /** 沿 merged_into 链追踪最终存活的活跃目标卡（防死环、防自合）。 */
  resolveLiveMergeTarget(targetId, selfTodoId) {
    let cur = String(targetId || '');
    const visited = new Set([String(selfTodoId || '')]);
    for (let depth = 0; depth < 10 && cur; depth += 1) {
      if (visited.has(cur)) return null;
      visited.add(cur);
      const row = this.store.get(
        'SELECT id, status, merged_into, last_activity_at FROM todos WHERE id = ?',
        cur
      );
      if (!row) return null;
      if (!row.merged_into) {
        if (row.status === 'open' || row.status === 'waiting') {
          return { id: row.id, last_activity_at: row.last_activity_at };
        }
        return null;
      }
      cur = String(row.merged_into);
    }
    return null;
  }

  /** 一条消息最多归属一张活跃事项（多请求拆分靠 request_index）。 */
  linkMessage(todoId, messageUid, relation, sentTime, options = {}) {
    if (!messageUid) return false;
    const owner = this.activeOwner(messageUid);
    if (owner && owner !== todoId) {
      this.addEvent(todoId, 'message.skipped', { messageUid, owner, reason: '消息已归属其他活跃事项' });
      return false;
    }
    const conflict = options.preserveExisting
      ? 'DO NOTHING'
      : 'DO UPDATE SET relation = excluded.relation';
    const result = this.store.run(
      `INSERT INTO todo_messages (todo_id, message_uid, relation, sent_time, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(todo_id, message_uid) ${conflict}`,
      todoId,
      messageUid,
      relation,
      Number(sentTime) || Date.now(),
      Date.now()
    );
    return Boolean(result && Number(result.changes || 0) > 0);
  }

  activeOwner(messageUid) {
    const row = this.store.get(
      `SELECT tm.todo_id AS todoId
       FROM todo_messages tm JOIN todos t ON t.id = tm.todo_id
       WHERE tm.message_uid = ? AND t.status IN ('open','waiting') AND t.merged_into IS NULL
       LIMIT 1`,
      messageUid
    );
    return row ? row.todo_id : '';
  }

  recordDecision(messageUid, fields) {
    const current = this.store.get('SELECT attempts FROM message_analysis WHERE message_uid = ?', messageUid);
    const attempts = current ? Number(current.attempts || 0) : 0;
    this.store.run(
      `UPDATE message_analysis
       SET decision = ?, todo_id = ?, decisions_json = ?, responsibility = ?,
           attempts = ?, next_retry_at = 0, analyzed_at = ?, error = ?, generator_version = ?
       WHERE message_uid = ?`,
      String(fields.decision || 'no_action'),
      fields.todoId || null,
      JSON.stringify(fields.decisions_json || {}),
      String(fields.responsibility || ''),
      attempts,
      Date.now(),
      String(fields.error || '').slice(0, 500),
      GENERATOR_VERSION,
      messageUid
    );
  }

  // ---------------------------------------------------------------- 上下文

  selfNames() {
    const names = new Set();
    const saved = this.store.get("SELECT value FROM settings WHERE key = 'selfName'");
    if (saved && saved.value) names.add(saved.value);
    const myUserId = this.syncer ? this.syncer.myUserId() : '';
    if (myUserId) {
      const profile = this.store.get('SELECT name FROM profiles WHERE target_id = ?', myUserId);
      if (profile && profile.name) names.add(profile.name);
    }
    return [...names].filter(Boolean);
  }

  laterMessages(message) {
    return this.store.all(
      `SELECT message_uid AS uid, sender_id AS senderId, sender_name AS senderName, direction,
              content_text AS text, sent_time AS sentTime
       FROM messages
       WHERE conversation_id = ? AND sent_time > ?
       ORDER BY sent_time ASC LIMIT 12`,
      message.conversationId,
      Number(message.sentTime) || 0
    );
  }

  /** 取触发消息之前 12 条、之后 3 条，既保留页面地址等前文，又避免塞入整段群历史。 */
  contextMessages(conversationId, sentTime) {
    const before = this.store.all(
      `SELECT message_uid, sender_name, sender_id, direction, message_type, content_text AS text, sent_time
       FROM messages WHERE conversation_id = ? AND sent_time <= ?
       ORDER BY sent_time DESC LIMIT 12`,
      conversationId,
      Number(sentTime) || 0
    );
    const after = this.store.all(
      `SELECT message_uid, sender_name, sender_id, direction, message_type, content_text AS text, sent_time
       FROM messages WHERE conversation_id = ? AND sent_time > ?
       ORDER BY sent_time ASC LIMIT 3`,
      conversationId,
      Number(sentTime) || 0
    );
    return [...before.reverse(), ...after];
  }

  candidatesOf(conversationId) {
    return this.store.all(
      `SELECT id, title, summary, topic_key, status, needs_action_since, last_activity_at
       FROM todos
       WHERE conversation_id = ? AND status IN ('open','waiting','expired') AND merged_into IS NULL
       ORDER BY last_activity_at DESC LIMIT 5`,
      conversationId
    );
  }

  // ---------------------------------------------------------------- 过期

  /** 无活动事项自动过期：置顶、有截止时间、稍后中的不动。 */
  expire({ now = Date.now() } = {}) {
    const days = Number(this.config.idleExpireDays) || 7;
    const cutoff = now - days * 24 * 3600 * 1000;
    const rows = this.store.all(
      `SELECT id, status, last_activity_at FROM todos
       WHERE status IN ('open','waiting') AND merged_into IS NULL
         AND COALESCE(last_activity_at, updated_at, created_at, 0) < ?
         AND (due_at IS NULL OR due_at = 0)
         AND COALESCE(snoozed_until, 0) = 0
         AND COALESCE(is_pinned, 0) = 0
         AND COALESCE(expired_at, 0) = 0`,
      cutoff
    );
    for (const row of rows) {
      this.updateTodo(row.id, { status: 'expired', expired_at: now });
      this.addEvent(row.id, 'expired', { from: row.status, idleDays: days });
    }
    return { expired: rows.length };
  }
}

function normalizePriority(value, fallback) {
  const text = String(value || '').toLowerCase();
  if (text === 'high' || text === 'normal' || text === 'low') return text;
  return fallback || 'normal';
}

/** 项目 ID 归一化：按 id 或 name 命中已配置项目则返回其 id，未命中保留原值以兼容存量数据。 */
export function normalizeProjectId(projects, value) {
  const v = String(value || '').trim();
  if (!v) return '';
  const matched = (projects || []).find((p) => p && (p.id === v || p.name === v));
  return matched ? matched.id : v;
}

const CONTEXT_WINDOW_MS = 5 * 60 * 1000;
const OTHER_SENDER_WINDOW_MS = 3 * 60 * 1000;
const LOW_INFO_PATTERN = /^(?:这个|那个|上面|下面|这里|刚才那个)?(?:麻烦)?(?:帮[我忙]?)?(?:看一?下|查一?下|处理一?下|确认一?下|点一?下|改一?下|核实一?下|报错了?|不行|有问题|异常了?)[。！!？?]*$/;
const TRIVIAL_ACK_PATTERN = /^(?:好了|好的|收到|ok|okay|嗯|谢谢|可以了|没问题了?)[。！!~～]*$/i;

/** 去掉部门括号的简短发送人名称（如 "李万庆(沈阳分公司)" -> "李万庆"）。 */
function shortSenderName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '对方';
  return raw.replace(/[（(][^）)]*[）)]\s*$/, '').trim() || raw;
}

/** 清理单行首尾装饰符（如 "======测试应用批量重启结果通知=====" -> "测试应用批量重启结果通知"）。 */
function cleanDecorativeLine(line) {
  return String(line || '')
    .trim()
    .replace(/^[=\-*~_·—#]{2,}\s*/, '')
    .replace(/\s*[=\-*~_·—#]{2,}$/, '')
    .trim();
}

/** 剥离企业微信/融云消息前导的 @提及（支持 \u2005 与带括号部门名），保留正文。 */
export function stripLeadingMentions(text) {
  let value = String(text || '').trim();
  if (!value) return '';
  // 先剥离以 \u2005 结尾的前导 @提及（昵称中可能含空格或 emoji）
  value = value.replace(/^(?:@[^\u2005\r\n]{1,40}\u2005+\s*)+/, '').trim();
  // 再剥离常规空白分隔的前导 @提及（如 "@杨帅(沈阳分公司) @陈超(交易上海分公司) "）
  value = value.replace(/^(?:@[^\s@]{1,40}[\s,，:：]*)+/, '').trim();
  return value;
}

/** 拆解 [引用 某人: 摘要] 正文，避免截断在引用头里。 */
function parseReferenceText(text) {
  const raw = String(text || '').trim();
  if (!raw.startsWith('[引用')) return { quote: '', body: raw };
  const closeIdx = raw.indexOf(']');
  if (closeIdx < 0) return { quote: '', body: raw };
  return {
    quote: raw.slice(1, closeIdx).trim(),
    body: raw.slice(closeIdx + 1).trim()
  };
}

/** 温和截断标题，优先在合适边界收尾并补省略号。 */
function truncateTitle(text, maxLen = 28) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/** 判断文本是否为纯链接消息。 */
function isUrlOnly(text) {
  return /^(?:view-source:)?https?:\/\/\S+$/i.test(String(text || '').trim());
}

/** 从链接文本生成可读短标签。 */
function describeUrl(url) {
  const cleaned = String(url || '').trim().replace(/^view-source:/i, '');
  try {
    const u = new URL(cleaned);
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    if (/workflow|process/i.test(u.pathname)) return `流程链接（${u.host}）`;
    if (seg) return `${u.host}/${seg.slice(0, 24)}`;
    return u.host;
  } catch {
    return cleaned.slice(0, 40);
  }
}

/** 收集紧邻消息的上下文线索（文字、图片、文件、链接）。 */
function collectNearbyClues(anchor, contextMessages, { sameSenderOnly }) {
  const anchorTime = Number(anchor.sentTime || anchor.sent_time || 0);
  const anchorUid = String(anchor.uid || anchor.message_uid || '');
  const anchorSenderId = String(anchor.senderId || anchor.sender_id || '');
  const anchorSenderName = String(anchor.senderName || anchor.sender_name || '');
  const windowMs = sameSenderOnly ? CONTEXT_WINDOW_MS : OTHER_SENDER_WINDOW_MS;

  const candidates = (contextMessages || [])
    .filter((item) => {
      if (!item) return false;
      const uid = String(item.message_uid || item.uid || '');
      if (anchorUid && uid === anchorUid) return false;
      if (Number(item.direction) === 1) return false;
      const sentTime = Number(item.sent_time || item.sentTime || 0);
      if (!sentTime || !anchorTime) return false;
      const diff = sentTime - anchorTime;
      if (sameSenderOnly) {
        if (Math.abs(diff) > windowMs) return false;
        const itemSenderId = String(item.sender_id || item.senderId || '');
        const itemSenderName = String(item.sender_name || item.senderName || '');
        const same = (anchorSenderId && itemSenderId && anchorSenderId === itemSenderId)
          || (!anchorSenderId && anchorSenderName && itemSenderName === anchorSenderName);
        if (!same) return false;
      } else {
        // 他人消息只看触发前（避免把后面无关群聊拉进来）
        if (diff > 0 || Math.abs(diff) > windowMs) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const da = Math.abs(Number(a.sent_time || a.sentTime || 0) - anchorTime);
      const db = Math.abs(Number(b.sent_time || b.sentTime || 0) - anchorTime);
      return da - db;
    });

  const texts = [];
  const urls = [];
  const files = [];
  let imageCount = 0;

  for (const item of candidates) {
    const raw = String(item.text || item.content_text || '').trim();
    const type = String(item.message_type || item.type || '');
    if (!raw) continue;
    if (type === 'ImageMessage' || /^\[图片\]/.test(raw)) {
      imageCount += 1;
      continue;
    }
    if (type === 'FileMessage' || type === 'LocalFileMessage' || /^\[(?:本地)?文件\]/.test(raw)) {
      const m = raw.match(/^\[(?:本地)?文件\]\s*([^<(]+)/);
      files.push(m ? m[1].trim() : '附件');
      continue;
    }
    if (/^\[(群通知|群公告|通知|撤回|语音|表情|名片|合并转发|视频)/.test(raw)) continue;
    if (isUrlOnly(raw)) {
      urls.push(raw);
      continue;
    }
    const { body } = parseReferenceText(raw);
    const cleaned = stripLeadingMentions(body)
      .split(/\r?\n/)
      .map(cleanDecorativeLine)
      .filter(Boolean)
      .join(' ');
    if (cleaned.length < 3) continue;
    if (TRIVIAL_ACK_PATTERN.test(cleaned)) continue;
    texts.push({
      text: cleaned,
      sender: shortSenderName(item.sender_name || item.senderName || ''),
      after: Number(item.sent_time || item.sentTime || 0) > anchorTime
    });
  }

  return { texts, urls, files, imageCount };
}

/**
 * 规则兜底卡片的标题与摘要合成（模型离线或降级时使用）。
 *
 * 解决：
 *  1. 纯 @我 消息（如 "@杨帅(沈阳分公司)"）无正文时，自动从紧邻前后消息/截图/链接补全内容；
 *  2. 极短指代语（"这个看下""报错了"）自动融合紧邻上下文或附件提示；
 *  3. 清理 === 分隔符与引用头截断，避免标题与摘要原样重复。
 */
export function synthesizeFallbackTodo({ message, conversation, contextMessages = [] }) {
  const rawText = String((message && (message.text || message.content_text)) || '').trim();
  const sender = shortSenderName(message && (message.senderName || message.sender_name));
  const convType = Number((conversation && (conversation.conversation_type ?? conversation.conversationType)) || 1);
  const { quote, body } = parseReferenceText(rawText);
  const hadLeadingMention = /^@/.test(body);
  const withoutMentions = stripLeadingMentions(body);

  const lines = withoutMentions
    .split(/\r?\n/)
    .map(cleanDecorativeLine)
    .filter(Boolean);
  const primaryText = lines.join(' ').trim();

  const isMentionOnly = primaryText.length === 0;
  const isLowInfo = !isMentionOnly && (
    primaryText.length <= 4
    || LOW_INFO_PATTERN.test(primaryText)
  );

  // 同发送人紧邻上下文
  const sameClues = collectNearbyClues(message || {}, contextMessages, { sameSenderOnly: true });
  const hasAttachments = sameClues.imageCount > 0 || sameClues.files.length > 0 || sameClues.urls.length > 0;
  const attachParts = [];
  if (sameClues.imageCount > 0) attachParts.push(sameClues.imageCount > 1 ? `附${sameClues.imageCount}张截图` : '附截图');
  if (sameClues.files.length > 0) attachParts.push(`附文件 ${sameClues.files[0]}`);
  if (sameClues.urls.length > 0) attachParts.push('附链接');
  const attachNote = attachParts.join('、');

  // 1) 纯 @我 消息：必须从紧邻上下文提取实际诉求
  if (isMentionOnly) {
    let bestText = sameClues.texts[0] || null;
    if (!bestText && convType === 3) {
      const otherClues = collectNearbyClues(message || {}, contextMessages, { sameSenderOnly: false });
      bestText = otherClues.texts[0] || null;
    }
    if (bestText) {
      const title = truncateTitle(bestText.text, 28);
      const actor = bestText.sender && bestText.sender !== sender ? `${sender}@我关注 ${bestText.sender}` : `${sender}@我`;
      const summary = `${actor}${attachNote ? `（${attachNote}）` : ''}：${bestText.text}`.slice(0, 200);
      return { title, summary };
    }
    if (sameClues.urls.length > 0) {
      const urlDesc = describeUrl(sameClues.urls[0]);
      return {
        title: truncateTitle(`${sender}@我查看${urlDesc}`, 28),
        summary: `${sender}@我发来链接${sameClues.imageCount ? '并附截图' : ''}：${sameClues.urls[0]}`.slice(0, 200)
      };
    }
    if (sameClues.files.length > 0) {
      return {
        title: truncateTitle(`${sender}@我查看文件：${sameClues.files[0]}`, 28),
        summary: `${sender}@我发送了文件 ${sameClues.files.join('、')}，请打开工单查看`.slice(0, 200)
      };
    }
    if (sameClues.imageCount > 0) {
      return {
        title: `${sender}@我查看截图`,
        summary: `${sender}发送了${sameClues.imageCount > 1 ? `${sameClues.imageCount}张` : ''}截图并@我，请打开工单查看原图与上下文`
      };
    }
    const convName = String((conversation && conversation.title) || '').trim();
    return {
      title: truncateTitle(`${sender}在会话中@我`, 28),
      summary: `${sender}${convName ? `在「${convName}」` : ''}发来 @提及，暂无更多文字，请打开工单查看会话上下文`
    };
  }

  // 2) 极短指代语（如 "这个看下"、"报错了"、"水利也不行"）：融合同发送人紧邻内容或附件
  if (isLowInfo) {
    if (sameClues.texts.length > 0) {
      const ctx = sameClues.texts[0].text;
      return {
        title: truncateTitle(ctx, 28),
        summary: `${sender}（${primaryText}${attachNote ? `，${attachNote}` : ''}）：${ctx}`.slice(0, 200)
      };
    }
    if (hasAttachments) {
      return {
        title: truncateTitle(`${sender}：${primaryText}（${attachNote}）`, 28),
        summary: `${sender}发送“${primaryText}”并${attachNote}，请打开工单查看详情`.slice(0, 200)
      };
    }
    return {
      title: truncateTitle(`${sender}：${primaryText}`, 28),
      summary: quote ? `${sender}回复（${quote.slice(0, 60)}）：${primaryText}`.slice(0, 200) : `${sender}：${primaryText}`
    };
  }

  // 3) 结构化多行消息（如 "===测试应用批量整改结果===\n项目名称：...\n规则编号：..."）
  if (lines.length >= 2 && lines[0].length <= 24) {
    const heading = lines[0];
    const rest = lines.slice(1);
    const projectLine = rest.find((l) => /^项目名称[：:]/.test(l));
    const title = projectLine
      ? truncateTitle(`${heading} · ${projectLine.replace(/^项目名称[：:]\s*/, '')}`, 30)
      : truncateTitle(heading, 28);
    const summary = joinLinesNaturally(rest).slice(0, 200);
    return { title, summary };
  }

  // 4) 普通单行/长文本消息（已剥离前导 @提及 和装饰符）
  const normalizedBody = primaryText.replace(/\s+/g, ' ').trim();
  const title = truncateTitle(normalizedBody, 28);
  const prefix = hadLeadingMention ? `${sender}@我` : sender;
  const summaryBody = quote
    ? `${prefix}回复（${quote.slice(0, 48)}）：${normalizedBody}`
    : attachNote
      ? `${prefix}（${attachNote}）：${normalizedBody}`
      : normalizedBody.length > title.length
        ? normalizedBody
        : `${prefix}：${normalizedBody}`;
  return {
    title,
    summary: summaryBody.slice(0, 200)
  };
}

/** 合并多行正文：行末已有句末标点时直接拼接，否则用中文分号分隔，避免出现 "。；"。 */
function joinLinesNaturally(lines) {
  let out = '';
  for (const raw of lines || []) {
    const line = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (!out) {
      out = line;
    } else if (/[。！？；;]$/.test(out)) {
      out += line;
    } else {
      out += `；${line}`;
    }
  }
  return out;
}
