/**
 * OA 消息中心模拟回放适配器（MockOaAdapter）。
 *
 * 样本结构严格对齐 /rest/soamessage/* 真实字段，所有姓名、项目名、IP、GUID 均已脱敏。
 * 用于：M1 离线开发与单测、M3 研判评测基准、M6 dry-run 自动办理验证、M7 E2E 回放。
 */
import { normalizeOaMessage } from './adapter.js';

export const MOCK_OA_TYPES = [
  { id: 'type-mail-feedback', name: '邮件反馈', unread: 2, icon: 'modicon-2', iconbg: '#22c55e' },
  { id: 'type-mail-notice', name: '邮件通知', unread: 4, icon: 'modicon-3', iconbg: '#f59e0b' },
  { id: 'type-todo-notice', name: '待办通知', unread: 2, icon: 'modicon-4', iconbg: '#3b82f6' },
  { id: 'type-issue-feedback', name: '问题反馈', unread: 1, icon: 'modicon-5', iconbg: '#ec4899' },
  { id: 'type-project-alarm', name: '项目告警', unread: 1, icon: 'modicon-6', iconbg: '#ef4444' },
  { id: 'type-sys-remind', name: '系统提醒', unread: 2, icon: 'modicon-8', iconbg: '#0ea5e9' },
  { id: 'type-task-remind', name: '任务提醒', unread: 2, icon: 'modicon-9', iconbg: '#2563eb' }
];

const now = Date.now();
const hoursAgo = (h) => new Date(now - h * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);

export const MOCK_OA_RAW_MESSAGES = [
  {
    messageguid: 'mock-msg-001',
    typeguid: 'type-mail-notice',
    typeName: '邮件通知',
    title: '【系统检测-运维监控类】内存/CPU不足/nfs写入时间超过5秒特大异常',
    messagecontent:
      '<div>系统机器人：重要说明：列出的服务器内存/CPU连续2H使用率接近100%，即将爆满，请收到邮件务必重视！服务器IP 10.0.0.11 项目A测试节点。</div>',
    fromusername: '系统机器人',
    sendtime: hoursAgo(1),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/mail/mailreceivedetail?detailguid=mock-d-001&messageGuid=mock-msg-001'
  },
  {
    messageguid: 'mock-msg-002',
    typeguid: 'type-mail-notice',
    typeName: '邮件通知',
    title: '【系统检测-运维监控类】内存/CPU不足/nfs写入时间超过5秒特大异常',
    messagecontent:
      '<div>系统机器人：重要说明：列出的服务器内存/CPU连续2H使用率接近100%，即将爆满，请收到邮件务必重视！服务器IP 10.0.0.12 项目B测试节点。</div>',
    fromusername: '系统机器人',
    sendtime: hoursAgo(2),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/mail/mailreceivedetail?detailguid=mock-d-002&messageGuid=mock-msg-002'
  },
  {
    messageguid: 'mock-msg-003',
    typeguid: 'type-mail-notice',
    typeName: '邮件通知',
    title: '关于本周五前提交年度安全巡检整改报告的通知（请各项目负责人落实）',
    messagecontent:
      '<p>请各位项目负责人在本周五 17:00 前提交整改材料至 OA 归档，逾期将通报。</p>',
    fromusername: '王经理',
    sendtime: hoursAgo(5),
    status: 1, // 已读，但邮件类应持续追踪
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/mail/mailreceivedetail?detailguid=mock-d-003&messageGuid=mock-msg-003'
  },
  {
    messageguid: 'mock-msg-004',
    typeguid: 'type-mail-notice',
    typeName: '邮件通知',
    title: '【全员通知】本周六办公楼空调检修与食堂营业时间调整',
    messagecontent: '<p>全体同事：本周六 08:00-12:00 办公楼空调例行检修，请知悉。</p>',
    fromusername: '行政部',
    sendtime: hoursAgo(6),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/mail/mailreceivedetail?detailguid=mock-d-004&messageGuid=mock-msg-004'
  },
  {
    messageguid: 'mock-msg-005',
    typeguid: 'type-mail-feedback',
    typeName: '邮件反馈',
    title: 'Re: 交易平台 8.0 升级联调排期确认',
    messagecontent: '<p>收到，谢谢辛苦了！</p>',
    fromusername: '赵同事',
    sendtime: hoursAgo(3),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/mail/mailreceivedetail?detailguid=mock-d-005&messageGuid=mock-msg-005'
  },
  {
    messageguid: 'mock-msg-006',
    typeguid: 'type-mail-feedback',
    typeName: '邮件反馈',
    title: 'Re: 交易平台 8.0 升级联调排期确认',
    messagecontent: '<p>明天上午 10:00 前请确认接口字段变更并反馈测试结果。</p>',
    fromusername: '李架构',
    sendtime: hoursAgo(2),
    status: 1, // 已读但有明确后续动作
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/mail/mailreceivedetail?detailguid=mock-d-006&messageGuid=mock-msg-006'
  },
  {
    messageguid: 'mock-msg-007',
    typeguid: 'type-todo-notice',
    typeName: '待办通知',
    title: '【催办】您有反馈任务待发放，请及时处理！',
    messagecontent: '<p>系统管理员：【提醒】您有反馈任务待发放，请及时处理！</p>',
    fromusername: '系统管理员',
    sendtime: hoursAgo(1),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/workflow/handle?workitemguid=mock-wi-007'
  },
  {
    messageguid: 'mock-msg-008',
    typeguid: 'type-todo-notice',
    typeName: '待办通知',
    title: '需求变更评审单-示范项目（已办理示例）',
    messagecontent: '<p>流程节点：研发确认。</p>',
    fromusername: '流程中心',
    sendtime: hoursAgo(24),
    status: 1,
    linkurl: 'https://oa.epoint.com.cn/OA9/oa9/workflow/handle?workitemguid=mock-wi-008'
  },
  {
    messageguid: 'mock-msg-009',
    typeguid: 'type-task-remind',
    typeName: '任务提醒',
    title: '【任务接收确认】您有一条新指派的开发任务待接收确认',
    messagecontent: '<p>项目组指派任务 #1024，请点击确认接收。</p>',
    fromusername: '任务管理平台',
    sendtime: hoursAgo(1),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/task/confirm?taskguid=mock-t-009'
  },
  {
    messageguid: 'mock-msg-010',
    typeguid: 'type-sys-remind',
    typeName: '系统提醒',
    title: '会议提醒：明天 14:00 季度版本评审会（3楼会议室）',
    messagecontent: '<p>请准时参会并准备进度汇报。</p>',
    fromusername: '会议系统',
    sendtime: hoursAgo(4),
    status: 1, // 已读但含未来会议时间点
    linkurl: 'https://oa.epoint.com.cn/OA9/meeting/detail?id=mock-m-010'
  },
  {
    messageguid: 'mock-msg-011',
    typeguid: 'type-sys-remind',
    typeName: '系统提醒',
    title: '周报提交提醒（已读常规提醒）',
    messagecontent: '<p>请记得提交本周工作周报。</p>',
    fromusername: '系统提醒',
    sendtime: hoursAgo(12),
    status: 1,
    linkurl: 'https://oa.epoint.com.cn/OA9/daily/index'
  },
  {
    messageguid: 'mock-msg-012',
    typeguid: 'type-project-alarm',
    typeName: '项目告警',
    title: '【特大异常】示范交易系统数据库磁盘使用率 96%，即将爆满',
    messagecontent: '<p>告警级别：严重。实例 db-prod-01 磁盘即将爆满，请立即排查。</p>',
    fromusername: '监控平台',
    sendtime: hoursAgo(0.5),
    status: 0,
    linkurl: 'https://oa.epoint.com.cn/OA9/alarm/detail?id=mock-a-012'
  }
];

export class MockOaAdapter {
  constructor(fixtures = MOCK_OA_RAW_MESSAGES) {
    this.mode = 'mock';
    this.fixtures = fixtures;
    this.openedUrls = [];
  }

  async capabilities() {
    return { ok: true, mode: this.mode, patched: true, supportsMailDetail: true, missingTools: [], error: '' };
  }

  async listTypes() {
    return MOCK_OA_TYPES.map((t) => ({ ...t }));
  }

  async listMessages({ typeGuid = '', status = 'all', first = 0, pageSize = 20, keyword = '' } = {}, typeMap = new Map()) {
    let rows = this.fixtures.map((r) => normalizeOaMessage(r, typeMap));
    if (typeGuid) rows = rows.filter((r) => r.typeGuid === typeGuid);
    if (status === '0' || status === 'unread') rows = rows.filter((r) => !r.isRead);
    if (status === '1' || status === 'read') rows = rows.filter((r) => r.isRead);
    if (keyword) {
      const kw = String(keyword).toLowerCase();
      rows = rows.filter(
        (r) => r.title.toLowerCase().includes(kw) || r.contentText.toLowerCase().includes(kw)
      );
    }
    const total = rows.length;
    const slice = rows.slice(first, first + pageSize);
    return {
      list: slice,
      total,
      hasMore: first + slice.length < total
    };
  }

  async openUrl(url, title = '') {
    if (!url || !/^https?:\/\//i.test(String(url))) {
      throw new Error('仅允许打开 http/https 链接');
    }
    this.openedUrls.push({ url, title, at: Date.now() });
    return { ok: true, mode: 'mock', url };
  }

  async executeTaskConfirm(url, { dryRun = false } = {}) {
    if (!url || !/^https?:\/\//i.test(String(url))) {
      throw new Error('仅允许对 http/https 任务页执行自动接收确认');
    }
    return {
      ok: true,
      mode: dryRun ? 'dry_run' : 'live',
      status: dryRun ? 'dry_run_matched' : 'live_success',
      clicked: dryRun ? [] : ['#sjstar span[data-index="4"]', '#btnReceive'],
      receipt: dryRun ? '' : '接收成功',
      reason: dryRun ? 'mock dry-run 探测通过' : 'mock 自动接收确认成功（设计评分 5 星 → 点击接收确认 → 接收成功）'
    };
  }

  async fetchMailDetail(url) {
    if (!url || !/^https?:\/\//i.test(String(url))) {
      throw new Error('仅允许对 http/https 邮件详情页执行深度解析');
    }
    const hit = this.fixtures.find((f) => String(f.linkurl || '') === String(url));
    if (hit && hit._mockDetail) {
      return { ok: true, ...hit._mockDetail };
    }
    const title = String((hit && hit.title) || '');
    const body = String((hit && hit.messagecontent) || '').replace(/<[^>]+>/g, '').trim();
    const isMonitor = /运维监控|系统检测|安全巡检|源码扫描/.test(title);
    const isFeedback = String((hit && hit.typeName) || '') === '邮件反馈';
    return {
      ok: true,
      pageTitle: title,
      fromUser: { id: 'mock-from-1', name: String((hit && hit.fromusername) || '发件人') },
      sendTimeText: String((hit && hit.sendtime) || ''),
      toUsers: [{ id: 'mock-me', name: '演示用户' }],
      ccUsers: [],
      labels: isMonitor ? ['运维监控'] : [],
      attachments: [],
      fullBodyText: body,
      feedbacks: isFeedback
        ? [
            {
              id: 'mock-fb-1',
              authorId: 'mock-from-1',
              authorName: String((hit && hit.fromusername) || '同事A'),
              authorDept: '研发部',
              time: String((hit && hit.sendtime) || ''),
              content: body,
              mentions: /确认|测试/.test(body) ? [{ id: 'mock-me', name: '演示用户' }] : []
            }
          ]
        : []
    };
  }
}
