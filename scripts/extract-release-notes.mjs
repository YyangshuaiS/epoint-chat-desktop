/**
 * 从 CHANGELOG.md 提取指定版本（如 v0.2.0）的功能更新说明，写入目标文件供 GitHub Release 使用。
 * 用法：node scripts/extract-release-notes.mjs <tag> <output-file>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const tag = String(process.argv[2] || '').trim();
const outFile = String(process.argv[3] || 'release-notes.md').trim();
if (!tag) {
  console.error('Usage: node scripts/extract-release-notes.mjs <tag> [output-file]');
  process.exit(1);
}

let notes = '';
if (existsSync('CHANGELOG.md')) {
  const content = readFileSync('CHANGELOG.md', 'utf8').replace(/\r\n/g, '\n');
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lines = content.split('\n');
  const headerRe = new RegExp(`^##\\s+${escaped}(?:\\s+.*)?$`);
  const start = lines.findIndex((line) => headerRe.test(line.trim()));
  if (start >= 0) {
    const body = [];
    for (let i = start + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i])) break;
      body.push(lines[i]);
    }
    notes = body.join('\n').trim();
  }
}

if (!notes) {
  const res = spawnSync('git', ['tag', '-l', '--format=%(contents)', tag], { encoding: 'utf8' });
  notes = String(res.stdout || '').trim();
}

if (!notes) {
  notes = `Release ${tag}`;
}

writeFileSync(outFile, notes + '\n', 'utf8');
console.log(`=== Extracted release notes for ${tag} (${notes.length} chars) ===\n${notes}`);
