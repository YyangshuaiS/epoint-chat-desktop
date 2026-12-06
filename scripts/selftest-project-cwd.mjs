/**
 * Agent 启动目录检测自检：自身/向上/向下/歧义/回落、手动覆盖、claudeMdPath 解析、项目默认为空。
 *
 * 运行：node scripts/selftest-project-cwd.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detectAgentCwd, resolveAgentCwd, claudeMdPathOf, validateAgentCwd } from '../core/agents/project-cwd.js';
import { DEFAULT_PROJECTS, resolveConfig, applyConfigPatch, writableModulesOf } from '../core/config.js';

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)}`}`);
}

const root = mkdtempSync(join(tmpdir(), 'epcp-cwd-'));
const touch = (...parts) => {
  const file = join(root, ...parts);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '# x\n');
};
const mk = (...parts) => mkdirSync(join(root, ...parts), { recursive: true });

// 默认无任何内置项目
check('默认项目为空', DEFAULT_PROJECTS, []);
check('resolveConfig 默认无项目', resolveConfig({}).projects, []);

// 1) 自身
touch('self', 'CLAUDE.md');
let d = detectAgentCwd(join(root, 'self'));
check('自身有 CLAUDE.md', [d.source, d.hasClaudeMd, d.path], ['self', true, join(root, 'self')]);

// 2) 向上
touch('up', 'CLAUDE.md');
mk('up', 'module', 'sub');
d = detectAgentCwd(join(root, 'up', 'module', 'sub'));
check('向上找到父级 CLAUDE.md', [d.source, d.path], ['ancestor', join(root, 'up')]);

// 2b) git 根自身没有标记时不再向上越界
touch('outer', 'CLAUDE.md');
mk('outer', 'repo', '.git');
d = detectAgentCwd(join(root, 'outer', 'repo'));
check('git 根不向上越界', d.source !== 'ancestor', true);

// 3) 向下：单个命中
mk('down');
touch('down', 'proj', 'CLAUDE.md');
d = detectAgentCwd(join(root, 'down'));
check('向下找到唯一命中', [d.source, d.path], ['descendant', join(root, 'down', 'proj')]);

// 3b) 歧义：多个候选不自动猜
mk('multi');
touch('multi', 'a', 'CLAUDE.md');
touch('multi', 'b', 'AGENTS.md');
d = detectAgentCwd(join(root, 'multi'));
check('多候选标记歧义', [d.source, d.candidates.length], ['ambiguous', 2]);
check('歧义时回落所选目录', d.path, join(root, 'multi'));

// 4) 回落与不存在
mk('empty');
d = detectAgentCwd(join(root, 'empty'));
check('无配置回落所选目录', [d.source, d.path], ['none', join(root, 'empty')]);
d = detectAgentCwd(join(root, 'nope'));
check('不存在目录', [d.ok, d.source], [false, 'missing']);
check('空输入', detectAgentCwd('').ok, false);

// 手动覆盖与优先级
const auto = { repoProject: join(root, 'up', 'module', 'sub') };
check('自动模式取检测值', resolveAgentCwd(auto).path, join(root, 'up'));
const manual = { ...auto, agentCwdMode: 'manual', agentCwd: join(root, 'self') };
check('手动模式优先', [resolveAgentCwd(manual).mode, resolveAgentCwd(manual).path], ['manual', join(root, 'self')]);
check('手动但为空仍走自动', resolveAgentCwd({ ...auto, agentCwdMode: 'manual', agentCwd: '' }).path, join(root, 'up'));

// claudeMdPath
check('claudeMdPath 取启动目录', claudeMdPathOf(auto), join(root, 'up', 'CLAUDE.md'));
check('显式 claudeMdPath 优先', claudeMdPathOf({ ...auto, claudeMdPath: 'X:/c.md' }), 'X:/c.md');

// 校验
check('校验通过', validateAgentCwd(manual).ok, true);
check('校验缺目录', validateAgentCwd({ repoProject: '' }).ok, false);
check('校验目录不存在', validateAgentCwd({ repoProject: join(root, 'nope') }).ok, false);

// 配置归一化
const config = resolveConfig({});
const res = applyConfigPatch(config, {
  projects: [
    { id: 'p1', name: 'P1', repoProject: join(root, 'self'), agentCwdMode: 'manual', agentCwd: join(root, 'up'), writableModules: ['m1', ' '] },
    { id: 'p2', name: 'P2', agentCwdMode: 'manual', agentCwd: '' }
  ]
});
check('项目写入成功', res.errors, []);
check('手动模式保留 agentCwd', [config.projects[0].agentCwdMode, config.projects[0].agentCwd], ['manual', join(root, 'up')]);
check('手动但空退回自动', config.projects[1].agentCwdMode, 'auto');
check('writableModules 过滤空白', writableModulesOf(config.projects[0]), ['m1']);
check('未配置 writableModules 默认只读', writableModulesOf(config.projects[1]), []);

rmSync(root, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nproject-cwd selftest passed');
