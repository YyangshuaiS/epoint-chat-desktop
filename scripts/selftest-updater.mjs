/**
 * 在线自动更新策略、发版说明注入与配置隔离自检。
 *
 * 运行：node scripts/selftest-updater.mjs
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  DEFAULT_FALLBACK_FEED_URL,
  DEFAULT_PRIMARY_FEED_URL,
  buildFeedCandidates,
  compareSemver,
  formatUpdaterError,
  injectReleaseNotesIntoLatestYml,
  normalizeFeedUrl,
  normalizeReleaseNotes,
  parseReleaseNotesBlocks,
  shouldPromptUpdate
} from '../core/updater/policy.js';
import { applyConfigPatch, resolveConfig } from '../core/config.js';
import { appHome, dataDir, dbPath } from '../core/paths.js';

// 使用 electron-updater 实际运行时的 js-yaml（穿透 pnpm 符号链接）校验注入后的 latest.yml 可被正确解析
const updaterDir = realpathSync(join(import.meta.dirname, '..', 'node_modules', 'electron-updater'));
const yaml = createRequire(join(updaterDir, 'package.json'))('js-yaml');

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`}`);
}

// 1. SemVer 版本比对
check('版本递增 0.3.5 > 0.3.4', compareSemver('0.3.5', '0.3.4'), 1);
check('带 v 前缀版本相等', compareSemver('v0.3.4', '0.3.4'), 0);
check('双位数次版本 0.10.0 > 0.9.9', compareSemver('0.10.0', '0.9.9'), 1);
check('正式版高于预发布版', compareSemver('0.4.0', '0.4.0-beta.1'), 1);
check('旧版本小于当前版本', compareSemver('0.3.3', '0.3.4'), -1);

// 2. 多源优先级与 URL 安全校验
const defaultFeeds = buildFeedCandidates('');
check('默认候选源数量为 2', defaultFeeds.length, 2);
check('默认主源为腾讯云 HTTPS', defaultFeeds[0].url, DEFAULT_PRIMARY_FEED_URL);
check('默认备源为 GitHub Releases', defaultFeeds[1].url, DEFAULT_FALLBACK_FEED_URL);

const customFeeds = buildFeedCandidates('https://update.example.com/desktop///');
check('自定义源排首位', customFeeds[0].id, 'custom');
check('自定义源末尾斜杠被归一化', customFeeds[0].url, 'https://update.example.com/desktop');
check('自定义源保留腾讯云与 GitHub 备选', customFeeds.length, 3);

const dedupFeeds = buildFeedCandidates(`${DEFAULT_PRIMARY_FEED_URL}/`);
check('与主源重复时自动去重', dedupFeeds.length, 2);

let invalidProtoRejected = false;
try {
  normalizeFeedUrl('file:///C:/Windows/System32');
} catch {
  invalidProtoRejected = true;
}
check('非法 file:// 协议被拒绝', invalidProtoRejected, true);

let invalidTextRejected = false;
try {
  normalizeFeedUrl('not-a-valid-url');
} catch {
  invalidTextRejected = true;
}
check('非 URL 文本被拒绝', invalidTextRejected, true);

// 3. 忽略版本与手动检测策略
check('发现新版本时自动检测弹窗', shouldPromptUpdate({
  currentVersion: '0.3.4',
  latestVersion: '0.3.5',
  ignoredVersion: '',
  manual: false
}), true);
check('忽略该版本后自动检测静默不弹窗', shouldPromptUpdate({
  currentVersion: '0.3.4',
  latestVersion: '0.3.5',
  ignoredVersion: '0.3.5',
  manual: false
}), false);
check('忽略该版本后手动检测仍展示更新', shouldPromptUpdate({
  currentVersion: '0.3.4',
  latestVersion: '0.3.5',
  ignoredVersion: '0.3.5',
  manual: true
}), true);
check('发布更高版本后重新弹窗', shouldPromptUpdate({
  currentVersion: '0.3.4',
  latestVersion: '0.3.6',
  ignoredVersion: '0.3.5',
  manual: false
}), true);
check('相同版本不弹窗', shouldPromptUpdate({
  currentVersion: '0.3.5',
  latestVersion: '0.3.5',
  ignoredVersion: '',
  manual: true
}), false);

// 4. 发版说明注入 latest.yml 与 js-yaml 真实解析验证
const sampleLatestYml = [
  'version: 0.3.5',
  'files:',
  '  - url: epoint-chat-desktop-setup-0.3.5-x64.exe',
  '    sha512: abc123fakehash==',
  '    size: 98765432',
  'path: epoint-chat-desktop-setup-0.3.5-x64.exe',
  'sha512: abc123fakehash==',
  'releaseDate: \'2026-12-23T14:30:00.000Z\'',
  ''
].join('\n');

const sampleNotes = [
  '## v0.3.5 (2026-12-23)',
  '',
  '### 新增功能',
  '- 新增在线自动更新：支持「设置 → 本体检测」与更新弹窗',
  '- 支持腾讯云加速源 + GitHub Releases 自动回退，含 `latest.yml` 中文更新说明',
  '',
  '### 问题修复',
  '- 修复托盘常驻时重启安装被拦截的问题'
].join('\n');

const injectedOnce = injectReleaseNotesIntoLatestYml(sampleLatestYml, sampleNotes);
const injectedTwice = injectReleaseNotesIntoLatestYml(injectedOnce, sampleNotes);
check('重复注入 latest.yml 保持幂等', injectedTwice, injectedOnce);

const parsedYml = yaml.load(injectedOnce);
check('YAML version 字段保留', parsedYml.version, '0.3.5');
check('YAML path 字段保留', parsedYml.path, 'epoint-chat-desktop-setup-0.3.5-x64.exe');
check('YAML sha512 字段保留', parsedYml.sha512, 'abc123fakehash==');
check('YAML releaseNotes 完整还原', String(parsedYml.releaseNotes || '').trim(), sampleNotes.trim());

const blocks = parseReleaseNotesBlocks(parsedYml.releaseNotes);
check('发版说明解析出标题与列表项', blocks.some((b) => b.type === 'heading') && blocks.some((b) => b.type === 'bullet'), true);
check('HTML 标签被安全剥离', normalizeReleaseNotes('<p>更新内容<script>alert(1)</script></p>').includes('<script>'), false);

// 5. 错误文案友好化
const timeoutMsg = formatUpdaterError(new Error('ETIMEDOUT'), defaultFeeds);
check('超时文案含已尝试更新源', timeoutMsg.includes('超时') && timeoutMsg.includes('腾讯云加速源'), true);
const hashMsg = formatUpdaterError(new Error('sha512 checksum mismatch'), [defaultFeeds[0]]);
check('校验失败文案清晰提示', hashMsg.includes('完整性校验失败'), true);

// 6. 配置白名单与更新配置隔离检查
const cfg = resolveConfig({});
check('默认开启启动自动检测更新', cfg.autoCheckUpdate, true);
check('默认自定义更新源为空', cfg.updateFeedUrl, '');
check('默认忽略版本为空', cfg.ignoredUpdateVersion, '');

const okPatch = applyConfigPatch(cfg, {
  autoCheckUpdate: false,
  updateFeedUrl: 'http://10.0.0.8/update/',
  ignoredUpdateVersion: '0.3.5'
});
check('更新配置白名单写入无报错', okPatch.errors, []);
check('自定义更新源自动归一化保存', cfg.updateFeedUrl, 'http://10.0.0.8/update');
check('忽略版本号保存生效', cfg.ignoredUpdateVersion, '0.3.5');

const badPatch = applyConfigPatch(cfg, { updateFeedUrl: 'ftp://evil.example.com/update' });
check('非法更新源协议写入被拒绝', badPatch.errors.length, 1);
check('拒绝后保留原合法更新源', cfg.updateFeedUrl, 'http://10.0.0.8/update');

// 确认数据目录与安装目录隔离、NSIS 配置不会删除用户数据
check('默认用户数据目录位于主目录 .epoint-chat-desktop', dataDir('').endsWith('.epoint-chat-desktop'), true);
check('默认数据库位于主目录 .epoint-chat-desktop', dbPath('', '').startsWith(appHome()), true);

const builderYml = readFileSync(join(import.meta.dirname, '..', 'electron-builder.yml'), 'utf8');
check('electron-builder.yml 显式禁止卸载删除用户数据', /deleteAppDataOnUninstall:\s*false/.test(builderYml), true);
check('electron-builder.yml 配置腾讯云主源', builderYml.includes(DEFAULT_PRIMARY_FEED_URL), true);

console.log(`\n共 ${failures} 项失败`);
process.exit(failures ? 1 : 0);
