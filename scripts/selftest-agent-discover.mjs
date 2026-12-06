/**
 * Agent 发现自检：用临时 HOME 模拟 Claude/Codex/Gemini/Cursor 配置，验证
 * 检测、MCP 解析、脱敏、预览路径限制、自定义 Agent。
 *
 * 运行：node scripts/selftest-agent-discover.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scanAgents, readAgentFile, redactText, parseCodexToml } from '../core/agents/discover.js';

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)}`}`);
}

const home = mkdtempSync(join(tmpdir(), 'epcp-home-'));
const w = (rel, text) => {
  const full = join(home, rel);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, text);
};

w('.claude/CLAUDE.md', '# 全局约定\n');
w('.claude/settings.json', JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'sk-secret-123456789' }, model: 'opus' }));
w('.claude/skills/a/SKILL.md', 'x');
w('.claude.json', JSON.stringify({
  oauthAccount: { emailAddress: 'a@b.c' },
  mcpServers: { codegraph: { command: 'npx', args: ['-y', 'codegraph', '--api-key=SECRETVALUE'], env: { TOKEN: 'abc' } } },
  projects: { 'D:/p': { mcpServers: { demo: { type: 'http', url: 'https://x/mcp?token=zzz', headers: { Authorization: 'Bearer q' } } } } }
}));
w('.codex/AGENTS.md', '# codex\n');
w('.codex/config.toml', [
  'model = "gpt"',
  '[mcp_servers.dbhub]',
  'command = "npx"',
  'args = ["-y", "dbhub", "--dsn=postgres://u:pw@h/db"]',
  '[mcp_servers.dbhub.env]',
  'PASSWORD = "hunter2"',
  '[other]',
  'api_key = "sk-abcdefghijk"'
].join('\n'));
w('.cursor/mcp.json', JSON.stringify({ mcpServers: { figma: { url: 'https://f/mcp' } } }));

const custom = join(home, 'myagent');
mkdirSync(custom, { recursive: true });
writeFileSync(join(custom, 'RULES.md'), 'r');
writeFileSync(join(home, 'outside.md'), 'secret outside');

const agents = scanAgents({ home, env: { PATH: '' }, customAgents: [{ id: 'mine', name: '我的Agent', dir: custom, files: ['RULES.md', '../outside.md'] }] });
const by = (id) => agents.find((a) => a.id === id);

check('检测到 Claude Code', by('claude-code').detected, true);
check('检测到 Codex', by('codex').detected, true);
check('未安装的 Gemini 不算检测到', by('gemini').detected, false);
check('Claude 指令文件被列出', by('claude-code').files.some((f) => f.label === 'CLAUDE.md'), true);
check('skills 目录计数', by('claude-code').subdirs.find((d) => d.name === 'skills').entries, 1);
check('Claude MCP：全局 + 项目级', by('claude-code').mcpServers.map((s) => s.name).sort(), ['codegraph', 'demo']);
check('Codex MCP 解析', by('codex').mcpServers.map((s) => s.name), ['dbhub']);
check('Cursor MCP 解析', by('cursor').mcpServers.map((s) => s.name), ['figma']);
const cg = by('claude-code').mcpServers.find((s) => s.name === 'codegraph');
check('MCP env 只暴露键名', cg.envKeys, ['TOKEN']);
check('MCP 参数里的密钥被脱敏', cg.args.join(' ').includes('SECRETVALUE'), false);
const demo = by('claude-code').mcpServers.find((s) => s.name === 'demo');
check('MCP URL 查询里的 token 被脱敏', demo.url.includes('zzz'), false);
check('MCP headers 只暴露键名', demo.headerKeys, ['Authorization']);
const dbhub = by('codex').mcpServers[0];
check('TOML 子表密钥不外泄', JSON.stringify(dbhub).includes('hunter2'), false);
check('自定义 Agent 被检测', by('mine').detected, true);
check('自定义 Agent 禁止越界文件', by('mine').files.map((f) => f.label), ['RULES.md']);

// 脱敏
const redacted = redactText('{"apiKey":"sk-live-abcdefghij","name":"ok"}\nPASSWORD = "p"\ntoken sk-zzzzzzzzzzzz');
check('JSON 密钥字段脱敏', redacted.includes('sk-live'), false);
check('非敏感字段保留', redacted.includes('"name":"ok"'), true);
check('TOML 密钥脱敏', redacted.includes('PASSWORD = "***"'), true);
check('裸 sk- 令牌脱敏', redacted.includes('sk-zzzzzzzzzzzz'), false);
check('TOML 解析忽略无关表', parseCodexToml('[other]\nx = 1').length, 0);

// 预览
const opts = { home, env: { PATH: '' }, customAgents: [{ id: 'mine', name: 'm', dir: custom, files: ['RULES.md'] }] };
check('可预览已发现文件', readAgentFile(join(home, '.claude/CLAUDE.md'), opts).content, '# 全局约定\n');
check('settings 预览已脱敏', readAgentFile(join(home, '.claude/settings.json'), opts).content.includes('sk-secret'), false);
const tryRead = (path) => {
  try {
    readAgentFile(path, opts);
    return 'ok';
  } catch (error) {
    return 'blocked';
  }
};
check('不在范围内的文件被拒绝', tryRead(join(home, 'outside.md')), 'blocked');
check('相对路径被拒绝', tryRead('../etc/passwd'), 'blocked');
check('.claude.json 不提供预览', tryRead(join(home, '.claude.json')), 'blocked');
check('skills 下文件可预览', tryRead(join(home, '.claude/skills/a/SKILL.md')), 'ok');

try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nagent-discover selftest passed');
