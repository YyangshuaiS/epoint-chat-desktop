/**
 * 独立 DeepSeek / OpenAI 兼容 API Provider（支持主模型 + 备选模型自动故障转移）。
 *
 * 兼容 core/engine/llm.js 的 LlmHelper 接口（route / selection / available / complete / completeJson），
 * 使得 ItemEngine / CaseRunner / Investigator / ReportEngine / DigestEngine / OaService 无需修改即可调用。
 *
 * - 主模型 API Key：SQLite settings.deepseekApiKeyEnc（Electron safeStorage 加密），兜底环境变量 DEEPSEEK_API_KEY
 * - 备选模型 API Key：SQLite settings.deepseekFallbackApiKeyEnc（Electron safeStorage 加密），兜底 DEEPSEEK_FALLBACK_API_KEY
 * - 故障转移：开启 llmFallbackEnabled 且备选地址/模型/Key 齐备时，主模型连接失败、超时或异常自动切至备选模型；
 *   若主模型为网络/超时/5xx 不可用，进入 2 分钟快速熔断窗口直连备选，窗口过后自动探测主模型恢复。
 */
import { safeStorage } from 'electron';
import { parseJsonLoosely } from '../../core/engine/llm.js';

const SETTING_KEY_PRIMARY = 'deepseekApiKeyEnc';
const SETTING_KEY_FALLBACK = 'deepseekFallbackApiKeyEnc';
const ENV_PLAIN_PREFIX = 'plain:';
const ENV_ENC_PREFIX = 'enc:';

/** 主模型遇到网络不通/超时/5xx 后的快速跳过冷却时间（毫秒），避免每次调用都重复等 20s 超时。 */
const PRIMARY_COOLDOWN_MS = 2 * 60 * 1000;

export type LlmTarget = 'primary' | 'fallback';

export interface DeepSeekKeyStatus {
  configured: boolean;
  source: 'storage' | 'env' | 'none';
  masked: string;
  encryptionAvailable: boolean;
}

export interface LlmFailoverState {
  enabled: boolean;
  ready: boolean;
  activeRoute: LlmTarget;
  primaryCooldownUntil: number;
  primaryLastError: string;
  fallbackBaseUrl: string;
  fallbackModel: string;
}

export interface DeepSeekStatusPayload extends DeepSeekKeyStatus {
  fallback: DeepSeekKeyStatus;
  failover: LlmFailoverState;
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
  /** 显式指定目标时仅调用该目标（用于测试连通），不做静默故障转移。 */
  target?: LlmTarget;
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

function isConnectivityOrServerError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || '');
  return /fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ECONNRESET|socket|超时|HTTP 5\d\d/i.test(msg);
}

export class DeepSeekLlm {
  private store: StoreLike;
  private logger: LoggerLike;
  private config: Record<string, unknown>;
  private activeRoute: LlmTarget = 'primary';
  private primaryCooldownUntil = 0;
  private primaryLastError = '';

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

  route(target: LlmTarget = 'primary') {
    if (target === 'fallback') {
      return {
        provider: 'deepseek-fallback',
        model: String(this.config.llmFallbackModel || '').trim(),
        effort: String(this.config.llmFallbackReasoningEffort || 'low')
      };
    }
    const model = String(this.config.llmModel || 'deepseek-chat').trim() || 'deepseek-chat';
    return {
      provider: 'deepseek',
      model,
      effort: String(this.config.llmReasoningEffort || 'low')
    };
  }

  selection() {
    const useFallback = this.activeRoute === 'fallback' && this.isFallbackReady();
    const route = this.route(useFallback ? 'fallback' : 'primary');
    return {
      provider: route.provider,
      model: route.model || this.route('primary').model,
      reasoningEffort: route.effort,
      pinned: true
    };
  }

  private baseUrl(target: LlmTarget = 'primary'): string {
    if (target === 'fallback') {
      return String(this.config.llmFallbackBaseUrl || '').trim().replace(/\/+$/, '');
    }
    const raw = String(this.config.llmBaseUrl || 'https://api.deepseek.com').trim();
    return (raw || 'https://api.deepseek.com').replace(/\/+$/, '');
  }

  /** 智能补全兼容 OpenAI 格式的 chat/completions 完整端点，避免重复拼 /v1 或遗漏版本号。 */
  resolveEndpoint(overrideBaseUrl?: string, target: LlmTarget = 'primary'): string {
    const fallbackDefault = target === 'fallback' ? '' : 'https://api.deepseek.com';
    const base = String(overrideBaseUrl || this.baseUrl(target) || fallbackDefault)
      .trim()
      .replace(/\/+$/, '');
    if (!base) {
      throw new Error(target === 'fallback' ? '尚未配置备选模型 API 地址' : '尚未配置主模型 API 地址');
    }
    if (/\/chat\/completions$/i.test(base)) return base;
    if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
  }

  /** 智能补全 /models 端点。 */
  resolveModelsEndpoint(overrideBaseUrl?: string, target: LlmTarget = 'primary'): string {
    const fallbackDefault = target === 'fallback' ? '' : 'https://api.deepseek.com';
    const base = String(overrideBaseUrl || this.baseUrl(target) || fallbackDefault)
      .trim()
      .replace(/\/+$/, '');
    if (!base) {
      throw new Error(target === 'fallback' ? '尚未配置备选模型 API 地址' : '尚未配置主模型 API 地址');
    }
    if (/\/chat\/completions$/i.test(base)) return base.replace(/\/chat\/completions$/i, '/models');
    if (/\/models$/i.test(base)) return base;
    if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/models`;
    return `${base}/v1/models`;
  }

  private settingKeyOf(target: LlmTarget): string {
    return target === 'fallback' ? SETTING_KEY_FALLBACK : SETTING_KEY_PRIMARY;
  }

  private readStoredKey(target: LlmTarget = 'primary'): string {
    try {
      const row = this.store.get('SELECT value FROM settings WHERE key = ?', this.settingKeyOf(target));
      const raw = row && typeof row.value === 'string' ? row.value : '';
      if (!raw) return '';
      if (raw.startsWith(ENV_ENC_PREFIX)) {
        if (!safeStorage.isEncryptionAvailable()) {
          this.logger.warn(`当前系统 safeStorage 不可用，无法解密已保存的${target === 'fallback' ? '备选' : ''} API Key`);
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
      this.logger.warn(
        `读取${target === 'fallback' ? '备选' : '主'} API Key 失败：`,
        error instanceof Error ? error.message : String(error)
      );
      return '';
    }
  }

  private resolveKey(target: LlmTarget = 'primary'): { key: string; source: 'storage' | 'env' | 'none' } {
    const stored = this.readStoredKey(target);
    if (stored) return { key: stored, source: 'storage' };
    const envName = target === 'fallback' ? 'DEEPSEEK_FALLBACK_API_KEY' : 'DEEPSEEK_API_KEY';
    const envKey = String(process.env[envName] || '').trim();
    if (envKey) return { key: envKey, source: 'env' };
    return { key: '', source: 'none' };
  }

  hasApiKey(target: LlmTarget = 'primary'): boolean {
    return Boolean(this.resolveKey(target).key);
  }

  /** 备选模型是否已启用且地址、模型名、API Key 全部就绪。 */
  isFallbackReady(): boolean {
    return Boolean(
      this.config.llmFallbackEnabled === true &&
        this.baseUrl('fallback') &&
        this.route('fallback').model &&
        this.hasApiKey('fallback')
    );
  }

  available(): boolean {
    return this.hasApiKey('primary') || this.isFallbackReady();
  }

  private singleKeyStatus(target: LlmTarget): DeepSeekKeyStatus {
    const { key, source } = this.resolveKey(target);
    return {
      configured: Boolean(key),
      source,
      masked: maskKey(key),
      encryptionAvailable: safeStorage.isEncryptionAvailable()
    };
  }

  getFailoverState(): LlmFailoverState {
    const now = Date.now();
    const inCooldown = this.primaryCooldownUntil > now;
    return {
      enabled: this.config.llmFallbackEnabled === true,
      ready: this.isFallbackReady(),
      activeRoute: inCooldown && this.isFallbackReady() ? 'fallback' : this.activeRoute,
      primaryCooldownUntil: inCooldown ? this.primaryCooldownUntil : 0,
      primaryLastError: inCooldown ? this.primaryLastError : '',
      fallbackBaseUrl: this.baseUrl('fallback'),
      fallbackModel: this.route('fallback').model
    };
  }

  getApiKeyStatus(): DeepSeekStatusPayload {
    return {
      ...this.singleKeyStatus('primary'),
      fallback: this.singleKeyStatus('fallback'),
      failover: this.getFailoverState()
    };
  }

  saveApiKey(apiKey: string, target: LlmTarget = 'primary'): DeepSeekStatusPayload {
    const cleaned = String(apiKey || '').trim();
    if (!cleaned) {
      throw new Error('API Key 不能为空');
    }
    const encoded = safeStorage.isEncryptionAvailable()
      ? `${ENV_ENC_PREFIX}${safeStorage.encryptString(cleaned).toString('base64')}`
      : `${ENV_PLAIN_PREFIX}${cleaned}`;
    this.store.run(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      this.settingKeyOf(target),
      encoded
    );
    if (target === 'primary') {
      this.primaryCooldownUntil = 0;
      this.primaryLastError = '';
    }
    this.logger.info(`已更新${target === 'fallback' ? '备选模型' : '主模型'} API Key`);
    return this.getApiKeyStatus();
  }

  clearApiKey(target: LlmTarget = 'primary'): DeepSeekStatusPayload {
    this.store.run('DELETE FROM settings WHERE key = ?', this.settingKeyOf(target));
    if (target === 'fallback' && this.activeRoute === 'fallback') {
      this.activeRoute = 'primary';
    }
    this.logger.info(`已清除本地保存的${target === 'fallback' ? '备选模型' : '主模型'} API Key`);
    return this.getApiKeyStatus();
  }

  /** 选择实际发送给 API 的模型与 token 上限。 */
  private resolveRequestModel(
    request: DeepSeekCompleteRequest,
    target: LlmTarget
  ): { model: string; maxTokens: number } {
    const fallbackDefault = target === 'fallback' ? '' : 'deepseek-chat';
    let model = String(request.model || this.route(target).model || fallbackDefault).trim();
    if (!model) {
      throw new Error(target === 'fallback' ? '尚未配置备选模型名称' : '尚未配置主模型名称');
    }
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

  private async completeOnTarget(request: DeepSeekCompleteRequest, target: LlmTarget): Promise<string> {
    const key = request.apiKey ? String(request.apiKey).trim() : this.resolveKey(target).key;
    if (!key) {
      throw new Error(
        target === 'fallback'
          ? '尚未配置备选模型 API Key，请先在「设置」中填写并保存'
          : '尚未配置 DeepSeek API Key，请先在「设置」中填写并保存'
      );
    }

    const { model, maxTokens } = this.resolveRequestModel(request, target);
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
      const endpoint = this.resolveEndpoint(request.baseUrl, target);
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
        throw new Error(`模型返回非 JSON 响应：${rawText.slice(0, 200)}`);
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
      if (request.signal?.aborted) {
        throw new Error('模型请求已取消');
      }
      if (controller.signal.aborted) {
        throw new Error(`模型调用超时（${Math.round(timeoutMs / 1000)} 秒未完成）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (request.signal) request.signal.removeEventListener('abort', onAbort);
    }
  }

  async complete(request: DeepSeekCompleteRequest): Promise<string> {
    // 显式指定 target 或单次覆盖 baseUrl/apiKey（如测试连通）时不做静默故障转移
    if (request.target || request.baseUrl || request.apiKey) {
      const explicitTarget: LlmTarget = request.target || 'primary';
      const text = await this.completeOnTarget(request, explicitTarget);
      if (explicitTarget === 'primary' && !request.baseUrl && !request.apiKey) {
        this.primaryCooldownUntil = 0;
        this.primaryLastError = '';
        this.activeRoute = 'primary';
      }
      return text;
    }

    const fallbackReady = this.isFallbackReady();
    const now = Date.now();

    // 主模型未配置 Key 但备选已就绪，或主模型在短冷却期内 → 直接走备选模型
    if (fallbackReady && (!this.hasApiKey('primary') || this.primaryCooldownUntil > now)) {
      try {
        const text = await this.completeOnTarget(
          { ...request, model: undefined, baseUrl: undefined, apiKey: undefined },
          'fallback'
        );
        this.activeRoute = 'fallback';
        return text;
      } catch (fallbackError) {
        // 冷却期内备选也失败时解除主模型冷却，避免后续持续锁死在故障备选上
        if (this.primaryCooldownUntil > 0 && !request.signal?.aborted) {
          this.primaryCooldownUntil = 0;
        }
        throw fallbackError;
      }
    }

    try {
      const text = await this.completeOnTarget(request, 'primary');
      if (this.activeRoute === 'fallback') {
        this.logger.info(`主模型已恢复可用，切回主模型（${this.route('primary').model}）`);
      }
      this.activeRoute = 'primary';
      this.primaryCooldownUntil = 0;
      this.primaryLastError = '';
      return text;
    } catch (primaryError) {
      // 外部主动取消的请求不触发故障转移
      if (request.signal?.aborted) throw primaryError;
      if (!fallbackReady) throw primaryError;

      const primaryMsg = primaryError instanceof Error ? primaryError.message : String(primaryError);
      this.primaryLastError = primaryMsg;
      if (isConnectivityOrServerError(primaryError)) {
        this.primaryCooldownUntil = Date.now() + PRIMARY_COOLDOWN_MS;
      }
      const fbModel = this.route('fallback').model;
      const fbBase = this.baseUrl('fallback');
      this.logger.warn(`主模型调用失败（${primaryMsg}），自动切换至备选模型（${fbModel} @ ${fbBase}）`);

      try {
        const text = await this.completeOnTarget(
          { ...request, model: undefined, baseUrl: undefined, apiKey: undefined },
          'fallback'
        );
        this.activeRoute = 'fallback';
        return text;
      } catch (fallbackError) {
        // 主备模型同时故障时立即重置冷却状态，避免后续 2 分钟持续跳过主模型直打已故障备选
        this.primaryCooldownUntil = 0;
        const fallbackMsg = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        throw new Error(`主模型失败（${primaryMsg}）；备选模型也失败（${fallbackMsg}）`);
      }
    }
  }

  async completeJson(request: DeepSeekCompleteRequest): Promise<unknown> {
    const raw = await this.complete({
      ...request,
      system: `${request.system || ''}\n只输出 JSON，不要输出解释、不要使用 Markdown 代码块。`.trim()
    });
    return parseJsonLoosely(raw);
  }

  async listRemoteModels(options?: {
    baseUrl?: string;
    apiKey?: string;
    target?: LlmTarget;
  }): Promise<{ models: string[]; endpoint: string }> {
    const target: LlmTarget = options?.target === 'fallback' ? 'fallback' : 'primary';
    const key = options?.apiKey ? String(options.apiKey).trim() : this.resolveKey(target).key;
    if (!key) {
      throw new Error(`尚未配置${target === 'fallback' ? '备选模型' : ''} API Key，请先填写后再拉取模型列表`);
    }
    const endpoint = this.resolveModelsEndpoint(options?.baseUrl, target);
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

  async probe(
    options?:
      | string
      | { prompt?: string; baseUrl?: string; model?: string; apiKey?: string; target?: LlmTarget }
  ) {
    const opts = typeof options === 'string' ? { prompt: options } : (options || {});
    const target: LlmTarget = opts.target === 'fallback' ? 'fallback' : 'primary';
    const route = this.route(target);
    const hasKey = Boolean(opts.apiKey && String(opts.apiKey).trim()) || this.hasApiKey(target);
    if (!hasKey) {
      return {
        ok: false,
        target,
        selection: { provider: route.provider, model: opts.model || route.model, reasoningEffort: route.effort, pinned: true },
        error: target === 'fallback' ? '尚未配置备选模型 API Key' : '尚未配置 DeepSeek API Key'
      };
    }
    const endpoint = this.resolveEndpoint(opts.baseUrl, target);
    const startedAt = Date.now();
    const text = await this.complete({
      prompt: String(opts.prompt || '只回复两个字：收到'),
      maxTokens: 64,
      reasoningEffort: 'none',
      timeoutMs: 25000,
      baseUrl: opts.baseUrl,
      model: opts.model,
      apiKey: opts.apiKey,
      target
    });
    if (target === 'primary') {
      this.primaryCooldownUntil = 0;
      this.primaryLastError = '';
      this.activeRoute = 'primary';
    }
    return {
      ok: true,
      target,
      selection: {
        provider: route.provider,
        model: opts.model || route.model,
        reasoningEffort: route.effort,
        pinned: true
      },
      endpoint,
      latencyMs: Date.now() - startedAt,
      reply: text
    };
  }
}
