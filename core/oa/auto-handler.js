/**
 * OA 消息中心安全可控的自动办理框架（M6）。
 *
 * 红线约束（硬编码，不可被配置绕过）：
 * - 审批/驳回、资金/报销/付款/预算/合同金额、人事/调薪/离职/聘用、正式发文/用印/盖章
 *   等高风险流程无条件拒绝自动办理，写入 oa_auto_logs（status: 'rejected_high_risk'）。
 *   分级策略：非 task_confirm 插件对标题/正文/类型全文本强检；task_confirm 仅放行
 *   开发任务标题中的业务功能词（如「支付接口优化」），但 typeName 命中高风险流程类型
 *   时仍无条件硬拒绝，并依赖页面 DOM 指纹（#btnReceive 且无未知必填项）做终态保护。
 * - 总开关 oaAutoHandleEnabled 默认 false；dry-run oaAutoHandleDryRun 默认 true；
 *   即使未来关闭 dry-run，也受每日上限 oaAutoHandleDailyLimit 限制。
 * - 只处理带有 L1 规则打标 autoHandleCandidate 的未读消息，绝不信任 AI 输出。
 * - 页面指纹不符或遇到网络/登录异常时立即中止，写 degraded 日志，
 *   并自动把消息降级/提升为 P1 人工待办，同时在 reason 标明降级原因。
 * - v1 仅提供 task_confirm 白名单插件；默认 dry-run 只写审计日志，不修改 OA 系统状态、不发写请求。
 */

/** 高风险流程硬编码拒绝清单（标题或正文命中任一即无条件拒绝）。 */
export const HIGH_RISK_PATTERNS = Object.freeze([
  Object.freeze({
    category: 'approval',
    label: '审批/驳回',
    re: /审批|审批通过|审批驳回|审核通过|审核驳回|签批|会签|驳回/
  }),
  Object.freeze({
    category: 'finance',
    label: '资金/报销/付款/预算/合同金额',
    re: /资金|报销|付款|支付|预算|合同金额|合同款|金额|财务|发票|收款|转账/
  }),
  Object.freeze({
    category: 'hr',
    label: '人事/调薪/离职/聘用',
    re: /人事|调薪|薪资|工资|离职|辞职|聘用|录用|入职|转正|解聘|社保|公积金/
  }),
  Object.freeze({
    category: 'document',
    label: '正式发文/用印/盖章',
    re: /正式发文|发文|用印|盖章|公章|红头文件|印章/
  })
]);

/** 匹配高风险词；返回命中的 { category, label } 或 null。 */
export function matchHighRisk(...texts) {
  const haystack = texts.map((text) => String(text == null ? '' : text)).join('\n');
  if (!haystack) return null;
  for (const rule of HIGH_RISK_PATTERNS) {
    if (rule.re.test(haystack)) return { category: rule.category, label: rule.label };
  }
  return null;
}

/** 可选白名单条件过滤：空条件放行；每项可以是关键词字符串或 { fromUser, typeName, titleKeyword, keyword }。 */
export function matchesWhitelistConditions(msg, conditions) {
  if (!Array.isArray(conditions) || conditions.length === 0) return true;
  const from = String((msg && msg.fromUser) || '').toLowerCase();
  const type = String((msg && msg.typeName) || '').toLowerCase();
  const text = `${(msg && msg.title) || ''}\n${(msg && msg.contentText) || ''}`.toLowerCase();
  const contains = (haystack, needle) => haystack.includes(String(needle || '').trim().toLowerCase());
  return conditions.some((entry) => {
    if (typeof entry === 'string') {
      const kw = entry.trim().toLowerCase();
      return !kw || text.includes(kw) || from.includes(kw) || type.includes(kw);
    }
    if (!entry || typeof entry !== 'object') return false;
    const checks = [];
    if (entry.fromUser || entry.source) checks.push(contains(from, entry.fromUser || entry.source));
    if (entry.typeName) checks.push(contains(type, entry.typeName));
    if (entry.titleKeyword) checks.push(contains(text, entry.titleKeyword));
    if (entry.keyword) checks.push(contains(text, entry.keyword));
    return checks.length > 0 && checks.every(Boolean);
  });
}

/** task_confirm 插件期望的页面指纹（新点 FUI/MiniUI：#btnReceive + 可选 #divsjscore/#sjstar 5 星）。 */
export const TASK_CONFIRM_FINGERPRINT = 'task-confirm-v1:page=task-confirm;fields=confirm-btn';

/** 真实任务详情页 DOM 选择器规范（来自 FUI/MiniUI 任务接收确认页）。 */
export const TASK_CONFIRM_SELECTORS = Object.freeze({
  confirmBtn: '#btnReceive',
  backBtn: '#btnBack',
  knowBtn: '#btnKnow',
  designScoreRow: '#divsjscore',
  designStarContainer: '#sjstar',
  designStarFifth: '#sjstar span[data-index="4"]',
  emptyStarClass: 'icon-emptystar',
  resultDialog: '.mini-messagebox, .mini-window',
  successText: '接收成功'
});

/**
 * 生成用于受控页面上下文的探测/执行脚本。
 * - dryRun=true（默认）：只读取 DOM 状态、生成指纹与计划步骤，绝不触发任何点击。
 * - dryRun=false：先校验 #btnReceive 可见与无未知必填项；若 #divsjscore 可见且未评满 5 星则点第 5 颗星，再点 #btnReceive。
 */
export function buildTaskConfirmPageScript({ dryRun = true } = {}) {
  const sel = JSON.stringify(TASK_CONFIRM_SELECTORS);
  const isDry = dryRun !== false;
  return `(async function(){
    var S = ${sel};
    var isVisible = function(el) {
      if (!el) return false;
      if (el.classList && el.classList.contains('hidden')) return false;
      var st = window.getComputedStyle ? window.getComputedStyle(el) : el.style;
      if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
      return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    };
    var btn = document.querySelector(S.confirmBtn);
    var hasConfirmButton = isVisible(btn);
    var scoreRow = document.querySelector(S.designScoreRow);
    var hasDesignRating = isVisible(scoreRow);
    var fifthStar = hasDesignRating ? document.querySelector(S.designStarFifth) : null;
    var stars = hasDesignRating ? Array.from(document.querySelectorAll(S.designStarContainer + ' span[data-index]')) : [];
    var filledCount = stars.filter(function(el){ return el.classList && !el.classList.contains(S.emptyStarClass); }).length;
    var unknownReq = Array.from(document.querySelectorAll('input[required], textarea[required], select[required], .mini-required input')).some(function(el){
      return isVisible(el) && !String(el.value || '').trim();
    });
    var pageState = {
      taskStatus: hasConfirmButton ? '待接收' : '',
      hasConfirmButton: hasConfirmButton,
      hasDesignRating: hasDesignRating,
      currentRating: filledCount,
      hasUnknownRequiredFields: unknownReq
    };
    if (${isDry ? 'true' : 'false'}) {
      return { ok: true, mode: 'dry_run', pageState: pageState, clicked: [] };
    }
    if (!hasConfirmButton || unknownReq) {
      return { ok: false, mode: 'live', status: 'degraded', pageState: pageState, clicked: [] };
    }
    var clicked = [];
    if (hasDesignRating && fifthStar && filledCount < 5) {
      fifthStar.click();
      clicked.push(S.designStarFifth);
      await new Promise(function(r){ setTimeout(r, 300); });
    }
    btn.click();
    clicked.push(S.confirmBtn);
    // 等待并校验 MiniUI 结果提示框是否出现「接收成功」回执（最多等待 5 秒）
    var deadline = Date.now() + 5000;
    var dialogText = '';
    var confirmed = false;
    while (Date.now() < deadline) {
      var dialogs = Array.from(document.querySelectorAll(S.resultDialog)).filter(isVisible);
      dialogText = dialogs.map(function(d){ return String(d.innerText || d.textContent || '').trim(); }).join(' ');
      if (dialogText.indexOf(S.successText) !== -1) {
        confirmed = true;
        break;
      }
      await new Promise(function(r){ setTimeout(r, 250); });
    }
    if (!confirmed) {
      return {
        ok: false,
        mode: 'live',
        status: 'degraded',
        reason: dialogText ? ('未收到「接收成功」回执，页面提示：' + dialogText.slice(0, 80)) : '点击「接收确认」后 5 秒内未见「接收成功」提示',
        pageState: pageState,
        clicked: clicked
      };
    }
    return { ok: true, mode: 'live', status: 'live_success', receipt: S.successText, pageState: pageState, clicked: clicked };
  })()`;
}

/**
 * 为「任务接收确认」详情页生成确定性动作计划：
 * 1. 前置校验：任务状态若已不是「待接收」，跳过不重复确认；
 * 2. 若页面含「设计评分」且未评满 5 星 → 先点 5 星；若无设计评分 → 跳过该步；
 * 3. 点击左上角「接收确认」按钮；
 * 4. 若缺失「接收确认」按钮或出现未知必填项 → 拒绝执行并安全降级为 P1 人工待办。
 */
export function planTaskConfirmSteps(pageState = null) {
  if (!pageState || typeof pageState !== 'object') {
    return {
      ok: true,
      skip: false,
      steps: [
        { action: 'rate_design_if_present', stars: 5, label: '若存在「设计评分」则点 5 星（无则跳过）' },
        { action: 'click_confirm', label: '点击左上角「接收确认」' }
      ],
      summary: '计划动作：若页面存在「设计评分」则点 5 星（无则跳过）→ 点击左上角「接收确认」'
    };
  }
  const statusText = String(pageState.taskStatus || '').trim();
  if (statusText && statusText !== '待接收') {
    return {
      ok: true,
      skip: true,
      steps: [],
      summary: `任务状态为「${statusText}」（非待接收），跳过自动确认`
    };
  }
  if (pageState.hasUnknownRequiredFields) {
    return {
      ok: false,
      skip: false,
      steps: [],
      degradeReason: '任务详情页出现未知必填字段，中止自动确认'
    };
  }
  if (pageState.hasConfirmButton === false) {
    return {
      ok: false,
      skip: false,
      steps: [],
      degradeReason: '未找到左上角「接收确认」按钮，页面结构可能已变更'
    };
  }
  const steps = [];
  const notes = [];
  if (pageState.hasDesignRating) {
    if (Number(pageState.currentRating || 0) < 5) {
      steps.push({ action: 'rate_design', stars: 5, label: '设计评分点 5 星' });
      notes.push('检测到「设计评分」→ 点 5 星');
    } else {
      notes.push('「设计评分」已为 5 星（跳过）');
    }
  } else {
    notes.push('无「设计评分」（跳过评分）');
  }
  steps.push({ action: 'click_confirm', label: '点击左上角「接收确认」' });
  notes.push('点击左上角「接收确认」');
  return {
    ok: true,
    skip: false,
    steps,
    summary: `计划动作：${notes.join(' → ')}`
  };
}

/** v1 唯一白名单插件：任务接收确认。 */
export const TASK_CONFIRM_PLUGIN = Object.freeze({
  id: 'task_confirm',
  name: '任务接收确认',
  candidateKey: 'task_confirm',
  expectedFingerprint: TASK_CONFIRM_FINGERPRINT,
  match(msg, conditions = []) {
    if (!msg) return false;
    if (msg.autoHandleCandidate !== 'task_confirm') return false;
    if (msg.isRead) return false;
    return matchesWhitelistConditions(msg, conditions);
  },
  planSteps(pageState = null) {
    return planTaskConfirmSteps(pageState);
  },
  async executeDryRun(msg, ctx = {}) {
    const plan = planTaskConfirmSteps(ctx.pageState || null);
    if (!plan.ok) {
      return {
        ok: false,
        mode: 'dry_run',
        status: 'degraded',
        steps: [],
        reason: plan.degradeReason || '页面校验不通过'
      };
    }
    if (plan.skip) {
      return {
        ok: true,
        mode: 'dry_run',
        status: 'dry_run_skipped',
        steps: [],
        reason: `dry-run：${plan.summary}`
      };
    }
    return {
      ok: true,
      mode: 'dry_run',
      status: 'dry_run_matched',
      steps: plan.steps,
      reason: `dry-run：${plan.summary}（仅记录审计日志，未执行真实点击）`
    };
  },
  async executeLive(msg, ctx = {}) {
    const plan = planTaskConfirmSteps(ctx.pageState || null);
    if (!plan.ok) {
      return {
        ok: false,
        mode: 'live',
        status: 'degraded',
        steps: [],
        reason: plan.degradeReason || '页面校验不通过'
      };
    }
    if (ctx.dryRun !== false || ctx.explicitLive !== true) {
      return {
        ok: false,
        mode: 'dry_run',
        status: 'degraded',
        steps: plan.steps,
        reason: '未显式关闭 dry-run（oaAutoHandleDryRun），拒绝真实提交'
      };
    }
    if (!ctx.executor || typeof ctx.executor.execute !== 'function') {
      return {
        ok: false,
        mode: 'live',
        status: 'degraded',
        steps: plan.steps,
        reason: '未配置有效执行器，当前阶段不开放真实提交'
      };
    }
    return ctx.executor.execute(msg, TASK_CONFIRM_PLUGIN, plan);
  }
});

export const DEFAULT_PLUGINS = Object.freeze([TASK_CONFIRM_PLUGIN]);

const TERMINAL_FOLLOWUP = ['done', 'ignored', 'archived', 'filtered'];

export class OaAutoHandler {
  constructor({
    store,
    config = {},
    logger = console,
    now = null,
    service = null,
    plugins = DEFAULT_PLUGINS,
    executor = null
  } = {}) {
    this.store = store;
    this.config = config;
    this.logger = logger;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.service = service;
    this.plugins = Array.isArray(plugins) ? plugins : DEFAULT_PLUGINS;
    this.executor = executor;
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

  /** 当日已写入的自动办理审计条数（用于每日上限）。 */
  countTodayLogs(now = this.now()) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    const row = this.store.get(
      'SELECT COUNT(*) AS c FROM oa_auto_logs WHERE created_at >= ? AND created_at <= ?',
      start.getTime(),
      end.getTime()
    );
    return Number((row && row.c) || 0);
  }

  /** 仅加载带有 L1 规则打标 autoHandleCandidate 的未读消息。 */
  _loadCandidates({ messageGuid = '', limit = 50 } = {}) {
    const meta = this._readJsonSetting('oaVerdictMeta', {});
    const rows = this.store.all(
      `SELECT m.message_guid, m.type_guid, m.type_name, m.title, m.content_text, m.from_user,
              m.send_time, m.is_read, m.link_url, m.content_hash, m.template_key,
              v.priority, v.ddl_at, v.followup_status, v.reason AS verdict_reason, v.source AS verdict_source
       FROM oa_messages m
       LEFT JOIN oa_verdicts v ON v.message_guid = m.message_guid
       WHERE m.is_read = 0
       ORDER BY m.send_time DESC`
    );
    const out = [];
    for (const row of rows) {
      if (messageGuid && row.message_guid !== messageGuid) continue;
      const entry = meta[row.message_guid];
      if (!entry || !entry.autoHandleCandidate) continue;
      out.push({
        messageGuid: row.message_guid,
        typeGuid: row.type_guid || '',
        typeName: row.type_name || '',
        title: row.title || '',
        contentText: row.content_text || '',
        fromUser: row.from_user || '',
        sendTime: Number(row.send_time) || 0,
        isRead: Boolean(row.is_read),
        linkUrl: row.link_url || '',
        contentHash: row.content_hash || '',
        templateKey: row.template_key || '',
        autoHandleCandidate: entry.autoHandleCandidate,
        priority: row.priority || 'P2',
        ddlAt: Number(row.ddl_at) || 0,
        followupStatus: row.followup_status || 'new',
        verdictReason: row.verdict_reason || '',
        verdictSource: row.verdict_source || ''
      });
      if (out.length >= Math.min(Math.max(Number(limit) || 50, 1), 200)) break;
    }
    return out;
  }

  _writeLog({ messageGuid, pluginId, mode, status, reason, linkUrl = '', pageFingerprint = '', createdAt }) {
    const id = `auto-${createdAt}-${Math.random().toString(36).slice(2, 8)}`;
    const safeReason = String(reason || '').slice(0, 500);
    const safeLink = String(linkUrl || '').slice(0, 500);
    const safeFp = String(pageFingerprint || '').slice(0, 200);
    this.store.run(
      `INSERT INTO oa_auto_logs (
        id, message_guid, plugin_id, mode, status, reason, link_url, page_fingerprint, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      messageGuid,
      pluginId,
      mode,
      status,
      safeReason,
      safeLink,
      safeFp,
      createdAt
    );
    return {
      id,
      messageGuid,
      pluginId,
      mode,
      status,
      reason: safeReason,
      linkUrl: safeLink,
      pageFingerprint: safeFp,
      createdAt
    };
  }

  /** 安全降级：提升为 P1 人工待办，在 reason 中标明降级原因，并清除自动办理候选标记。 */
  _degradeToP1(messageGuid, cause, now) {
    const row = this.store.get(
      'SELECT priority, reason, followup_status FROM oa_verdicts WHERE message_guid = ?',
      messageGuid
    );
    if (!row) return false;
    const nextPriority = row.priority === 'P0' ? 'P0' : 'P1';
    const nextStatus = ['new', 'tracking'].includes(String(row.followup_status || ''))
      ? row.followup_status
      : 'new';
    const oldReason = String(row.reason || '');
    const note = `自动办理降级为 ${nextPriority} 人工待办：${cause}`;
    const nextReason = (oldReason.includes('自动办理降级') ? oldReason : `${oldReason}${oldReason ? '；' : ''}${note}`).slice(0, 500);
    this.store.run(
      'UPDATE oa_verdicts SET priority = ?, followup_status = ?, reason = ?, updated_at = ? WHERE message_guid = ?',
      nextPriority,
      nextStatus,
      nextReason,
      now,
      messageGuid
    );
    const meta = this._readJsonSetting('oaVerdictMeta', {});
    if (Object.prototype.hasOwnProperty.call(meta, messageGuid)) {
      delete meta[messageGuid];
      this._writeSetting('oaVerdictMeta', JSON.stringify(meta));
    }
    return true;
  }

  /**
   * 运行白名单自动办理。
   * 默认走 dry-run；总开关关闭时直接跳过；高风险无条件拒绝；每日上限到量后停止。
   */
  async run({ limit = 50, messageGuid = '', pageFingerprint = '', pageState = null, forceDryRun = false } = {}) {
    const dryRun = Boolean(forceDryRun) || !this.config || this.config.oaAutoHandleDryRun !== false;
    if (!this.config || this.config.oaAutoHandleEnabled !== true) {
      return {
        skipped: true,
        reason: 'disabled',
        processed: 0,
        skippedAlreadyLogged: 0,
        dryRun,
        logs: [],
        degraded: false,
        stoppedByDailyLimit: false
      };
    }
    const now = this.now();
    const rawLimit = Number(this.config.oaAutoHandleDailyLimit);
    const dailyLimit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.floor(rawLimit) : 20;
    const conditions = this.config.oaAutoHandleWhitelist;
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const candidates = this._loadCandidates({ messageGuid, limit: safeLimit });
    let todayCount = this.countTodayLogs(now);
    const logs = [];
    let degraded = false;
    let stoppedByDailyLimit = false;
    let processed = 0;
    let skippedAlreadyLogged = 0;
    const allowRetest = dryRun && Boolean(forceDryRun);

    for (const msg of candidates) {
      if (processed >= safeLimit) break;
      if (TERMINAL_FOLLOWUP.includes(msg.followupStatus)) continue;
      // 同一消息防重复：dry-run 跳过已演练或已成功的；真实执行(live)只跳过 live_success，绝不被旧 dry-run 记录挡住
      const existingLog = dryRun
        ? this.store.get(
            "SELECT id FROM oa_auto_logs WHERE message_guid = ? AND status IN ('dry_run_matched', 'live_success') LIMIT 1",
            msg.messageGuid
          )
        : this.store.get(
            "SELECT id FROM oa_auto_logs WHERE message_guid = ? AND status = 'live_success' LIMIT 1",
            msg.messageGuid
          );
      if (existingLog && !allowRetest) {
        skippedAlreadyLogged += 1;
        continue;
      }
      if (todayCount >= dailyLimit) {
        stoppedByDailyLimit = true;
        break;
      }

      const plugin = this.plugins.find((item) => item && item.candidateKey === msg.autoHandleCandidate) || null;
      const pluginId = plugin ? plugin.id : String(msg.autoHandleCandidate || 'unknown');
      if (!plugin) continue;

      // 1) 插件白名单匹配（含可选来源/关键词条件）
      let matched = false;
      try {
        matched = typeof plugin.match === 'function' ? Boolean(plugin.match(msg, conditions)) : false;
      } catch {
        matched = false;
      }
      if (!matched) continue;

      // 2) 高风险流程硬编码红线校验（分级策略：不可被配置绕过）
      // - 非 task_confirm 插件或显式声明 enforceFullHighRiskText 的插件：对标题/正文/类型全文本强检；
      // - task_confirm 插件：允许开发任务标题中携带业务模块词（如支付/合同），但 typeName 命中
      //   审批/资金/人事/发文等高风险流程类型时仍无条件硬拒绝。
      const highRisk =
        pluginId === 'task_confirm' && !plugin.enforceFullHighRiskText
          ? matchHighRisk(msg.typeName)
          : matchHighRisk(msg.title, msg.contentText, msg.typeName);
      if (highRisk) {
        logs.push(
          this._writeLog({
            messageGuid: msg.messageGuid,
            pluginId,
            mode: dryRun ? 'dry_run' : 'live',
            status: 'rejected_high_risk',
            reason: `命中高风险流程红线（${highRisk.label}），无条件拒绝自动办理`,
            linkUrl: msg.linkUrl,
            pageFingerprint: '',
            createdAt: now
          })
        );
        todayCount += 1;
        processed += 1;
        continue;
      }

      // 3) 页面指纹校验：不符立即中止并降级为 P1 人工待办
      const expectedFp = String(plugin.expectedFingerprint || '');
      const givenFp = pageFingerprint ? String(pageFingerprint) : '';
      if (givenFp && expectedFp && givenFp !== expectedFp) {
        const cause = `页面指纹校验失败（期望 ${expectedFp}，实际 ${givenFp}）`;
        logs.push(
          this._writeLog({
            messageGuid: msg.messageGuid,
            pluginId,
            mode: dryRun ? 'dry_run' : 'live',
            status: 'degraded',
            reason: `${cause}，已中止自动办理并降级为人工待办`,
            linkUrl: msg.linkUrl,
            pageFingerprint: givenFp,
            createdAt: now
          })
        );
        this._degradeToP1(msg.messageGuid, cause, now);
        todayCount += 1;
        processed += 1;
        degraded = true;
        break;
      }

      // 4) 执行：dry-run 演练或受控 live；任何异常/不可用均安全降级
      let outcome;
      try {
        if (dryRun) {
          outcome = await plugin.executeDryRun(msg, { pageState });
        } else {
          outcome = await plugin.executeLive(msg, {
            dryRun: false,
            explicitLive: this.config.oaAutoHandleDryRun === false,
            executor: this.executor,
            pageState
          });
        }
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        const cause = `自动办理执行异常（${errMsg}）`;
        logs.push(
          this._writeLog({
            messageGuid: msg.messageGuid,
            pluginId,
            mode: dryRun ? 'dry_run' : 'live',
            status: 'degraded',
            reason: `${cause}，已中止并降级为人工待办`,
            linkUrl: msg.linkUrl,
            pageFingerprint: givenFp || expectedFp,
            createdAt: now
          })
        );
        this._degradeToP1(msg.messageGuid, cause, now);
        todayCount += 1;
        processed += 1;
        degraded = true;
        break;
      }

      if (dryRun) {
        const status = (outcome && outcome.status) || 'dry_run_matched';
        const reason = (outcome && outcome.reason) || 'dry-run：仅记录审计日志，不修改 OA 系统状态';
        logs.push(
          this._writeLog({
            messageGuid: msg.messageGuid,
            pluginId,
            mode: 'dry_run',
            status,
            reason,
            linkUrl: msg.linkUrl,
            pageFingerprint: givenFp || expectedFp,
            createdAt: now
          })
        );
        if (status === 'degraded') {
          this._degradeToP1(msg.messageGuid, reason, now);
          degraded = true;
        }
        todayCount += 1;
        processed += 1;
        continue;
      }

      if (!outcome || outcome.ok !== true) {
        const cause = (outcome && outcome.reason) || '未配置有效执行器或未显式关闭 dry-run';
        logs.push(
          this._writeLog({
            messageGuid: msg.messageGuid,
            pluginId,
            mode: 'live',
            status: 'degraded',
            reason: `${cause}，已中止并降级为人工待办`,
            linkUrl: msg.linkUrl,
            pageFingerprint: givenFp || expectedFp,
            createdAt: now
          })
        );
        this._degradeToP1(msg.messageGuid, cause, now);
        todayCount += 1;
        processed += 1;
        degraded = true;
        break;
      }

      logs.push(
        this._writeLog({
          messageGuid: msg.messageGuid,
          pluginId,
          mode: 'live',
          status: 'live_success',
          reason: (outcome && outcome.reason) || '任务接收确认自动执行成功',
          linkUrl: msg.linkUrl,
          pageFingerprint: givenFp || expectedFp,
          createdAt: now
        })
      );
      // 真实执行成功后同步更新本地状态为已读/已完成，并清理候选标
      try {
        this.store.run('UPDATE oa_messages SET is_read = 1, updated_at = ? WHERE message_guid = ?', now, msg.messageGuid);
        this.store.run(
          "UPDATE oa_verdicts SET followup_status = 'done', updated_at = ? WHERE message_guid = ?",
          now,
          msg.messageGuid
        );
        const meta = this._readJsonSetting('oaVerdictMeta', {});
        if (Object.prototype.hasOwnProperty.call(meta, msg.messageGuid)) {
          delete meta[msg.messageGuid];
          this._writeSetting('oaVerdictMeta', JSON.stringify(meta));
        }
      } catch {
        /* 状态回写失败不影响已记录的审计日志 */
      }
      todayCount += 1;
      processed += 1;
    }

    return {
      skipped: false,
      processed,
      skippedAlreadyLogged,
      dryRun,
      logs,
      degraded,
      stoppedByDailyLimit
    };
  }

  /** 查询「⚡ 已自动办理」审计日志（含 dry-run、拒绝与降级记录）。 */
  listLogs({ limit = 100, messageGuid = '', status = '', mode = '' } = {}) {
    const where = [];
    const params = [];
    if (messageGuid) {
      where.push('a.message_guid = ?');
      params.push(String(messageGuid));
    }
    if (status) {
      where.push('a.status = ?');
      params.push(String(status));
    }
    if (mode) {
      where.push('a.mode = ?');
      params.push(String(mode));
    }
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.store.all(
      `SELECT a.id, a.message_guid AS messageGuid, a.plugin_id AS pluginId, a.mode, a.status,
              a.reason, a.link_url AS linkUrl, a.page_fingerprint AS pageFingerprint,
              a.created_at AS createdAt, m.title AS messageTitle, v.priority
       FROM oa_auto_logs a
       LEFT JOIN oa_messages m ON m.message_guid = a.message_guid
       LEFT JOIN oa_verdicts v ON v.message_guid = a.message_guid
       ${whereSql}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT ?`,
      ...params,
      safeLimit
    );
    const countRow = this.store.get(`SELECT COUNT(*) AS c FROM oa_auto_logs a ${whereSql}`, ...params);
    return {
      items: rows.map((row) => ({ ...row, createdAt: Number(row.createdAt) || 0 })),
      total: Number((countRow && countRow.c) || 0)
    };
  }
}
