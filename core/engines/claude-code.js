/**
 * Claude Code 无头引擎适配器。
 *
 * 在项目配置的「Agent 启动目录」下以 `claude -p` 启动，原生加载该目录的
 * CLAUDE.md / .claude / .mcp.json 以及用户级配置，等同于用户平时的使用方式。
 *
 * 安全约束（排查阶段强制只读）：
 *   - 显式 --disallowedTools 写类工具（Edit/Write/MultiEdit/NotebookEdit/WebFetch/WebSearch，默认也含 Bash）；
 *   - --allowedTools 只放行 Read/Grep/Glob 与用户在设置里白名单的 MCP/命令；
 *   - 提示词通过 stdin 传入，不进命令行，避免 Windows 引号/长度问题与注入。
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { delimiter, join } from 'node:path';

const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch'];
const DEFAULT_ALLOWED = ['Read', 'Grep', 'Glob'];
const PROBE_CLAUDE_CACHE_MS = 300_000;
const claudeProbeCache = new Map();
const claudeProbeInflight = new Map();

export function clearClaudeProbeCache() {
  claudeProbeCache.clear();
  claudeProbeInflight.clear();
}

/** 在 PATH 中查找可执行文件（Windows 优先 .exe / .cmd）。 */
export function findExecutable(name, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, name + ext);
      if (existsSync(full)) return full;
    }
  }
  return '';
}

/** 解析要用的 claude 可执行文件：设置里手动填的优先，其次 PATH 自动探测。 */
export function resolveClaudePath(configured) {
  const manual = String(configured || '').trim();
  if (manual) return existsSync(manual) ? manual : '';
  return findExecutable('claude');
}

/** 检测 claude 是否可用及版本（同步，保留供 CLI 与旧调用点兼容）。 */
export function probeClaude(configured) {
  const path = resolveClaudePath(configured);
  if (!path) return { available: false, path: '', version: '', error: '未找到 claude 可执行文件（可在设置里指定路径）' };
  try {
    const built = buildCommand(path, ['--version'], []);
    const res = spawnSync(built.command, built.args, { ...built.options, encoding: 'utf8', timeout: 20000, windowsHide: true });
    const version = String(res.stdout || '').trim().split(/\r?\n/)[0] || '';
    if (res.status !== 0 && !version) {
      return { available: false, path, version: '', error: String(res.stderr || res.error || '无法运行 claude --version').slice(0, 200) };
    }
    return { available: true, path, version };
  } catch (error) {
    return { available: false, path, version: '', error: error instanceof Error ? error.message : String(error) };
  }
}

function killTreeAsync(child) {
  if (!child || child.killed || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 3000 }, (err) => {
        if (err) {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

/** 异步非阻塞检测 claude 是否可用及版本（带 5 分钟缓存、8 秒超时与单飞去重）。 */
export async function probeClaudeAsync(configured, { force = false, timeoutMs = 8000 } = {}) {
  const path = resolveClaudePath(configured);
  if (!path) {
    return { available: false, path: '', version: '', error: '未找到 claude 可执行文件（可在设置里指定路径）' };
  }
  if (!force) {
    const cached = claudeProbeCache.get(path);
    if (cached && Date.now() - cached.at < PROBE_CLAUDE_CACHE_MS) {
      return cached.result;
    }
    const existing = claudeProbeInflight.get(path);
    if (existing) return existing;
  }

  const runProbe = async () => {
    let built;
    try {
      built = buildCommand(path, ['--version'], []);
    } catch (error) {
      return { available: false, path, version: '', error: error instanceof Error ? error.message : String(error) };
    }
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      let child;
      try {
        child = spawn(built.command, built.args, {
          ...built.options,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        });
      } catch (error) {
        return done({ available: false, path, version: '', error: error instanceof Error ? error.message : String(error) });
      }

      const limitMs = Math.max(500, Number(timeoutMs) || 8000);
      const timer = setTimeout(() => {
        killTreeAsync(child);
        done({ available: false, path, version: '', error: `检测 claude --version 超时（${Math.round(limitMs / 1000)} 秒）` });
      }, limitMs);
      if (typeof timer.unref === 'function') timer.unref();

      if (child.stdout) {
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          if (stdout.length < 2000) stdout += chunk;
        });
      }
      if (child.stderr) {
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => {
          if (stderr.length < 2000) stderr += chunk;
        });
      }
      child.on('error', (error) => {
        done({ available: false, path, version: '', error: error instanceof Error ? error.message : String(error) });
      });
      child.on('close', (code) => {
        const version = String(stdout || '').trim().split(/\r?\n/)[0] || '';
        if (code !== 0 && !version) {
          return done({
            available: false,
            path,
            version: '',
            error: String(stderr || '无法运行 claude --version').slice(0, 200)
          });
        }
        done({ available: true, path, version });
      });
    });
  };

  const promise = runProbe()
    .then((result) => {
      claudeProbeCache.set(path, { at: Date.now(), result });
      return result;
    })
    .finally(() => {
      if (claudeProbeInflight.get(path) === promise) {
        claudeProbeInflight.delete(path);
      }
    });
  claudeProbeInflight.set(path, promise);
  return promise;
}

function assertSafeArg(value, label) {
  if (/["%\r\n\0]/.test(String(value))) throw new Error(`${label} 含有不允许的字符（引号/百分号/换行）：${value}`);
}

function sanitizeWinCmdArg(value) {
  const s = String(value);
  // 盘符根目录如 D:\ 改为 D:/，普通路径剥离尾随反斜杠，避免在 cmd 双引号里形成 \" 转义引号
  if (/^[a-zA-Z]:\\+$/.test(s)) return `${s.slice(0, 2)}/`;
  return s.replace(/\\+$/, '');
}

/** 拼出实际 spawn 参数；Windows 的 .cmd/.bat 需经 cmd.exe，且所有参数在此校验。 */
export function buildCommand(executable, args, prefixArgs = []) {
  const all = [...prefixArgs, ...args];
  for (const arg of all) assertSafeArg(arg, '启动参数');
  assertSafeArg(executable, 'claude 路径');
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const quoted = [executable, ...all].map((arg) => `"${sanitizeWinCmdArg(arg)}"`).join(' ');
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${quoted}"`],
      options: { windowsVerbatimArguments: true }
    };
  }
  return { command: executable, args: all, options: {} };
}

/** 工具白名单 → 允许列表 + 禁止列表（写类工具恒禁，Bash 仅在显式放行时才不禁）。 */
export function buildToolPolicy(allowedExtra) {
  const extra = (Array.isArray(allowedExtra) ? allowedExtra : String(allowedExtra || '').split(/[,，\n]+/))
    .map((item) => String(item).trim())
    .filter(Boolean);
  const allowed = [...new Set([...DEFAULT_ALLOWED, ...extra])];
  const allowsBash = allowed.some((tool) => /^Bash(\(|$)/.test(tool));
  const writeSet = new Set(WRITE_TOOLS);
  const disallowed = [...WRITE_TOOLS, ...(allowsBash ? [] : ['Bash'])].filter((tool) => !allowed.includes(tool));
  for (const tool of allowed) {
    if (writeSet.has(tool.replace(/\(.*$/, ''))) {
      // 用户试图放行写类工具：拒绝，保持只读
      throw new Error(`排查阶段不允许放行写类工具：${tool}`);
    }
  }
  return { allowed, disallowed };
}

/** 构造 claude 参数（不含提示词，提示词走 stdin）。 */
export function buildArgs({ allowedTools, addDirs = [], sessionId, resume, model, maxBudgetUsd }) {
  const policy = buildToolPolicy(allowedTools);
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  args.push('--allowedTools', policy.allowed.join(','));
  args.push('--disallowedTools', policy.disallowed.join(','));
  if (model) args.push('--model', String(model));
  const budget = Number(maxBudgetUsd);
  if (Number.isFinite(budget) && budget > 0) args.push('--max-budget-usd', String(budget));
  if (resume) args.push('--resume', String(resume));
  else args.push('--session-id', String(sessionId || randomUUID()));
  for (const dir of addDirs.filter(Boolean)) args.push('--add-dir', dir);
  return args;
}

/** 把一条 stream-json 事件转成给人看的阶段描述；无需展示返回 null。 */
export function describeEvent(event) {
  if (!event || typeof event !== 'object') return null;
  if (event.type === 'assistant' && event.message && Array.isArray(event.message.content)) {
    for (const block of event.message.content) {
      if (block && block.type === 'tool_use') return describeToolUse(block);
    }
  }
  return null;
}

function describeToolUse(block) {
  const name = String(block.name || '');
  const input = block.input && typeof block.input === 'object' ? block.input : {};
  const clip = (value) => String(value || '').slice(0, 80);
  if (name === 'Read') return { tool: name, detail: `读取 ${clip(input.file_path)}` };
  if (name === 'Grep') return { tool: name, detail: `搜索 ${clip(input.pattern)}` };
  if (name === 'Glob') return { tool: name, detail: `查找文件 ${clip(input.pattern)}` };
  if (name.startsWith('mcp__')) return { tool: name, detail: `调用 MCP：${name.replace(/^mcp__/, '')}` };
  return { tool: name, detail: `使用工具 ${name}` };
}

/** 逐行解析 stream-json（容错：忽略非 JSON 行）。 */
export function parseStreamLine(line) {
  const text = String(line || '').trim();
  if (!text || text[0] !== '{') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function killTree(child) {
  if (!child || child.killed || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      if (res.status !== 0) child.kill('SIGKILL');
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

/** 并发闸门：同一时刻最多 limit 个 claude 进程（支持 signal 取消排队）。 */
class Gate {
  constructor() {
    this.active = 0;
    this.waiters = [];
  }

  async acquire(limit, signal) {
    if (signal && signal.aborted) {
      throw new Error('排查已被取消');
    }
    while (this.active >= Math.max(1, limit)) {
      await new Promise((resolve, reject) => {
        const entry = {
          aborted: false,
          resolve: () => {
            if (signal && entry.onAbort) signal.removeEventListener('abort', entry.onAbort);
            resolve();
          },
          onAbort: null
        };
        if (signal) {
          entry.onAbort = () => {
            entry.aborted = true;
            const idx = this.waiters.indexOf(entry);
            if (idx >= 0) this.waiters.splice(idx, 1);
            reject(new Error('排查已被取消'));
          };
          if (signal.aborted) return entry.onAbort();
          signal.addEventListener('abort', entry.onAbort, { once: true });
        }
        this.waiters.push(entry);
      });
      if (signal && signal.aborted) {
        if (this.active < Math.max(1, limit) && this.waiters.length > 0) this._wakeNext();
        throw new Error('排查已被取消');
      }
    }
    this.active += 1;
  }

  /** 唤醒队首一个仍有效的等待者，避免被取消的 waiter 导致后续任务永久挂起。 */
  _wakeNext() {
    while (this.waiters.length > 0) {
      const next = this.waiters.shift();
      if (!next) return;
      if (next.aborted) continue;
      next.resolve();
      return;
    }
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    this._wakeNext();
  }
}
const gate = new Gate();

/**
 * 运行一次 Claude Code 排查。
 * @returns {Promise<{ text: string, sessionId: string, costUsd: number, turns: number, tools: string[] }>}
 */
export async function runClaudeCode(options) {
  const {
    prompt,
    cwd,
    claudePath,
    prefixArgs = [],
    allowedTools,
    addDirs = [],
    sessionId,
    resume,
    model,
    maxBudgetUsd,
    timeoutMs = 300000,
    concurrency = 1,
    signal,
    onEvent
  } = options;
  if (!claudePath) throw new Error('未找到 claude 可执行文件');
  if (!cwd || !existsSync(cwd)) throw new Error(`启动目录不存在：${cwd || '（空）'}`);
  if (signal && signal.aborted) throw new Error('排查已被取消');

  const args = buildArgs({ allowedTools, addDirs, sessionId, resume, model, maxBudgetUsd });
  const built = buildCommand(claudePath, args, prefixArgs);
  const usedSessionId = resume || args[args.indexOf('--session-id') + 1] || '';

  await gate.acquire(concurrency, signal);
  try {
    if (signal && signal.aborted) throw new Error('排查已被取消');
    return await new Promise((resolve, reject) => {
      const child = spawn(built.command, built.args, {
        cwd,
        env: process.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...built.options
      });
      let buffer = '';
      let stderr = '';
      let finished = false;
      let result = null;
      let lastAssistantText = '';
      const tools = [];
      let turns = 0;

      const finish = (error, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(value);
      };
      const timer = setTimeout(() => {
        killTree(child);
        finish(new Error(`Claude Code 排查超时（${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);
      const onAbort = () => {
        killTree(child);
        finish(new Error('排查已被取消'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const handleLine = (line) => {
        const event = parseStreamLine(line);
        if (!event) return;
        if (event.type === 'assistant') {
          turns += 1;
          const blocks = (event.message && event.message.content) || [];
          for (const block of blocks) {
            if (block && block.type === 'text' && block.text) lastAssistantText = String(block.text);
            if (block && block.type === 'tool_use') tools.push(String(block.name || ''));
          }
        }
        if (event.type === 'result') result = event;
        const described = describeEvent(event);
        if (described && onEvent) {
          try {
            onEvent(described);
          } catch {
            /* ignore listener errors */
          }
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          handleLine(buffer.slice(0, index));
          buffer = buffer.slice(index + 1);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-2000);
      });
      child.on('error', (error) => finish(error));
      child.on('close', (code) => {
        if (buffer.trim()) handleLine(buffer);
        if (result && !result.is_error) {
          return finish(null, {
            text: String(result.result || lastAssistantText || ''),
            sessionId: String(result.session_id || usedSessionId),
            costUsd: Number(result.total_cost_usd) || 0,
            turns: Number(result.num_turns) || turns,
            tools
          });
        }
        const reason = result && result.is_error
          ? String(result.result || result.subtype || 'Claude Code 返回错误')
          : stderr.trim() || `Claude Code 异常退出（code ${code}）`;
        finish(new Error(reason.slice(0, 400)));
      });

      child.stdin.on('error', () => undefined);
      child.stdin.end(String(prompt || ''), 'utf8');
    });
  } finally {
    gate.release();
  }
}
