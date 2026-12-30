/**
 * OA 消息中心取数适配层（OaAdapter）。
 *
 * 方案 A：通过本机 EpointMsg MCP 扩展工具（get_oa_message_types / get_oa_messages / open_oa_url）
 * 由客户端代为调用 /rest/soamessage/*，epoint-chat-desktop 全程不接触、不存储 aes_token 或 OA Cookie。
 */
import { createHash } from 'node:crypto';

/** 粗略去除 HTML 标签并折叠空白，供规则/AI/摘要使用。 */
export function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 将 OA 返回的 sendtime（字符串或毫秒时间戳）归一化为毫秒时间戳。 */
export function parseSendTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  const str = String(value || '').trim();
  if (!str) return 0;
  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    return num > 1e12 ? num : num * 1000;
  }
  const parsed = Date.parse(str.replace(/-/g, '/'));
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 计算内容哈希：用于幂等去重与检测反馈链/正文变更。 */
export function computeContentHash(msg) {
  const payload = [
    String(msg.typeGuid || ''),
    String(msg.title || ''),
    String(msg.contentText || ''),
    String(msg.fromUser || ''),
    String(msg.isRead ? 1 : 0)
  ].join('\u001f');
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

/**
 * 去除标题中的变动日期/时间戳后缀，用于聚合展示干净的规范标题。
 * 例如：「【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-17 20:15:01)」
 *   → 「【系统检测-运维监控类】内存/CPU不足重大异常提醒」
 */
export function normalizeGroupTitle(title) {
  let out = String(title || '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  // 去掉括号内的日期时间或“每周安全巡检2026年12月17日”
  out = out.replace(/[（(][^()（）]*\d{4}[-/年]\d{1,2}[-/月]\d{1,2}[^()（）]*[）)]/g, '');
  // 去掉“集成开发平台_2026-12-18 04:59:48_源码扫描结果通知”中的日期时间片段
  out = out.replace(/[_-]?\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?(?:\s*\d{1,2}:\d{2}(?::\d{2})?)?[_-]?/g, ' ');
  return out.replace(/\s{2,}/g, ' ').replace(/[-_·:\s]+$/, '').trim() || String(title || '').trim();
}

/**
 * 计算模板指纹：用于把"系统机器人"/运维监控/安全巡检/源码扫描/每日工作提醒等重复播报折叠为一组。
 * 将括号日期、日期、时间、IP、数字序列替换为占位符后取哈希。
 */
export function computeTemplateKey(msg) {
  const from = String(msg.fromUser || '').trim();
  const cleanTitle = normalizeGroupTitle(msg.title || '');
  const base = (cleanTitle || String(msg.contentText || '')).slice(0, 120);
  if (!base) return '';
  const normalized = base
    .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?/g, '<DATE>')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '<TIME>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<IP>')
    .replace(/\d+/g, '<N>')
    .replace(/\s+/g, ' ')
    .trim();
  const isMonitorOrDaily =
    /运维监控|系统检测|安全巡检|源码扫描|工作提醒|系统机器人|监控平台|告警平台|预警平台|预警系统|服务器预警|监控预警|系统预警|磁盘预警|内存预警|CPU预警|异常预警|预警/.test(`${cleanTitle} ${from}`);
  // 运维监控/每日工作提醒按归类后的主题聚合，不因发件人展示差异拆散
  const bucket = isMonitorOrDaily ? 'monitor' : from;
  return `${msg.typeName || 'other'}:${bucket}:${createHash('sha1').update(normalized).digest('hex').slice(0, 12)}`;
}

/** 将 OA 原始条目归一化为统一模型。 */
export function normalizeOaMessage(raw, typeMap = new Map()) {
  const guid = String(raw.messageguid || raw.messageGuid || raw.id || '').trim();
  const typeGuid = String(raw.typeguid || raw.typeGuid || '').trim();
  const mappedType = typeMap.get(typeGuid);
  const typeName = String(raw.typeName || raw.typename || (mappedType && mappedType.name) || '消息提醒').trim();
  const contentHtml = String(raw.messagecontent || raw.contentHtml || raw.content || '');
  const contentText = stripHtml(contentHtml);
  const title = String(raw.title || '').replace(/\r?\n/g, ' ').trim() || contentText.slice(0, 80);
  const fromUser = String(raw.fromusername || raw.fromUserName || raw.fromUser || '').trim();
  const sendTimeRaw = String(raw.sendtime || raw.sendTime || raw.showTime || '').trim();
  const sendTime = parseSendTime(raw.sendTimeMs ?? sendTimeRaw);
  const isRead =
    raw.readed === true ||
    raw.readed === 'true' ||
    raw.readed === 1 ||
    Number(raw.status) === 1 ||
    Boolean(raw.isRead);
  const linkUrl = String(raw.linkurl || raw.linkUrl || raw.url || '').trim();
  const targetUserId = String(raw.targetuserid || raw.targetUserId || '').trim();
  const targetUserName = String(raw.targetusername || raw.targetUserName || '').trim();

  const normalized = {
    messageGuid: guid,
    typeGuid,
    typeName,
    title,
    contentHtml,
    contentText,
    fromUser,
    targetUserId,
    targetUserName,
    sendTime,
    sendTimeRaw,
    isRead,
    linkUrl,
    rawJson: JSON.stringify(raw).slice(0, 8192)
  };
  normalized.contentHash = computeContentHash(normalized);
  normalized.templateKey = computeTemplateKey(normalized);
  return normalized;
}

/**
 * 基于本机 EpointMsg MCP 的真实适配器。
 * 契约：
 * - capabilities(): 探测 MCP 是否在线且已具备 OA 扩展工具
 * - listTypes(): 返回 [{ id, name, unread, icon, iconbg }]
 * - listMessages({ typeGuid, status, first, pageSize, keyword }): 返回 { list, total, hasMore }
 * - openUrl(url, title): 通过客户端免登链路在浏览器打开原文
 */
export class McpOaAdapter {
  constructor(bridge, logger) {
    this.bridge = bridge;
    this.logger = logger;
    this.mode = 'mcp';
  }

  async capabilities() {
    const ping = await this.bridge.ping();
    if (!ping.ok) {
      return { ok: false, mode: this.mode, patched: false, error: ping.error || 'MCP 未连通' };
    }
    try {
      const tools = await this.bridge.listTools();
      const names = new Set(tools.map((t) => t && t.name));
      const required = ['get_oa_message_types', 'get_oa_messages', 'open_oa_url'];
      const missing = required.filter((n) => !names.has(n));
      return {
        ok: missing.length === 0,
        mode: this.mode,
        patched: missing.length === 0,
        supportsMailDetail: names.has('fetch_oa_mail_detail'),
        missingTools: missing,
        error: missing.length ? `EpointMsg 客户端尚未升级 OA MCP 补丁（缺少：${missing.join(', ')}）` : ''
      };
    } catch (error) {
      return {
        ok: false,
        mode: this.mode,
        patched: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async listTypes() {
    const res = await this.bridge.listOaMessageTypes();
    const list = Array.isArray(res && res.types) ? res.types : Array.isArray(res) ? res : [];
    return list.map((t) => ({
      id: String(t.id ?? t.rowguid ?? ''),
      name: String(t.name ?? t.typename ?? ''),
      unread: Number(t.unread ?? t.num ?? 0) || 0,
      icon: String(t.icon ?? t.smallicon ?? ''),
      iconbg: String(t.iconbg ?? t.iconbgcolor ?? '#3391e5')
    }));
  }

  async listMessages({ typeGuid = '', status = 'all', first = 0, pageSize = 20, keyword = '' } = {}, typeMap = new Map()) {
    const res = await this.bridge.listOaMessages({
      typeGuid: String(typeGuid || ''),
      status: String(status || 'all'),
      first: Number(first) || 0,
      pageSize: Math.min(Math.max(Number(pageSize) || 20, 1), 50),
      keyword: String(keyword || '')
    });
    const rawList = Array.isArray(res && res.list) ? res.list : Array.isArray(res) ? res : [];
    const total = Number((res && res.total) ?? rawList.length) || 0;
    const list = rawList
      .map((item) => normalizeOaMessage(item, typeMap))
      .filter((item) => Boolean(item.messageGuid));
    return {
      list,
      total,
      hasMore: first + rawList.length < total
    };
  }

  async openUrl(url, title = '') {
    if (!url || !/^https?:\/\//i.test(String(url))) {
      throw new Error('仅允许打开 http/https 链接');
    }
    return this.bridge.openOaUrl(String(url), String(title || ''));
  }

  async executeTaskConfirm(url, { dryRun = false } = {}) {
    if (!url || !/^https?:\/\//i.test(String(url))) {
      throw new Error('仅允许对 http/https 任务页执行自动接收确认');
    }
    return this.bridge.executeOaTaskConfirm(String(url), { dryRun: Boolean(dryRun) });
  }

  async fetchMailDetail(url) {
    if (!url || !/^https?:\/\//i.test(String(url))) {
      throw new Error('仅允许对 http/https 邮件详情页执行深度解析');
    }
    return this.bridge.fetchOaMailDetail(String(url));
  }
}
