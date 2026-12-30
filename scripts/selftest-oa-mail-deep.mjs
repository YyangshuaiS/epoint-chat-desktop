/**
 * OA 邮件深度解析（方案 B）、6 类判定规则矩阵与二级聚合下钻自测。
 *
 * 所有人名、项目名、GUID 均已脱敏。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../core/store/db.js';
import { resolveConfig } from '../core/config.js';
import { computeTemplateKey, normalizeGroupTitle, normalizeOaMessage } from '../core/oa/adapter.js';
import { analyzeMailDetail, classifyMailType } from '../core/oa/mail-detail.js';
import { evaluateRules } from '../core/oa/rules.js';
import { buildAiPrompt } from '../core/oa/triage.js';
import { OaService } from '../core/oa/service.js';
import { PATCHES, applyEdit } from './patch-mcp/patches.js';

const workDir = mkdtempSync(join(tmpdir(), 'epcp-oa-mail-deep-'));
const dbFile = join(workDir, 'panel.db');

try {
  // 1. 重复监控 / 安全巡检 / 源码扫描 / 工作提醒 模板聚合键与规范标题验证
  const m1 = normalizeOaMessage({
    messageguid: 'g-mon-1',
    typeguid: 't-mail',
    typeName: '邮件通知',
    title: '【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-17 10:15:02)',
    fromusername: '监控系统',
    sendtime: '2026-12-17 10:15:02',
    status: 0,
    linkurl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d1&messageGuid=g-mon-1'
  });
  const m2 = normalizeOaMessage({
    messageguid: 'g-mon-2',
    typeguid: 't-mail',
    typeName: '邮件通知',
    title: '【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-17 20:15:01)',
    fromusername: '系统机器人',
    sendtime: '2026-12-17 20:15:01',
    status: 0,
    linkurl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d2&messageGuid=g-mon-2'
  });
  assert.equal(normalizeGroupTitle(m1.title), '【系统检测-运维监控类】内存/CPU不足重大异常提醒');
  assert.equal(m1.templateKey, m2.templateKey, '同一监控主题不同时间应聚合为同一 templateKey');

  const scan1 = computeTemplateKey({
    typeName: '邮件通知',
    title: '集成开发平台_2026-12-17 04:59:49_源码扫描结果通知',
    fromUser: ''
  });
  const scan2 = computeTemplateKey({
    typeName: '邮件通知',
    title: '集成开发平台_2026-12-18 04:59:48_源码扫描结果通知',
    fromUser: ''
  });
  assert.equal(scan1, scan2, '源码扫描跨日播报应聚合为同一 templateKey');

  // 2. 邮件详情结构化分析：主送(To) vs 抄送(CC) & 反馈区 @我 vs @他人 vs 自己回复
  const me = { userId: 'uid-me-001', userName: '测试工程师(研发二部)' };

  const fbMentionMe = analyzeMailDetail(
    {
      toUsers: [
        { id: 'uid-other-1', name: '同事甲' },
        { id: 'uid-me-001', name: '测试工程师(研发二部)' }
      ],
      ccUsers: [],
      labels: ['项目对接'],
      fullBodyText: '请按接口规范梳理数据上报字段',
      feedbacks: [
        {
          id: 'fb-1',
          authorId: 'uid-other-1',
          authorName: '同事甲',
          time: '2026-12-18 11:05',
          content: '@测试工程师(研发二部) 请紧急处理接口字段不一致问题',
          mentions: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }]
        }
      ]
    },
    { messageGuid: 'g-fb-me', typeName: '邮件反馈', title: '示范项目数据上报问题', linkUrl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-fb' },
    me
  );
  assert.equal(fbMentionMe.userRole, 'to');
  assert.equal(fbMentionMe.latestFeedbackMentionsMe, true);
  assert.equal(fbMentionMe.latestFeedbackMentionsOther, false);
  assert.equal(fbMentionMe.mailType, 'feedback');

  const fbMentionOther = analyzeMailDetail(
    {
      toUsers: [{ id: 'uid-other-1', name: '同事甲' }],
      ccUsers: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }],
      labels: [],
      fullBodyText: '项目周进度同步',
      feedbacks: [
        {
          id: 'fb-2',
          authorId: 'uid-other-1',
          authorName: '同事甲',
          time: '2026-12-18 11:10',
          content: '@同事乙 你那边补一下合同表数据',
          mentions: [{ id: 'uid-other-2', name: '同事乙' }]
        }
      ]
    },
    { messageGuid: 'g-fb-other', typeName: '邮件反馈', title: '无关项目数据反馈', linkUrl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-fb2' },
    me
  );
  assert.equal(fbMentionOther.userRole, 'cc');
  assert.equal(fbMentionOther.latestFeedbackMentionsMe, false);
  assert.equal(fbMentionOther.latestFeedbackMentionsOther, true);

  const fbByMe = analyzeMailDetail(
    {
      toUsers: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }],
      ccUsers: [],
      labels: [],
      fullBodyText: '接口核对',
      feedbacks: [
        {
          id: 'fb-3',
          authorId: 'uid-me-001',
          authorName: '测试工程师(研发二部)',
          time: '2026-12-18 12:00',
          content: '已修复并验证通过',
          mentions: []
        }
      ]
    },
    { messageGuid: 'g-fb-self', typeName: '邮件反馈', title: '示范项目接口核对', linkUrl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-fb3' },
    me
  );
  assert.equal(fbByMe.latestFeedbackIsMe, true);

  // 3. 6 类邮件规则矩阵验证
  const cfg = resolveConfig({
    oaWidgetEnabled: true,
    oaMailDeepFetchEnabled: true,
    projects: [{ id: 'proj-alpha', name: '示范交易系统', aliases: ['示范项目'], keywords: ['示范交易'] }]
  });
  const now = Date.parse('2026-12-18T08:00:00Z');

  // 3.1 反馈中 @我 + 紧急 → P0 且 mustKeep
  const rFbMe = evaluateRules(
    { messageGuid: 'g-fb-me', typeName: '邮件反馈', title: '示范项目数据上报问题', contentText: '', fromUser: '同事甲', isRead: false },
    { config: cfg, now, mailDetail: fbMentionMe }
  );
  assert.equal(rFbMe.verdict.priority, 'P0');
  assert.equal(rFbMe.mustKeep, true);

  // 3.2 他人邮件反馈（@他人、未涉及我的项目）→ filtered
  const rFbOther = evaluateRules(
    { messageGuid: 'g-fb-other', typeName: '邮件反馈', title: '无关项目数据反馈', contentText: '', fromUser: '同事甲', isRead: false },
    { config: cfg, now, mailDetail: fbMentionOther }
  );
  assert.equal(rFbOther.verdict.priority, 'filtered');

  // 3.3 最新反馈为本人发出 → P2 不打扰
  const rFbSelf = evaluateRules(
    { messageGuid: 'g-fb-self', typeName: '邮件反馈', title: '示范项目接口核对', contentText: '', fromUser: '测试工程师', isRead: false },
    { config: cfg, now, mailDetail: fbByMe }
  );
  assert.equal(rFbSelf.verdict.priority, 'P2');
  assert.equal(rFbSelf.needsAi, false);

  // 3.4 多项目安全整改合集：未涉及我的项目且我不在主送 → filtered；涉及我的项目 → P0/P1
  const rectifyOther = analyzeMailDetail(
    {
      toUsers: [{ id: 'uid-other-1', name: '同事甲' }],
      ccUsers: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }],
      labels: ['整改'],
      fullBodyText: '本月安全整改清单：1. 乙项目弱口令整改；2. 丙项目端口收敛。',
      feedbacks: []
    },
    { messageGuid: 'g-rec-1', typeName: '邮件通知', title: '26年12月近期多项目出现紧急安全问题整改合集' },
    me
  );
  assert.equal(classifyMailType({ title: '26年12月近期多项目出现紧急安全问题整改合集' }, rectifyOther), 'rectify');
  const rRecOther = evaluateRules(
    { messageGuid: 'g-rec-1', typeName: '邮件通知', title: '26年12月近期多项目出现紧急安全问题整改合集', contentText: '', fromUser: '安全组' },
    { config: cfg, now, mailDetail: rectifyOther }
  );
  assert.equal(rRecOther.verdict.priority, 'filtered');

  const rectifyMine = analyzeMailDetail(
    {
      toUsers: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }],
      ccUsers: [],
      labels: ['整改'],
      fullBodyText: '本月紧急安全整改清单：1. 示范交易系统需修复鉴权缺陷。',
      feedbacks: []
    },
    { messageGuid: 'g-rec-2', typeName: '邮件通知', title: '26年12月近期多项目出现紧急安全问题整改合集' },
    me
  );
  const rRecMine = evaluateRules(
    { messageGuid: 'g-rec-2', typeName: '邮件通知', title: '26年12月近期多项目出现紧急安全问题整改合集', contentText: '', fromUser: '安全组' },
    { config: cfg, now, mailDetail: rectifyMine }
  );
  assert.equal(rRecMine.verdict.priority, 'P0');
  assert.equal(rRecMine.mustKeep, true);

  // 3.5 部门周报 → filtered
  const rWeekly = evaluateRules(
    { messageGuid: 'g-wk-1', typeName: '邮件通知', title: '研发2部26年-第50周周报', contentText: '本周工作汇总', fromUser: '同事丙' },
    { config: cfg, now }
  );
  assert.equal(rWeekly.verdict.priority, 'filtered');

  // 4. L2 AI Prompt 注入当前用户姓名、负责项目、主送/抄送与反馈 @提及
  const { prompt } = buildAiPrompt(
    { typeName: '邮件反馈', fromUser: '同事甲', title: '示范项目数据上报问题', contentText: '简短摘要' },
    { now, maskSensitive: true, mailDetail: fbMentionMe, currentUser: me, projects: cfg.projects }
  );
  assert.ok(prompt.includes('当前用户（我）：测试工程师(研发二部)'));
  assert.ok(prompt.includes('我负责的项目清单：示范交易系统'));
  assert.ok(prompt.includes('我的收件角色：主送(To)'));
  assert.ok(prompt.includes('最新邮件反馈'));
  assert.ok(prompt.includes('@测试工程师(研发二部)'));

  // 5. OaService 端到端：同标题重复监控逐封深度抓取、正文指纹校验（相同折叠/不同拆开）、二级下钻与分批上限
  const store = await openStore(dbFile);
  let detailFetchCalls = 0;
  let aiCallCount = 0;
  const fakeFixtures = [
    {
      messageguid: 'mon-a-4',
      typeguid: 't-mail',
      typeName: '邮件通知',
      title: '【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-18 21:15:01)',
      messagecontent: '节点异常提醒',
      fromusername: '监控系统',
      targetuserid: 'uid-me-001',
      targetusername: '测试工程师(研发二部)',
      sendtime: '2026-12-18 21:15:01',
      status: 0,
      linkurl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-a4&messageGuid=mon-a-4'
    },
    {
      messageguid: 'mon-a-3',
      typeguid: 't-mail',
      typeName: '邮件通知',
      title: '【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-18 20:15:01)',
      messagecontent: '节点 10.0.0.21 内存接近 100%',
      fromusername: '监控系统',
      targetuserid: 'uid-me-001',
      targetusername: '测试工程师(研发二部)',
      sendtime: '2026-12-18 20:15:01',
      status: 0,
      linkurl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-a3&messageGuid=mon-a-3'
    },
    {
      messageguid: 'mon-a-2',
      typeguid: 't-mail',
      typeName: '邮件通知',
      title: '【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-18 18:15:01)',
      messagecontent: '节点 10.0.0.21 内存接近 100%',
      fromusername: '监控系统',
      targetuserid: 'uid-me-001',
      targetusername: '测试工程师(研发二部)',
      sendtime: '2026-12-18 18:15:01',
      status: 0,
      linkurl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-a2&messageGuid=mon-a-2'
    },
    {
      messageguid: 'mon-a-1',
      typeguid: 't-mail',
      typeName: '邮件通知',
      title: '【系统检测-运维监控类】内存/CPU不足重大异常提醒(2026-12-18 16:15:01)',
      messagecontent: '节点 10.0.0.21 内存接近 100%',
      fromusername: '监控系统',
      targetuserid: 'uid-me-001',
      targetusername: '测试工程师(研发二部)',
      sendtime: '2026-12-18 16:15:01',
      status: 0,
      linkurl: 'https://oa.example.local/OA9/oa9/mail/mailreceivedetail?detailguid=d-a1&messageGuid=mon-a-1'
    }
  ];
  const fakeAdapter = {
    mode: 'mock',
    async capabilities() {
      return { ok: true, mode: 'mock', patched: true, supportsMailDetail: true, missingTools: [], error: '' };
    },
    async listTypes() {
      return [{ id: 't-mail', name: '邮件通知', unread: 4 }];
    },
    async listMessages() {
      return { list: fakeFixtures.map((r) => normalizeOaMessage(r)), total: fakeFixtures.length, hasMore: false };
    },
    async fetchMailDetail(linkUrl) {
      detailFetchCalls += 1;
      if (String(linkUrl || '').includes('d-a4')) {
        return {
          ok: true,
          toUsers: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }],
          ccUsers: [],
          labels: ['运维监控'],
          attachments: [],
          fullBodyText: '示范交易系统节点 10.0.0.88 CPU 持续 100% 满载，服务接口超时，请立即扩容。时间：2026-12-18 21:15:01',
          feedbacks: []
        };
      }
      const pct = String(linkUrl || '').includes('d-a2') ? '98.5%' : '99%';
      const time = String(linkUrl || '').includes('d-a1') ? '2026-12-18 16:15:01' : '2026-12-18 20:15:01';
      return {
        ok: true,
        toUsers: [{ id: 'uid-me-001', name: '测试工程师(研发二部)' }],
        ccUsers: [],
        labels: ['运维监控'],
        attachments: [],
        fullBodyText: `示范交易系统节点 10.0.0.21 内存连续2小时使用率${pct}，即将爆满，请排查缓存泄漏。时间：${time}`,
        feedbacks: []
      };
    }
  };
  const fakeLlm = {
    available: () => true,
    async complete() {
      aiCallCount += 1;
      return JSON.stringify({
        priority: 'P1',
        category: 'mail',
        reason: '示范交易系统运维监控重大告警，命中负责项目',
        ddlAt: 0,
        actionSummary: '示范交易系统监控告警，请及时排查处理',
        confidence: 0.92
      });
    }
  };

  // 先把单轮抓取上限设为 2，验证 4 封未读分两轮全部逐封抓完，且同标题不同正文不误合并
  cfg.oaMailDeepFetchLimit = 2;
  const emittedEvents = [];
  const oa = new OaService({
    store,
    config: cfg,
    adapter: fakeAdapter,
    llm: fakeLlm,
    emit: (type, payload) => emittedEvents.push({ type, payload }),
    logger: { warn() {}, info() {} }
  });
  await oa.syncOnce({ force: true });
  assert.ok(
    emittedEvents.some((e) => e.type === 'oa:updated' && e.payload?.reason === 'sync_completed'),
    'syncOnce 有新增消息时应主动广播 oa:updated'
  );
  const round1 = await oa.triage({ limit: 20 });
  assert.equal(round1.mailDetailsFetched, 2, '第 1 轮应按上限抓取 2 封未读邮件详情');
  assert.equal(round1.remaining, 2, '第 1 轮结束后应返回剩余待补抓数 remaining=2');
  assert.equal(detailFetchCalls, 2);

  const aiCallsAfterRound1 = aiCallCount;
  const round2 = await oa.triage({ limit: 20 });
  assert.equal(round2.mailDetailsFetched, 2, '第 2 轮应继续逐封补抓剩余 2 封同标题未读邮件');
  assert.equal(round2.remaining, 0, '第 2 轮结束后应无剩余待处理项 remaining=0');
  assert.equal(detailFetchCalls, 4, '4 封未读邮件应全部逐封读取详情并校验内容');
  assert.equal(aiCallCount - aiCallsAfterRound1, 2, '第 2 轮只对新补抓的 2 封跑 AI，不重复空跑');

  const readStates = store.all("SELECT is_read FROM oa_messages WHERE message_guid IN ('mon-a-1','mon-a-2','mon-a-3','mon-a-4')");
  assert.ok(readStates.every((r) => Number(r.is_read) === 1), '4 封未读邮件逐封读取后均应更新为已读');

  // 再次同步同列表时，已校验的正文 template_key 不应被列表同步覆盖回纯标题键
  await oa.syncOnce({ force: true });

  const list = oa.listMessages({ groupByTemplate: true, limit: 20 });
  assert.equal(list.items.length, 2, '3 封正文相同应折叠为 1 张，第 4 封不同节点正文应独立为第 2 张卡片');
  const diffNodeCard = list.items.find((i) => i.messageGuid === 'mon-a-4');
  const sameNodeCard = list.items.find((i) => i.messageGuid === 'mon-a-3');
  assert.ok(diffNodeCard && diffNodeCard.collapsedCount === 0, '不同节点告警不应被同标题折叠');
  assert.ok(sameNodeCard && sameNodeCard.collapsedCount === 2, '正文实质相同的 3 封告警应折叠为 1 张主卡片');
  assert.equal(sameNodeCard.groupTitle, '【系统检测-运维监控类】内存/CPU不足重大异常提醒');
  assert.equal(sameNodeCard.hasMailDetail, true);

  const group = oa.getMessageGroup('mon-a-3');
  assert.equal(group.isGrouped, true);
  assert.equal(group.totalCount, 3);
  assert.equal(group.items.length, 3);
  assert.ok(group.items[0].title.includes('20:15:01'));
  assert.ok(group.items[2].title.includes('16:15:01'));
  assert.ok(group.mailDetail && group.mailDetail.fullBody.includes('缓存泄漏'));

  // 整组标记完成只影响同正文组（3 封），不影响不同正文的 mon-a-4
  const grpDone = oa.updateGroupVerdict({ templateKey: group.templateKey, action: 'done' });
  assert.equal(grpDone.updated, 3);
  const afterDone = store.all("SELECT followup_status FROM oa_verdicts WHERE message_guid IN ('mon-a-1','mon-a-2','mon-a-3')");
  assert.ok(afterDone.every((r) => r.followup_status === 'done'));
  const mon4Status = store.get("SELECT followup_status FROM oa_verdicts WHERE message_guid = 'mon-a-4'");
  assert.notEqual(mon4Status.followup_status, 'done', '整组完成同正文告警不应误关闭不同节点的告警');

  // 5.1 「服务器预警」标题识别、同源折叠以及状态分桶防吞噬
  const warn1 = normalizeOaMessage({
    messageguid: 'warn-srv-1',
    typeguid: 't-mail',
    typeName: '邮件通知',
    title: '服务器预警：交易节点磁盘容量预警(2026-12-19 08:00:00)',
    messagecontent: '节点 10.0.0.31 磁盘使用率达到 88%',
    fromusername: '预警平台',
    sendtime: '2026-12-19 08:00:00',
    status: 0,
    linkurl: 'https://oa.example.local/OA9/oa9/alarm/view?id=w1'
  });
  const warn2 = normalizeOaMessage({
    messageguid: 'warn-srv-2',
    typeguid: 't-mail',
    typeName: '邮件通知',
    title: '服务器预警：交易节点磁盘容量预警(2026-12-19 10:00:00)',
    messagecontent: '节点 10.0.0.31 磁盘使用率达到 90%',
    fromusername: '预警平台',
    sendtime: '2026-12-19 10:00:00',
    status: 0,
    linkurl: 'https://oa.example.local/OA9/oa9/alarm/view?id=w2'
  });
  assert.equal(warn1.templateKey, warn2.templateKey, '同类服务器预警应生成一致的 templateKey');
  assert.equal(classifyMailType(warn1), 'monitor', '服务器预警邮件应归类为 monitor');
  oa.upsertMessages([warn1, warn2]);
  await oa.triage({ limit: 20 });
  const warnGrouped = oa.listMessages({ groupByTemplate: true, keyword: '服务器预警', limit: 20 });
  assert.equal(warnGrouped.items.length, 1, '两封同源服务器预警应折叠为 1 张卡片');
  assert.equal(warnGrouped.items[0].collapsedCount, 1);

  // 最新一封标记完成后，较早的活跃服务器预警不应被已完成项吞掉
  oa.updateVerdict('warn-srv-2', 'done');
  const warnAfterOneDone = oa.listMessages({ groupByTemplate: true, keyword: '服务器预警', limit: 20 });
  const activeWarn = warnAfterOneDone.items.find((i) => i.messageGuid === 'warn-srv-1');
  assert.ok(activeWarn && activeWarn.followupStatus !== 'done', '最新预警标记完成后，较早的活跃预警仍应独立展示');

  // 6. EpointMsg 补丁 fetch_oa_mail_detail 幂等注入检查
  const toolsPatch = PATCHES.find((p) => p.file === '/src/modules/mcp/mcp-tools.js');
  assert.ok(toolsPatch, '应存在 mcp-tools.js 补丁定义');
  const mockToolSrc = [
    "function listTools() { return [\n    ];\n}\n\n/**\n * 执行 MCP 工具",
    "        case 'search_contacts':\n            return executeSearchContacts(args);\n",
    "        'mcp:search-contacts-reply',\n",
    "/**\n * 执行搜索联系人/群组\n */",
    "    initIpcReplyListener,\n"
  ].join('\n');
  let patchedSrc = mockToolSrc;
  for (const edit of toolsPatch.edits) {
    const r = applyEdit(patchedSrc, edit);
    assert.equal(r.ok, true, `补丁项 ${edit.name} 应匹配成功`);
    patchedSrc = r.text;
  }
  assert.ok(patchedSrc.includes("name: 'fetch_oa_mail_detail'"));
  assert.ok(patchedSrc.includes('async function executeFetchOaMailDetail('));
  assert.ok(toolsPatch.upgraded(patchedSrc), 'upgraded 应返回 true');

  store.close();
  console.log('[PASS] selftest-oa-mail-deep');
} finally {
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* ignore */
  }
}
