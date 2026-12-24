/**
 * EpointMsg 客户端 MCP 客户端（streamable-http，无状态）。
 *
 * 协议事实（来自客户端 src/modules/mcp 实现）：
 * - POST /mcp，JSON-RPC 2.0，无状态，不需要 initialize 握手；
 * - 鉴权走 `Authorization: Bearer <mcpToken>`；
 * - 无 Origin 头（本进程非浏览器）时服务端放行；
 * - 响应为 JSON（请求头不带 text/event-stream 时）；
 * - 工具结果包在 result.content[0].text 的 JSON 字符串里。
 */
import { createTokenProvider } from './token.js';
import { detectSettingPath } from '../paths.js';

const DEFAULT_TIMEOUT = 20000;

export class McpBridge {
  constructor(config, resolvePaths) {
    this.config = config;
    this.resolvePaths = resolvePaths;
    this.getToken = createTokenProvider(
      () => {
        const paths = this.resolvePaths();
        if (paths && typeof paths.then === 'function') {
          return paths.then((resolved) =>
            detectSettingPath(resolved && resolved.settingPath, resolved && resolved.clientDir)
          );
        }
        return detectSettingPath(paths && paths.settingPath, paths && paths.clientDir);
      },
      {
        keyOf: () => `${this.config.settingPath || ''}|${this.config.clientDir || ''}`
      }
    );
    this.nextId = 1;
    this.lastOkAt = 0;
    this.lastError = null;
  }

  get baseUrl() {
    const host = this.config.mcpHost || '127.0.0.1';
    const port = this.config.mcpPort || 9527;
    return `http://${host}:${port}/mcp`;
  }

  /** 原始 JSON-RPC 调用。 */
  async rpc(method, params, timeout = DEFAULT_TIMEOUT) {
    const token = await this.getToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(this.baseUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
        signal: controller.signal
      });
      if (response.status === 401) {
        if (typeof this.getToken.invalidate === 'function') this.getToken.invalidate();
        throw new Error('MCP 鉴权失败（401），请重新在客户端开启本机 MCP 服务以刷新令牌');
      }
      if (response.status === 403) {
        throw new Error('MCP 拒绝请求（403），仅允许本机调用');
      }
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`MCP 请求失败（${response.status}）：${text.slice(0, 200)}`);
      }
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error(`MCP 返回的不是 JSON：${text.slice(0, 200)}`);
      }
      if (payload.error) {
        throw new Error(`MCP 错误 ${payload.error.code || ''}：${payload.error.message || '未知错误'}`);
      }
      this.lastOkAt = Date.now();
      this.lastError = null;
      return payload.result;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 调用一个工具，返回解析后的业务对象。 */
  async callTool(name, args = {}, timeout) {
    const result = await this.rpc('tools/call', { name, arguments: args }, timeout);
    const block = result && Array.isArray(result.content) ? result.content[0] : null;
    const text = block && typeof block.text === 'string' ? block.text : '';
    if (result && result.isError) {
      throw new Error(text || `工具 ${name} 执行失败`);
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /** 连通性探测（不需要客户端 UI 参与）。 */
  async ping() {
    try {
      await this.rpc('ping', {}, 5000);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async listTools() {
    const result = await this.rpc('tools/list', {}, 8000);
    return (result && result.tools) || [];
  }

  /** 会话列表（自动翻页）。 */
  async listConversations({ pageSize = 50, maxPages = 40 } = {}) {
    const all = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const data = await this.callTool('get_conversation_list', { page, pageSize });
      const list = extractList(data);
      all.push(...list);
      if (list.length < pageSize) break;
    }
    return all;
  }

  /** 历史消息一页。 */
  async history({ conversationType, targetId, timestamp = 0, count = 50, before = true }) {
    const data = await this.callTool(
      'get_history_messages',
      { conversationType, targetId, timestamp, count, before },
      30000
    );
    return normalizePage(data);
  }

  /** 批量资料。 */
  async profiles(items) {
    if (!items.length) return [];
    const data = await this.callTool('get_profile', { items }, 30000);
    return extractList(data);
  }

  /** 官方原生工具：全量检索 MSG 本地聊天记录（免补丁，离线可查）。 */
  async searchMessages({ keyword, conversationType, targetId, page = 1 } = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) return { items: [], page: 1, hasMore: false };
    const args = {
      keyword: kw.slice(0, 100),
      page: Math.min(Math.max(Number(page) || 1, 1), 100)
    };
    const convType = Number(conversationType);
    if (convType === 1 || convType === 3) {
      args.conversationType = convType;
    }
    if (targetId && args.conversationType) {
      args.targetId = String(targetId).trim().slice(0, 128);
    }
    const data = await this.callTool('search_messages', args, 30000);
    const items = extractList(data);
    return {
      items,
      page: Number((data && data.page) || args.page),
      hasMore: Boolean(data && data.hasMore)
    };
  }

  /** 官方原生工具：按关键词搜索联系人/群组（免补丁）。 */
  async searchContacts(keyword) {
    const kw = String(keyword || '').trim();
    if (!kw) return [];
    const data = await this.callTool('search_contacts', { keyword: kw }, 20000);
    return extractList(data);
  }

  /** 官方原生工具：在 MSG 客户端拉起本地发送确认框，由用户人工确认后发送（免补丁，<=1000 字）。 */
  async requestMessageConfirmation({ conversationType, targetId, content }) {
    return this.callTool(
      'request_message_confirmation',
      {
        conversationType: Number(conversationType),
        targetId: String(targetId),
        content: String(content || '')
      },
      65000
    );
  }

  /** 发送消息（需客户端已打发送补丁；未打补丁时返回明确错误）。 */
  async sendMessage(payload) {
    return this.callTool('send_message', payload, 30000);
  }

  /** OA 消息中心：获取二级分类列表与各分类未读数（只读，需客户端已打 OA MCP 补丁）。 */
  async listOaMessageTypes() {
    return this.callTool('get_oa_message_types', {}, 20000);
  }

  /** OA 消息中心：分页获取三级消息列表（纯只读，不会标已读）。 */
  async listOaMessages(params = {}) {
    return this.callTool('get_oa_messages', params, 30000);
  }

  /** OA 消息中心：复用客户端免登链路在浏览器打开指定 OA 链接（桌面端不接触 token）。 */
  async openOaUrl(url, title = '') {
    return this.callTool('open_oa_url', { url, title }, 15000);
  }

  /** OA 消息中心：在客户端隐藏静音窗口中自动完成任务接收确认（可选设计评分 5 星 + 点击 #btnReceive + 校验接收成功回执）。 */
  async executeOaTaskConfirm(url, { dryRun = false } = {}) {
    return this.callTool('execute_oa_task_confirm', { url, dryRun: Boolean(dryRun) }, 35000);
  }

  /** OA 邮件深度解析：在客户端隐藏静音窗口中加载邮件详情页，提取主送/抄送/标签/正文/反馈与 @提及。 */
  async fetchOaMailDetail(url) {
    return this.callTool('fetch_oa_mail_detail', { url }, 35000);
  }
}

/** 从各种可能的包裹形态里取出数组。 */
export function extractList(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  for (const key of ['list', 'items', 'data', 'conversations', 'messages', 'result']) {
    if (Array.isArray(data[key])) return data[key];
  }
  return [];
}

/** 把历史消息响应统一成 { list, hasMore }。 */
export function normalizePage(data) {
  if (!data) return { list: [], hasMore: false };
  if (Array.isArray(data)) return { list: data, hasMore: data.length >= 50 };
  const list = extractList(data);
  const hasMore = Boolean(data.hasMore ?? data.has_more ?? data.more ?? list.length >= 50);
  return { list, hasMore };
}
