/**
 * OA 邮件深度解析结构化分析工具（方案 B）。
 *
 * 负责：
 * - 从 mailreceivedetail 页面提取的原始 DOM 数据中识别当前用户角色（主送 To / 抄送 CC / 未知）
 * - 精准匹配邮件正文与反馈区（.atwho-aimed[data-atwho-id]）是否 @当前用户 / @他人 / 自己刚回复
 * - 识别 6 大邮件子类型：monitor / rectify / feedback / work_remind / broadcast / collab
 * - 与 oa_mail_details 表的行结构双向转换
 */

import { createHash } from 'node:crypto';

export const MAIL_TYPES = ['monitor', 'rectify', 'feedback', 'collab', 'work_remind', 'broadcast'];

export const MAIL_TYPE_LABELS = {
  monitor: '运维监控',
  rectify: '安全整改',
  feedback: '邮件反馈',
  collab: '项目协作',
  work_remind: '工作提醒',
  broadcast: '公告周报'
};

/** 去掉姓名后的部门括号后缀，如 "张三(研发部)" -> "张三"。 */
export function normalizePersonName(name) {
  return String(name || '')
    .replace(/^@+/, '')
    .replace(/[（(][^()（）]*[）)]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

/** 精准比对人员是否当前用户：优先 userGuid，其次规范化姓名。 */
export function isSamePerson(person, me = {}) {
  if (!person || !me) return false;
  const pid = String(person.id || person.userId || '').trim().toLowerCase();
  const mid = String(me.userId || me.id || '').trim().toLowerCase();
  if (pid && mid && pid === mid) return true;
  const pname = normalizePersonName(person.name || person.userName || '');
  const mname = normalizePersonName(me.userName || me.name || '');
  if (pname && mname && pname === mname) return true;
  return false;
}

/** 从 OA 邮件链接提取 detailguid。 */
export function extractDetailGuid(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return String(u.searchParams.get('detailguid') || u.searchParams.get('detailGuid') || '').trim();
  } catch {
    const m = s.match(/detailguid=([^&]+)/i);
    return m ? String(m[1] || '').trim() : '';
  }
}

/** 判断一条 OA 消息是否为可深度抓取的邮件链接。 */
export function isMailDetailUrl(url) {
  const s = String(url || '').toLowerCase();
  return /^https?:\/\//.test(s) && s.includes('mailreceivedetail');
}

/** 识别 6 大邮件子类型。 */
export function classifyMailType(message = {}, detail = null) {
  const typeName = String(message.typeName || '').trim();
  const title = String(message.title || '').trim();
  const fromUser = String(message.fromUser || '').trim();
  const labels = Array.isArray(detail && detail.labels) ? detail.labels : [];
  const labelText = labels.join(' ');
  const combined = `${labelText} ${title} ${fromUser}`;

  // 1) 运维监控类（高频重复模板）
  if (
    /运维监控|系统检测-运维监控|安全巡检-运维监控|源码扫描结果通知|每周安全巡检|服务器预警|监控预警|系统预警|磁盘预警|内存预警|CPU预警|异常预警/.test(combined) ||
    (/系统机器人|监控平台|监控系统|运维监控|告警平台|预警平台|预警系统/.test(fromUser) && !/整改合集/.test(title))
  ) {
    return 'monitor';
  }
  // 2) 安全 / 专项整改类
  if (/整改/.test(labelText) || /紧急安全问题|整改合集|漏洞整改|安全整改|整改通知/.test(title)) {
    return 'rectify';
  }
  // 3) 每日工作提醒
  if (/【工作提醒】|日待完成工作/.test(title)) {
    return 'work_remind';
  }
  // 4) 部门周报 / 行政公告
  if (
    /全员通知|全员邮件|全体同事|行政通知|放假通知|食堂|空调检修|班车|考勤通知|体检通知/.test(title) ||
    /(?:第?\d+周|研发\d*部.*|部门)周报|^.*周报(?:[-（(]|$)/.test(title)
  ) {
    return 'broadcast';
  }
  // 5) 邮件反馈（分类为邮件反馈或详情包含反馈记录）
  const hasFeedbacks = Array.isArray(detail && detail.feedbacks) && detail.feedbacks.length > 0;
  if (/邮件反馈/.test(typeName) || hasFeedbacks) {
    return 'feedback';
  }
  // 6) 项目内部 / 业务协作邮件
  return 'collab';
}

function safeJsonParse(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/**
 * 基于原始抓取结果与当前用户身份，计算标准化邮件详情结构（准备落库 oa_mail_details）。
 */
export function analyzeMailDetail(rawDetail = {}, message = {}, me = {}) {
  const toUsers = Array.isArray(rawDetail.toUsers)
    ? rawDetail.toUsers.filter((p) => p && (p.id || p.name)).map((p) => ({
        id: String(p.id || '').trim(),
        name: String(p.name || '').trim()
      }))
    : [];
  const ccUsers = Array.isArray(rawDetail.ccUsers)
    ? rawDetail.ccUsers.filter((p) => p && (p.id || p.name)).map((p) => ({
        id: String(p.id || '').trim(),
        name: String(p.name || '').trim()
      }))
    : [];
  const labels = Array.isArray(rawDetail.labels)
    ? [...new Set(rawDetail.labels.map((s) => String(s || '').trim()).filter(Boolean))]
    : [];
  const attachments = Array.isArray(rawDetail.attachments)
    ? rawDetail.attachments.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const fullBody = String(rawDetail.fullBodyText || rawDetail.fullBody || '').trim().slice(0, 8000);
  const feedbacks = Array.isArray(rawDetail.feedbacks)
    ? rawDetail.feedbacks.slice(0, 20).map((fb) => ({
        id: String(fb.id || '').trim(),
        authorId: String(fb.authorId || '').trim(),
        authorName: String(fb.authorName || '').trim(),
        authorDept: String(fb.authorDept || '').trim(),
        time: String(fb.time || '').trim(),
        content: String(fb.content || '').trim().slice(0, 2000),
        mentions: Array.isArray(fb.mentions)
          ? fb.mentions
              .filter((m) => m && (m.id || m.name))
              .map((m) => ({ id: String(m.id || '').trim(), name: String(m.name || '').trim() }))
          : []
      }))
    : [];

  // 判定当前用户是主送(to)还是抄送(cc)
  const hasMeIdentity = Boolean(String(me.userId || '').trim() || String(me.userName || '').trim());
  let userRole = 'unknown';
  if (hasMeIdentity) {
    if (toUsers.some((u) => isSamePerson(u, me))) {
      userRole = 'to';
    } else if (ccUsers.some((u) => isSamePerson(u, me))) {
      userRole = 'cc';
    } else if (toUsers.length > 0) {
      // 有明确主送人列表但本人不在主送列表、却收到该邮件推送 → 推断为抄送
      userRole = 'cc';
    }
  }

  // 检查最新反馈（OA 反馈区按时间倒序，第 0 条为最新）
  const latestFb = feedbacks.length > 0 ? feedbacks[0] : null;
  const latestFeedbackAuthorId = latestFb ? latestFb.authorId : '';
  const latestFeedbackIsMe = latestFb
    ? isSamePerson({ id: latestFb.authorId, name: latestFb.authorName }, me)
    : false;

  const shortMyName = normalizePersonName(me.userName || me.name || '');
  const textMentionsMe = (txt) => {
    if (!shortMyName || shortMyName.length < 2) return false;
    const norm = String(txt || '').toLowerCase();
    return norm.includes(`@${shortMyName}`) || norm.includes(`请${shortMyName}`) || norm.includes(`${shortMyName}看`);
  };

  let latestFeedbackMentionsMe = false;
  let latestFeedbackMentionsOther = false;
  if (latestFb && !latestFeedbackIsMe && hasMeIdentity) {
    const byAtTag = latestFb.mentions.some((m) => isSamePerson(m, me));
    const byText = textMentionsMe(latestFb.content);
    latestFeedbackMentionsMe = byAtTag || byText;
    latestFeedbackMentionsOther = latestFb.mentions.length > 0 && !latestFeedbackMentionsMe;
  }

  const bodyMentionsMe = textMentionsMe(fullBody) || textMentionsMe(message.title || '');
  const mentionedMe = latestFeedbackMentionsMe || bodyMentionsMe;

  const mailType = classifyMailType(message, { labels, feedbacks });

  return {
    messageGuid: String(message.messageGuid || ''),
    detailGuid: extractDetailGuid(message.linkUrl || ''),
    toUsers,
    ccUsers,
    labels,
    attachments,
    fullBody,
    feedbacks,
    mailType,
    userRole,
    mentionedMe,
    latestFeedbackAuthorId,
    latestFeedbackIsMe,
    latestFeedbackMentionsMe,
    latestFeedbackMentionsOther,
    fetchedAt: Number(rawDetail.fetchedAt) || Date.now(),
    error: String(rawDetail.error || '')
  };
}

/** 将 SQLite oa_mail_details 行转换为对象。 */
export function mailDetailFromRow(row, me = {}) {
  if (!row) return null;
  const toUsers = safeJsonParse(row.to_users_json, []);
  const ccUsers = safeJsonParse(row.cc_users_json, []);
  const labels = safeJsonParse(row.labels_json, []);
  const attachments = safeJsonParse(row.attachments_json, []);
  const feedbacks = safeJsonParse(row.feedbacks_json, []);
  const latestFb = feedbacks.length > 0 ? feedbacks[0] : null;
  const latestFeedbackIsMe = latestFb
    ? isSamePerson({ id: latestFb.authorId || row.latest_feedback_author_id, name: latestFb.authorName }, me)
    : false;
  return {
    messageGuid: String(row.message_guid || ''),
    detailGuid: String(row.detail_guid || ''),
    toUsers: Array.isArray(toUsers) ? toUsers : [],
    ccUsers: Array.isArray(ccUsers) ? ccUsers : [],
    labels: Array.isArray(labels) ? labels : [],
    attachments: Array.isArray(attachments) ? attachments : [],
    fullBody: String(row.full_body || ''),
    feedbacks: Array.isArray(feedbacks) ? feedbacks : [],
    mailType: String(row.mail_type || ''),
    userRole: String(row.user_role || 'unknown'),
    mentionedMe: Boolean(row.mentioned_me),
    latestFeedbackAuthorId: String(row.latest_feedback_author_id || ''),
    latestFeedbackIsMe,
    latestFeedbackMentionsMe: Boolean(row.latest_feedback_mentions_me),
    latestFeedbackMentionsOther: Boolean(row.latest_feedback_mentions_other),
    fetchedAt: Number(row.fetched_at) || 0,
    error: String(row.error || '')
  };
}

/**
 * 基于邮件真实正文计算内容指纹（用于确认“标题相同且正文内容确实相同”才折叠）。
 *
 * 刻意去除易变的时间戳、日期与浮动百分比数值，但保留项目名称、服务器 IP/主机名、
 * 异常类型、规则名称与具体故障描述——不同节点或不同项目的同类标题告警会得到不同指纹。
 */
export function computeMailBodySignature(fullBody) {
  const raw = String(fullBody || '').trim();
  if (!raw) return '';
  const normalized = raw
    .slice(0, 4000)
    .replace(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?/g, '<DATE>')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '<TIME>')
    .replace(/\b\d+(?:\.\d+)?%/g, '<PCT>')
    .replace(/[（(]\s*<DATE>(?:\s*<TIME>)?\s*[）)]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!normalized) return '';
  return createHash('sha1').update(normalized).digest('hex').slice(0, 10);
}

/** 将标题模板键与正文内容指纹组合，幂等且保留原始模板前缀。 */
export function withBodyTemplateKey(baseTemplateKey, fullBody) {
  const base = String(baseTemplateKey || '').replace(/:b:[0-9a-f]+$/i, '').trim();
  if (!base) return '';
  const sig = computeMailBodySignature(fullBody);
  return sig ? `${base}:b:${sig}` : base;
}
