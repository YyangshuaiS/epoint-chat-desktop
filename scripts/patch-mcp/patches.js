/**
 * 客户端 MCP 补丁内容（M1）。
 *
 * 每条改动由「锚点 find + 插入位置」描述：before 表示插在锚点之前，
 * after 表示插在锚点之后。锚点缺失即中止，绝不静默写入。
 * 锚点统一用 \n 书写，apply 时会先把源码换行规范化。
 */

export const TOOL_DEFINITION = `        {
            name: 'send_message',
            description: '向指定会话发送一条文本消息。发送白名单（设置项 mcpSendAllowlist）为空时不限制，配置后只允许白名单内会话；正文末尾会自动追加 AI 标注。仅在用户明确要求回复某个会话时使用。',
            inputSchema: {
                type: 'object',
                properties: {
                    conversationType: { type: 'number', description: '1=私聊，3=群聊' },
                    targetId: { type: 'string', description: '私聊为对方 userId，群聊为群 ID' },
                    text: { type: 'string', description: '正文，1-2000 字' },
                    markAi: { type: 'boolean', description: '是否追加 AI 标注，默认 true', default: true },
                    idempotencyKey: { type: 'string', description: '幂等键，重复调用返回首次结果' },
                },
                required: ['conversationType', 'targetId', 'text'],
            },
        },
`;

export const EXECUTE_CASE = `        case 'send_message':
            return executePanelSendMessage(args);
`;

export const REPLY_CHANNEL = `        'mcp:panel-send-message-reply',
`;

export const EXECUTE_FUNCTION = `/**
 * 执行工作台发送消息（独立函数名与独立 IPC 通道，避免与官方原生 request_message_confirmation / executeSendMessage / mcp:send-message 冲突）
 * 走 v2 兼容层 RongIMLib.RongIMClient.getInstance().sendMessage，
 * 不走业务层 RongIM.dataModel.Message.send（会触发好友校验并返回 lib-35005）。
 */
async function executePanelSendMessage(args) {
    const { conversationType, targetId, text, markAi, idempotencyKey } = args || {};
    if (!conversationType || !targetId) {
        throw new Error('conversationType 和 targetId 为必填参数');
    }
    const body = String(text || '').trim();
    if (!body) {
        throw new Error('text 不能为空');
    }
    if (body.length > 2000) {
        throw new Error('text 超过 2000 字');
    }
    // 发送白名单：mcpSendAllowlist 为空时不限制，配置后严格匹配
    const { isSendAllowed } = require('./mcp-allowlist');
    if (typeof isSendAllowed === 'function' && !isSendAllowed(conversationType, targetId)) {
        throw new Error('TARGET_NOT_ALLOWED: 目标会话不在 mcpSendAllowlist 内');
    }
    writeLog(INFO, \`发送消息：conversationType=\${conversationType}, targetId=\${targetId}, len=\${body.length}\`);
    return ipcCall('mcp:panel-send-message', {
        conversationType: Number(conversationType),
        targetId: String(targetId),
        text: body,
        markAi: markAi !== false,
        idempotencyKey: idempotencyKey ? String(idempotencyKey) : '',
    }, 30000);
}

`;

export const EXPORT_FUNCTION = `    executePanelSendMessage,
`;

// ---------------- OA 消息中心只读工具（方案 A，桌面端不接触 token） ----------------

export const OA_TOOL_DEFINITIONS = `        {
            name: 'get_oa_message_types',
            description: '获取 EpointMsg 消息中心的二级分类列表及各分类未读数（只读）。',
            inputSchema: {
                type: 'object',
                properties: {},
            },
        },
        {
            name: 'get_oa_messages',
            description: '分页获取 EpointMsg 消息中心的三级消息列表（纯只读，不会标已读）。',
            inputSchema: {
                type: 'object',
                properties: {
                    typeGuid: { type: 'string', description: '二级分类 rowguid，空字符串表示全部' },
                    status: { type: 'string', description: 'all / 0(未读) / 1(已读)，默认 all' },
                    first: { type: 'number', description: '起始偏移，默认 0' },
                    pageSize: { type: 'number', description: '每页条数，1-50，默认 20' },
                    keyword: { type: 'string', description: '关键词搜索，可选' },
                },
            },
        },
        {
            name: 'open_oa_url',
            description: '复用客户端已有免登链路在浏览器中打开指定 OA 详情链接（不暴露任何 token）。',
            inputSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: 'OA 详情页 http/https 链接' },
                    title: { type: 'string', description: '可选标题' },
                },
                required: ['url'],
            },
        },
`;

export const OA_EXECUTE_CASES = `        case 'get_oa_message_types':
            return executeGetOaMessageTypes(args);
        case 'get_oa_messages':
            return executeGetOaMessages(args);
        case 'open_oa_url':
            return executeOpenOaUrl(args);
`;

export const OA_REPLY_CHANNELS = `        'mcp:oa-types-reply',
        'mcp:oa-messages-reply',
        'mcp:oa-open-url-reply',
`;

export const OA_EXECUTE_FUNCTIONS = `/**
 * 获取 OA 消息中心二级分类与未读数（只读）
 */
async function executeGetOaMessageTypes() {
    return ipcCall('mcp:oa-types', {}, 20000);
}

/**
 * 分页获取 OA 消息中心列表（纯只读，不标已读）
 */
async function executeGetOaMessages(args) {
    const { typeGuid = '', status = 'all', first = 0, pageSize = 20, keyword = '' } = args || {};
    return ipcCall('mcp:oa-messages', {
        typeGuid: String(typeGuid || ''),
        status: String(status || 'all'),
        first: Math.max(0, Number(first) || 0),
        pageSize: Math.min(Math.max(Number(pageSize) || 20, 1), 50),
        keyword: String(keyword || ''),
    }, 30000);
}

/**
 * 复用客户端免登链路打开 OA 链接（不向调用方返回任何 token）
 */
async function executeOpenOaUrl(args) {
    const url = String((args && args.url) || '').trim();
    if (!/^https?:\\/\\//i.test(url)) {
        throw new Error('url 必须为 http/https 链接');
    }
    return ipcCall('mcp:oa-open-url', {
        url,
        title: String((args && args.title) || ''),
    }, 15000);
}

`;

export const OA_EXPORT_FUNCTIONS = `    executeGetOaMessageTypes,
    executeGetOaMessages,
    executeOpenOaUrl,
`;

export const OA_TASK_CONFIRM_TOOL_DEF = `        {
            name: 'execute_oa_task_confirm',
            description: '在客户端隐藏静音窗口中自动完成 OA 任务接收确认（可选设计评分 5 星 + 点击接收确认 + 校验接收成功回执，不暴露任何 token）。',
            inputSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: '任务详情页 http/https 链接' },
                    dryRun: { type: 'boolean', description: '是否仅探测不点击，默认 false', default: false },
                },
                required: ['url'],
            },
        },
`;

export const OA_TASK_CONFIRM_CASE = `        case 'execute_oa_task_confirm':
            return executeOaTaskConfirm(args);
`;

export const OA_TASK_CONFIRM_REPLY = `        'mcp:oa-sso-url-reply',
`;

export const OA_TASK_CONFIRM_FUNCTION = `/**
 * 在客户端隐藏静音窗口中自动执行 OA 任务接收确认（v2：等待 SSO 跳转落定 + 同源 iframe 穿透 + 详细异常回传）：
 * 1. 从渲染进程获取单次免登 URL（仅在主进程内存使用，绝不落日志、绝不返回外部）；
 * 2. 创建 show:false、静音、禁弹窗的 BrowserWindow 加载任务页；
 * 3. 等待离开 /rest/common/addCookie 且停止加载 → 在主文档及同源 iframe 中查找 #btnReceive；
 * 4. 若 #divsjscore 可见则点 5 星(#sjstar span[data-index="4"]) → 点击 #btnReceive → 校验「接收成功」弹窗回执；
 * 5. 用后立即 destroy() 窗口，防止内存泄漏。
 */
async function executeOaTaskConfirm(args) {
    const url = String((args && args.url) || '').trim();
    const dryRun = Boolean(args && args.dryRun);
    if (!/^https?:\\/\\//i.test(url)) {
        throw new Error('url 必须为 http/https 链接');
    }
    const sso = await ipcCall('mcp:oa-sso-url', { url }, 15000);
    if (sso && sso.error) {
        return { ok: false, mode: dryRun ? 'dry_run' : 'live', status: 'degraded', reason: '构造免登地址失败：' + sso.error, clicked: [] };
    }
    const loadTarget = (sso && sso.ssoUrl) || url;
    const { BrowserWindow } = require('electron');
    const win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    });
    let watchdog = null;
    try {
        win.webContents.setAudioMuted(true);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitSettled = async (maxMs) => {
            const end = Date.now() + maxMs;
            while (Date.now() < end && !win.isDestroyed()) {
                const cur = String(win.webContents.getURL() || '');
                const loading = win.webContents.isLoading();
                if (cur && !loading && cur.indexOf('/rest/common/addCookie') === -1) {
                    await sleep(600);
                    if (!win.isDestroyed() && !win.webContents.isLoading()) return cur;
                }
                await sleep(300);
            }
            return win.isDestroyed() ? '' : String(win.webContents.getURL() || '');
        };
        const runPromise = (async () => {
            try {
                await win.loadURL(loadTarget);
            } catch (e) {
                // ERR_ABORTED(-3) 在 SSO 302/JS 重定向时属正常现象
                if (!e || e.code !== 'ERR_ABORTED') throw e;
            }
            await waitSettled(12000);
            const script = \`(async function(){
                try {
                    var isVisible = function(el) {
                        if (!el) return false;
                        if (el.classList && el.classList.contains('hidden')) return false;
                        var view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
                        var st = view.getComputedStyle ? view.getComputedStyle(el) : el.style;
                        if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
                        return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
                    };
                    var collectDocs = function(rootDoc) {
                        var docs = [rootDoc];
                        try {
                            var frames = rootDoc.querySelectorAll('iframe');
                            for (var i = 0; i < frames.length; i++) {
                                try {
                                    var fd = frames[i].contentDocument;
                                    if (fd) docs = docs.concat(collectDocs(fd));
                                } catch (e) {}
                            }
                        } catch (e) {}
                        return docs;
                    };
                    var findInDocs = function(selector) {
                        var docs = collectDocs(document);
                        for (var i = 0; i < docs.length; i++) {
                            var el = docs[i].querySelector(selector);
                            if (el) return { el: el, doc: docs[i] };
                        }
                        return { el: null, doc: document };
                    };
                    var waitDeadline = Date.now() + 10000;
                    var foundBtn = { el: null, doc: document };
                    while (Date.now() < waitDeadline) {
                        foundBtn = findInDocs('#btnReceive');
                        if (foundBtn.el && isVisible(foundBtn.el)) break;
                        await new Promise(function(r){ setTimeout(r, 300); });
                    }
                    var doc = foundBtn.doc || document;
                    var btn = foundBtn.el;
                    var hasConfirmButton = isVisible(btn);
                    var scoreRow = doc.querySelector('#divsjscore') || findInDocs('#divsjscore').el;
                    var hasDesignRating = isVisible(scoreRow);
                    var fifthStar = hasDesignRating ? (doc.querySelector('#sjstar span[data-index="4"]') || findInDocs('#sjstar span[data-index="4"]').el) : null;
                    var starContainer = hasDesignRating ? (doc.querySelector('#sjstar') || findInDocs('#sjstar').el) : null;
                    var stars = starContainer ? Array.from(starContainer.querySelectorAll('span[data-index]')) : [];
                    var filledCount = stars.filter(function(el){ return el.classList && !el.classList.contains('icon-emptystar'); }).length;
                    var unknownReq = Array.from(doc.querySelectorAll('input[required], textarea[required], select[required], .mini-required input')).some(function(el){
                        return isVisible(el) && !String(el.value || '').trim();
                    });
                    var pageState = {
                        taskStatus: hasConfirmButton ? '待接收' : '',
                        hasConfirmButton: hasConfirmButton,
                        hasDesignRating: hasDesignRating,
                        currentRating: filledCount,
                        hasUnknownRequiredFields: unknownReq,
                        pageTitle: document.title || '',
                        url: location.href
                    };
                    if (!hasConfirmButton) {
                        return { ok: false, mode: \${dryRun ? "'dry_run'" : "'live'"}, status: 'degraded', reason: '页面加载后未检测到可见的「接收确认」按钮(#btnReceive)，当前标题：' + (document.title || '无'), pageState: pageState, clicked: [] };
                    }
                    if (unknownReq) {
                        return { ok: false, mode: \${dryRun ? "'dry_run'" : "'live'"}, status: 'degraded', reason: '页面存在未填写的必填字段，已中止并降级为人工处理', pageState: pageState, clicked: [] };
                    }
                    if (\${dryRun ? 'true' : 'false'}) {
                        var stepText = hasDesignRating ? '检测到「设计评分」→ 将点 5 星 → 点击「接收确认」' : '无「设计评分」→ 将直接点击「接收确认」';
                        return { ok: true, mode: 'dry_run', status: 'dry_run_matched', reason: 'dry-run 实页探测：' + stepText, pageState: pageState, clicked: [] };
                    }
                    var clicked = [];
                    if (hasDesignRating && fifthStar && filledCount < 5) {
                        fifthStar.click();
                        clicked.push('#sjstar span[data-index="4"]');
                        await new Promise(function(r){ setTimeout(r, 350); });
                    }
                    btn.click();
                    clicked.push('#btnReceive');
                    var dl = Date.now() + 6000;
                    var dialogText = '';
                    var confirmed = false;
                    while (Date.now() < dl) {
                        var allDocs = collectDocs(document);
                        var texts = [];
                        for (var d = 0; d < allDocs.length; d++) {
                            var dialogs = Array.from(allDocs[d].querySelectorAll('.mini-messagebox, .mini-window')).filter(isVisible);
                            for (var j = 0; j < dialogs.length; j++) {
                                texts.push(String(dialogs[j].innerText || dialogs[j].textContent || '').trim());
                            }
                        }
                        dialogText = texts.join(' ').trim();
                        if (dialogText.indexOf('接收成功') !== -1) {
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
                            reason: dialogText ? ('点击接收确认后未见「接收成功」，页面提示：' + dialogText.slice(0, 100)) : '点击接收确认后 6 秒内未收到「接收成功」弹窗回执',
                            pageState: pageState,
                            clicked: clicked
                        };
                    }
                    var summary = clicked.length > 1 ? '已自动给设计评分点 5 星并点击「接收确认」，收到「接收成功」回执' : '无设计评分，已自动点击「接收确认」，收到「接收成功」回执';
                    return { ok: true, mode: 'live', status: 'live_success', receipt: '接收成功', reason: summary, pageState: pageState, clicked: clicked };
                } catch (err) {
                    return { ok: false, mode: \${dryRun ? "'dry_run'" : "'live'"}, status: 'degraded', reason: '页面脚本执行异常：' + String((err && err.message) || err), clicked: [] };
                }
            })()\`;
            let lastErr = null;
            for (let attempt = 0; attempt < 3; attempt += 1) {
                try {
                    return await win.webContents.executeJavaScript(script, true);
                } catch (err) {
                    lastErr = err;
                    await sleep(1000);
                    await waitSettled(5000);
                }
            }
            return { ok: false, mode: dryRun ? 'dry_run' : 'live', status: 'degraded', reason: '页面脚本执行失败：' + String((lastErr && lastErr.message) || lastErr), clicked: [] };
        })();
        const timeoutPromise = new Promise((_, reject) => {
            watchdog = setTimeout(() => reject(new Error('隐藏窗口执行任务接收确认超时（28秒）')), 28000);
        });
        return await Promise.race([runPromise, timeoutPromise]);
    } finally {
        if (watchdog) clearTimeout(watchdog);
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch (e) {}
    }
}

`;

export const OA_TASK_CONFIRM_EXPORT = `    executeOaTaskConfirm,
`;

export const OA_MAIL_DETAIL_TOOL_DEF = `        {
            name: 'fetch_oa_mail_detail',
            description: '在客户端隐藏静音窗口中加载 OA 邮件详情页，提取主送人(To)、抄送人(CC)、邮件标签、完整正文、附件名与邮件反馈列表（含 @提及用户ID），不暴露任何 token。',
            inputSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: '邮件详情页 http/https 链接（mailreceivedetail）' },
                },
                required: ['url'],
            },
        },
`;

export const OA_MAIL_DETAIL_CASE = `        case 'fetch_oa_mail_detail':
            return executeFetchOaMailDetail(args);
`;

export const OA_MAIL_DETAIL_FUNCTION = `/**
 * 在客户端隐藏静音窗口中加载 OA 邮件详情页并提取结构化内容（主送/抄送/标签/正文/反馈与 @提及）：
 * 复用已验证的 mcp:oa-sso-url 免登链路，全程不向外部暴露任何 token 或 Cookie。
 */
async function executeFetchOaMailDetail(args) {
    const url = String((args && args.url) || '').trim();
    if (!/^https?:\\/\\//i.test(url)) {
        throw new Error('url 必须为 http/https 链接');
    }
    const sso = await ipcCall('mcp:oa-sso-url', { url }, 15000);
    if (sso && sso.error) {
        return { ok: false, error: '构造免登地址失败：' + sso.error };
    }
    const loadTarget = (sso && sso.ssoUrl) || url;
    const { BrowserWindow } = require('electron');
    const win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    });
    let watchdog = null;
    try {
        win.webContents.setAudioMuted(true);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const waitSettled = async (maxMs) => {
            const end = Date.now() + maxMs;
            while (Date.now() < end && !win.isDestroyed()) {
                const cur = String(win.webContents.getURL() || '');
                const loading = win.webContents.isLoading();
                if (cur && !loading && cur.indexOf('/rest/common/addCookie') === -1) {
                    await sleep(600);
                    if (!win.isDestroyed() && !win.webContents.isLoading()) return cur;
                }
                await sleep(300);
            }
            return win.isDestroyed() ? '' : String(win.webContents.getURL() || '');
        };
        const runPromise = (async () => {
            try {
                await win.loadURL(loadTarget);
            } catch (e) {
                if (!e || e.code !== 'ERR_ABORTED') throw e;
            }
            await waitSettled(12000);
            const script = \`(async function(){
                try {
                    var collectDocs = function(rootDoc) {
                        var docs = [rootDoc];
                        try {
                            var frames = rootDoc.querySelectorAll('iframe');
                            for (var i = 0; i < frames.length; i++) {
                                try {
                                    var fd = frames[i].contentDocument;
                                    if (fd) docs = docs.concat(collectDocs(fd));
                                } catch (e) {}
                            }
                        } catch (e) {}
                        return docs;
                    };
                    var findInDocs = function(selector) {
                        var docs = collectDocs(document);
                        for (var i = 0; i < docs.length; i++) {
                            var el = docs[i].querySelector(selector);
                            if (el) return { el: el, doc: docs[i] };
                        }
                        return { el: null, doc: document };
                    };
                    var waitEnd = Date.now() + 10000;
                    var mailDoc = document;
                    while (Date.now() < waitEnd) {
                        var bodyHit = findInDocs('#mailcontent, .d-mail-con-body');
                        var headHit = findInDocs('#mail-compact-container');
                        if (bodyHit.el || headHit.el) {
                            mailDoc = bodyHit.el ? bodyHit.doc : headHit.doc;
                            var btxt = bodyHit.el ? String(bodyHit.el.innerText || bodyHit.el.textContent || '').trim() : '';
                            var htxt = headHit.el ? String(headHit.el.innerText || headHit.el.textContent || '').trim() : '';
                            if (btxt.length > 0 || htxt.length > 0) break;
                        }
                        await new Promise(function(r){ setTimeout(r, 300); });
                    }
                    var parsePeople = function(rootEl) {
                        if (!rootEl) return [];
                        var spans = Array.from(rootEl.querySelectorAll('span[data-id]'));
                        var out = [];
                        var seen = {};
                        for (var i = 0; i < spans.length; i++) {
                            var id = String(spans[i].getAttribute('data-id') || '').trim();
                            var name = String(spans[i].innerText || spans[i].textContent || '').trim();
                            if (!name && !id) continue;
                            var key = id || name;
                            if (seen[key]) continue;
                            seen[key] = true;
                            out.push({ id: id, name: name });
                        }
                        if (!out.length) {
                            var rawText = String(rootEl.innerText || rootEl.textContent || '').trim();
                            if (rawText) {
                                var parts = rawText.split('、');
                                for (var j = 0; j < parts.length; j++) {
                                    var nm = String(parts[j] || '').trim();
                                    if (nm && !seen[nm]) {
                                        seen[nm] = true;
                                        out.push({ id: '', name: nm });
                                    }
                                }
                            }
                        }
                        return out;
                    };
                    var compact = mailDoc.querySelector('#mail-compact-container') || findInDocs('#mail-compact-container').el;
                    var fromPeople = parsePeople(compact ? compact.querySelector('.m-from') : null);
                    var toUsers = parsePeople(compact ? compact.querySelector('.m-to') : null);
                    var ccRoot = (compact && compact.querySelector('.m-cc')) || mailDoc.querySelector('.m-cc, #mail-cc, [data-field="cc"]');
                    var ccUsers = parsePeople(ccRoot);
                    if (!ccUsers.length) {
                        var rows = Array.from(mailDoc.querySelectorAll('tr, .detail-info-row, .mail-info-row, li'));
                        for (var r = 0; r < rows.length; r++) {
                            var rt = String(rows[r].innerText || '').trim();
                            if (rt.indexOf('抄送') !== -1 && rt.indexOf('抄送') < 10) {
                                var foundCc = parsePeople(rows[r]);
                                if (foundCc.length) { ccUsers = foundCc; break; }
                            }
                        }
                    }
                    var sendTimeEl = compact ? compact.querySelector('.m-send-t') : null;
                    var sendTimeText = sendTimeEl ? String(sendTimeEl.innerText || sendTimeEl.textContent || '').trim() : '';
                    var labelEls = Array.from(mailDoc.querySelectorAll('.mail-tag, .tag-item, .label-item, .sign-name, .d-mail-tags span, .detail-tags span'));
                    var labels = [];
                    var labelSeen = {};
                    for (var li = 0; li < labelEls.length; li++) {
                        var lt = String(labelEls[li].innerText || labelEls[li].textContent || '').trim();
                        if (lt && lt.length <= 24 && !labelSeen[lt]) {
                            labelSeen[lt] = true;
                            labels.push(lt);
                        }
                    }
                    var attEls = Array.from(mailDoc.querySelectorAll('.detail-info-attach a'));
                    var attachments = [];
                    for (var ai = 0; ai < attEls.length; ai++) {
                        var an = String(attEls[ai].getAttribute('title') || attEls[ai].innerText || '').trim();
                        if (an) attachments.push(an);
                    }
                    var bodyEl = mailDoc.querySelector('#mailcontent, .d-mail-con-body') || findInDocs('#mailcontent, .d-mail-con-body').el;
                    var fullBodyText = bodyEl ? String(bodyEl.innerText || bodyEl.textContent || '').trim().slice(0, 8000) : '';
                    var fbList = mailDoc.querySelector('#mail-feedback') || findInDocs('#mail-feedback').el;
                    var fbItems = fbList ? Array.from(fbList.querySelectorAll('.mail-feedback-item')).slice(0, 20) : [];
                    var feedbacks = [];
                    for (var fi = 0; fi < fbItems.length; fi++) {
                        var item = fbItems[fi];
                        var userEl = item.querySelector('.mail-feedback-user');
                        var deptEl = item.querySelector('.from-dept');
                        var timeEl = item.querySelector('.time');
                        var conEl = item.querySelector('.content');
                        var atEls = conEl ? Array.from(conEl.querySelectorAll('.atwho-aimed')) : [];
                        var mentions = [];
                        var mSeen = {};
                        for (var mi = 0; mi < atEls.length; mi++) {
                            var mid = String(atEls[mi].getAttribute('data-atwho-id') || '').trim();
                            var mname = String(atEls[mi].innerText || atEls[mi].textContent || '').trim();
                            if (mname.indexOf('@') === 0) mname = mname.slice(1).trim();
                            var mk = mid || mname;
                            if (mk && !mSeen[mk]) {
                                mSeen[mk] = true;
                                mentions.push({ id: mid, name: mname });
                            }
                        }
                        feedbacks.push({
                            id: String(item.getAttribute('id') || ''),
                            authorId: userEl ? String(userEl.getAttribute('data-id') || '').trim() : '',
                            authorName: userEl ? String(userEl.innerText || userEl.textContent || '').trim() : '',
                            authorDept: deptEl ? String(deptEl.innerText || deptEl.textContent || '').trim() : '',
                            time: timeEl ? String(timeEl.innerText || timeEl.textContent || '').trim() : '',
                            content: conEl ? String(conEl.innerText || conEl.textContent || '').trim().slice(0, 2000) : '',
                            mentions: mentions
                        });
                    }
                    var pageTitle = String(document.title || '').trim();
                    if (!bodyEl && !compact && pageTitle.indexOf('登录') !== -1) {
                        return { ok: false, error: '页面跳转到登录页，免登会话未生效' };
                    }
                    return {
                        ok: true,
                        pageTitle: pageTitle,
                        fromUser: fromPeople.length ? fromPeople[0] : null,
                        sendTimeText: sendTimeText,
                        toUsers: toUsers,
                        ccUsers: ccUsers,
                        labels: labels,
                        attachments: attachments,
                        fullBodyText: fullBodyText,
                        feedbacks: feedbacks
                    };
                } catch (err) {
                    return { ok: false, error: '邮件详情解析异常：' + String((err && err.message) || err) };
                }
            })()\`;
            let lastErr = null;
            for (let attempt = 0; attempt < 3; attempt += 1) {
                try {
                    return await win.webContents.executeJavaScript(script, true);
                } catch (err) {
                    lastErr = err;
                    await sleep(1000);
                    await waitSettled(5000);
                }
            }
            return { ok: false, error: '邮件详情脚本执行失败：' + String((lastErr && lastErr.message) || lastErr) };
        })();
        const timeoutPromise = new Promise((_, reject) => {
            watchdog = setTimeout(() => reject(new Error('隐藏窗口读取邮件详情超时（28秒）')), 28000);
        });
        return await Promise.race([runPromise, timeoutPromise]);
    } finally {
        if (watchdog) clearTimeout(watchdog);
        try {
            if (!win.isDestroyed()) win.destroy();
        } catch (e) {}
    }
}

`;

export const OA_MAIL_DETAIL_EXPORT = `    executeFetchOaMailDetail,
`;

// ---------------- render 侧 ----------------

export const RENDER_HANDLER = `    // 监听工作台发送消息请求（独立通道，避免与官方 mcp:send-message 冲突）
    ipcRenderer.on('mcp:panel-send-message', (event, params) => {
        sendMessageFromSDK(params)
            .then((data) => reply('mcp:panel-send-message', data, params))
            .catch((err) => replyError('mcp:panel-send-message', err, params));
    });
`;

export const RENDER_FUNCTION = `/**
 * 发送文本消息（v2 兼容层）
 * window.RongIMLib.RongIMClient.getInstance().sendMessage(type, targetId, message, { onSuccess, onError })
 */
const sendIdempotency = new Map();

/**
 * 发送成功后同步到客户端页面（业务层）的内存会话缓存，避免「消息已发出但本机界面不显示」。
 * 注意：preload 里的 window 是 preload 的 global，看不到页面业务层 window.RongIM，
 * 因此这里用 webFrame.executeJavaScript 在页面上下文执行回显逻辑。
 * 只写内存缓存并通知会话观察者，不写 SDK 本地库，避免重启后与服务端消息重复。
 * SDK 的 onSuccess 常不回传 messageId，按正文回查该会话最新一条我方消息。
 */
function pushLocalEcho(conversationType, targetId, body) {
    try {
        const electron = require('electron');
        const frame = electron && electron.webFrame;
        if (!frame || typeof frame.executeJavaScript !== 'function') return;
        const payload = JSON.stringify({
            conversationType: Number(conversationType),
            targetId: String(targetId),
            body: String(body || '')
        });
        const code = '(function(){try{var P=' + payload + ';' +
            'var R=window.RongIM;var dm=R&&R.dataModel;var M=dm&&dm.Message;' +
            'if(!M||!dm.Conversation)return;' +
            'var apply=function(msg){if(!msg)return;' +
            'msg.conversationType=P.conversationType;msg.targetId=P.targetId;msg.messageDirection=1;' +
            'try{M._push(msg,function(){});}catch(e){}' +
            'try{dm.Conversation.observerList.notify(null,null,msg);}catch(e){}};' +
            'M.get({conversationType:P.conversationType,targetId:P.targetId,timestamp:0,count:10,position:2,before:true},function(err,res){' +
            'if(err)return;var list=(res&&(res.list||res))||[];var head=P.body.slice(0,12);' +
            'for(var i=list.length-1;i>=0;i--){var m=list[i];' +
            'if(Number(m.messageDirection)!==1)continue;' +
            'var t=(m.content&&(m.content.content||m.content.text))||"";' +
            'if(head&&t.indexOf(head)===-1)continue;apply(m);return;}});' +
            '}catch(e){}})();';
        frame.executeJavaScript(code);
    } catch (e) {}
}

function sendMessageFromSDK(params) {
    const { conversationType, targetId, text, markAi, idempotencyKey } = params || {};
    return new Promise((resolve, reject) => {
        const key = idempotencyKey ? String(idempotencyKey) : '';
        if (key && sendIdempotency.has(key)) {
            resolve(sendIdempotency.get(key));
            return;
        }
        const lib = window.RongIMLib;
        const factory = lib && lib.RongIMClient && lib.RongIMClient.getInstance;
        const client = typeof factory === 'function' ? factory() : null;
        if (!client || typeof client.sendMessage !== 'function') {
            reject(new Error('NOT_LOGGED_IN: 客户端未登录或页面未就绪'));
            return;
        }
        let connected = true;
        try {
            if (typeof client.getConnectionState === 'function') {
                const state = client.getConnectionState();
                connected = state === 1 || state === 3 || state === 4 || state === true;
            }
        } catch (e) {
            connected = true;
        }
        if (!connected) {
            reject(new Error('NOT_LOGGED_IN: 连接已断开'));
            return;
        }
        let body = String(text || '').trim();
        if (markAi !== false && body.indexOf('本消息由 AI 助手代发') === -1) {
            body = body + '\\n\\n—— 本消息由 AI 助手代发';
        }
        let message;
        try {
            message = new lib.TextMessage({ content: body });
        } catch (e) {
            reject(new Error('SEND_FAILED: 构造消息失败 ' + (e && e.message ? e.message : e)));
            return;
        }
        const finish = (payload) => {
            if (key) {
                sendIdempotency.set(key, payload);
                if (sendIdempotency.size > 200) {
                    const first = sendIdempotency.keys().next().value;
                    sendIdempotency.delete(first);
                }
            }
            resolve(payload);
        };
        try {
            client.sendMessage(Number(conversationType), String(targetId), message, {
                onSuccess: (messageId) => {
                    pushLocalEcho(conversationType, targetId, body);
                    const now = Date.now();
                    const date = new Date(now);
                    const pad = (n) => String(n).padStart(2, '0');
                    finish({
                        ok: true,
                        messageUId: (message && (message.messageUId || message.uId)) || '',
                        messageId: Number(messageId) || 0,
                        sentTime: now,
                        sentTimeReadable: date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()),
                        status: 30,
                    });
                },
                onError: (errorCode) => {
                    reject(new Error('SEND_FAILED: lib-' + errorCode));
                },
            });
        } catch (e) {
            reject(new Error('SEND_FAILED: ' + (e && e.message ? e.message : e)));
        }
    });
}

`;

export const RENDER_EXPORT = `    sendMessageFromSDK,
`;

export const OA_RENDER_HANDLERS = `    ipcRenderer.on('mcp:oa-types', (event, params) => {
        getOaMessageTypesFromSDK(params)
            .then((data) => reply('mcp:oa-types', data, params))
            .catch((err) => replyError('mcp:oa-types', err, params));
    });
    ipcRenderer.on('mcp:oa-messages', (event, params) => {
        getOaMessagesFromSDK(params)
            .then((data) => reply('mcp:oa-messages', data, params))
            .catch((err) => replyError('mcp:oa-messages', err, params));
    });
    ipcRenderer.on('mcp:oa-open-url', (event, params) => {
        openOaUrlFromSDK(params)
            .then((data) => reply('mcp:oa-open-url', data, params))
            .catch((err) => replyError('mcp:oa-open-url', err, params));
    });
`;

export const OA_RENDER_FUNCTIONS = `/**
 * 通过页面上下文的 window.RongIM.dataModel._Http.epointRequest 只读调用 /rest/soamessage/*。
 * 全程在客户端页面上下文完成，不向外部暴露任何 access_token / aes_token。
 */
function runInPageContext(code) {
    const electron = require('electron');
    const frame = electron && electron.webFrame;
    if (!frame || typeof frame.executeJavaScript !== 'function') {
        return Promise.reject(new Error('OA_MCP_UNAVAILABLE: webFrame.executeJavaScript 不可用'));
    }
    return frame.executeJavaScript(code, true);
}

function getOaMessageTypesFromSDK() {
    const code = \`(async function(){
        var R = window.RongIM;
        var inst = R && R.instance;
        var http = R && R.dataModel && R.dataModel._Http;
        if (!inst || !http || typeof http.epointRequest !== 'function') {
            throw new Error('NOT_LOGGED_IN: 客户端未就绪');
        }
        var cfg = inst.epoint_config || {};
        var uid = (inst.auth && inst.auth.id) || '';
        if (!cfg.resturl || !uid) throw new Error('OA_CONFIG_MISSING: 缺少 resturl 或用户 ID');
        var [tRes, cRes] = await Promise.all([
            http.epointRequest({ method: 'post', url: cfg.resturl + '/rest/soamessage/listMessagesTypesUsed', params: { targetUserId: uid } }),
            http.epointRequest({ method: 'post', url: cfg.resturl + '/rest/soamessage/countMessageEachTypeFromDB', params: { targetUserId: uid } })
        ]);
        var list = JSON.parse((tRes && tRes.result) || '[]');
        var counts = JSON.parse((cRes && cRes.result) || '{}');
        var types = (Array.isArray(list) ? list : []).map(function(item){
            var id = String(item.rowguid || '');
            return {
                id: id,
                name: String(item.typename || ''),
                unread: parseInt(counts[id] || item.num || 0, 10) || 0,
                icon: String(item.smallicon || ''),
                iconbg: String(item.iconbgcolor || '#3391e5')
            };
        });
        return { types: types };
    })()\`;
    return runInPageContext(code);
}

function getOaMessagesFromSDK(params) {
    const p = JSON.stringify({
        typeGuid: String((params && params.typeGuid) || ''),
        status: String((params && params.status) || 'all'),
        first: Math.max(0, Number(params && params.first) || 0),
        pageSize: Math.min(Math.max(Number(params && params.pageSize) || 20, 1), 50),
        keyword: String((params && params.keyword) || '')
    });
    const code = \`(async function(){
        var P = \${p};
        var R = window.RongIM;
        var inst = R && R.instance;
        var http = R && R.dataModel && R.dataModel._Http;
        if (!inst || !http || typeof http.epointRequest !== 'function') {
            throw new Error('NOT_LOGGED_IN: 客户端未就绪');
        }
        var cfg = inst.epoint_config || {};
        var uid = (inst.auth && inst.auth.id) || '';
        if (!cfg.resturl || !uid) throw new Error('OA_CONFIG_MISSING: 缺少 resturl 或用户 ID');
        var st = P.status === 'unread' || P.status === '0' ? '0' : (P.status === 'read' || P.status === '1' ? '1' : '');
        var reqParams = {
            typeGuid: P.typeGuid,
            targetUserId: uid,
            keyWord: P.keyword,
            scope: '0',
            status: st,
            first: P.first,
            pageSize: P.pageSize,
            sortKey: 'sendtime',
            sortBy: 'desc',
            requestRootUrl: cfg.oaurl || ''
        };
        var [listRes, countRes] = await Promise.all([
            http.epointRequest({ method: 'post', url: cfg.resturl + '/rest/soamessage/paginatorMessage', params: reqParams, data: {} }),
            http.epointRequest({ method: 'post', url: cfg.resturl + '/rest/soamessage/countMessage', params: reqParams, data: {} }).catch(function(){ return null; })
        ]);
        var list = JSON.parse((listRes && listRes.result) || '[]');
        var total = countRes && countRes.result != null ? (parseInt(countRes.result, 10) || list.length) : list.length;
        return { list: Array.isArray(list) ? list : [], total: total };
    })()\`;
    return runInPageContext(code);
}

function openOaUrlFromSDK(params) {
    const p = JSON.stringify({ url: String((params && params.url) || '') });
    const code = \`(async function(){
        var P = \${p};
        var R = window.RongIM;
        var inst = R && R.instance;
        if (!inst || typeof inst.openOAPage !== 'function') {
            throw new Error('NOT_LOGGED_IN: 客户端未就绪或不支持 openOAPage');
        }
        inst.openOAPage(P.url);
        return { ok: true };
    })()\`;
    return runInPageContext(code);
}

`;

export const OA_RENDER_EXPORTS = `    getOaMessageTypesFromSDK,
    getOaMessagesFromSDK,
    openOaUrlFromSDK,
`;

export const OA_SSO_RENDER_HANDLER = `    ipcRenderer.on('mcp:oa-sso-url', (event, params) => {
        buildOaSsoUrlFromSDK(params)
            .then((data) => reply('mcp:oa-sso-url', data, params))
            .catch((err) => replyError('mcp:oa-sso-url', err, params));
    });
`;

export const OA_SSO_RENDER_FUNCTION = `/**
 * 在页面上下文复用 inst.openOAPage(url) 构造单次免登 URL（临时拦截 RongDesktop.safetyOpen/open 接住 URL 不弹浏览器，
 * 仅返回给客户端自身主进程用于隐藏窗口加载，绝不返回外部）。
 */
function buildOaSsoUrlFromSDK(params) {
    const p = JSON.stringify({ url: String((params && params.url) || '') });
    const code = \`(async function(){
        try {
            var P = \${p};
            var R = window.RongIM;
            var inst = R && R.instance;
            var RD = window.RongDesktop;
            if (!inst || typeof inst.openOAPage !== 'function' || !RD) {
                return { hasSso: false, ssoUrl: P.url, error: 'NOT_LOGGED_IN: 客户端未就绪' };
            }
            var captured = await new Promise(function(resolve) {
                var done = false;
                var origSafety = RD.safetyOpen;
                var origOpen = RD.open;
                var finish = function(val) {
                    if (done) return;
                    done = true;
                    try { RD.safetyOpen = origSafety; } catch (e) {}
                    try { RD.open = origOpen; } catch (e) {}
                    resolve(val || '');
                };
                var timer = setTimeout(function() { finish(''); }, 8000);
                var intercept = function(u) {
                    clearTimeout(timer);
                    finish(String(u || ''));
                };
                try {
                    RD.safetyOpen = intercept;
                    RD.open = intercept;
                    inst.openOAPage(P.url);
                } catch (e) {
                    clearTimeout(timer);
                    finish('');
                }
            });
            if (captured) {
                return { hasSso: true, ssoUrl: captured };
            }
            return { hasSso: false, ssoUrl: P.url, error: 'openOAPage 未返回免登链接' };
        } catch (err) {
            return { hasSso: false, ssoUrl: '', error: String((err && err.message) || err) };
        }
    })()\`;
    return runInPageContext(code);
}

`;

export const OA_SSO_RENDER_EXPORT = `    buildOaSsoUrlFromSDK,
`;

// ---------------- allowlist 侧 ----------------

export const ALLOWLIST_FUNCTION = `
/**
 * 发送白名单（与 Origin 白名单分离）。
 * 配置项 mcpSendAllowlist：逗号/分号/换行分隔，每项形如 '1_<userId>' 或 '3_<groupId>'。
 * 留空表示不限制（仍受 Bearer 鉴权与仅本机监听保护）。
 */
function getSendAllowlist() {
    return parseList(AppConfig.readSettings('mcpSendAllowlist'));
}

function isSendAllowed(conversationType, targetId) {
    const list = getSendAllowlist();
    if (!list.length) return true;
    return list.includes(\`\${Number(conversationType)}_\${String(targetId)}\`.toLowerCase());
}
`;

export const ALLOWLIST_EXPORT = `    getSendAllowlist,
    isSendAllowed,
`;

const CONTACT_REPLY_BLOCK = `    ipcRenderer.on('mcp:search-contacts', (event, params) => {
        searchContactsFromSDK(params)
            .then((data) => reply('mcp:search-contacts', data, params))
            .catch((err) => replyError('mcp:search-contacts', err, params));
    });`;

/** 每个补丁文件的目标路径与改动清单。 */
export const PATCHES = [
  {
    file: '/src/modules/mcp/mcp-tools.js',
    applied: (text) => text.includes("name: 'send_message'") && text.includes('mcp:panel-send-message'),
    upgraded: (text) =>
      text.includes('async function executePanelSendMessage(') &&
      text.includes('return executePanelSendMessage(args);') &&
      text.includes('mcp:panel-send-message') &&
      text.includes("'mcp:panel-send-message-reply'") &&
      text.includes('isSendAllowed(conversationType, targetId)') &&
      text.includes("name: 'get_oa_message_types'") &&
      text.includes("name: 'get_oa_messages'") &&
      text.includes("name: 'open_oa_url'") &&
      text.includes("name: 'execute_oa_task_confirm'") &&
      text.includes("name: 'fetch_oa_mail_detail'"),
    edits: [
      { name: '工具定义', find: '    ];\n}\n\n/**\n * 执行 MCP 工具', before: TOOL_DEFINITION, skipIf: "name: 'send_message'" },
      { name: 'OA 工具定义', find: '    ];\n}\n\n/**\n * 执行 MCP 工具', before: OA_TOOL_DEFINITIONS, skipIf: "name: 'get_oa_message_types'" },
      { name: 'OA 自动接收工具定义', find: '    ];\n}\n\n/**\n * 执行 MCP 工具', before: OA_TASK_CONFIRM_TOOL_DEF, skipIf: "name: 'execute_oa_task_confirm'" },
      { name: 'OA 邮件详情工具定义', find: '    ];\n}\n\n/**\n * 执行 MCP 工具', before: OA_MAIL_DETAIL_TOOL_DEF, skipIf: "name: 'fetch_oa_mail_detail'" },
      {
        name: '修复发送分支撞名',
        find: "        case 'send_message':\n            return executeSendMessage(args);\n",
        replace: EXECUTE_CASE,
        optional: true
      },
      { name: '执行分支', find: "        case 'search_contacts':\n            return executeSearchContacts(args);\n", after: EXECUTE_CASE, skipIf: "case 'send_message':" },
      { name: 'OA 执行分支', find: "        case 'search_contacts':\n            return executeSearchContacts(args);\n", after: OA_EXECUTE_CASES, skipIf: "case 'get_oa_message_types':" },
      { name: 'OA 自动接收执行分支', find: "        case 'search_contacts':\n            return executeSearchContacts(args);\n", after: OA_TASK_CONFIRM_CASE, skipIf: "case 'execute_oa_task_confirm':" },
      { name: 'OA 邮件详情执行分支', find: "        case 'search_contacts':\n            return executeSearchContacts(args);\n", after: OA_MAIL_DETAIL_CASE, skipIf: "case 'fetch_oa_mail_detail':" },
      { name: 'IPC 回复通道', find: "        'mcp:search-contacts-reply',\n", after: REPLY_CHANNEL, skipIf: "'mcp:panel-send-message-reply'" },
      { name: 'OA IPC 回复通道', find: "        'mcp:search-contacts-reply',\n", after: OA_REPLY_CHANNELS, skipIf: "'mcp:oa-types-reply'" },
      { name: 'OA 自动接收回复通道', find: "        'mcp:search-contacts-reply',\n", after: OA_TASK_CONFIRM_REPLY, skipIf: "'mcp:oa-sso-url-reply'" },
      { name: '发送函数', find: '/**\n * 执行搜索联系人/群组\n */', before: EXECUTE_FUNCTION, skipIf: 'async function executePanelSendMessage(' },
      { name: 'OA 工具函数', find: '/**\n * 执行搜索联系人/群组\n */', before: OA_EXECUTE_FUNCTIONS, skipIf: 'async function executeGetOaMessageTypes(' },
      { name: 'OA 自动接收函数', find: '/**\n * 执行搜索联系人/群组\n */', before: OA_TASK_CONFIRM_FUNCTION, skipIf: 'async function executeOaTaskConfirm(' },
      { name: 'OA 邮件详情函数', find: '/**\n * 执行搜索联系人/群组\n */', before: OA_MAIL_DETAIL_FUNCTION, skipIf: 'async function executeFetchOaMailDetail(' },
      { name: '导出', find: '    initIpcReplyListener,\n', after: EXPORT_FUNCTION, skipIf: '    executePanelSendMessage,' },
      { name: 'OA 导出', find: '    initIpcReplyListener,\n', after: OA_EXPORT_FUNCTIONS, skipIf: '    executeGetOaMessageTypes,' },
      { name: 'OA 自动接收导出', find: '    initIpcReplyListener,\n', after: OA_TASK_CONFIRM_EXPORT, skipIf: '    executeOaTaskConfirm,' },
      { name: 'OA 邮件详情导出', find: '    initIpcReplyListener,\n', after: OA_MAIL_DETAIL_EXPORT, skipIf: '    executeFetchOaMailDetail,' }
    ]
  },
  {
    file: '/src/modules/mcp/mcp.render.js',
    applied: (text) => text.includes('mcp:panel-send-message') && text.includes('sendMessageFromSDK'),
    upgraded: (text) =>
      text.includes('mcp:panel-send-message') &&
      text.includes('pushLocalEcho') &&
      text.includes('getOaMessageTypesFromSDK') &&
      text.includes('getOaMessagesFromSDK') &&
      text.includes('openOaUrlFromSDK') &&
      text.includes('buildOaSsoUrlFromSDK'),
    edits: [
      { name: 'IPC 监听', find: CONTACT_REPLY_BLOCK, after: `\n${RENDER_HANDLER}`, skipIf: "ipcRenderer.on('mcp:panel-send-message'" },
      { name: 'OA IPC 监听', find: CONTACT_REPLY_BLOCK, after: `\n${OA_RENDER_HANDLERS}`, skipIf: "ipcRenderer.on('mcp:oa-types'" },
      { name: 'OA SSO IPC 监听', find: CONTACT_REPLY_BLOCK, after: `\n${OA_SSO_RENDER_HANDLER}`, skipIf: "ipcRenderer.on('mcp:oa-sso-url'" },
      { name: '发送实现', find: 'function getProfileFromSDK(params) {', before: RENDER_FUNCTION, skipIf: 'function sendMessageFromSDK(' },
      { name: 'OA 实现', find: 'function getProfileFromSDK(params) {', before: OA_RENDER_FUNCTIONS, skipIf: 'function getOaMessageTypesFromSDK(' },
      { name: 'OA SSO 实现', find: 'function getProfileFromSDK(params) {', before: OA_SSO_RENDER_FUNCTION, skipIf: 'function buildOaSsoUrlFromSDK(' },
      { name: '导出', find: '    getHistoryMessagesFromSDK,\n', after: RENDER_EXPORT, skipIf: '    sendMessageFromSDK,' },
      { name: 'OA 导出', find: '    getHistoryMessagesFromSDK,\n', after: OA_RENDER_EXPORTS, skipIf: '    getOaMessageTypesFromSDK,' },
      { name: 'OA SSO 导出', find: '    getHistoryMessagesFromSDK,\n', after: OA_SSO_RENDER_EXPORT, skipIf: '    buildOaSsoUrlFromSDK,' }
    ]
  },
  {
    file: '/src/modules/mcp/mcp-allowlist.js',
    applied: (text) => text.includes('isSendAllowed'),
    edits: [
      { name: '发送白名单', find: 'module.exports = {', before: ALLOWLIST_FUNCTION, skipIf: 'function isSendAllowed(' },
      { name: '导出', find: '    isOriginAllowed,\n', after: ALLOWLIST_EXPORT, skipIf: '    isSendAllowed,' }
    ]
  }
];

/** 在文本上应用一条改动（支持 skipIf 幂等跳过、replace 原地替换与 optional 可选迁移）。 */
export function applyEdit(text, edit) {
  if (edit.skipIf) {
    const already = typeof edit.skipIf === 'function' ? edit.skipIf(text) : text.includes(edit.skipIf);
    if (already) return { ok: true, text, skipped: true };
  }
  const index = text.indexOf(edit.find);
  if (index === -1) {
    if (edit.optional) return { ok: true, text, skipped: true };
    return { ok: false };
  }
  const head = text.slice(0, index);
  const tail = text.slice(index + edit.find.length);
  const middle = edit.replace !== undefined ? edit.replace : `${edit.before || ''}${edit.find}${edit.after || ''}`;
  const next = `${head}${middle}${tail}`;
  return { ok: true, text: next, skipped: false };
}
