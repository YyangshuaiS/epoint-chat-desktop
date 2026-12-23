/**
 * 在线自动更新纯逻辑策略层（无 Electron 依赖，可直接由 Node 自测）。
 *
 * 职责：
 * - SemVer 版本归一化与比对
 * - 多更新源优先级编排（自定义更新源 → 腾讯云加速源 → GitHub Releases 备源）与 URL 安全校验
 * - 忽略版本判定（仅抑制自动检测弹窗，不抑制用户手动检测）
 * - 发版更新说明归一化与结构化安全解析（供前端纯 React 渲染）
 * - latest.yml 幂等注入 releaseNotes（供 CI 构建产物使用）
 * - 错误文案友好化
 */

export const DEFAULT_PRIMARY_FEED_URL = 'https://81.70.25.91:23846';
export const DEFAULT_FALLBACK_FEED_URL =
  'https://github.com/YyangshuaiS/epoint-chat-desktop/releases/latest/download';
export const RELEASES_PAGE_URL = 'https://github.com/YyangshuaiS/epoint-chat-desktop/releases';

/** 去掉版本号前导 v 与首尾空白。 */
export function normalizeVersion(raw) {
  return String(raw || '')
    .trim()
    .replace(/^v/i, '');
}

function parseSemver(raw) {
  const clean = normalizeVersion(raw);
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  };
}

/**
 * 比较两个 SemVer 版本号：a > b 返回 1，a < b 返回 -1，相等返回 0。
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const sa = normalizeVersion(a);
    const sb = normalizeVersion(b);
    if (sa === sb) return 0;
    return sa > sb ? 1 : -1;
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  // 正式版 > 预发布版
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (!aPre.length && !bPre.length) return 0;
  if (!aPre.length) return 1;
  if (!bPre.length) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) > Number(y) ? 1 : -1;
    if (xNum) return -1;
    if (yNum) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

/**
 * 校验并归一化更新源 URL（仅允许 http / https，去掉末尾多余斜杠）。
 * 留空返回 ''；非法 URL 抛出明确错误。
 */
export function normalizeFeedUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('更新源地址必须是合法的 http:// 或 https:// 链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('更新源地址仅支持 http:// 或 https:// 协议');
  }
  // 去掉末尾多余斜杠（保留协议与主机）
  const normalized = parsed.toString().replace(/\/+$/, '');
  return normalized;
}

/**
 * 按优先级生成去重后的候选更新源列表：
 * 1. 用户自定义更新源（若填写且合法）
 * 2. 腾讯云加速源（主源）
 * 3. GitHub Releases（兜底备源）
 */
export function buildFeedCandidates(customFeedUrl, options = {}) {
  const primaryUrl = normalizeFeedUrl(
    options.primaryUrl !== undefined ? options.primaryUrl : DEFAULT_PRIMARY_FEED_URL
  );
  const fallbackUrl = normalizeFeedUrl(
    options.fallbackUrl !== undefined ? options.fallbackUrl : DEFAULT_FALLBACK_FEED_URL
  );

  let customUrl = '';
  if (customFeedUrl && String(customFeedUrl).trim()) {
    customUrl = normalizeFeedUrl(customFeedUrl);
  }

  const rawList = [];
  if (customUrl) {
    rawList.push({ id: 'custom', label: '自定义更新源', url: customUrl });
  }
  if (primaryUrl) {
    rawList.push({ id: 'primary', label: '腾讯云加速源', url: primaryUrl });
  }
  if (fallbackUrl) {
    rawList.push({ id: 'fallback', label: 'GitHub Releases', url: fallbackUrl });
  }

  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

/**
 * 判断检测到新版本后是否应该主动弹出提示框。
 * - 必须是严格更高版本
 * - 手动检测（manual=true）无视忽略列表，始终展示
 * - 自动检测（manual=false）命中 ignoredVersion 时保持静默
 */
export function shouldPromptUpdate({ currentVersion, latestVersion, ignoredVersion, manual = false }) {
  const cur = normalizeVersion(currentVersion);
  const next = normalizeVersion(latestVersion);
  if (!next) return false;
  if (cur && compareSemver(next, cur) <= 0) return false;
  if (manual) return true;
  const ignored = normalizeVersion(ignoredVersion);
  if (ignored && compareSemver(next, ignored) === 0) return false;
  return true;
}

/**
 * 归一化 electron-updater 返回的 releaseNotes（兼容字符串与数组格式）。
 */
export function normalizeReleaseNotes(raw) {
  if (!raw) return '';
  let text = '';
  if (typeof raw === 'string') {
    text = raw;
  } else if (Array.isArray(raw)) {
    text = raw
      .map((entry) => {
        if (!entry) return '';
        if (typeof entry === 'string') return entry;
        const ver = entry.version ? `### v${normalizeVersion(entry.version)}\n` : '';
        const note = entry.note ? String(entry.note) : '';
        return `${ver}${note}`.trim();
      })
      .filter(Boolean)
      .join('\n\n');
  } else {
    text = String(raw);
  }
  // 清理潜在 HTML 标签（部分 provider 会返回 HTML 片段）
  return text
    .replace(/\r\n/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 将 Markdown 风格的发版说明解析为安全的结构化区块（供 React 纯组件渲染）。
 * @returns {Array<{ type: 'heading' | 'bullet' | 'paragraph', text: string, level?: number }>}
 */
export function parseReleaseNotesBlocks(markdown) {
  const clean = normalizeReleaseNotes(markdown);
  if (!clean) return [];
  const blocks = [];
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim()
      });
      continue;
    }
    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push({
        type: 'bullet',
        text: bulletMatch[1].trim()
      });
      continue;
    }
    blocks.push({
      type: 'paragraph',
      text: line
    });
  }
  return blocks;
}

/**
 * 将底层更新异常翻译为用户可读的中文提示。
 */
export function formatUpdaterError(err, attemptedFeeds = []) {
  const raw = err instanceof Error ? err.message : String(err || '');
  const feedHint =
    Array.isArray(attemptedFeeds) && attemptedFeeds.length
      ? `（已尝试：${attemptedFeeds.map((f) => f.label || f.url).join('、')}）`
      : '';

  if (/sha512|checksum|integrity|digest/i.test(raw)) {
    return `安装包完整性校验失败，可能因下载中断或文件损坏，请重试${feedHint}`;
  }
  if (/404|Not Found|Cannot find latest\.yml/i.test(raw)) {
    return `未找到在线更新清单（latest.yml），可能尚未发布支持在线更新的新版本${feedHint}`;
  }
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|timeout/i.test(raw)) {
    return `连接更新服务器超时${feedHint}，请检查网络或在设置中更换自定义更新源`;
  }
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|net::/i.test(raw)) {
    return `无法连接更新服务器${feedHint}，请检查网络或代理设置`;
  }
  if (/CERT|SSL|TLS|UNABLE_TO_VERIFY/i.test(raw)) {
    return `更新服务器 HTTPS 证书校验失败${feedHint}：${raw.slice(0, 140)}`;
  }
  return `检查或下载更新失败${feedHint}${raw ? `：${raw.slice(0, 180)}` : ''}`;
}

/**
 * 幂等地将发版更新说明注入 electron-builder 生成的 latest.yml（采用 YAML block scalar `|`）。
 * 既保留 version / files / path / sha512 / releaseDate 原样不变，又能安全承载任意中文与 Markdown 符号。
 */
export function injectReleaseNotesIntoLatestYml(ymlContent, releaseNotes) {
  const normalizedYml = String(ymlContent || '').replace(/\r\n/g, '\n');
  const notes = normalizeReleaseNotes(releaseNotes);
  if (!notes) return normalizedYml.endsWith('\n') ? normalizedYml : `${normalizedYml}\n`;

  // 移除已存在的顶层 releaseNotes 字段及其缩进多行内容，确保重复执行幂等
  const lines = normalizedYml.split('\n');
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    if (!skipping && /^releaseNotes\s*:/.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      // 遇到新的顶层 key（非空且不以空格开头）结束跳过
      if (line.length > 0 && !/^\s/.test(line)) {
        skipping = false;
        kept.push(line);
      }
      continue;
    }
    kept.push(line);
  }

  while (kept.length > 0 && kept[kept.length - 1] === '') {
    kept.pop();
  }

  const indentedNotes = notes
    .split('\n')
    .map((line) => (line.length ? `  ${line}` : ''))
    .join('\n');

  return `${kept.join('\n')}\nreleaseNotes: |\n${indentedNotes}\n`;
}
