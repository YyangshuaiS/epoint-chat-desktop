/**
 * 从统一母版生成全部应用图标与 Windows 11 原生风格无底框托盘图标（深/浅双主题 × 5 状态）。
 * 使用本机 Edge / Chrome 无头模式渲染真透明 PNG，并打包为多分辨率 Windows .ico。
 *
 * 用法：node scripts/generate-icons.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const resourcesDir = join(rootDir, 'resources');
const trayDir = join(resourcesDir, 'tray');

const TRAY_STATES = ['online', 'connecting', 'offline', 'p0', 'p0_offline'];
const TRAY_THEMES = {
  dark: { fg: '#F2F4F8', accent: '#6B96FF', label: '深色任务栏' },
  light: { fg: '#16181D', accent: '#2557D6', label: '浅色任务栏' }
};
const STATE_LABELS = {
  online: '在线正常',
  connecting: '正在连接客户端',
  offline: '客户端离线',
  p0: '未读 P0 紧急 OA',
  p0_offline: '客户端离线且有未读 P0 紧急 OA'
};

function findBrowser() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error('未找到可用的 Edge 或 Chrome 浏览器，无法渲染 SVG 图标');
}

/**
 * 统一单源生成 16×16 光学网格 Win11 无底框托盘 SVG（深/浅双主题 × 5 种形状编码状态）。
 */
function buildTraySvg(theme, state) {
  const { fg, accent } = TRAY_THEMES[theme];
  const showSlash = state === 'offline' || state === 'p0_offline';
  const showP0 = state === 'p0' || state === 'p0_offline';
  const showConnecting = state === 'connecting';
  const title = `新点通讯工作台 - ${STATE_LABELS[state]}`;
  const titleId = `t_${theme}_${state}`;
  const maskId = `m_${theme}_${state}`;

  const glyph = `
  <path d="M9 2.5 H3.5 A2 2 0 0 0 1.5 4.5 V10.5 A2 2 0 0 0 3.5 12.5 H4 V14.5 L6.5 12.5 H12.5 A2 2 0 0 0 14.5 10.5 V7.5"
        fill="none" stroke="${fg}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="4" y="5" width="4" height="1.5" rx="0.75" fill="${fg}"/>
  <rect x="4" y="8" width="6" height="1.5" rx="0.75" fill="${showSlash ? fg : accent}" opacity="${showSlash ? 0.65 : 1}"/>
  <path d="M11.2 2.5 H14.5 V5.8" fill="none" stroke="${showSlash ? fg : accent}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="${showSlash ? 0.65 : 1}"/>`;

  if (!showSlash && !showP0 && !showConnecting) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" role="img" aria-labelledby="${titleId}">
  <title id="${titleId}">${title}</title>${glyph}
</svg>
`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" role="img" aria-labelledby="${titleId}">
  <title id="${titleId}">${title}</title>
  <defs>
    <mask id="${maskId}">
      <rect x="0" y="0" width="16" height="16" fill="#fff"/>
      ${showSlash ? '<line x1="1" y1="15" x2="15" y2="1" stroke="#000" stroke-width="3.2" stroke-linecap="round"/>' : ''}
      ${showP0 ? '<circle cx="12.4" cy="12.4" r="4.5" fill="#000"/>' : ''}
      ${showConnecting ? '<circle cx="12.5" cy="12.5" r="3.6" fill="#000"/>' : ''}
    </mask>
  </defs>
  <g mask="url(#${maskId})">${glyph}
  </g>
  ${showSlash ? `<line x1="2" y1="14" x2="14" y2="2" stroke="${fg}" stroke-width="1.5" stroke-linecap="round"/>` : ''}
  ${showConnecting ? `<circle cx="12.5" cy="12.5" r="2.1" fill="none" stroke="${fg}" stroke-width="1.4" opacity="0.88"/>` : ''}
  ${showP0 ? `<circle cx="12.4" cy="12.4" r="3.4" fill="#E5484D"/><rect x="11.8" y="10.1" width="1.2" height="2.7" rx="0.6" fill="#FFFFFF"/><circle cx="12.4" cy="14.0" r="0.65" fill="#FFFFFF"/>` : ''}
</svg>
`;
}

/**
 * 在单一无头浏览器批次中渲染全部 SVG，速度远快于逐个冷启动 Edge。
 */
function renderBatch(browser, jobs, workDir) {
  const results = new Map();
  for (const job of jobs) {
    const htmlPath = join(workDir, `${job.key}.html`);
    const pngPath = join(workDir, `${job.key}.png`);
    const sizedSvg = job.svg.replace(
      /<svg([^>]*)>/,
      (_m, attrs) => {
        const cleaned = attrs.replace(/\swidth="[^"]*"/g, '').replace(/\sheight="[^"]*"/g, '');
        return `<svg${cleaned} width="${job.size}" height="${job.size}" style="display:block;width:${job.size}px;height:${job.size}px">`;
      }
    );
    const html = `<!doctype html><html><head><meta charset="utf-8"/><style>html,body{margin:0;padding:0;width:${job.size}px;height:${job.size}px;overflow:hidden;background:transparent!important;}</style></head><body>${sizedSvg}</body></html>`;
    writeFileSync(htmlPath, html, 'utf8');

    execFileSync(
      browser,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--default-background-color=00000000',
        '--force-device-scale-factor=1',
        `--window-size=${job.size},${job.size}`,
        `--screenshot=${pngPath}`,
        htmlPath
      ],
      { stdio: 'pipe' }
    );

    const buf = readFileSync(pngPath);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width !== job.size || height !== job.size) {
      throw new Error(`${job.key}.png 尺寸异常：期望 ${job.size}x${job.size}，实际 ${width}x${height}`);
    }
    results.set(job.key, buf);
  }
  return results;
}

/**
 * 打包标准 Windows multi-size .ico（PNG-in-ICO）。
 */
function buildIco(entries) {
  const count = entries.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const header = Buffer.alloc(headerSize + dirEntrySize * count);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  let offset = header.length;
  entries.forEach(({ size, buffer }, index) => {
    const pos = headerSize + index * dirEntrySize;
    header.writeUInt8(size >= 256 ? 0 : size, pos);
    header.writeUInt8(size >= 256 ? 0 : size, pos + 1);
    header.writeUInt8(0, pos + 2);
    header.writeUInt8(0, pos + 3);
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(buffer.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += buffer.length;
  });

  return Buffer.concat([header, ...entries.map((e) => e.buffer)]);
}

function main() {
  const browser = findBrowser();
  const workDir = join(tmpdir(), `epcp-icons-${Date.now()}`);
  mkdirSync(workDir, { recursive: true });
  mkdirSync(trayDir, { recursive: true });

  try {
    const appSvg = readFileSync(join(resourcesDir, 'icon.svg'), 'utf8');

    // 1. 生成全部托盘 SVG 源文件（单源保证几何一致）
    const traySvgs = {};
    for (const theme of Object.keys(TRAY_THEMES)) {
      for (const state of TRAY_STATES) {
        const key = `${theme}-${state}`;
        const svg = buildTraySvg(theme, state);
        traySvgs[key] = svg;
        writeFileSync(join(trayDir, `${key}.svg`), svg, 'utf8');
      }
    }

    // 2. 收集渲染任务
    const jobs = [];
    // 主应用图标：16..512（小尺寸 16/20/24 直接使用主标，因折角信标无细碎装饰，仍清晰锐利）
    for (const size of [16, 20, 24, 32, 48, 64, 128, 256, 512]) {
      jobs.push({ key: `app-${size}`, svg: appSvg, size });
    }
    // 托盘图标：10 变体 × (16/20/24/32/48)
    for (const [key, svg] of Object.entries(traySvgs)) {
      for (const size of [16, 20, 24, 32, 48]) {
        jobs.push({ key: `tray-${key}-${size}`, svg, size });
      }
    }

    const rendered = renderBatch(browser, jobs, workDir);

    // 3. 写入主应用图标 icon.png & icon.ico
    writeFileSync(join(resourcesDir, 'icon.png'), rendered.get('app-512'));
    const appIcoEntries = [16, 20, 24, 32, 48, 64, 128, 256].map((size) => ({
      size,
      buffer: rendered.get(`app-${size}`)
    }));
    writeFileSync(join(resourcesDir, 'icon.ico'), buildIco(appIcoEntries));

    // 4. 写入 10 组托盘 ICO 与 32px PNG
    for (const key of Object.keys(traySvgs)) {
      const entries = [16, 20, 24, 32, 48].map((size) => ({
        size,
        buffer: rendered.get(`tray-${key}-${size}`)
      }));
      writeFileSync(join(trayDir, `${key}.ico`), buildIco(entries));
      writeFileSync(join(trayDir, `${key}.png`), rendered.get(`tray-${key}-32`));
    }

    // 5. 生成内嵌 PNG 兜底表（供 electron/main/tray.ts 零失效兜底，杜绝 SVG DataURL 无效问题）
    const fallbackEntries = [];
    for (const key of Object.keys(traySvgs)) {
      const b64 = rendered.get(`tray-${key}-16`).toString('base64');
      fallbackEntries.push(`  '${key}':\n    '${b64}'`);
    }
    const fallbackTs = `/**
 * 自动生成的 16×16 托盘兜底 PNG（Base64），仅在磁盘资源缺失/不可读时启用。
 * 由 scripts/generate-icons.mjs 生成，请勿手改。
 */
export const TRAY_FALLBACK_PNG_BASE64: Record<string, string> = {
${fallbackEntries.join(',\n')}
};
`;
    writeFileSync(join(rootDir, 'electron', 'main', 'tray-fallbacks.ts'), fallbackTs, 'utf8');

    console.log('✓ 已生成全部新版图标资源:');
    console.log(`  - resources/icon.png (${rendered.get('app-512').length} B)`);
    console.log(`  - resources/icon.ico (${readFileSync(join(resourcesDir, 'icon.ico')).length} B, 8 帧)`);
    console.log(`  - resources/tray/*.{svg,ico,png} (10 组: 2 主题 × 5 状态)`);
    console.log(`  - electron/main/tray-fallbacks.ts (内嵌 16×16 PNG 兜底表)`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
