/**
 * OA 消息中心服务（M1 基础 + M2 增量轮询/同源折叠 + M3 研判与反馈闭环 + M4 调度 + M6 自动办理框架）。
 *
 * 职责：
 * - 管理 OaAdapter（真实 McpOaAdapter / 离线 MockOaAdapter）
 * - 受总开关 oaWidgetEnabled 保护：关闭时拒绝后台轮询与自动研判
 * - 将拉取到的标准化 OA 消息幂等写入 SQLite oa_messages（按 message_guid + content_hash 去重）
 * - 增量轮询：先比对各分类未读数，仅拉取变化分类；连续失败指数退避
 * - 同源模板折叠：相同 template_key 的系统机器人/告警类消息按最新一条归并展示
 * - 双层研判：L1 硬规则 + L2 AI（不可用时降级纯规则），结果缓存到 oa_verdicts
 * - 状态机与反馈闭环：跟进状态、日程写入 oa_schedules、用户规则 CRUD、超期清理
 * - 持久化提醒调度（OaScheduler）与安全白名单自动办理（OaAutoHandler）
 */
import { McpOaAdapter, computeTemplateKey, normalizeGroupTitle } from './adapter.js';
import { MockOaAdapter } from './mock-adapter.js';
import { evaluateRules, PRIORITIES, RULE_KINDS } from './rules.js';
import { aiTriage } from './triage.js';
import { OaScheduler } from './scheduler.js';
import { OaAutoHandler } from './auto-handler.js';
import {
  analyzeMailDetail,
  classifyMailType,
  isMailDetailUrl,
  mailDetailFromRow,
  withBodyTemplateKey
} from './mail-detail.js';

/** 距上次全量拉取超过该间隔时必须补一次全量。 */
const FULL_SYNC_INTERVAL_MS = 15 * 60 * 1000;
/** 退避上限 15 分钟。 */
const MAX_BACKOFF_MS = 15 * 60 * 1000;
/** 临期提醒提前量：1 小时。 */
const DDL_REMIND_BEFORE_MS = 60 * 60 * 1000;
/** 轮询最小间隔 30 秒。 */
const MIN_POLL_INTERVAL_SEC = 30;

export class OaService {
  constructor({ store, config, bridge, logger, adapter = null, llm = null, now = null, emit = null, autoExecutor = undefined }) {
    this.store = store;
    this.config = config;
    this.bridge = bridge;
    this.logger = logger || console;
    this.customAdapter = adapter;
    this.llm = llm;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.emit = typeof emit === 'function' ? emit : () => {};
    this.mcpAdapter = bridge ? new McpOaAdapter(bridge, this.logger) : null;
    this.mockAdapter = new MockOaAdapter();
    this.running = false;
    this.polling = false;
    this.triaging = false;
    this.lastSyncAt = 0;
    this.lastFullSyncAt = 0;
    this.lastPollAt = 0;
    this.pollFailures = 0;
    this.nextPollAt = 0;
    this.lastError = '';
    this.scheduler = new OaScheduler({
      store,
      config,
      logger: this.logger,
      emit: this.emit,
      now: this.now
    });
    const resolvedExecutor =
      autoExecutor !== undefined
        ? autoExecutor
        : {
            execute: async (msg) => {
              const ad = this.adapter();
              if (!ad || typeof ad.executeTaskConfirm !== 'function') {
                return { ok: false, mode: 'live', status: 'degraded', reason: '当前适配器不支持自动接收确认执行器' };
              }
              return ad.executeTaskConfirm(msg.linkUrl, { dryRun: false });
            }
          };
    this.autoHandler = new OaAutoHandler({
      store,
      config,
      logger: this.logger,
      now: this.now,
      service: this,
      executor: resolvedExecutor
    });
  }

  /** 按配置选择当前适配器（支持测试注入 customAdapter 或 oaUseMock 开关）。 */
  adapter() {
    if (this.customAdapter) return this.customAdapter;
    if (this.config && this.config.oaUseMock) return this.mockAdapter;
    return this.mcpAdapter || this.mockAdapter;
  }

  enabled() {
    return Boolean(this.config && this.config.oaWidgetEnabled);
  }

  async status() {
    const ad = this.adapter();
    const cap = await ad.capabilities();
    const msgRow = this.store.get('SELECT COUNT(*) AS c FROM oa_messages');
    const unreadRow = this.store.get('SELECT COUNT(*) AS c FROM oa_messages WHERE is_read = 0');
    return {
      enabled: this.enabled(),
      useMock: Boolean(this.config && this.config.oaUseMock),
      mode: ad.mode,
      capabilities: cap,
      totalMessages: Number((msgRow && msgRow.c) || 0),
      unreadMessages: Number((unreadRow && unreadRow.c) || 0),
      running: this.running || this.polling || this.triaging,
      lastSyncAt: this.lastSyncAt,
      lastFullSyncAt: this.lastFullSyncAt,
      lastPollAt: this.lastPollAt,
      pollFailures: this.pollFailures,
      nextPollAt: this.nextPollAt,
      lastError: this.lastError
    };
  }

  async listTypes() {
    return this.adapter().listTypes();
  }

  // ------------------------------------------------------------ settings 辅助

  readSetting(key) {
    const row = this.store.get('SELECT value FROM settings WHERE key = ?', key);
    return row && row.value != null ? String(row.value) : '';
  }

  writeSetting(key, value) {
    this.store.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      String(value)
    );
  }

  readJsonSetting(key, fallback) {
    const raw = this.readSetting(key);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  // ------------------------------------------------------------ M1 同步

  /** 内部翻页 + 幂等入库，不含锁与开关判断。 */
  async _syncPages(ad, typeMap, { typeGuid = '', status = 'all', pageSize = 20, maxPages = 5 } = {}) {
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    let fetched = 0;
    let hasMore = false;
    for (let page = 0; page < maxPages; page += 1) {
      const res = await ad.listMessages(
        { typeGuid, status, first: page * pageSize, pageSize },
        typeMap
      );
      const batch = res.list || [];
      fetched += batch.length;
      const stats = this.upsertMessages(batch);
      inserted += stats.inserted;
      updated += stats.updated;
      unchanged += stats.unchanged;
      hasMore = Boolean(res.hasMore && batch.length >= pageSize);
      if (!hasMore) break;
    }
    return { fetched, inserted, updated, unchanged, hasMore };
  }

  /**
   * 单次同步（幂等 upsert）。
   * - 未启用总开关时，除非显式传入 force: true，否则直接跳过不发请求。
   */
  async syncOnce({ force = false, typeGuid = '', status = 'all', pageSize = 20, maxPages = 5 } = {}) {
    if (!this.enabled() && !force) {
      return { skipped: true, reason: 'disabled', inserted: 0, updated: 0, unchanged: 0, total: 0 };
    }
    if (this.running || this.polling) {
      return { skipped: true, reason: 'already-running', inserted: 0, updated: 0, unchanged: 0, total: 0 };
    }
    this.running = true;
    const ad = this.adapter();
    try {
      const types = await ad.listTypes();
      const typeMap = new Map(types.map((t) => [t.id, t]));
      const stats = await this._syncPages(ad, typeMap, { typeGuid, status, pageSize, maxPages });
      // 全量拉取（未指定分类）且「全部」未拉完时，额外按各未读二级分类拉取未读项，避免任务提醒/待办被大量播报顶出前 100 条
      if (!typeGuid && status !== 'read' && status !== '1' && stats.hasMore) {
        for (const t of types) {
          if (!t.id || !(Number(t.unread) > 0)) continue;
          const sub = await this._syncPages(ad, typeMap, {
            typeGuid: t.id,
            status: '0',
            pageSize: Math.min(50, Math.max(pageSize, 20)),
            maxPages: 3
          });
          stats.fetched += sub.fetched;
          stats.inserted += sub.inserted;
          stats.updated += sub.updated;
          stats.unchanged += sub.unchanged;
        }
      }
      this.lastSyncAt = this.now();
      this.lastError = '';
      if (stats.inserted > 0 || stats.updated > 0) {
        try {
          this.emit('oa:updated', {
            reason: 'sync_completed',
            inserted: stats.inserted,
            updated: stats.updated
          });
        } catch {
          /* 事件广播失败不阻断同步返回 */
        }
      }
      return {
        skipped: false,
        mode: ad.mode,
        ...stats,
        lastSyncAt: this.lastSyncAt
      };
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.running = false;
    }
  }

  // ------------------------------------------------------------ M2 增量轮询

  _pollIntervalMs() {
    const sec = Math.max(MIN_POLL_INTERVAL_SEC, Number(this.config && this.config.oaPollIntervalSec) || 120);
    return sec * 1000;
  }

  /**
   * 轻量增量轮询：
   * 1. 先 listTypes() 获取各分类未读数，与 settings.oaTypeCounts 快照比对；
   * 2. 仅当未读数变化、首次轮询、或距上次全量拉取超过 15 分钟时才拉取消息；
   * 3. 连续失败按 1→2→4 倍退避（上限 15 分钟），成功即重置；内有防重入锁。
   * 总开关关闭时立即跳过，不发任何外部请求。
   */
  async pollOnce() {
    const empty = { fetched: 0, inserted: 0, updated: 0, unchanged: 0 };
    if (!this.enabled()) {
      return { skipped: true, reason: 'disabled', fullSync: false, changedTypes: [], ...empty };
    }
    if (this.polling || this.running) {
      return { skipped: true, reason: 'already-running', fullSync: false, changedTypes: [], ...empty };
    }
    const now = this.now();
    if (this.nextPollAt && now < this.nextPollAt) {
      return {
        skipped: true,
        reason: 'backoff',
        failures: this.pollFailures,
        nextPollAt: this.nextPollAt,
        retryAfterMs: this.nextPollAt - now,
        fullSync: false,
        changedTypes: [],
        ...empty
      };
    }
    this.polling = true;
    const ad = this.adapter();
    try {
      const types = await ad.listTypes();
      const typeMap = new Map(types.map((t) => [t.id, t]));
      const counts = {};
      for (const t of types) counts[t.id] = Number(t.unread) || 0;

      const prev = this.readJsonSetting('oaTypeCounts', null);
      const isFirst = !prev;
      const fullDue = isFirst || !this.lastFullSyncAt || now - this.lastFullSyncAt >= FULL_SYNC_INTERVAL_MS;
      const changedTypes = isFirst
        ? types.map((t) => t.id)
        : types.filter((t) => Number(prev[t.id] ?? -1) !== counts[t.id]).map((t) => t.id);

      if (!fullDue && changedTypes.length === 0) {
        this.lastPollAt = now;
        this.lastError = '';
        this.pollFailures = 0;
        this.nextPollAt = 0;
        return { skipped: true, reason: 'no-change', fullSync: false, changedTypes: [], counts, ...empty, polledAt: now };
      }

      const targets = fullDue ? [''] : changedTypes;
      let fetched = 0;
      let inserted = 0;
      let updated = 0;
      let unchanged = 0;
      let fullHasMore = false;
      for (const typeGuid of targets) {
        const stats = await this._syncPages(ad, typeMap, {
          typeGuid,
          status: 'all',
          pageSize: 20,
          maxPages: 5
        });
        fetched += stats.fetched;
        inserted += stats.inserted;
        updated += stats.updated;
        unchanged += stats.unchanged;
        if (stats.hasMore) fullHasMore = true;
      }
      if (fullDue && fullHasMore) {
        for (const t of types) {
          if (!t.id || !(Number(t.unread) > 0)) continue;
          const sub = await this._syncPages(ad, typeMap, {
            typeGuid: t.id,
            status: '0',
            pageSize: 50,
            maxPages: 2
          });
          fetched += sub.fetched;
          inserted += sub.inserted;
          updated += sub.updated;
          unchanged += sub.unchanged;
        }
      }

      this.writeSetting('oaTypeCounts', JSON.stringify(counts));
      if (fullDue) this.lastFullSyncAt = now;
      this.lastPollAt = now;
      this.lastSyncAt = now;
      this.lastError = '';
      this.pollFailures = 0;
      this.nextPollAt = 0;
      const changed = fullDue ? types.map((t) => t.id) : changedTypes;
      return {
        skipped: false,
        mode: ad.mode,
        fullSync: fullDue,
        changedTypes: changed,
        counts,
        fetched,
        inserted,
        updated,
        unchanged,
        polledAt: now
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastError = message;
      this.pollFailures += 1;
      const baseMs = this._pollIntervalMs();
      const backoffMs = Math.min(MAX_BACKOFF_MS, baseMs * Math.pow(2, this.pollFailures - 1));
      this.nextPollAt = this.now() + backoffMs;
      return {
        skipped: false,
        error: message,
        failures: this.pollFailures,
        backoffMs,
        nextPollAt: this.nextPollAt,
        fullSync: false,
        changedTypes: [],
        ...empty
      };
    } finally {
      this.polling = false;
    }
  }

  /** 幂等入库：按 message_guid 主键，仅在 content_hash 变更时记为 updated。 */
  upsertMessages(messages) {
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    if (!messages || !messages.length) return { inserted, updated, unchanged };

    const now = this.now();
    this.store.transaction(() => {
      for (const msg of messages) {
        if (!msg || !msg.messageGuid) continue;
        const existing = this.store.get(
          'SELECT content_hash, is_read, template_key FROM oa_messages WHERE message_guid = ?',
          msg.messageGuid
        );
        if (!existing) {
          this.store.run(
            `INSERT INTO oa_messages (
              message_guid, type_guid, type_name, title, content_html, content_text,
              from_user, send_time, send_time_raw, is_read, link_url,
              content_hash, template_key, raw_json, synced_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            msg.messageGuid,
            msg.typeGuid,
            msg.typeName,
            msg.title,
            msg.contentHtml,
            msg.contentText,
            msg.fromUser,
            msg.sendTime,
            msg.sendTimeRaw,
            msg.isRead ? 1 : 0,
            msg.linkUrl,
            msg.contentHash,
            msg.templateKey,
            msg.rawJson,
            now,
            now
          );
          inserted += 1;
          continue;
        }
        const existingKey = String(existing.template_key || '');
        const existingVerified = existingKey.includes(':b:');
        const nextTemplateKey =
          existingVerified && existing.content_hash === msg.contentHash
            ? existingKey
            : String(msg.templateKey || '');
        if (
          existing.content_hash !== msg.contentHash ||
          Number(existing.is_read) !== (msg.isRead ? 1 : 0) ||
          existingKey !== nextTemplateKey
        ) {
          this.store.run(
            `UPDATE oa_messages SET
              type_guid = ?, type_name = ?, title = ?, content_html = ?, content_text = ?,
              from_user = ?, send_time = ?, send_time_raw = ?, is_read = ?, link_url = ?,
              content_hash = ?, template_key = ?, raw_json = ?, updated_at = ?
            WHERE message_guid = ?`,
            msg.typeGuid,
            msg.typeName,
            msg.title,
            msg.contentHtml,
            msg.contentText,
            msg.fromUser,
            msg.sendTime,
            msg.sendTimeRaw,
            msg.isRead ? 1 : 0,
            msg.linkUrl,
            msg.contentHash,
            nextTemplateKey,
            msg.rawJson,
            now,
            msg.messageGuid
          );
          updated += 1;
        } else {
          unchanged += 1;
        }
      }
    });
    return { inserted, updated, unchanged };
  }

  // ------------------------------------------------------------ 查询与同源折叠

  readVerdictMeta() {
    return this.readJsonSetting('oaVerdictMeta', {});
  }

  /** 从本地 SQLite 查询已同步的 OA 消息（联表带上研判结果）。 */
  listMessages({
    typeGuid = '',
    readState = 'all',
    keyword = '',
    limit = 50,
    offset = 0,
    groupByTemplate = false
  } = {}) {
    const where = [];
    const params = [];
    if (typeGuid) {
      where.push('m.type_guid = ?');
      params.push(String(typeGuid));
    }
    if (readState === 'unread' || readState === '0') {
      where.push('m.is_read = 0');
    } else if (readState === 'read' || readState === '1') {
      where.push('m.is_read = 1');
    }
    if (keyword) {
      where.push('(m.title LIKE ? OR m.content_text LIKE ? OR m.from_user LIKE ?)');
      const like = `%${String(keyword).trim()}%`;
      params.push(like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const safeOffset = Math.max(0, Number(offset) || 0);

    const rows = this.store.all(
      `SELECT
        m.message_guid AS messageGuid,
        m.type_guid AS typeGuid,
        m.type_name AS typeName,
        m.title,
        m.content_text AS contentText,
        m.from_user AS fromUser,
        m.send_time AS sendTime,
        m.send_time_raw AS sendTimeRaw,
        m.is_read AS isRead,
        m.link_url AS linkUrl,
        m.content_hash AS contentHash,
        m.template_key AS templateKey,
        m.synced_at AS syncedAt,
        v.priority,
        v.category,
        v.reason,
        v.ddl_at AS ddlAt,
        v.action_summary AS actionSummary,
        v.confidence,
        v.source,
        v.followup_status AS followupStatus,
        d.mail_type AS mailType,
        d.user_role AS userRole,
        d.mentioned_me AS mentionedMe,
        d.labels_json AS labelsJson,
        d.feedbacks_json AS feedbacksJson,
        d.fetched_at AS mailDetailFetchedAt
      FROM oa_messages m
      LEFT JOIN oa_verdicts v ON v.message_guid = m.message_guid
      LEFT JOIN oa_mail_details d ON d.message_guid = m.message_guid
      ${whereSql}
      ORDER BY m.send_time DESC
      LIMIT ? OFFSET ?`,
      ...params,
      safeLimit,
      safeOffset
    );
    const countRow = this.store.get(`SELECT COUNT(*) AS c FROM oa_messages m ${whereSql}`, ...params);
    const metaMap = this.readVerdictMeta();
    const mapped = rows.map((r) => {
      let labels = [];
      let feedbackCount = 0;
      try {
        const parsedLabels = JSON.parse(String(r.labelsJson || '[]'));
        if (Array.isArray(parsedLabels)) labels = parsedLabels;
      } catch {
        labels = [];
      }
      try {
        const parsedFb = JSON.parse(String(r.feedbacksJson || '[]'));
        if (Array.isArray(parsedFb)) feedbackCount = parsedFb.length;
      } catch {
        feedbackCount = 0;
      }
      const computedTemplateKey = r.templateKey || computeTemplateKey(r);
      const effectiveMailType =
        r.mailType || (/邮件/.test(String(r.typeName || '')) ? classifyMailType(r, { labels }) : '');
      const item = {
        messageGuid: r.messageGuid,
        typeGuid: r.typeGuid,
        typeName: r.typeName,
        title: r.title,
        groupTitle: normalizeGroupTitle(r.title),
        contentText: r.contentText,
        fromUser: r.fromUser,
        sendTime: r.sendTime,
        sendTimeRaw: r.sendTimeRaw,
        isRead: Boolean(r.isRead),
        linkUrl: r.linkUrl,
        contentHash: r.contentHash,
        templateKey: computedTemplateKey,
        syncedAt: r.syncedAt,
        priority: r.priority,
        category: r.category,
        reason: r.reason,
        ddlAt: r.ddlAt,
        actionSummary: r.actionSummary,
        confidence: r.confidence,
        source: r.source,
        followupStatus: r.followupStatus,
        mailType: effectiveMailType,
        userRole: r.userRole || 'unknown',
        mentionedMe: Boolean(r.mentionedMe),
        labels,
        feedbackCount,
        hasMailDetail: Boolean(r.mailDetailFetchedAt)
      };
      const meta = metaMap[r.messageGuid];
      if (meta && meta.autoHandleCandidate) item.autoHandleCandidate = meta.autoHandleCandidate;
      return item;
    });

    let items = mapped;
    if (groupByTemplate) {
      items = [];
      const primaryIndexByTemplate = new Map();
      for (const row of mapped) {
        const key = row.templateKey ? String(row.templateKey) : '';
        const groupable = Boolean(key) && isSystemBotOrAlarmRow(row);
        const statusBucket =
          row.priority === 'filtered' || row.followupStatus === 'filtered'
            ? 'filtered'
            : ['done', 'ignored', 'archived'].includes(String(row.followupStatus || ''))
              ? 'closed'
              : 'active';
        const bucketKey = `${statusBucket}:${key}`;
        if (groupable && primaryIndexByTemplate.has(bucketKey)) {
          const primary = items[primaryIndexByTemplate.get(bucketKey)];
          primary.collapsedCount += 1;
          primary.collapsedGuids.push(row.messageGuid);
          const ts = Number(row.sendTime || 0);
          if (ts > 0 && (!primary.groupFirstSendTime || ts < primary.groupFirstSendTime)) {
            primary.groupFirstSendTime = ts;
          }
          continue;
        }
        const ts = Number(row.sendTime || 0);
        const item = {
          ...row,
          collapsedCount: 0,
          collapsedGuids: [],
          groupFirstSendTime: ts,
          groupLastSendTime: ts
        };
        if (groupable) primaryIndexByTemplate.set(bucketKey, items.length);
        items.push(item);
      }
    }

    return {
      items,
      total: Number((countRow && countRow.c) || 0)
    };
  }

  // ------------------------------------------------------------ M3 规则与研判

  mapRuleRow(row) {
    return {
      id: row.id,
      kind: row.kind,
      pattern: row.pattern,
      targetPriority: row.target_priority || '',
      enabled: Boolean(row.enabled),
      note: row.note || '',
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0
    };
  }

  loadRules() {
    return this.store
      .all('SELECT * FROM oa_rules WHERE enabled = 1 ORDER BY created_at ASC')
      .map((row) => this.mapRuleRow(row));
  }

  listRules() {
    return this.store
      .all('SELECT * FROM oa_rules ORDER BY created_at DESC')
      .map((row) => this.mapRuleRow(row));
  }

  getRule(id) {
    const row = this.store.get('SELECT * FROM oa_rules WHERE id = ?', String(id || ''));
    return row ? this.mapRuleRow(row) : null;
  }

  saveRule(input = {}) {
    const kind = String(input.kind || '').trim();
    if (!RULE_KINDS.includes(kind)) {
      throw new Error(`不支持的规则类型：${kind || '空'}`);
    }
    const pattern = String(input.pattern || '').trim();
    if (!pattern) throw new Error('规则匹配内容不能为空');
    if (pattern.length > 200) throw new Error('规则匹配内容不能超过 200 字');
    const rawTarget = input.targetPriority !== undefined ? input.targetPriority : input.target_priority;
    const targetPriority = String(rawTarget || '').trim();
    if (targetPriority && !PRIORITIES.includes(targetPriority)) {
      throw new Error('目标优先级只能是 P0/P1/P2/filtered');
    }
    const enabled = input.enabled === false || input.enabled === 0 || input.enabled === 'false' ? 0 : 1;
    const note = String(input.note || '').slice(0, 200);
    const now = this.now();

    let id = String(input.id || '').trim();
    if (id) {
      const existing = this.store.get('SELECT id FROM oa_rules WHERE id = ?', id);
      if (existing) {
        this.store.run(
          'UPDATE oa_rules SET kind = ?, pattern = ?, target_priority = ?, enabled = ?, note = ?, updated_at = ? WHERE id = ?',
          kind,
          pattern,
          targetPriority,
          enabled,
          note,
          now,
          id
        );
        this.reapplyUserRules();
        return this.getRule(id);
      }
    } else {
      const duplicate = this.store.get(
        'SELECT id FROM oa_rules WHERE kind = ? AND pattern = ? ORDER BY created_at ASC LIMIT 1',
        kind,
        pattern
      );
      if (duplicate) {
        id = duplicate.id;
        this.store.run(
          'UPDATE oa_rules SET target_priority = ?, enabled = ?, note = ?, updated_at = ? WHERE id = ?',
          targetPriority,
          enabled,
          note,
          now,
          id
        );
        this.reapplyUserRules();
        return this.getRule(id);
      }
    }
    if (!id) id = `rule-${kind}-${now}-${Math.random().toString(36).slice(2, 8)}`;
    this.store.run(
      'INSERT INTO oa_rules (id, kind, pattern, target_priority, enabled, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      kind,
      pattern,
      targetPriority,
      enabled,
      note,
      now,
      now
    );
    this.reapplyUserRules();
    return this.getRule(id);
  }

  deleteRule(id) {
    const key = String(id || '').trim();
    const existing = this.store.get('SELECT id FROM oa_rules WHERE id = ?', key);
    if (!existing) return { ok: false, deleted: 0, id: key };
    this.store.run('DELETE FROM oa_rules WHERE id = ?', existing.id);
    this.reapplyUserRules();
    return { ok: true, deleted: 1, id: existing.id };
  }

  /**
   * 规则变更后立即对已有未完结消息重算本地 L1 规则（零 AI 消耗），
   * 并广播 oa:updated 让主面板与桌面浮窗即时刷新。
   */
  reapplyUserRules() {
    const now = this.now();
    const rules = this.loadRules();
    const rows = this.store.all(
      `SELECT m.message_guid, m.type_guid, m.type_name, m.title, m.content_text, m.from_user,
              m.send_time, m.is_read, m.link_url, m.content_hash, m.template_key,
              v.priority AS cur_priority, v.source AS cur_source, v.followup_status AS cur_status
       FROM oa_messages m
       LEFT JOIN oa_verdicts v ON v.message_guid = m.message_guid`
    );
    let updated = 0;
    const hashMap = this.readVerdictHashes();
    for (const row of rows) {
      if (['done', 'ignored'].includes(String(row.cur_status || ''))) continue;
      const msg = this.messageFromRow(row);
      const evaluation = evaluateRules(msg, { config: this.config, rules, now });
      const next = evaluation.verdict;
      const hitUserRule = next.source === 'user_rule';
      const wasUserRule = row.cur_source === 'user_rule';
      if (!hitUserRule && !wasUserRule) continue;
      if (
        row.cur_priority === next.priority &&
        row.cur_source === next.source &&
        row.cur_status === next.followupStatus
      ) {
        continue;
      }
      if (evaluation.autoHandleCandidate && !next.autoHandleCandidate) {
        next.autoHandleCandidate = evaluation.autoHandleCandidate;
      }
      this.persistVerdict(next, { force: true, now, contentHash: msg.contentHash, hashMap });
      if (next.priority === 'filtered' || next.followupStatus === 'filtered') {
        this.store.run(
          "UPDATE oa_schedules SET status = 'cancelled' WHERE message_guid = ? AND status = 'pending'",
          msg.messageGuid
        );
      }
      updated += 1;
    }
    if (updated > 0) {
      this.writeSetting('oaVerdictHashes', JSON.stringify(hashMap));
      try {
        this.emit('oa:updated', { reason: 'rules_changed', updated });
      } catch {
        /* 事件通知失败不阻断规则保存 */
      }
    }
    return { updated };
  }

  messageFromRow(row) {
    let targetUserId = '';
    let targetUserName = '';
    if (row.raw_json) {
      try {
        const parsed = JSON.parse(String(row.raw_json));
        targetUserId = String(parsed.targetuserid || parsed.targetUserId || '').trim();
        targetUserName = String(parsed.targetusername || parsed.targetUserName || '').trim();
      } catch {
        /* ignore */
      }
    }
    return {
      messageGuid: row.message_guid,
      typeGuid: row.type_guid || '',
      typeName: row.type_name || '',
      title: row.title || '',
      contentText: row.content_text || '',
      fromUser: row.from_user || '',
      targetUserId,
      targetUserName,
      sendTime: Number(row.send_time) || 0,
      isRead: Boolean(row.is_read),
      linkUrl: row.link_url || '',
      contentHash: row.content_hash || '',
      templateKey: row.template_key || ''
    };
  }

  /** 从消息行或本地历史消息推断当前用户的 OA userId 与姓名。 */
  resolveCurrentUser(msg = null) {
    let userId = String((msg && msg.targetUserId) || '').trim();
    let userName = String((msg && msg.targetUserName) || '').trim();
    if (!userId && !userName) {
      const sample = this.store.get(
        "SELECT raw_json FROM oa_messages WHERE raw_json LIKE '%targetuserid%' ORDER BY send_time DESC LIMIT 1"
      );
      if (sample && sample.raw_json) {
        try {
          const parsed = JSON.parse(String(sample.raw_json));
          userId = String(parsed.targetuserid || parsed.targetUserId || '').trim();
          userName = String(parsed.targetusername || parsed.targetUserName || '').trim();
        } catch {
          /* ignore */
        }
      }
    }
    return { userId, userName };
  }

  getMailDetail(messageGuid, me = null) {
    const key = String(messageGuid || '').trim();
    if (!key) return null;
    const row = this.store.get('SELECT * FROM oa_mail_details WHERE message_guid = ?', key);
    if (!row) return null;
    return mailDetailFromRow(row, me || this.resolveCurrentUser());
  }

  saveMailDetail(detail) {
    if (!detail || !detail.messageGuid) return null;
    this.store.run(
      `INSERT INTO oa_mail_details (
        message_guid, detail_guid, to_users_json, cc_users_json, labels_json, attachments_json,
        full_body, feedbacks_json, mail_type, user_role, mentioned_me,
        latest_feedback_author_id, latest_feedback_mentions_me, latest_feedback_mentions_other,
        fetched_at, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(message_guid) DO UPDATE SET
        detail_guid = excluded.detail_guid,
        to_users_json = excluded.to_users_json,
        cc_users_json = excluded.cc_users_json,
        labels_json = excluded.labels_json,
        attachments_json = excluded.attachments_json,
        full_body = excluded.full_body,
        feedbacks_json = excluded.feedbacks_json,
        mail_type = excluded.mail_type,
        user_role = excluded.user_role,
        mentioned_me = excluded.mentioned_me,
        latest_feedback_author_id = excluded.latest_feedback_author_id,
        latest_feedback_mentions_me = excluded.latest_feedback_mentions_me,
        latest_feedback_mentions_other = excluded.latest_feedback_mentions_other,
        fetched_at = excluded.fetched_at,
        error = excluded.error`,
      detail.messageGuid,
      detail.detailGuid || '',
      JSON.stringify(detail.toUsers || []),
      JSON.stringify(detail.ccUsers || []),
      JSON.stringify(detail.labels || []),
      JSON.stringify(detail.attachments || []),
      detail.fullBody || '',
      JSON.stringify(detail.feedbacks || []),
      detail.mailType || '',
      detail.userRole || 'unknown',
      detail.mentionedMe ? 1 : 0,
      detail.latestFeedbackAuthorId || '',
      detail.latestFeedbackMentionsMe ? 1 : 0,
      detail.latestFeedbackMentionsOther ? 1 : 0,
      Number(detail.fetchedAt) || this.now(),
      detail.error || ''
    );
    return detail;
  }

  /**
   * 抓取并缓存单封邮件的完整详情（主送/抄送/标签/正文/反馈及 @提及）。
   * 已缓存且非 force 时直接复用缓存，不重复打开隐藏窗口。
   */
  async fetchAndCacheMailDetail(messageGuid, { force = false, retriage = true } = {}) {
    const key = String(messageGuid || '').trim();
    if (!key) throw new Error('缺少 messageGuid');
    const row = this.store.get('SELECT * FROM oa_messages WHERE message_guid = ?', key);
    if (!row) throw new Error('OA 消息不存在');
    const msg = this.messageFromRow(row);
    const me = this.resolveCurrentUser(msg);
    const cached = this.getMailDetail(key, me);
    if (cached && cached.fetchedAt > 0 && !cached.error && !force) {
      return { ok: true, cached: true, detail: cached };
    }
    if (!isMailDetailUrl(msg.linkUrl)) {
      return { ok: false, cached: false, error: '该消息不是邮件详情页链接，不支持深度解析', detail: cached };
    }
    const ad = this.adapter();
    if (!ad || typeof ad.fetchMailDetail !== 'function') {
      return { ok: false, cached: false, error: '当前适配器不支持邮件深度解析', detail: cached };
    }
    const raw = await ad.fetchMailDetail(msg.linkUrl);
    if (!raw || raw.ok === false) {
      const errMsg = (raw && raw.error) || '读取邮件详情失败';
      return { ok: false, cached: false, error: errMsg, detail: cached };
    }
    const detail = analyzeMailDetail({ ...raw, fetchedAt: this.now() }, msg, me);
    this.saveMailDetail(detail);
    const verifiedTemplateKey = withBodyTemplateKey(msg.templateKey || computeTemplateKey(msg), detail.fullBody);
    this.store.run(
      'UPDATE oa_messages SET is_read = 1, template_key = ?, updated_at = ? WHERE message_guid = ?',
      verifiedTemplateKey || msg.templateKey || '',
      this.now(),
      key
    );
    msg.isRead = true;
    if (verifiedTemplateKey) msg.templateKey = verifiedTemplateKey;

    let verdict = null;
    if (retriage) {
      const now = this.now();
      const rules = this.loadRules();
      const evaluation = evaluateRules(msg, { config: this.config, rules, now, mailDetail: detail });
      verdict = evaluation.verdict;
      if (evaluation.needsAi) {
        const aiVerdict = await aiTriage({
          message: msg,
          l1: verdict,
          mustKeep: evaluation.mustKeep,
          llm: this.llm,
          config: this.config,
          mailDetail: detail,
          currentUser: me,
          logger: this.logger,
          now
        });
        if (aiVerdict) verdict = aiVerdict;
      }
      if (evaluation.autoHandleCandidate && !verdict.autoHandleCandidate) {
        verdict = { ...verdict, autoHandleCandidate: evaluation.autoHandleCandidate };
      }
      this.persistVerdict(verdict, { force: true, now, contentHash: msg.contentHash });
    }
    try {
      this.emit('oa:updated', { reason: retriage ? 'mail_detail_fetched' : 'mail_marked_read', messageGuid: key });
    } catch {
      /* ignore */
    }
    return { ok: true, cached: false, detail, verdict };
  }

  /**
   * 获取指定消息的聚合明细与邮件深度解析详情（用于小工具/主面板下钻二级页面）。
   */
  getMessageGroup(messageGuid) {
    const key = String(messageGuid || '').trim();
    if (!key) throw new Error('缺少 messageGuid');
    const row = this.store.get(
      `SELECT m.*, v.priority, v.category, v.reason, v.ddl_at AS ddlAt,
              v.action_summary AS actionSummary, v.confidence, v.source,
              v.followup_status AS followupStatus
       FROM oa_messages m
       LEFT JOIN oa_verdicts v ON v.message_guid = m.message_guid
       WHERE m.message_guid = ?`,
      key
    );
    if (!row) throw new Error('OA 消息不存在');
    const msg = this.messageFromRow(row);
    const me = this.resolveCurrentUser(msg);
    const detail = this.getMailDetail(key, me);
    const effectiveTemplateKey = msg.templateKey || computeTemplateKey(msg);
    const primary = {
      ...msg,
      groupTitle: normalizeGroupTitle(msg.title),
      templateKey: effectiveTemplateKey,
      priority: row.priority || 'P2',
      category: row.category || '',
      reason: row.reason || '',
      ddlAt: Number(row.ddlAt) || 0,
      actionSummary: row.actionSummary || '',
      confidence: Number(row.confidence) || 0,
      source: row.source || 'rule',
      followupStatus: row.followupStatus || 'new',
      mailType: (detail && detail.mailType) || classifyMailType(msg, detail),
      userRole: (detail && detail.userRole) || 'unknown',
      mentionedMe: Boolean(detail && detail.mentionedMe),
      labels: (detail && detail.labels) || [],
      hasMailDetail: Boolean(detail && detail.fetchedAt)
    };
    const groupable = Boolean(effectiveTemplateKey) && isSystemBotOrAlarmRow(primary);
    let groupRows = [row];
    if (groupable) {
      const matched = this.store.all(
        `SELECT m.*, v.priority, v.category, v.reason, v.ddl_at AS ddlAt,
                v.action_summary AS actionSummary, v.followup_status AS followupStatus
         FROM oa_messages m
         LEFT JOIN oa_verdicts v ON v.message_guid = m.message_guid
         WHERE m.template_key = ?
         ORDER BY m.send_time DESC
         LIMIT 100`,
        effectiveTemplateKey
      );
      if (matched.length) groupRows = matched;
    }
    const items = groupRows.map((r) => ({
      messageGuid: r.message_guid,
      typeName: r.type_name || '',
      title: r.title || '',
      fromUser: r.from_user || '',
      sendTime: Number(r.send_time) || 0,
      isRead: Boolean(r.is_read),
      linkUrl: r.link_url || '',
      priority: r.priority || 'P2',
      followupStatus: r.followupStatus || 'new',
      actionSummary: r.actionSummary || ''
    }));
    const times = items.map((i) => i.sendTime).filter((t) => t > 0);
    const firstSendTime = times.length ? Math.min(...times) : primary.sendTime;
    const lastSendTime = times.length ? Math.max(...times) : primary.sendTime;
    return {
      primary,
      mailDetail: detail,
      templateKey: effectiveTemplateKey,
      groupTitle: primary.groupTitle,
      isGrouped: items.length > 1,
      totalCount: items.length,
      firstSendTime,
      lastSendTime,
      items
    };
  }

  /** 对同一聚合模板整组执行操作：done / ignored / mute_template。 */
  updateGroupVerdict({ messageGuid = '', templateKey = '', action = '' } = {}) {
    const act = String(action || '').trim();
    if (!['done', 'ignored', 'mute_template'].includes(act)) {
      throw new Error(`不支持的整组操作：${act || '空'}`);
    }
    let tk = String(templateKey || '').trim();
    let baseTitle = '';
    if (!tk && messageGuid) {
      const row = this.store.get('SELECT template_key, title FROM oa_messages WHERE message_guid = ?', String(messageGuid));
      if (row) {
        tk = String(row.template_key || '').trim();
        baseTitle = normalizeGroupTitle(row.title || '');
      }
    }
    if (!tk) throw new Error('缺少 templateKey 或 messageGuid');

    if (act === 'mute_template') {
      const rule = this.saveRule({
        kind: 'template_mute',
        pattern: tk,
        targetPriority: 'filtered',
        note: baseTitle ? `静音监控模板：${baseTitle.slice(0, 40)}` : '静音同源重复监控模板'
      });
      return { ok: true, action: act, templateKey: tk, rule };
    }

    const now = this.now();
    const rows = this.store.all('SELECT message_guid FROM oa_messages WHERE template_key = ?', tk);
    const guids = rows.map((r) => String(r.message_guid || '')).filter(Boolean);
    if (!guids.length && messageGuid) guids.push(String(messageGuid));
    const schedStatus = act === 'done' ? 'done' : 'cancelled';
    this.store.transaction(() => {
      for (const guid of guids) {
        const exists = this.store.get('SELECT message_guid FROM oa_verdicts WHERE message_guid = ?', guid);
        if (exists) {
          this.store.run(
            'UPDATE oa_verdicts SET followup_status = ?, updated_at = ? WHERE message_guid = ?',
            act,
            now,
            guid
          );
        } else {
          this.store.run(
            `INSERT INTO oa_verdicts (message_guid, priority, category, reason, followup_status, merged_key, analyzed_at, updated_at)
             VALUES (?, 'P2', 'mail', '整组快捷处理', ?, ?, ?, ?)`,
            guid,
            act,
            tk,
            now,
            now
          );
        }
        this.store.run(
          "UPDATE oa_schedules SET status = ? WHERE message_guid = ? AND status = 'pending'",
          schedStatus,
          guid
        );
      }
    });
    try {
      this.emit('oa:updated', { reason: 'group_updated', action: act, templateKey: tk, updated: guids.length });
    } catch {
      /* ignore */
    }
    return { ok: true, action: act, templateKey: tk, updated: guids.length };
  }

  verdictFromRow(row) {
    if (!row) return null;
    const meta = this.readVerdictMeta()[row.message_guid];
    const verdict = {
      messageGuid: row.message_guid,
      priority: row.priority,
      category: row.category || '',
      reason: row.reason || '',
      ddlAt: Number(row.ddl_at) || 0,
      actionSummary: row.action_summary || '',
      confidence: Number(row.confidence) || 0,
      source: row.source || 'rule',
      followupStatus: row.followup_status || 'new',
      mergedKey: row.merged_key || '',
      analyzedAt: Number(row.analyzed_at) || 0,
      updatedAt: Number(row.updated_at) || 0
    };
    if (meta && meta.autoHandleCandidate) verdict.autoHandleCandidate = meta.autoHandleCandidate;
    return verdict;
  }

  readVerdictHashes() {
    return this.readJsonSetting('oaVerdictHashes', {});
  }

  /**
   * 为已有完整正文缓存的邮件回填「标题模板 + 正文指纹」的 verified template_key（幂等）。
   * 确保只有正文内容真正相同的重复告警才折叠为同一组，不同节点/内容分开展示。
   */
  backfillVerifiedMailTemplates() {
    const rows = this.store.all(
      `SELECT m.message_guid, m.type_name, m.title, m.content_text, m.from_user, m.template_key, d.full_body
       FROM oa_messages m
       JOIN oa_mail_details d ON d.message_guid = m.message_guid
       WHERE COALESCE(d.full_body, '') <> '' AND COALESCE(m.template_key, '') NOT LIKE '%:b:%'`
    );
    let updated = 0;
    this.store.transaction(() => {
      for (const row of rows) {
        const base = row.template_key || computeTemplateKey({
          typeName: row.type_name,
          title: row.title,
          contentText: row.content_text,
          fromUser: row.from_user
        });
        const nextKey = withBodyTemplateKey(base, row.full_body);
        if (!nextKey || nextKey === String(row.template_key || '')) continue;
        this.store.run('UPDATE oa_messages SET template_key = ? WHERE message_guid = ?', nextKey, row.message_guid);
        updated += 1;
      }
    });
    return { scanned: rows.length, updated };
  }

  /**
   * 待研判消息：
   * 1) 未研判或 content_hash 与已缓存研判不一致；
   * 2) 开启邮件深度解析后，所有尚无 oa_mail_details 缓存的未读邮件（未手动 done/ignored），
   *    即使是同标题的重复监控邮件也逐封纳入队列读取详情，核验正文内容是否真正一致后再折叠。
   */
  pendingMessages({ limit = 50, force = false } = {}) {
    const rows = this.store.all(
      `SELECT m.message_guid, m.type_guid, m.type_name, m.title, m.content_text, m.from_user,
              m.send_time, m.is_read, m.link_url, m.content_hash, m.template_key, m.raw_json,
              v.message_guid AS verdict_guid,
              v.followup_status AS verdict_status,
              d.fetched_at AS detail_fetched_at
       FROM oa_messages m
       LEFT JOIN oa_verdicts v ON v.message_guid = m.message_guid
       LEFT JOIN oa_mail_details d ON d.message_guid = m.message_guid
       ORDER BY m.send_time DESC`
    );
    const hashes = this.readVerdictHashes();
    const ad = this.adapter();
    const deepFetchReady =
      Boolean(this.config && this.config.oaMailDeepFetchEnabled !== false) &&
      Boolean(ad && typeof ad.fetchMailDetail === 'function');
    const pending = [];
    for (const row of rows) {
      const msg = this.messageFromRow(row);
      const hasDetail = Boolean(Number(row.detail_fetched_at) > 0);
      const changed = !row.verdict_guid || hashes[row.message_guid] !== row.content_hash;
      const needsDetailBackfill =
        !changed &&
        deepFetchReady &&
        !hasDetail &&
        !msg.isRead &&
        isMailDetailUrl(msg.linkUrl) &&
        !['done', 'ignored'].includes(String(row.verdict_status || ''));

      if (!force && !changed && !needsDetailBackfill) continue;
      if (needsDetailBackfill) msg._detailBackfillOnly = true;
      pending.push(msg);
      if (pending.length >= limit) break;
    }
    return pending;
  }

  /** 幂等写入研判结果；存在未来 ddl 时同步写入 oa_schedules。 */
  persistVerdict(verdict, { force = false, now = this.now(), contentHash = '', hashMap = null } = {}) {
    if (!verdict || !verdict.messageGuid) return;
    const existing = this.store.get(
      'SELECT followup_status FROM oa_verdicts WHERE message_guid = ?',
      verdict.messageGuid
    );
    let followupStatus = verdict.followupStatus || 'new';
    // 用户已明确完成/忽略的消息不被后台重研判复活
    if (existing && !force && ['done', 'ignored'].includes(existing.followup_status)) {
      followupStatus = existing.followup_status;
    }
    const priority = PRIORITIES.includes(verdict.priority) ? verdict.priority : 'P2';
    const ddlAt = Number(verdict.ddlAt) || 0;
    const confidence = Number.isFinite(Number(verdict.confidence)) ? Number(verdict.confidence) : 0;
    const ts = now;
    this.store.run(
      `INSERT INTO oa_verdicts (
        message_guid, priority, category, reason, ddl_at, action_summary, confidence,
        source, followup_status, merged_key, analyzed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(message_guid) DO UPDATE SET
        priority = excluded.priority,
        category = excluded.category,
        reason = excluded.reason,
        ddl_at = excluded.ddl_at,
        action_summary = excluded.action_summary,
        confidence = excluded.confidence,
        source = excluded.source,
        followup_status = excluded.followup_status,
        merged_key = excluded.merged_key,
        analyzed_at = excluded.analyzed_at,
        updated_at = excluded.updated_at`,
      verdict.messageGuid,
      priority,
      verdict.category || '',
      verdict.reason || '',
      ddlAt,
      verdict.actionSummary || '',
      confidence,
      verdict.source || 'rule',
      followupStatus,
      verdict.mergedKey || '',
      ts,
      ts
    );

    if (contentHash) {
      if (hashMap && typeof hashMap === 'object') {
        hashMap[verdict.messageGuid] = contentHash;
      } else {
        const map = this.readVerdictHashes();
        map[verdict.messageGuid] = contentHash;
        this.writeSetting('oaVerdictHashes', JSON.stringify(map));
      }
    }
    if (verdict.autoHandleCandidate) {
      const meta = this.readVerdictMeta();
      meta[verdict.messageGuid] = { autoHandleCandidate: verdict.autoHandleCandidate };
      this.writeSetting('oaVerdictMeta', JSON.stringify(meta));
    } else {
      // 清理残留：消息不再是自动办理候选（如变为已读）时删除旧标记
      const meta = this.readVerdictMeta();
      if (Object.prototype.hasOwnProperty.call(meta, verdict.messageGuid)) {
        delete meta[verdict.messageGuid];
        this.writeSetting('oaVerdictMeta', JSON.stringify(meta));
      }
    }
    this.ensureSchedule({ ...verdict, priority, followupStatus }, ts);
  }

  /**
   * 有明确未来 ddlAt 时写入临期前 1h 的 pending 调度记录（幂等）。
   * options.rebuild = true 时，会把已取消/已完成/已触发的旧日程重置为新的 pending 提醒。
   */
  ensureSchedule(verdict, now = this.now(), options = {}) {
    const ddlAt = Number(verdict && verdict.ddlAt) || 0;
    if (!(ddlAt > now)) return null;
    if (verdict.priority === 'filtered') return null;
    if (['done', 'ignored', 'archived', 'filtered'].includes(verdict.followupStatus)) return null;
    const triggerAt = Math.max(now, ddlAt - DDL_REMIND_BEFORE_MS);
    const rebuild = Boolean(options && options.rebuild);
    const existing = this.store.get(
      "SELECT id, status, trigger_at FROM oa_schedules WHERE message_guid = ? AND kind = 'ddl_1h' ORDER BY created_at ASC LIMIT 1",
      verdict.messageGuid
    );
    if (existing) {
      if (rebuild && existing.status !== 'pending') {
        this.store.run(
          "UPDATE oa_schedules SET status = 'pending', trigger_at = ?, fired_at = 0 WHERE id = ?",
          triggerAt,
          existing.id
        );
      } else if (existing.status === 'pending' && Number(existing.trigger_at) !== triggerAt) {
        this.store.run('UPDATE oa_schedules SET trigger_at = ? WHERE id = ?', triggerAt, existing.id);
      }
      return existing.id;
    }
    const id = `sched-${verdict.messageGuid}-ddl_1h`;
    this.store.run(
      'INSERT OR IGNORE INTO oa_schedules (id, message_guid, trigger_at, kind, status, fired_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      verdict.messageGuid,
      triggerAt,
      'ddl_1h',
      'pending',
      0,
      now
    );
    return id;
  }

  /**
   * 批量研判未研判/内容变更的消息（或 force: true 全量重研判）。
   * - 总开关关闭时默认跳过，传入 allowWhenDisabled: true 可在手动触发时仅研判待研判消息而不触发全量重研判。
   * - L1 直接定性项不调用 LLM；其余交由 L2 AI，不可用/异常时降级纯规则。
   */
  async triage({ limit = 50, force = false, allowWhenDisabled = false } = {}) {
    if (!this.enabled() && !force && !allowWhenDisabled) {
      return { skipped: true, reason: 'disabled', processed: 0, aiCalls: 0, fallback: 0, items: [] };
    }
    if (this.triaging) {
      return { skipped: true, reason: 'already-running', processed: 0, aiCalls: 0, fallback: 0, items: [] };
    }
    this.triaging = true;
    try {
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const now = this.now();
      const rules = this.loadRules();
      const candidates = this.pendingMessages({ limit: safeLimit, force });
      const hashMap = this.readVerdictHashes();
      const items = [];
      let aiCalls = 0;
      let fallback = 0;
      let mailDetailsFetched = 0;
      const deepFetchEnabled = this.config && this.config.oaMailDeepFetchEnabled !== false;
      const deepFetchLimit = Math.min(Math.max(Number((this.config && this.config.oaMailDeepFetchLimit) || 15), 1), 50);
      const ad = this.adapter();
      const canFetchMailDetail = deepFetchEnabled && ad && typeof ad.fetchMailDetail === 'function';

      for (const msg of candidates) {
        const me = this.resolveCurrentUser(msg);
        let mailDetail = this.getMailDetail(msg.messageGuid, me);
        const isMailUrl = isMailDetailUrl(msg.linkUrl);
        const needsDetailFetch = canFetchMailDetail && isMailUrl && (!mailDetail || !mailDetail.fetchedAt);
        // 仅用于补抓详情的存量未读邮件：达到本轮抓取上限后留待下一轮，不空跑 AI
        if (msg._detailBackfillOnly && !force && needsDetailFetch && mailDetailsFetched >= deepFetchLimit) {
          continue;
        }
        if (needsDetailFetch && mailDetailsFetched < deepFetchLimit) {
          try {
            const rawDetail = await ad.fetchMailDetail(msg.linkUrl);
            if (rawDetail && rawDetail.ok !== false) {
              mailDetail = analyzeMailDetail({ ...rawDetail, fetchedAt: this.now() }, msg, me);
              this.saveMailDetail(mailDetail);
              const verifiedTemplateKey = withBodyTemplateKey(
                msg.templateKey || computeTemplateKey(msg),
                mailDetail.fullBody
              );
              // 后台已真实加载邮件详情页（OA 服务端会标已读），同步更新本地 is_read 与正文校验后的 template_key
              this.store.run(
                'UPDATE oa_messages SET is_read = 1, template_key = ?, updated_at = ? WHERE message_guid = ?',
                verifiedTemplateKey || msg.templateKey || '',
                this.now(),
                msg.messageGuid
              );
              msg.isRead = true;
              if (verifiedTemplateKey) msg.templateKey = verifiedTemplateKey;
              mailDetailsFetched += 1;
            } else {
              const errText = String((rawDetail && rawDetail.error) || '读取邮件详情失败');
              this.saveMailDetail(
                analyzeMailDetail({ error: errText, fetchedAt: this.now() }, msg, me)
              );
              this.logger.warn(`OA 邮件深度解析失败（${msg.messageGuid}）：${errText}`);
            }
          } catch (err) {
            const errText = err instanceof Error ? err.message : String(err);
            this.saveMailDetail(
              analyzeMailDetail({ error: errText, fetchedAt: this.now() }, msg, me)
            );
            this.logger.warn(
              `OA 邮件深度解析失败（${msg.messageGuid}），降级使用消息列表摘要：${errText}`
            );
          }
        }

        const evaluation = evaluateRules(msg, { config: this.config, rules, now, mailDetail });
        let verdict = evaluation.verdict;
        if (evaluation.needsAi) {
          const aiVerdict = await aiTriage({
            message: msg,
            l1: verdict,
            mustKeep: evaluation.mustKeep,
            llm: this.llm,
            config: this.config,
            mailDetail,
            currentUser: me,
            logger: this.logger,
            now
          });
          if (aiVerdict) {
            verdict = aiVerdict;
            aiCalls += 1;
          } else {
            fallback += 1;
          }
        }
        if (evaluation.autoHandleCandidate && !verdict.autoHandleCandidate) {
          verdict = { ...verdict, autoHandleCandidate: evaluation.autoHandleCandidate };
        }
        this.persistVerdict(verdict, { force, now, contentHash: msg.contentHash, hashMap });
        items.push(verdict);
      }
      if (items.length) {
        this.writeSetting('oaVerdictHashes', JSON.stringify(hashMap));
        try {
          this.emit('oa:updated', { reason: 'triage_completed', processed: items.length, mailDetailsFetched });
        } catch {
          /* ignore */
        }
      }
      const remaining = this.pendingMessages({ limit: 1000, force: false }).length;
      return { skipped: false, processed: items.length, aiCalls, fallback, mailDetailsFetched, remaining, items };
    } finally {
      this.triaging = false;
    }
  }

  // ------------------------------------------------------------ 跟进状态机 / 反馈闭环

  /**
   * 用户更新跟进状态：
   * - done / ignored / tracking / setPriority / rescue
   * - rescue 支持 remember: true 自动写入 oa_rules（同发件人新消息不再被过滤）
   */
  updateVerdict(messageGuidOrInput, actionArg, options = {}) {
    let messageGuid = '';
    let action = '';
    let options2 = options || {};
    if (messageGuidOrInput && typeof messageGuidOrInput === 'object') {
      messageGuid = String(
        messageGuidOrInput.messageGuid || messageGuidOrInput.guid || messageGuidOrInput.id || ''
      ).trim();
      action = String(messageGuidOrInput.action || '').trim();
      options2 = messageGuidOrInput;
    } else {
      messageGuid = String(messageGuidOrInput || '').trim();
      action = String(actionArg || '').trim();
    }
    if (!messageGuid) throw new Error('缺少 messageGuid');
    if (!['done', 'ignored', 'tracking', 'setPriority', 'rescue'].includes(action)) {
      throw new Error(`不支持的操作：${action || '空'}`);
    }
    const msgRow = this.store.get('SELECT * FROM oa_messages WHERE message_guid = ?', messageGuid);
    if (!msgRow) throw new Error('OA 消息不存在');

    let verdictRow = this.store.get('SELECT * FROM oa_verdicts WHERE message_guid = ?', messageGuid);
    if (!verdictRow) {
      const msg = this.messageFromRow(msgRow);
      const now = this.now();
      const evaluation = evaluateRules(msg, { config: this.config, rules: this.loadRules(), now });
      const verdict = { ...evaluation.verdict };
      if (evaluation.autoHandleCandidate) verdict.autoHandleCandidate = evaluation.autoHandleCandidate;
      this.persistVerdict(verdict, { now, contentHash: msg.contentHash });
      verdictRow = this.store.get('SELECT * FROM oa_verdicts WHERE message_guid = ?', messageGuid);
    }

    const now = this.now();
    let priority = verdictRow.priority;
    let followupStatus = verdictRow.followup_status;
    let rule = null;

    if (action === 'done') {
      followupStatus = 'done';
      this.store.run(
        "UPDATE oa_schedules SET status = 'done' WHERE message_guid = ? AND status = 'pending'",
        messageGuid
      );
    } else if (action === 'ignored') {
      followupStatus = 'ignored';
      this.store.run(
        "UPDATE oa_schedules SET status = 'cancelled' WHERE message_guid = ? AND status = 'pending'",
        messageGuid
      );
    } else if (action === 'tracking') {
      if (priority === 'filtered') priority = 'P2';
      followupStatus = 'tracking';
    } else if (action === 'setPriority') {
      const next = String(options2.priority || '').trim();
      if (!PRIORITIES.includes(next)) throw new Error('优先级只能是 P0/P1/P2/filtered');
      priority = next;
      if (next === 'filtered') {
        followupStatus = 'filtered';
        this.store.run(
          "UPDATE oa_schedules SET status = 'cancelled' WHERE message_guid = ? AND status = 'pending'",
          messageGuid
        );
      } else if (['filtered', 'archived', 'ignored', 'done'].includes(followupStatus)) {
        followupStatus = 'tracking';
      }
    } else if (action === 'rescue') {
      const next = String(options2.priority || 'P2').trim();
      if (!PRIORITIES.includes(next)) throw new Error('优先级只能是 P0/P1/P2/filtered');
      priority = next === 'filtered' ? 'P2' : next;
      followupStatus = 'tracking';
      if (options2.remember) {
        const fromUser = String(msgRow.from_user || '').trim();
        if (fromUser) {
          rule = this.saveRule({
            kind: 'sender_allow',
            pattern: fromUser,
            targetPriority: priority,
            note: '从已过滤箱捞回并记住发件人'
          });
          // 若之前存在同发件人的阻断规则，禁用以保证捞回生效
          this.store.run(
            "UPDATE oa_rules SET enabled = 0, updated_at = ? WHERE kind = 'sender_block' AND pattern = ?",
            now,
            fromUser
          );
        } else {
          const keyword = String(msgRow.title || msgRow.content_text || '').slice(0, 20).trim();
          rule = this.saveRule({
            kind: 'keyword_allow',
            pattern: keyword || messageGuid,
            targetPriority: priority,
            note: '从已过滤箱捞回并记住关键词'
          });
        }
      }
    }

    this.store.run(
      'UPDATE oa_verdicts SET priority = ?, followup_status = ?, updated_at = ? WHERE message_guid = ?',
      priority,
      followupStatus,
      now,
      messageGuid
    );
    const updatedRow = this.store.get('SELECT * FROM oa_verdicts WHERE message_guid = ?', messageGuid);
    // 恢复跟进 / 提升优先级后，若存在未来 ddl 则重建 pending 日程提醒
    if (
      ['rescue', 'tracking', 'setPriority'].includes(action) &&
      priority !== 'filtered' &&
      updatedRow &&
      Number(updatedRow.ddl_at) > now
    ) {
      this.ensureSchedule(
        {
          messageGuid,
          priority,
          ddlAt: Number(updatedRow.ddl_at) || 0,
          followupStatus: updatedRow.followup_status
        },
        now,
        { rebuild: true }
      );
    }
    try {
      this.emit('oa:updated', { reason: 'followup_updated', messageGuid, action, priority, followupStatus });
    } catch {
      /* ignore */
    }
    return { ok: true, verdict: this.verdictFromRow(updatedRow), rule };
  }

  /** 标记已超期未完成的待办/邮件为 overdue。 */
  cleanupOverdue() {
    const now = this.now();
    const rows = this.store.all(
      `SELECT message_guid FROM oa_verdicts
       WHERE ddl_at > 0 AND ddl_at < ?
         AND category IN ('todo', 'mail')
         AND priority <> 'filtered'
         AND followup_status IN ('new', 'tracking')`,
      now
    );
    if (!rows.length) return { updated: 0, messageGuids: [] };
    this.store.transaction(() => {
      for (const row of rows) {
        this.store.run(
          "UPDATE oa_verdicts SET followup_status = 'overdue', updated_at = ? WHERE message_guid = ?",
          now,
          row.message_guid
        );
      }
    });
    return { updated: rows.length, messageGuids: rows.map((r) => r.message_guid) };
  }

  // ------------------------------------------------------------ M4 调度 / 批量清理

  /** 手动/定时触发一次持久化提醒调度检查；总开关关闭时跳过（force 可强制）。 */
  tickSchedules(options = {}) {
    if (!this.enabled() && !(options && options.force)) {
      return {
        skipped: true,
        reason: 'disabled',
        fired: 0,
        cancelled: 0,
        p0Alerts: 0,
        items: [],
        cancelledItems: [],
        p0Guids: []
      };
    }
    return this.scheduler.tick(options);
  }

  /** 查询待触发 / 已触发 / 已取消的日程。 */
  listSchedules(options = {}) {
    return this.scheduler.listSchedules(options || {});
  }

  /**
   * 首次上线的批量归并 / 一键清理：
   * - archive_old_p2：归档早于 olderThanHours 的 P2 低优积压
   * - archive_all_read：归档全部已读但尚未终结的消息
   * - mute_bot_broadcast：静音非 P0 的系统机器人模板广播
   */
  bulkCleanup({ mode = 'archive_old_p2', olderThanHours = 24 } = {}) {
    const allowed = ['archive_old_p2', 'archive_all_read', 'mute_bot_broadcast'];
    if (!allowed.includes(mode)) {
      throw new Error(`不支持的批量清理模式：${mode}`);
    }
    const now = this.now();
    const hours = Number(olderThanHours);
    const safeHours = Number.isFinite(hours) && hours > 0 ? hours : 24;
    const cutoff = now - safeHours * 3600 * 1000;
    let rows = [];
    if (mode === 'archive_old_p2') {
      rows = this.store.all(
        `SELECT v.message_guid FROM oa_verdicts v
         JOIN oa_messages m ON m.message_guid = v.message_guid
         WHERE v.priority = 'P2'
           AND v.followup_status NOT IN ('done', 'ignored', 'archived', 'filtered')
           AND m.send_time > 0 AND m.send_time < ?`,
        cutoff
      );
    } else if (mode === 'archive_all_read') {
      rows = this.store.all(
        `SELECT v.message_guid FROM oa_verdicts v
         JOIN oa_messages m ON m.message_guid = v.message_guid
         WHERE m.is_read = 1
           AND v.followup_status NOT IN ('done', 'ignored', 'archived', 'filtered')`
      );
    } else {
      const botRows = this.store.all(
        `SELECT v.message_guid, m.from_user FROM oa_verdicts v
         JOIN oa_messages m ON m.message_guid = v.message_guid
         WHERE v.priority <> 'P0'
           AND v.followup_status NOT IN ('done', 'ignored', 'archived', 'filtered')`
      );
      rows = botRows.filter((row) => /系统机器人|监控平台|监控系统|运维监控|告警平台|自动监控|系统监控|运维机器人/.test(String(row.from_user || '')));
    }
    const guids = rows.map((row) => row.message_guid);
    if (!guids.length) return { mode, updated: 0, messageGuids: [] };
    this.store.transaction(() => {
      for (const guid of guids) {
        if (mode === 'mute_bot_broadcast') {
          this.store.run(
            "UPDATE oa_verdicts SET priority = 'filtered', followup_status = 'filtered', updated_at = ? WHERE message_guid = ?",
            now,
            guid
          );
        } else {
          this.store.run(
            "UPDATE oa_verdicts SET followup_status = 'archived', updated_at = ? WHERE message_guid = ?",
            now,
            guid
          );
        }
        this.store.run(
          "UPDATE oa_schedules SET status = 'cancelled' WHERE message_guid = ? AND status = 'pending'",
          guid
        );
      }
      this.store.run(
        'INSERT INTO audit (id, action, target, payload, result, operator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        `oa-cleanup-${now}-${Math.random().toString(36).slice(2, 8)}`,
        'oa.bulkCleanup',
        mode,
        JSON.stringify({ mode, olderThanHours: safeHours, updated: guids.length }),
        'ok',
        'user',
        now
      );
    });
    return { mode, updated: guids.length, messageGuids: guids };
  }

  // ------------------------------------------------------------ M6 自动办理

  /** 运行白名单自动办理（默认 dry-run，受总开关、高风险护栏与每日上限保护）。 */
  async runAutoHandle(options = {}) {
    return this.autoHandler.run(options || {});
  }

  /** 查询自动办理审计日志（含 dry-run、高风险拒绝与降级记录）。 */
  listAutoLogs(options = {}) {
    return this.autoHandler.listLogs(options || {});
  }

  // ------------------------------------------------------------ 跳转

  /** 复用客户端免登链路打开原文，不记录敏感 token，仅记录脱敏审计。 */
  async openUrl(url, title = '') {
    const cleanUrl = String(url || '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      throw new Error('仅允许打开 http/https 链接');
    }
    const res = await this.adapter().openUrl(cleanUrl, title);
    try {
      this.store.run(
        'INSERT INTO audit (id, action, target, payload, result, operator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        `oa-open-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        'oa.openUrl',
        cleanUrl.slice(0, 200),
        JSON.stringify({ title: String(title || '').slice(0, 100), mode: this.adapter().mode }),
        'ok',
        'user',
        Date.now()
      );
    } catch {
      /* 审计写入失败不阻断跳转 */
    }
    return res;
  }
}

/** 系统机器人、告警类、运维监控类、安全巡检、源码扫描及每日工作提醒消息均参与同源模板折叠。 */
function isSystemBotOrAlarmRow(row) {
  const typeName = String((row && row.typeName) || '');
  const fromUser = String((row && row.fromUser) || '');
  const title = String((row && row.title) || '');
  const mailType = String((row && row.mailType) || '');
  const labels = Array.isArray(row && row.labels) ? row.labels.join(' ') : '';
  return (
    mailType === 'monitor' ||
    mailType === 'work_remind' ||
    /运维监控|预警|告警/.test(labels) ||
    /告警|报警|预警|监控|呼叫/.test(typeName) ||
    /系统机器人|监控平台|监控系统|运维监控|告警平台|预警平台|预警系统|机器人/.test(fromUser) ||
    /运维监控|系统检测|安全巡检|源码扫描结果通知|服务器预警|磁盘预警|内存预警|CPU预警|系统预警|监控预警|异常预警|【工作提醒】|日待完成工作/.test(title)
  );
}
