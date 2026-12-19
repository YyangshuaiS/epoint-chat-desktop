/**
 * OA 消息中心前端共享类型与展示辅助（浮窗与主面板模块页共用）。
 *
 * 仅做展示层格式化，不接触任何 OA 凭证；所有数据均来自 epcp:invoke 白名单 op。
 */

export interface OaMessage {
  messageGuid: string;
  typeGuid: string;
  typeName: string;
  title: string;
  groupTitle?: string;
  contentText: string;
  fromUser: string;
  sendTime: number;
  sendTimeRaw?: string;
  isRead: boolean;
  linkUrl: string;
  contentHash?: string;
  templateKey?: string;
  priority?: string | null;
  category?: string | null;
  reason?: string | null;
  ddlAt?: number | null;
  actionSummary?: string | null;
  confidence?: number | null;
  source?: string | null;
  followupStatus?: string | null;
  collapsedCount?: number;
  collapsedGuids?: string[];
  groupFirstSendTime?: number;
  groupLastSendTime?: number;
  autoHandleCandidate?: string | null;
  mailType?: string;
  userRole?: string;
  mentionedMe?: boolean;
  labels?: string[];
  feedbackCount?: number;
  hasMailDetail?: boolean;
}

export interface OaMailPerson {
  id: string;
  name: string;
}

export interface OaMailFeedback {
  id: string;
  authorId: string;
  authorName: string;
  authorDept?: string;
  time: string;
  content: string;
  mentions: OaMailPerson[];
}

export interface OaMailDetail {
  messageGuid: string;
  detailGuid: string;
  toUsers: OaMailPerson[];
  ccUsers: OaMailPerson[];
  labels: string[];
  attachments: string[];
  fullBody: string;
  feedbacks: OaMailFeedback[];
  mailType: string;
  userRole: string;
  mentionedMe: boolean;
  latestFeedbackAuthorId?: string;
  latestFeedbackIsMe?: boolean;
  latestFeedbackMentionsMe?: boolean;
  latestFeedbackMentionsOther?: boolean;
  fetchedAt: number;
  error?: string;
}

export interface OaMailGroupItem {
  messageGuid: string;
  typeName: string;
  title: string;
  fromUser: string;
  sendTime: number;
  isRead: boolean;
  linkUrl: string;
  priority: string;
  followupStatus: string;
  actionSummary: string;
}

export interface OaMailGroupData {
  primary: OaMessage;
  mailDetail: OaMailDetail | null;
  templateKey: string;
  groupTitle: string;
  isGrouped: boolean;
  totalCount: number;
  firstSendTime: number;
  lastSendTime: number;
  items: OaMailGroupItem[];
}

export interface OaRule {
  id: string;
  kind: string;
  pattern: string;
  targetPriority: string;
  enabled: boolean;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface OaAutoLog {
  id: string;
  messageGuid: string;
  pluginId: string;
  mode: string;
  status: string;
  reason: string;
  linkUrl: string;
  pageFingerprint: string;
  createdAt: number;
  messageTitle?: string | null;
  priority?: string | null;
}

export interface OaSchedule {
  id: string;
  messageGuid: string;
  triggerAt: number;
  kind: string;
  status: string;
  firedAt: number;
  createdAt: number;
  title?: string | null;
  priority?: string | null;
  ddlAt?: number | null;
  followupStatus?: string | null;
}

export interface OaCapabilities {
  ok?: boolean;
  mode?: string;
  patched?: boolean;
  missingTools?: string[];
  error?: string;
}

export interface OaStatus {
  enabled?: boolean;
  useMock?: boolean;
  mode?: string;
  capabilities?: OaCapabilities;
  totalMessages?: number;
  unreadMessages?: number;
  running?: boolean;
  lastSyncAt?: number;
  lastFullSyncAt?: number;
  lastPollAt?: number;
  pollFailures?: number;
  nextPollAt?: number;
  lastError?: string;
}

export interface OaWidgetState {
  ok?: boolean;
  error?: string;
  enabled?: boolean;
  exists?: boolean;
  visible?: boolean;
  mode?: string;
  dockEdge?: string;
  dockExpanded?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
}

export const PRIORITY_META: Record<string, { label: string; short: string; color: string; bg: string }> = {
  P0: { label: 'P0 紧急必办', short: 'P0', color: 'var(--danger)', bg: 'var(--danger-soft)' },
  P1: { label: 'P1 重要关注', short: 'P1', color: 'var(--warning)', bg: 'var(--warning-soft)' },
  P2: { label: 'P2 一般提醒', short: 'P2', color: 'var(--brand)', bg: 'var(--brand-soft)' },
  filtered: { label: '已过滤', short: '过滤', color: 'var(--text-muted)', bg: 'var(--bg-elevated)' }
};

export function priorityMeta(priority?: string | null) {
  return PRIORITY_META[String(priority || 'P2')] || PRIORITY_META.P2;
}

export const CATEGORY_LABELS: Record<string, string> = {
  mail: '邮件',
  todo: '待办',
  remind: '提醒',
  alarm: '告警',
  other: '其他'
};

export function categoryLabel(category?: string | null): string {
  return CATEGORY_LABELS[String(category || '')] || String(category || '未分类');
}

export const MAIL_TYPE_LABELS: Record<string, string> = {
  monitor: '运维监控',
  rectify: '安全整改',
  feedback: '邮件反馈',
  collab: '项目协作',
  work_remind: '工作提醒',
  broadcast: '公告周报'
};

export function mailTypeLabel(mailType?: string | null): string {
  return MAIL_TYPE_LABELS[String(mailType || '')] || '';
}

/** 主面板待办归纳视图的分类筛选（对应 OA 消息中心二级分类 typeName）。 */
export const OA_TYPE_FILTERS = ['邮件通知', '邮件反馈', '待办通知', '系统提醒', '任务提醒', '项目告警'];

export const RULE_KIND_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'sender_allow', label: '发件人白名单（强制保留）' },
  { id: 'sender_block', label: '发件人黑名单（过滤）' },
  { id: 'keyword_allow', label: '关键词白名单（强制保留）' },
  { id: 'keyword_block', label: '关键词黑名单（过滤）' },
  { id: 'template_mute', label: '模板静音（过滤）' }
];

export function ruleKindLabel(kind: string): string {
  return RULE_KIND_OPTIONS.find((item) => item.id === kind)?.label || kind;
}

export const AUTO_LOG_STATUS_LABELS: Record<string, string> = {
  dry_run_matched: 'Dry-Run 演练命中',
  live_success: '已自动办理',
  degraded: '异常降级（转人工）',
  rejected_high_risk: '高风险硬拒绝'
};

export function autoLogStatusLabel(status: string): string {
  return AUTO_LOG_STATUS_LABELS[status] || status;
}

export function isAutoLogDryRun(mode: string): boolean {
  return mode !== 'live';
}

/** 邮件类消息即使已在原 OA 已读也持续追踪（展示「邮件已读·持续追踪」徽章）。 */
export function isMailReadTracking(message: Pick<OaMessage, 'category' | 'isRead'>): boolean {
  return message.category === 'mail' && Boolean(message.isRead);
}

const STATUS_TERMINAL = ['done', 'ignored', 'archived', 'filtered'];

/** 是否仍需要用户处理（未终结且未被过滤）。 */
export function isActiveOaMessage(message: OaMessage): boolean {
  const priority = String(message.priority || '');
  if (!priority || priority === 'filtered') return false;
  return !STATUS_TERMINAL.includes(String(message.followupStatus || ''));
}

export function isDoneOaMessage(message: OaMessage): boolean {
  return String(message.followupStatus || '') === 'done';
}

export function isFilteredOaMessage(message: OaMessage): boolean {
  return String(message.priority || '') === 'filtered' || String(message.followupStatus || '') === 'filtered';
}

export function fmtOaTime(value?: number | null): string {
  const num = Number(value || 0);
  if (!num) return '—';
  const d = new Date(num);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtOaShortTime(value?: number | null): string {
  const num = Number(value || 0);
  if (!num) return '—';
  const d = new Date(num);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface DdlInfo {
  text: string;
  overdue: boolean;
  urgent: boolean;
}

/** DDL 倒计时/超期展示；无 DDL 返回 null。 */
export function formatDdl(ddlAt?: number | null, now: number = Date.now()): DdlInfo | null {
  const target = Number(ddlAt || 0);
  if (!(target > 0)) return null;
  const diff = target - now;
  if (diff < 0) {
    const overdueMs = -diff;
    const mins = Math.max(1, Math.floor(overdueMs / 60000));
    if (mins < 60) return { text: `已超期 ${mins} 分钟`, overdue: true, urgent: true };
    const hours = Math.floor(mins / 60);
    if (hours < 24) return { text: `已超期 ${hours} 小时`, overdue: true, urgent: true };
    const days = Math.floor(hours / 24);
    return { text: `已超期 ${days} 天`, overdue: true, urgent: true };
  }
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return { text: '即将到期', overdue: false, urgent: true };
  if (mins < 60) return { text: `剩 ${mins} 分钟`, overdue: false, urgent: true };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { text: `剩 ${hours} 小时 ${mins % 60} 分`, overdue: false, urgent: hours < 3 };
  return { text: `截止 ${fmtOaShortTime(target)}`, overdue: false, urgent: false };
}
