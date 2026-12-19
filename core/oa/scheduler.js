/**
 * OA 消息中心持久化提醒调度器（M4）。
 *
 * 设计要点：
 * - 所有到期判断都以 SQLite oa_schedules 为准，不依赖纯内存 timer；
 *   重启或系统休眠错过触发点后，唤醒时在 tick() 中补发一次并标记 fired，绝不重复触发。
 * - 对应消息已处于 done / ignored / archived / filtered 时，自动把 pending 日程置为 cancelled。
 * - 勿扰时段（支持跨午夜，例如 22:00–08:00）内暂缓 P0 弹窗与提醒，不标记 fired，
 *   离开勿扰时段后再补发一次。
 * - 通过注入的 emit 发送 oa:remind / oa:p0_alert 事件；P0 首次通知集合持久化到 settings，
 *   避免同一条未读 P0 重复弹窗。
 */

const P0_NOTIFIED_KEY = 'oaP0Notified';
const MAX_P0_NOTIFIED = 500;
const DEFAULT_DND_START = '22:00';
const DEFAULT_DND_END = '08:00';

/** 解析 HH:MM 为当日分钟数；非法返回 null。 */
export function parseHm(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value == null ? '' : value).trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/**
 * 判断给定时间是否处于勿扰时段（本地时间，支持跨午夜）。
 * start === end 或任一时间非法时视为未启用勿扰。
 */
export function isDndTime(now, { enabled = true, start = DEFAULT_DND_START, end = DEFAULT_DND_END } = {}) {
  if (!enabled) return false;
  const s = parseHm(start);
  const e = parseHm(end);
  if (s === null || e === null || s === e) return false;
  const d = new Date(now);
  const m = d.getHours() * 60 + d.getMinutes();
  if (s < e) return m >= s && m < e;
  // 跨午夜：22:00–08:00
  return m >= s || m < e;
}

export class OaScheduler {
  constructor({ store, config = {}, logger = console, emit = null, now = null } = {}) {
    this.store = store;
    this.config = config;
    this.logger = logger;
    this.emit = typeof emit === 'function' ? emit : () => {};
    this.now = typeof now === 'function' ? now : () => Date.now();
  }

  _safeEmit(type, payload) {
    try {
      this.emit(type, payload);
    } catch (error) {
      if (this.logger && typeof this.logger.warn === 'function') {
        this.logger.warn(`OA 调度事件发送失败（${type}）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  _readSetting(key) {
    const row = this.store.get('SELECT value FROM settings WHERE key = ?', key);
    return row && row.value != null ? String(row.value) : '';
  }

  _writeSetting(key, value) {
    this.store.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      String(value)
    );
  }

  _readJsonSetting(key, fallback) {
    const raw = this._readSetting(key);
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  isDnd(now = this.now()) {
    return isDndTime(now, {
      enabled: Boolean(this.config && this.config.oaDndEnabled),
      start: (this.config && this.config.oaDndStart) || DEFAULT_DND_START,
      end: (this.config && this.config.oaDndEnd) || DEFAULT_DND_END
    });
  }

  /**
   * 扫描并补发到期提醒。
   * @returns {{skipped: boolean, reason?: string, fired: number, cancelled: number, p0Alerts: number, items: object[], cancelledItems: object[], p0Guids: string[]}}
   */
  tick({ now = this.now() } = {}) {
    const ts = Number(now) || this.now();
    if (this.isDnd(ts)) {
      // 勿扰时段：保持 pending 状态，离开勿扰后再补发一次
      return {
        skipped: true,
        reason: 'dnd',
        fired: 0,
        cancelled: 0,
        p0Alerts: 0,
        items: [],
        cancelledItems: [],
        p0Guids: []
      };
    }

    const dueRows = this.store.all(
      `SELECT s.id, s.message_guid, s.trigger_at, s.kind, s.status,
              m.message_guid AS msg_guid, m.title, m.link_url,
              v.priority, v.ddl_at, v.followup_status
       FROM oa_schedules s
       LEFT JOIN oa_messages m ON m.message_guid = s.message_guid
       LEFT JOIN oa_verdicts v ON v.message_guid = s.message_guid
       WHERE s.status = 'pending' AND s.trigger_at <= ?
       ORDER BY s.trigger_at ASC, s.created_at ASC`,
      ts
    );

    const items = [];
    const cancelledItems = [];
    for (const row of dueRows) {
      const followupStatus = String(row.followup_status || '');
      const priority = String(row.priority || '');
      const terminal =
        !row.msg_guid ||
        ['done', 'ignored', 'archived', 'filtered'].includes(followupStatus) ||
        priority === 'filtered';
      if (terminal) {
        this.store.run(
          "UPDATE oa_schedules SET status = 'cancelled' WHERE id = ? AND status = 'pending'",
          row.id
        );
        cancelledItems.push({
          id: row.id,
          messageGuid: row.message_guid,
          kind: row.kind,
          reason: !row.msg_guid ? '消息不存在' : followupStatus || priority || 'terminal'
        });
        continue;
      }
      const payload = {
        messageGuid: row.message_guid,
        title: row.title || '',
        priority: priority || 'P2',
        ddlAt: Number(row.ddl_at) || 0,
        kind: row.kind || 'ddl_1h',
        linkUrl: row.link_url || ''
      };
      // 先原子置为 fired 再发送事件：即使进程随后崩溃也不会重复触发
      const changed = this.store.run(
        "UPDATE oa_schedules SET status = 'fired', fired_at = ? WHERE id = ? AND status = 'pending'",
        ts,
        row.id
      );
      if (changed && Number(changed.changes) === 0) continue;
      this._safeEmit('oa:remind', payload);
      items.push(payload);
    }

    const p0Guids = this._emitP0Alerts(ts);
    return {
      skipped: false,
      dnd: false,
      fired: items.length,
      cancelled: cancelledItems.length,
      p0Alerts: p0Guids.length,
      items,
      cancelledItems,
      p0Guids
    };
  }

  /** 新研判出的未读 P0 紧急事项首次通知一次，记录到 settings 避免重复弹窗。 */
  _emitP0Alerts(ts) {
    const rows = this.store.all(
      `SELECT v.message_guid, v.priority, v.ddl_at, m.title, m.link_url
       FROM oa_verdicts v
       JOIN oa_messages m ON m.message_guid = v.message_guid
       WHERE v.priority = 'P0' AND m.is_read = 0
         AND v.followup_status NOT IN ('done', 'ignored', 'archived', 'filtered')`
    );
    if (!rows.length) return [];
    const notified = this._readJsonSetting(P0_NOTIFIED_KEY, {});
    const emitted = [];
    let changed = false;
    for (const row of rows) {
      if (notified[row.message_guid]) continue;
      notified[row.message_guid] = ts;
      changed = true;
      this._safeEmit('oa:p0_alert', {
        messageGuid: row.message_guid,
        title: row.title || '',
        priority: 'P0',
        ddlAt: Number(row.ddl_at) || 0,
        kind: 'p0_alert',
        linkUrl: row.link_url || ''
      });
      emitted.push(row.message_guid);
    }
    if (changed) {
      const keys = Object.keys(notified);
      if (keys.length > MAX_P0_NOTIFIED) {
        keys.sort((a, b) => Number(notified[a]) - Number(notified[b]));
        for (const key of keys.slice(0, keys.length - MAX_P0_NOTIFIED)) delete notified[key];
      }
      this._writeSetting(P0_NOTIFIED_KEY, JSON.stringify(notified));
    }
    return emitted;
  }

  /** 查询日程（待触发 / 已触发 / 已取消等），附消息标题与研判优先级。 */
  listSchedules({ status = '', messageGuid = '', limit = 100 } = {}) {
    const where = [];
    const params = [];
    if (status) {
      where.push('s.status = ?');
      params.push(String(status));
    }
    if (messageGuid) {
      where.push('s.message_guid = ?');
      params.push(String(messageGuid));
    }
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.store.all(
      `SELECT s.id, s.message_guid AS messageGuid, s.trigger_at AS triggerAt, s.kind,
              s.status, s.fired_at AS firedAt, s.created_at AS createdAt,
              m.title, v.priority, v.ddl_at AS ddlAt, v.followup_status AS followupStatus
       FROM oa_schedules s
       LEFT JOIN oa_messages m ON m.message_guid = s.message_guid
       LEFT JOIN oa_verdicts v ON v.message_guid = s.message_guid
       ${whereSql}
       ORDER BY s.trigger_at ASC, s.created_at ASC
       LIMIT ?`,
      ...params,
      safeLimit
    );
    const countRow = this.store.get(`SELECT COUNT(*) AS c FROM oa_schedules s ${whereSql}`, ...params);
    return {
      items: rows.map((row) => ({
        ...row,
        triggerAt: Number(row.triggerAt) || 0,
        firedAt: Number(row.firedAt) || 0,
        createdAt: Number(row.createdAt) || 0,
        ddlAt: Number(row.ddlAt) || 0
      })),
      total: Number((countRow && countRow.c) || 0)
    };
  }
}
