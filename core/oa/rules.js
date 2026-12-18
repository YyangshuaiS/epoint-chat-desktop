/**
 * OA 消息中心 L1 硬规则引擎（M3）。
 *
 * 设计原则：
 * - 将 OA 消息中心的二级分类映射到标准大类（mail / todo / remind / alarm）
 * - 已读/未读采用差异化策略：邮件持续追踪、已读待办归档、已读常规提醒归档
 * - 防误杀护栏优先于默认过滤：命中我负责项目或被点名时禁止过滤
 * - 本地用户规则（oa_rules）优先级高于默认规则
 * - 纯函数、无 IO，便于单测与离线回放
 */
import { matchProject } from '../config.js';

/** 二级分类 → 标准大类。除 8 个已知分类外，一些近似叫法也在此兜底。 */
export const CATEGORY_MAP = {
  邮件通知: 'mail',
  邮件反馈: 'mail',
  待办通知: 'todo',
  督办通知: 'todo',
  待办提醒: 'todo',
  系统提醒: 'remind',
  任务提醒: 'remind',
  会议提醒: 'remind',
  消息提醒: 'remind',
  项目告警: 'alarm',
  告警通知: 'alarm',
  问题反馈: 'alarm',
  呼叫中心: 'alarm'
};

/** oa_rules 表支持的规则类型。 */
export const RULE_KINDS = ['sender_allow', 'sender_block', 'keyword_allow', 'keyword_block', 'template_mute'];

/** 合法优先级。 */
export const PRIORITIES = ['P0', 'P1', 'P2', 'filtered'];

/** 严重告警关键词：命中后项目告警升 P0。 */
const SEVERE_ALARM_RE = /即将爆满|特大异常|故障|宕机|漏洞/;

/** 全员公告 / 行政通知特征（命中且未被点名/项目覆盖时默认过滤）。 */
const FULL_STAFF_RE = /全员通知|全员公告|全体同事|全体成员|行政部|办公楼|空调检修|食堂|班车|体检|团建|停水|停电通知/;

/** 强点名语气：禁止过滤并至少保留为 P1。 */
const STRONG_NAMING_RE = /请您|请务必|请于[^。！？\n]{0,24}前|请各位[^。！？\n]{0,24}前|请[^。！？\n]{0,16}负责人[^。！？\n]{0,16}(处理|落实|提交|反馈|确认)/;

/** 系统机器人 / 监控平台等模板化运维广播来源。 */
const SYSTEM_BOT_RE = /系统机器人|监控平台|监控系统|运维监控|告警平台|自动监控|系统监控|运维机器人/;

/** 任务接收确认特征（仅打标，严禁自动提交）。 */
const TASK_CONFIRM_RE = /任务接收确认|接收确认|确认接收/;

/** 待办催办 / 超时特征。 */
const TODO_URGENT_RE = /催办|超时|逾期|加急|紧急/;

/** 无实质反馈（仅收到/谢谢/辛苦了/好的/了解等）的整句特征。 */
const TRIVIAL_FEEDBACK_RE = /^(?:收到|谢谢|辛苦啦?了?|好的|好|了解|知道了|多谢|感谢|嗯|行|可以|ok|okay|thanks|thx)+$/i;

/** 将二级分类映射为标准大类。 */
export function categoryOf(typeName) {
  const name = String(typeName || '').trim();
  if (!name) return 'other';
  if (CATEGORY_MAP[name]) return CATEGORY_MAP[name];
  // 兼容未在表内的近似分类名
  if (/邮件/.test(name)) return 'mail';
  if (/待办|督办|审批|流程/.test(name)) return 'todo';
  if (/提醒|会议|日程/.test(name)) return 'remind';
  if (/告警|报警|反馈|呼叫|故障|监控/.test(name)) return 'alarm';
  return 'other';
}

/** 根据“上午/下午/晚上”等时段修正小时数。 */
function applyPeriod(hour, period) {
  let h = Number(hour);
  if (!Number.isFinite(h) || h < 0 || h > 23) return NaN;
  const p = String(period || '');
  if (!p) return h;
  if ((p === '下午' || p === '晚上' || p === '傍晚') && h < 12) h += 12;
  else if (p === '中午' && h < 11) h += 12;
  else if ((p === '上午' || p === '凌晨' || p === '早上') && h === 12) h = 0;
  return h;
}

const WEEKDAY_INDEX = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };

/**
 * 从标题/正文中提取明确的未来时间点（毫秒时间戳）。
 * 支持：YYYY-MM-DD HH:mm、M月D日 HH:mm、今天/明天/后天 HH:mm、本周五/下周一 HH:mm、
 * 以及“明天前/本周五前”等只给日期的情况（默认当日 18:00）。
 * 找不到未来时间时返回 0。
 */
export function extractDeadline(text, now = Date.now()) {
  const src = String(text || '');
  if (!src) return 0;
  const base = new Date(now);
  const baseY = base.getFullYear();
  const baseM = base.getMonth();
  const baseD = base.getDate();
  const candidates = [];

  const pushDate = (y, m, d, hh, mm) => {
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return;
    const ts = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
    if (Number.isFinite(ts)) candidates.push(ts);
  };
  const pushDayOffset = (offset, hh, mm) => {
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return;
    const ts = new Date(baseY, baseM, baseD + offset, hh, mm, 0, 0).getTime();
    if (Number.isFinite(ts)) candidates.push(ts);
  };

  // 1) 完整年月日 + 时间：2026-12-20 09:00 / 2026年12月20日 下午3点
  const absRe = /(\d{4})\s*[年\-\/]\s*(\d{1,2})\s*[月\-\/]\s*(\d{1,2})\s*[日号]?\s*(上午|下午|中午|晚上|早上|凌晨)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?/g;
  let m;
  while ((m = absRe.exec(src))) {
    const hh = applyPeriod(m[5], m[4]);
    pushDate(Number(m[1]), Number(m[2]), Number(m[3]), hh, Number(m[6] || 0));
  }

  // 2) 月日 + 时间（缺省年份取今年，若已过去则取明年）
  const mdRe = /(?<![\d年])(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]\s*(上午|下午|中午|晚上|早上|凌晨)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?/g;
  while ((m = mdRe.exec(src))) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const hh = applyPeriod(m[4], m[3]);
    const mm = Number(m[5] || 0);
    const thisYear = new Date(baseY, month - 1, day, hh, mm, 0, 0).getTime();
    if (thisYear > now) candidates.push(thisYear);
    else candidates.push(new Date(baseY + 1, month - 1, day, hh, mm, 0, 0).getTime());
  }

  // 3) 今天/明天/后天 + 时间
  const relRe = /(今天|今日|明天|明日|后天)\s*(上午|下午|中午|晚上|早上|凌晨)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?/g;
  while ((m = relRe.exec(src))) {
    const offset = m[1] === '今天' || m[1] === '今日' ? 0 : m[1] === '后天' ? 2 : 1;
    const hh = applyPeriod(m[3], m[2]);
    pushDayOffset(offset, hh, Number(m[4] || 0));
  }

  // 4) 本周/下周/周X/星期X + 时间
  const weekRe = /(下下周|下周|本周|这周|周|星期)([一二三四五六日天])\s*(上午|下午|中午|晚上|早上|凌晨)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?/g;
  while ((m = weekRe.exec(src))) {
    const prefix = m[1];
    const target = WEEKDAY_INDEX[m[2]];
    const todayIdx = (base.getDay() + 6) % 7; // 周一 = 0
    let offset = target - todayIdx;
    if (prefix === '下周') offset += 7;
    else if (prefix === '下下周') offset += 14;
    else if (prefix !== '本周' && prefix !== '这周' && offset < 0) offset += 7;
    const hh = applyPeriod(m[4], m[3]);
    const mm = Number(m[5] || 0);
    let ts = new Date(baseY, baseM, baseD + offset, hh, mm, 0, 0).getTime();
    if ((prefix === '周' || prefix === '星期') && ts <= now) ts += 7 * 86400000;
    if (Number.isFinite(ts)) candidates.push(ts);
  }

  // 5) “明天前 / 本周五前”等无具体时刻的兜底（默认 18:00）
  const relBeforeRe = /(今天|今日|明天|明日|后天)\s*(?:之|以)?前/g;
  while ((m = relBeforeRe.exec(src))) {
    const offset = m[1] === '今天' || m[1] === '今日' ? 0 : m[1] === '后天' ? 2 : 1;
    pushDayOffset(offset, 18, 0);
  }
  const weekBeforeRe = /(下下周|下周|本周|这周|周|星期)([一二三四五六日天])\s*(?:之|以)?前/g;
  while ((m = weekBeforeRe.exec(src))) {
    const prefix = m[1];
    const target = WEEKDAY_INDEX[m[2]];
    const todayIdx = (base.getDay() + 6) % 7;
    let offset = target - todayIdx;
    if (prefix === '下周') offset += 7;
    else if (prefix === '下下周') offset += 14;
    else if (prefix !== '本周' && prefix !== '这周' && offset < 0) offset += 7;
    let ts = new Date(baseY, baseM, baseD + offset, 18, 0, 0, 0).getTime();
    if ((prefix === '周' || prefix === '星期') && ts <= now) ts += 7 * 86400000;
    if (Number.isFinite(ts)) candidates.push(ts);
  }

  const future = candidates.filter((ts) => Number.isFinite(ts) && ts > now);
  if (!future.length) return 0;
  return Math.min(...future);
}

/** 是否为全员公告/行政通知。 */
function isFullStaffAnnouncement(text) {
  return FULL_STAFF_RE.test(text);
}

/** 是否为无实质邮件反馈（仅礼貌用语且正文短于 20 字）。 */
function isNoSubstanceFeedback(category, contentText) {
  if (category !== 'mail') return false;
  const compact = String(contentText || '').replace(/[\s，,。.!！~～、；;:：]+/g, '');
  if (!compact || compact.length >= 20) return false;
  return TRIVIAL_FEEDBACK_RE.test(compact);
}

function hasStrongNaming(text) {
  return STRONG_NAMING_RE.test(text);
}

function isSevereAlarm(text) {
  return SEVERE_ALARM_RE.test(text);
}

function isSystemBot(fromUser) {
  return SYSTEM_BOT_RE.test(String(fromUser || ''));
}

/** 简易规则匹配（大小写不敏感的子串匹配）。 */
function matchUserRule(rule, { fromUser, text, templateKey }) {
  const pattern = String((rule && rule.pattern) || '').trim().toLowerCase();
  if (!pattern) return false;
  const from = String(fromUser || '').toLowerCase();
  const haystack = String(text || '').toLowerCase();
  const tk = String(templateKey || '').toLowerCase();
  switch (rule.kind) {
    case 'sender_allow':
    case 'sender_block':
      return from.includes(pattern);
    case 'keyword_allow':
    case 'keyword_block':
      return haystack.includes(pattern);
    case 'template_mute':
      // 支持按模板指纹、发件人、标题/正文关键词静音
      return tk.includes(pattern) || from.includes(pattern) || haystack.includes(pattern);
    default:
      return false;
  }
}

function normalizePriority(value) {
  const p = String(value || '').trim();
  return PRIORITIES.includes(p) ? p : '';
}

function summarize(message) {
  const text = String(message.title || message.contentText || '').replace(/\s+/g, ' ').trim();
  return text.slice(0, 80);
}

function buildVerdict(message, category, patch = {}) {
  return {
    messageGuid: String(message.messageGuid || ''),
    priority: 'P2',
    category,
    reason: '',
    ddlAt: 0,
    actionSummary: '',
    confidence: 0.6,
    source: 'rule',
    followupStatus: 'new',
    mergedKey: String(message.templateKey || ''),
    ...patch
  };
}

/**
 * 执行 L1 规则研判。
 *
 * @param {object} message 标准 OA 消息（含 messageGuid/typeName/title/contentText/fromUser/isRead/templateKey）
 * @param {{config?: object, rules?: object[], now?: number}} options
 * @returns {{verdict: object, needsAi: boolean, mustKeep: boolean, category: string, autoHandleCandidate: string|null}}
 */
export function evaluateRules(message, { config = {}, rules = [], now = Date.now() } = {}) {
  const msg = message || {};
  const typeName = String(msg.typeName || '').trim();
  const fromUser = String(msg.fromUser || '').trim();
  const title = String(msg.title || '');
  const contentText = String(msg.contentText || '');
  const text = `${title}\n${contentText}`;
  const isRead = Boolean(msg.isRead);
  const templateKey = String(msg.templateKey || '');
  const category = categoryOf(typeName);

  // ---- 1) 本地用户规则优先（block 优先于 allow，避免白名单意外放行屏蔽源） ----
  const orderedRules = [...(Array.isArray(rules) ? rules : [])]
    .filter((rule) => rule && rule.enabled !== false && Number(rule.enabled) !== 0)
    .sort((a, b) => rankRule(a) - rankRule(b));
  for (const rule of orderedRules) {
    if (!matchUserRule(rule, { fromUser, text, templateKey })) continue;
    if (rule.kind === 'sender_block' || rule.kind === 'keyword_block' || rule.kind === 'template_mute') {
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'filtered',
          reason: `命中用户规则（${rule.kind}）：${rule.pattern}`,
          actionSummary: '',
          confidence: 1,
          source: 'user_rule',
          followupStatus: 'filtered'
        }),
        needsAi: false,
        mustKeep: false,
        category,
        autoHandleCandidate: null
      };
    }
    // sender_allow / keyword_allow：强制保留
    const ddlAt = extractDeadline(text, now);
    const targetPriority = normalizePriority(rule.targetPriority);
    const priority = targetPriority && targetPriority !== 'filtered' ? targetPriority : 'P1';
    const followupStatus = category === 'mail' || ddlAt > now ? 'tracking' : 'new';
    return {
      verdict: buildVerdict(msg, category, {
        priority,
        reason: `命中用户规则（${rule.kind}）：${rule.pattern}`,
        ddlAt,
        actionSummary: summarize(msg),
        confidence: 1,
        source: 'user_rule',
        followupStatus
      }),
      needsAi: false,
      mustKeep: true,
      category,
      autoHandleCandidate: null
    };
  }

  // ---- 2) 防误杀护栏：项目命中 / 强点名语气 ----
  const project = matchProject(config.projects || [], text);
  const myProject = Boolean(project);
  const strongNamed = hasStrongNaming(text);
  const forceKeep = myProject || strongNamed;
  const projectLabel = myProject ? String(project.name || project.id || '') : '';
  const keepNote = myProject
    ? `命中我负责项目「${projectLabel}」`
    : strongNamed
      ? '命中点名/强要求语气'
      : '';

  // ---- 3) 默认过滤（未被项目/点名覆盖时） ----
  if (!forceKeep) {
    if (isFullStaffAnnouncement(text)) {
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'filtered',
          reason: '全员公告/行政通知，默认过滤',
          confidence: 0.95,
          source: 'rule',
          followupStatus: 'filtered'
        }),
        needsAi: false,
        mustKeep: false,
        category,
        autoHandleCandidate: null
      };
    }
    if (isNoSubstanceFeedback(category, contentText)) {
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'filtered',
          reason: '无实质邮件反馈（仅礼貌用语且正文短于 20 字），默认过滤',
          confidence: 0.92,
          source: 'rule',
          followupStatus: 'filtered'
        }),
        needsAi: false,
        mustKeep: false,
        category,
        autoHandleCandidate: null
      };
    }
  }

  const ddlAt = extractDeadline(text, now);
  const hasFutureDdl = ddlAt > now;
  const summary = summarize(msg);
  const keepSuffix = forceKeep ? `（${keepNote}，强制保留）` : '';

  // ---- 4) 系统机器人模板化运维广播：默认降级 P2 ----
  if (category === 'mail' && isSystemBot(fromUser)) {
    const severe = isSevereAlarm(text);
    const priority = severe || forceKeep ? 'P1' : 'P2';
    return {
      verdict: buildVerdict(msg, category, {
        priority,
        reason: severe
          ? `系统机器人运维广播命中严重告警词，保留为 P1${keepSuffix}`
          : forceKeep
            ? `系统机器人模板广播${keepSuffix}`
            : '系统机器人模板化运维广播，默认降级为 P2',
        ddlAt,
        actionSummary: summary,
        confidence: 0.9,
        source: 'rule',
        followupStatus: 'tracking'
      }),
      needsAi: false,
      mustKeep: forceKeep,
      category,
      autoHandleCandidate: null
    };
  }

  // ---- 5) 按标准大类执行差异化策略 ----
  if (category === 'mail') {
    const isFeedback = /邮件反馈/.test(typeName);
    let priority = isFeedback ? 'P1' : 'P2';
    if (strongNamed) priority = 'P1';
    // 邮件已读依然保留并持续追踪，不自动归档
    const reasonParts = [isFeedback ? '邮件反馈需持续跟进' : '邮件通知需持续追踪'];
    if (forceKeep) reasonParts.push(`${keepNote}，禁止过滤`);
    if (isRead) reasonParts.push('已读仍保留追踪');
    return {
      verdict: buildVerdict(msg, category, {
        priority,
        reason: reasonParts.join('；'),
        ddlAt,
        actionSummary: summary,
        confidence: priority === 'P1' ? 0.8 : 0.7,
        source: 'rule',
        followupStatus: 'tracking'
      }),
      needsAi: true,
      mustKeep: forceKeep,
      category,
      autoHandleCandidate: null
    };
  }

  if (category === 'todo') {
    if (isRead) {
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'P2',
          reason: '待办已读，自动归档',
          ddlAt,
          actionSummary: summary,
          confidence: 0.95,
          source: 'rule',
          followupStatus: 'archived'
        }),
        needsAi: false,
        mustKeep: forceKeep,
        category,
        autoHandleCandidate: null
      };
    }
    const urgent = TODO_URGENT_RE.test(text);
    return {
      verdict: buildVerdict(msg, category, {
        priority: urgent ? 'P0' : 'P1',
        reason: urgent ? '待办未读且含催办/超时特征，定为 P0' : '待办未读，进入待办队列',
        ddlAt,
        actionSummary: summary,
        confidence: urgent ? 0.95 : 0.8,
        source: 'rule',
        followupStatus: 'new'
      }),
      needsAi: !urgent,
      mustKeep: forceKeep,
      category,
      autoHandleCandidate: null
    };
  }

  if (category === 'remind') {
    const taskConfirm = !isRead && TASK_CONFIRM_RE.test(text);
    const autoHandleCandidate = taskConfirm ? 'task_confirm' : null;
    const candidatePatch = autoHandleCandidate ? { autoHandleCandidate } : {};

    if (isRead) {
      if (hasFutureDdl) {
        return {
          verdict: buildVerdict(msg, category, {
            priority: 'P1',
            reason: `已读提醒含明确未来时间点，保留为日程项${keepSuffix}`,
            ddlAt,
            actionSummary: summary,
            confidence: 0.9,
            source: 'rule',
            followupStatus: 'tracking',
            ...candidatePatch
          }),
          needsAi: false,
          mustKeep: forceKeep,
          category,
          autoHandleCandidate
        };
      }
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'P2',
          reason: '已读常规提醒，自动归档',
          ddlAt: 0,
          actionSummary: '',
          confidence: 0.95,
          source: 'rule',
          followupStatus: 'archived',
          ...candidatePatch
        }),
        needsAi: false,
        mustKeep: forceKeep,
        category,
        autoHandleCandidate
      };
    }

    if (hasFutureDdl) {
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'P1',
          reason: `未读提醒含明确未来时间点，保留为日程项${keepSuffix}`,
          ddlAt,
          actionSummary: summary,
          confidence: 0.88,
          source: 'rule',
          followupStatus: 'tracking',
          ...candidatePatch
        }),
        needsAi: false,
        mustKeep: forceKeep,
        category,
        autoHandleCandidate
      };
    }
    if (taskConfirm) {
      return {
        verdict: buildVerdict(msg, category, {
          priority: 'P1',
          reason: '未读任务接收确认：仅打标 autoHandleCandidate=task_confirm，不执行自动办理',
          ddlAt,
          actionSummary: summary,
          confidence: 0.9,
          source: 'rule',
          followupStatus: 'new',
          ...candidatePatch
        }),
        needsAi: false,
        mustKeep: forceKeep,
        category,
        autoHandleCandidate
      };
    }
    return {
      verdict: buildVerdict(msg, category, {
        priority: 'P2',
        reason: `普通未读提醒，默认降为 P2${keepSuffix}`,
        ddlAt,
        actionSummary: summary,
        confidence: 0.65,
        source: 'rule',
        followupStatus: 'new'
      }),
      needsAi: true,
      mustKeep: forceKeep,
      category,
      autoHandleCandidate: null
    };
  }

  if (category === 'alarm') {
    const severe = isSevereAlarm(text);
    return {
      verdict: buildVerdict(msg, category, {
        priority: severe ? 'P0' : 'P1',
        reason: severe
          ? `项目告警命中严重关键词（即将爆满/特大异常/故障/宕机/漏洞），升级为 P0${keepSuffix}`
          : `项目告警默认 P1${keepSuffix}`,
        ddlAt,
        actionSummary: summary,
        confidence: severe ? 0.92 : 0.8,
        source: 'rule',
        followupStatus: 'new'
      }),
      needsAi: !severe,
      mustKeep: forceKeep,
      category,
      autoHandleCandidate: null
    };
  }

  // 未知分类：保守降为 P2，不直接过滤
  return {
    verdict: buildVerdict(msg, category, {
      priority: 'P2',
      reason: `未识别的消息分类「${typeName || '空'}」，保守降为 P2${keepSuffix}`,
      ddlAt,
      actionSummary: summary,
      confidence: 0.5,
      source: 'rule',
      followupStatus: 'new'
    }),
    needsAi: true,
    mustKeep: forceKeep,
    category,
    autoHandleCandidate: null
  };
}

function rankRule(rule) {
  if (rule.kind === 'sender_block' || rule.kind === 'keyword_block' || rule.kind === 'template_mute') return 0;
  return 1;
}
