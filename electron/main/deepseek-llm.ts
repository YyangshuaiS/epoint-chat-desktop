/**
 * 独立 DeepSeek 官方 API Provider。
 *
 * 兼容 core/engine/llm.js 的 LlmHelper 接口（route / selection / available / complete / completeJson），
 * 使得 ItemEngine / CaseRunner / Investigator / ReportEngine / DigestEngine 无需修改即可调用。
 *
 * API Key 优先从本地 SQLite settings.deepseekApiKeyEnc（Electron safeStorage 加密）读取，
 * 其次读取环境变量 DEEPSEEK_API_KEY。
 */
import { safeStorage } from 'electron';
import { parseJsonLoosely } from '../../core/engine/llm.js';

const SETTING_KEY = 'deepseekApiKeyEnc';
const ENV_PLAIN_PREFIX = 'plain:';
const ENV_ENC_PREFIX = 'enc:';

export interface DeepSeekKeyStatus {
  configured: boolean;
  source: 'storage' | 'env' | 'none';
  masked: string;
  encryptionAvailable: boolean;
}

export interface DeepSeekCompleteRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

interface StoreLike {
  get(sql: string, ...params: unknown[]): Record<string, unknown> | undefined;
  run(sql: string, ...params: unknown[]): unknown;
}

interface LoggerLike {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

function maskKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return `${trimmed.slice(0, 3)}***`;
  return `${trimmed.slice(0, 6)}••••••${trimmed.slice(-4)}`;
}

export class DeepSeekLlm {
  private store: StoreLike;
  private logger: LoggerLike;
  private config: Record<string, unknown>;

  constructor({
    store,
    logger,
    config
  }: {
    store: StoreLike;
    logger: LoggerLike;
    config: Record<string, unknown>;
  }) {
    this.store = store;
    this.logger = logger;
    this.config = config;
  }

  route() {
    const model = String(this.config.llmModel || 'deepseek-chat').trim() || 'deepseek-chat';
    return {
      provider: 'deepseek',
      model,
      effort: String(this.config.llmReasoningEffort || 'low')
    };
  }

  selection() {
    const route = this.route();
    return {
      provider: route.provider,
      model: route.model,
      reasoningEffort: route.effort,
      pinned: true
    };
  }

  private baseUrl(): string {
    const raw = String(this.config.llmBaseUrl || 'https://api.deepseek.com').trim();
    return (raw || 'https://api.deepseek.com').replace(/\/+$/, '');
  }

  /** 智能补全兼容 OpenAI 格式的 chat/completions 完整端点，避免重复拼 /v1 或遗漏版本号。 */
  resolveEndpoint(overrideBaseUrl?: string): string {
    const base = String(overrideBaseUrl || this.baseUrl() || 'https://api.deepseek.com')
      .trim()
      .replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(base)) return base;
    if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
  }

  /** 智能补全 /models 端点。 */
  resolveModelsEndpoint(overrideBaseUrl?: string): string {
    const base = String(overrideBaseUrl || this.baseUrl() || 'https://api.deepseek.com')
      .trim()
      .replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(base)) return base.replace(/\/chat\/completions$/i, '/models');
    if (/\/models$/i.test(base)) return base;
    if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/models`;
    return `${base}/v1/models`;
  }

  private readStoredKey(): string {
    try {
      const row = this.store.get('SELECT value FROM settings WHERE key = ?', SETTING_KEY);
      const raw = row && typeof row.value === 'string' ? row.value : '';
      if (!raw) return '';
      if (raw.startsWith(ENV_ENC_PREFIX)) {
        if (!safeStorage.isEncryptionAvailable()) {
          this.logger.warn('当前系统 safeStorage 不可用，无法解密已保存的 DeepSeek API Key');
          return '';
        }
        const buf = Buffer.from(raw.slice(ENV_ENC_PREFIX.length), 'base64');
        return safeStorage.decryptString(buf).trim();
      }
      if (raw.startsWith(ENV_PLAIN_PREFIX)) {
        return raw.slice(ENV_PLAIN_PREFIX.length).trim();
      }
      return raw.trim();
    } catch (error) {
      this.logger.warn('读取 DeepSeek API Key 失败：', error instanceof Error ? error.message : String(error));
      return '';
    }
  }

  private resolveKey(): { key: string; source: 'storage' | 'env' | 'none' } {
    const stored = this.readStoredKey();
    if (stored) return { key: stored, source: 'storage' };
    const envKey = String(process.env.DEEPSEEK_API_KEY || '').trim();
    if (envKey) return { key: envKey, source: 'env' };
    return { key: '', source: 'none' };
  }

  hasApiKey(): boolean {
    return Boolean(this.resolveKey().key);
  }

  available(): boolean {
    return this.hasApiKey();
  }

  getApiKeyStatus(): DeepSeekKeyStatus {
    const { key, source } = this.resolveKey();
    return {
      configured: Boolean(key),
      source,
      masked: maskKey(key),
      encryptionAvailable: safeStorage.isEncryptionAvailable()
    };
  }

  saveApiKey(apiKey: string): DeepSeekKeyStatus {
    const cleaned = String(apiKey || '').trim();
    if (!cleaned) {
      throw new Error('API Key 不能为空');
    }
    const encoded = safeStorage.isEncryptionAvailable()
      ? `${ENV_ENC_PREFIX}${safeStorage.encryptString(cleaned).toString('base64')}`
      : `${ENV_PLAIN_PREFIX}${cleaned}`;
    this.store.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      SETTING_KEY,
      encoded
    );
    this.logger.info('已更新 DeepSeek API Key');
    return this.getApiKeyStatus();
  }

  clearApiKey(): DeepSeekKeyStatus {
    this.store.run('DELETE FROM settings WHERE key = ?', SETTING_KEY);
    this.logger.info('已清除本地保存的 DeepSeek API Key');
    return this.getApiKeyStatus();
  }

  /** 选择实际发送给 DeepSeek API 的模型与 token 上限。 */
  private resolveRequestModel(request: DeepSeekCompleteRequest): { model: string; maxTokens: number } {
    let model = String(request.model || this.route().model).trim() || 'deepseek-chat';
    // 任务清单等长输出明确要求不推理时，自动使用 deepseek-chat 避免推理耗尽预算
    if (request.reasoningEffort === 'none' && model === 'deepseek-reasoner') {
      model = 'deepseek-chat';
    }
    const requestedMax = Number(request.maxTokens) || 4000;
    const cap = model === 'deepseek-reasoner' ? 16000 : 8192;
    return {
      model,
      maxTokens: Math.min(Math.max(requestedMax, 64), cap)
    };
  }

  async complete(request: DeepSeekCompleteRequest): Promise<string> {
    const key = request.apiKey ? String(request.apiKey).trim() : this.resolveKey().key;
    if (!key) {
      throw new Error('尚未配置 DeepSeek API Key，请先在「设置」中填写并保存');
    }

    const { model, maxTokens } = this.resolveRequestModel(request);
    const messages: Array<{ role: string; content: string }> = [];
    if (request.system && String(request.system).trim()) {
      messages.push({ role: 'system', content: String(request.system).trim() });
    }
    messages.push({ role: 'user', content: String(request.prompt || '') });

    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: maxTokens,
      stream: false
    };
    if (typeof request.temperature === 'number' && model !== 'deepseek-reasoner') {
      body.temperature = request.temperature;
    }

    const timeoutMs = Number(request.timeoutMs) || 120000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) controller.abort();
      else request.signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const endpoint = this.resolveEndpoint(request.baseUrl);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      const rawText = await response.text();
      if (!response.ok) {
        let detail = rawText.slice(0, 240);
        try {
          const parsed = JSON.parse(rawText);
          if (parsed?.error?.message) detail = String(parsed.error.message);
        } catch {
          /* keep raw slice */
        }
        if (response.status === 401) throw new Error(`API Key 鉴权失败（401，${endpoint}，模型 ${model}）：${detail}`);
        if (response.status === 402) throw new Error(`账号余额不足（402，${endpoint}）：${detail}`);
        if (response.status === 429) throw new Error(`请求触发限流（429，${endpoint}）：${detail}`);
        throw new Error(`接口请求失败（HTTP ${response.status}，${endpoint}，模型 ${model}）：${detail}`);
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        throw new Error(`DeepSeek 返回非 JSON 响应：${rawText.slice(0, 200)}`);
      }

      const choices = Array.isArray(payload.choices) ? payload.choices : [];
      const first = (choices[0] || {}) as {
        message?: { content?: string; reasoning_content?: string };
        finish_reason?: string;
      };
      const text = String(first?.message?.content || '').trim();
      if (!text) {
        const reasoningLen = String(first?.message?.reasoning_content || '').length;
        throw new Error(`DeepSeek 返回空内容（finish_reason=${first?.finish_reason || 'unknown'}，推理 ${reasoningLen} 字）`);
      }
      return text;
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`DeepSeek 调用超时（${Math.round(timeoutMs / 1000)} 秒未完成）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (request.signal) request.signal.removeEventListener('abort', onAbort);
    }
  }

  async completeJson(request: DeepSeekCompleteRequest): Promise<unknown> {
    const raw = await this.complete({
      ...request,
      system: `${request.system || ''}\n只输出 JSON，不要输出解释、不要使用 Markdown 代码块。`.trim()
    });
    return parseJsonLoosely(raw);
  }

  async listRemoteModels(options?: { baseUrl?: string; apiKey?: string }): Promise<{ models: string[]; endpoint: string }> {
    const key = options?.apiKey ? String(options.apiKey).trim() : this.resolveKey().key;
    if (!key) {
      throw new Error('尚未配置 API Key，请先填写后再拉取模型列表');
    }
    const endpoint = this.resolveModelsEndpoint(options?.baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}` },
        signal: controller.signal
      });
      const rawText = await response.text();
      if (!response.ok) {
        let detail = rawText.slice(0, 200);
        try {
          const parsed = JSON.parse(rawText);
          if (parsed?.error?.message) detail = String(parsed.error.message);
        } catch {
          /* ignore */
        }
        throw new Error(`拉取模型列表失败（HTTP ${response.status}，${endpoint}）：${detail}`);
      }
      const payload = JSON.parse(rawText) as { data?: Array<{ id?: string }> };
      const list = Array.isArray(payload?.data)
        ? [...new Set(payload.data.map((m) => String(m?.id || '').trim()).filter(Boolean))].sort()
        : [];
      return { models: list, endpoint };
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`拉取模型列表超时（${endpoint}）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async probe(options?: string | { prompt?: string; baseUrl?: string; model?: string; apiKey?: string }) {
    const opts = typeof options === 'string' ? { prompt: options } : (options || {});
    const selection = this.selection();
    const hasKey = Boolean(opts.apiKey && String(opts.apiKey).trim()) || this.hasApiKey();
    if (!hasKey) {
      return { ok: false, selection, error: '尚未配置 DeepSeek API Key' };
    }
    const endpoint = this.resolveEndpoint(opts.baseUrl);
    const startedAt = Date.now();
    const text = await this.complete({
      prompt: String(opts.prompt || '只回复两个字：收到'),
      maxTokens: 64,
      reasoningEffort: 'none',
      timeoutMs: 25000,
      baseUrl: opts.baseUrl,
      model: opts.model,
      apiKey: opts.apiKey
    });
    return {
      ok: true,
      selection: {
        ...selection,
        model: opts.model || selection.model
      },
      endpoint,
      latencyMs: Date.now() - startedAt,
      reply: text
    };
  }
}
