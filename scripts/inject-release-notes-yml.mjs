/**
 * 将发版更新说明（release-notes.md）安全注入 electron-builder 生成的 dist/latest.yml，
 * 让在线更新弹窗无需调用 GitHub API 即可直接展示中文发版描述。
 *
 * 用法：node scripts/inject-release-notes-yml.mjs [latest-yml-path] [release-notes-path]
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { injectReleaseNotesIntoLatestYml } from '../core/updater/policy.js';

const ymlPath = String(process.argv[2] || 'dist/latest.yml').trim();
const notesPath = String(process.argv[3] || 'release-notes.md').trim();

if (!existsSync(ymlPath)) {
  console.error(`[inject-release-notes] 未找到 ${ymlPath}`);
  process.exit(1);
}

const ymlContent = readFileSync(ymlPath, 'utf8');
const notesContent = existsSync(notesPath) ? readFileSync(notesPath, 'utf8') : '';

if (!notesContent.trim()) {
  console.log(`[inject-release-notes] ${notesPath} 为空或不存在，保留原始 ${ymlPath}`);
  process.exit(0);
}

const nextYml = injectReleaseNotesIntoLatestYml(ymlContent, notesContent);

// 若环境中存在 electron-updater 依赖的 js-yaml，顺带做一次真实 YAML 解析防呆校验
try {
  const updaterDir = realpathSync(join(import.meta.dirname, '..', 'node_modules', 'electron-updater'));
  const yaml = createRequire(join(updaterDir, 'package.json'))('js-yaml');
  const parsed = yaml.load(nextYml);
  if (!parsed || typeof parsed !== 'object' || !parsed.version || !parsed.path) {
    throw new Error('注入后的 latest.yml 缺少必要字段（version/path）');
  }
} catch (err) {
  if (err && err.code !== 'ENOENT' && err.code !== 'MODULE_NOT_FOUND') {
    console.error(`[inject-release-notes] YAML 校验失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

writeFileSync(ymlPath, nextYml, 'utf8');
console.log(`[inject-release-notes] 已将发版说明（${notesContent.trim().length} 字符）注入 ${ymlPath}`);
