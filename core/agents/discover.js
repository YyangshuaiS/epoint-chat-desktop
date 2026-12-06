/**
 * 本机 Agent（Claude Code / Codex / Gemini / Cursor / Antigravity …）自动检测与只读展示。
 *
 * 只读：不写任何文件；展示内容经过脱敏；读取文件只允许在已发现的白名单路径内。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep, isAbsolute } from 'node:path';
import { findExecutable } from '../engines/claude-code.js';

const MAX_PREVIEW = 64 * 1024;
const SECRET_KEY = /(api[_-]?key|token|secret|password|passwd|authorization|bearer|credential|access[_-]?key)/i;

/** 内置 Agent 描述表（数据驱动，新增 Agent 只需加一项）。dir 相对用户主目录。 */
export const AGENT_DESCRIPTORS = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    exec: 'claude',
    dir: '.claude',
    files: ['CLAUDE.md', 'settings.json', 'settings.local.json'],
    homeFiles: ['.claude.json'],
    subdirs: ['skills', 'agents', 'commands'],
    mcp: [{ file: '.claude.json', format: 'claude-json' }]
  },
  {
    id: 'codex',
    name: 'Codex',
    exec: 'codex',
    dir: '.codex',
    files: ['AGENTS.md', 'config.toml'],
    subdirs: ['prompts', 'skills'],
    mcp: [{ file: '.codex/config.toml', format: 'codex-toml' }]
  },
  {
    id: 'gemini',
    name: 'Gemini CLI / Antigravity',
    exec: 'gemini',
    dir: '.gemini',
    files: ['GEMINI.md', 'settings.json'],
    subdirs: ['antigravity/skills'],
    mcp: [
      { file: '.gemini/settings.json', format: 'mcpServers' },
      { file: '.gemini/antigravity/mcp_config.json', format: 'mcpServers' }
    ]
  },
  {
    id: 'cursor',
    name: 'Cursor',
    exec: 'cursor',
    dir: '.cursor',
    files: ['mcp.json', 'rules'],
    subdirs: ['rules'],
    mcp: [{ file: '.cursor/mcp.json', format: 'mcpServers' }]
  }
];

function stat(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function countEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.')).length;
  } catch {
    return 0;
  }
}

/** 文本脱敏：JSON / TOML / env 风格的 `key: value`、`key = "value"`、命令行 --api-key=xxx。 */
export function redactText(text) {
  return String(text)
    .replace(/("[^"\n]*"\s*:\s*)"([^"\n]*)"/g, (match, head, value) => {
      const key = /^"([^"]*)"/.exec(head);
      return key && SECRET_KEY.test(key[1]) ? `${head}"***"` : match;
    })
    .replace(/^(\s*[\w.-]*(?:key|token|secret|password|authorization)[\w.-]*\s*=\s*)(.+)$/gim, '$1"***"')
    .replace(/(--?[\w-]*(?:key|token|secret|password)[\w-]*[= ])(\S+)/gi, '$1***')
    .replace(/([?&][\w-]*(?:key|token|secret|password)[\w-]*=)[^&\s"']*/gi, '$1***')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,})/g, '***');
}

function maskObject(value, depth = 0) {
  if (depth > 4 || value == null) return value;
  if (Array.isArray(value)) return value.map((item) => maskObject(item, depth + 1)).slice(0, 50);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? '***' : maskObject(inner, depth + 1);
    }
    return out;
  }
  return typeof value === 'string' ? redactText(value) : value;
}

function summarizeServer(name, raw, source) {
  const server = raw && typeof raw === 'object' ? raw : {};
  const env = server.env && typeof server.env === 'object' ? Object.keys(server.env) : [];
  const headers = server.headers && typeof server.headers === 'object' ? Object.keys(server.headers) : [];
  return {
    name,
    source,
    type: String(server.type || (server.url ? 'http' : 'stdio')),
    command: server.command ? redactText(String(server.command)) : '',
    args: Array.isArray(server.args) ? server.args.map((arg) => redactText(String(arg))).slice(0, 12) : [],
    url: server.url ? redactText(String(server.url)) : '',
    envKeys: env,
    headerKeys: headers
  };
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** 极简 TOML 解析：只提取 [mcp_servers.NAME] 与其下的 command/args/url 字面量。 */
export function parseCodexToml(text) {
  const servers = [];
  let current = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    const section = /^\[mcp_servers\.("?)([^\]".]+)\1(?:\.(\w+))?\]$/.exec(line);
    if (section) {
      if (section[3]) {
        // [mcp_servers.x.env] 等子表：只记录键名，不读值
        current = servers.find((entry) => entry.name === section[2]) || null;
        if (current) current.__sub = section[3];
      } else {
        current = { name: section[2], raw: {}, __sub: '' };
        servers.push(current);
      }
      continue;
    }
    if (line.startsWith('[')) {
      current = null;
      continue;
    }
    if (!current || !line || line.startsWith('#')) continue;
    const kv = /^([\w-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    if (current.__sub) {
      (current.raw[current.__sub] = current.raw[current.__sub] || {})[kv[1]] = '***';
      continue;
    }
    if (kv[1] === 'command' || kv[1] === 'url') current.raw[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
    if (kv[1] === 'args') {
      current.raw.args = [...kv[2].matchAll(/"([^"]*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2]);
    }
  }
  return servers.map((entry) => ({ name: entry.name, raw: entry.raw }));
}

function readMcpServers(home, spec) {
  const path = join(home, spec.file);
  if (!existsSync(path)) return [];
  if (spec.format === 'codex-toml') {
    try {
      return parseCodexToml(readFileSync(path, 'utf8')).map((entry) => summarizeServer(entry.name, entry.raw, spec.file));
    } catch {
      return [];
    }
  }
  const json = readJson(path);
  if (!json) return [];
  const collect = (map, source) =>
    map && typeof map === 'object' ? Object.entries(map).map(([name, raw]) => summarizeServer(name, raw, source)) : [];
  const servers = collect(json.mcpServers, spec.file);
  if (spec.format === 'claude-json' && json.projects && typeof json.projects === 'object') {
    for (const [projectPath, entry] of Object.entries(json.projects)) {
      for (const server of collect(entry && entry.mcpServers, `${spec.file} → ${projectPath}`)) servers.push(server);
    }
  }
  return servers;
}

/** 扫描单个 Agent 描述。 */
export function scanAgent(descriptor, { home = homedir(), env = process.env } = {}) {
  const baseDir = join(home, descriptor.dir);
  const files = [];
  const consider = (path, label) => {
    const info = stat(path);
    if (info && info.isFile()) files.push({ path, label, size: info.size, mtime: info.mtimeMs, kind: 'file' });
    else if (info && info.isDirectory()) files.push({ path, label, size: 0, mtime: info.mtimeMs, kind: 'dir', entries: countEntries(path) });
  };
  for (const name of descriptor.files || []) consider(join(baseDir, name), name);
  for (const name of descriptor.homeFiles || []) consider(join(home, name), name);
  const subdirs = [];
  for (const name of descriptor.subdirs || []) {
    const path = join(baseDir, name);
    if (stat(path)) subdirs.push({ name, path, entries: countEntries(path) });
  }
  const executable = descriptor.exec ? findExecutable(descriptor.exec, env) : '';
  const mcpServers = (descriptor.mcp || []).flatMap((spec) => readMcpServers(home, spec));
  const detected = Boolean(executable) || stat(baseDir) !== null || files.length > 0;
  return {
    id: descriptor.id,
    name: descriptor.name,
    custom: false,
    detected,
    executable,
    configDir: stat(baseDir) ? baseDir : '',
    files,
    subdirs,
    mcpServers
  };
}

/** 自定义 Agent：用户指定目录 + 要展示的文件（相对目录，禁止越界）。 */
export function scanCustomAgent(custom) {
  const base = resolve(String(custom.dir || ''));
  const files = [];
  for (const name of custom.files || []) {
    const full = resolve(base, name);
    if (full !== base && !full.startsWith(base + sep)) continue;
    const info = stat(full);
    if (info && info.isFile()) files.push({ path: full, label: name, size: info.size, mtime: info.mtimeMs, kind: 'file' });
  }
  return {
    id: String(custom.id),
    name: String(custom.name || custom.id),
    custom: true,
    detected: stat(base) !== null,
    executable: '',
    configDir: stat(base) ? base : '',
    files,
    subdirs: [],
    mcpServers: []
  };
}

/** 扫描全部 Agent（内置 + 自定义）。 */
export function scanAgents({ home = homedir(), customAgents = [], env = process.env } = {}) {
  const agents = AGENT_DESCRIPTORS.map((descriptor) => scanAgent(descriptor, { home, env }));
  for (const custom of customAgents || []) agents.push(scanCustomAgent(custom));
  return agents;
}

/** 某路径是否属于已发现的白名单（文件本身或 skills/rules 等已发现目录下的 .md/.json/.toml）。 */
function isAllowedPath(agents, target) {
  const full = resolve(target);
  for (const agent of agents) {
    for (const file of agent.files) {
      if (file.kind === 'file' && resolve(file.path) === full) return true;
      if (file.kind === 'dir' && full.startsWith(resolve(file.path) + sep)) return true;
    }
    for (const dir of agent.subdirs) {
      if (full.startsWith(resolve(dir.path) + sep)) return true;
    }
  }
  return false;
}

/** 只读预览：路径必须在已发现范围内，结果脱敏并截断。 */
export function readAgentFile(target, scanOptions = {}) {
  const path = String(target || '').trim();
  if (!path || !isAbsolute(path)) throw new Error('路径无效');
  const agents = scanAgents(scanOptions);
  if (!isAllowedPath(agents, path)) throw new Error('该文件不在已发现的 Agent 配置范围内');
  if (/(^|[\\/])\.claude\.json$/i.test(path)) throw new Error('该文件含账号与会话信息，不提供预览（MCP 列表见卡片）');
  const info = stat(path);
  if (!info || !info.isFile()) throw new Error('不是可读取的文件');
  if (!/\.(md|markdown|json|toml|txt|yaml|yml|mdc)$/i.test(path) && !/(^|[\\/])\.?(cursorrules)$/i.test(path)) {
    throw new Error('仅支持预览文本类配置文件');
  }
  const raw = readFileSync(path, 'utf8');
  const truncated = raw.length > MAX_PREVIEW;
  return {
    path,
    size: info.size,
    truncated,
    content: redactText(truncated ? raw.slice(0, MAX_PREVIEW) : raw)
  };
}

export { maskObject };
