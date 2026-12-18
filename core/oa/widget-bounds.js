/**
 * OA 桌面待办小工具（M5）窗口边界纯函数。
 *
 * 独立于 Electron，便于 Node 自测：
 * - 默认尺寸与最小尺寸、三种窗口模式归一化
 * - 多屏环境下校验上次保存的窗口位置；越界/不可见时自动校正回主屏右上角工作区
 * - 贴边（dock）模式按左/右边缘停靠的边界计算
 */

export const WIDGET_MODES = Object.freeze(['pin', 'dock', 'desktop']);
export const WIDGET_DEFAULT_MODE = 'pin';
export const WIDGET_DEFAULT_BOUNDS = Object.freeze({ width: 380, height: 640 });
export const WIDGET_MIN_SIZE = Object.freeze({ width: 320, height: 420 });
/** 判定窗口仍“在可见屏幕内”所需的最小可见像素（标题栏可抓取即可）。 */
export const MIN_VISIBLE_WIDTH = 96;
export const MIN_VISIBLE_HEIGHT = 48;
/** 默认停靠到主屏右上角时与工作区边缘留出的间距。 */
export const TOP_RIGHT_MARGIN = 16;

const FALLBACK_WORK_AREA = Object.freeze({ x: 0, y: 0, width: 1280, height: 720 });

/** 归一化窗口模式，非法值回退到 fallback（默认 pin）。 */
export function normalizeWidgetMode(mode, fallback = WIDGET_DEFAULT_MODE) {
  const value = String(mode == null ? '' : mode).trim();
  if (WIDGET_MODES.includes(value)) return value;
  return WIDGET_MODES.includes(fallback) ? fallback : WIDGET_DEFAULT_MODE;
}

/** 将 Electron Display 或普通 rect 归一化为 { x, y, width, height }；非法返回 null。 */
export function normalizeRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const x = Number(rect.x);
  const y = Number(rect.y);
  const width = Number(rect.width);
  const height = Number(rect.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** 把 Electron screen.getAllDisplays() 结果归一化为工作区矩形数组。 */
export function normalizeWorkAreas(displays) {
  const list = Array.isArray(displays) ? displays : [];
  const out = [];
  for (const item of list) {
    const area = normalizeRect(item && (item.workArea || item.bounds || item));
    if (area) out.push(area);
  }
  return out;
}

/** 取主屏工作区；未提供时退回第一个显示器，再退回兜底矩形。 */
export function getPrimaryWorkArea(displays, primaryWorkArea = null) {
  const explicit = normalizeRect(primaryWorkArea);
  if (explicit) return explicit;
  const areas = normalizeWorkAreas(displays);
  return areas[0] || { ...FALLBACK_WORK_AREA };
}

/** 两个矩形的重叠区域；不相交时宽高为 0。 */
export function intersectRect(a, b) {
  const ra = normalizeRect(a);
  const rb = normalizeRect(b);
  if (!ra || !rb) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.max(ra.x, rb.x);
  const top = Math.max(ra.y, rb.y);
  const right = Math.min(ra.x + ra.width, rb.x + rb.width);
  const bottom = Math.min(ra.y + ra.height, rb.y + rb.height);
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  };
}

/** 把窗口尺寸/位置收敛进指定工作区（保持最小尺寸并完整可见）。 */
export function fitToWorkArea(rect, workArea) {
  const area = normalizeRect(workArea) || { ...FALLBACK_WORK_AREA };
  const src = rect && typeof rect === 'object' ? rect : {};
  const minW = Math.min(WIDGET_MIN_SIZE.width, area.width);
  const minH = Math.min(WIDGET_MIN_SIZE.height, area.height);
  const rawW = Number(src.width);
  const rawH = Number(src.height);
  const width = Math.min(
    area.width,
    Math.max(minW, Math.round(Number.isFinite(rawW) && rawW > 0 ? rawW : WIDGET_DEFAULT_BOUNDS.width))
  );
  const height = Math.min(
    area.height,
    Math.max(minH, Math.round(Number.isFinite(rawH) && rawH > 0 ? rawH : WIDGET_DEFAULT_BOUNDS.height))
  );
  const rawX = Number(src.x);
  const rawY = Number(src.y);
  const x = Math.min(
    Math.max(Number.isFinite(rawX) ? Math.round(rawX) : area.x, area.x),
    area.x + area.width - width
  );
  const y = Math.min(
    Math.max(Number.isFinite(rawY) ? Math.round(rawY) : area.y, area.y),
    area.y + area.height - height
  );
  return { x, y, width, height };
}

/** 主屏右上角工作区内的默认位置。 */
export function defaultWidgetBounds(workArea) {
  const area = normalizeRect(workArea) || { ...FALLBACK_WORK_AREA };
  const width = Math.min(WIDGET_DEFAULT_BOUNDS.width, area.width);
  const height = Math.min(WIDGET_DEFAULT_BOUNDS.height, area.height);
  const marginX = Math.min(TOP_RIGHT_MARGIN, Math.max(0, area.width - width));
  const marginY = Math.min(TOP_RIGHT_MARGIN, Math.max(0, area.height - height));
  return {
    x: area.x + area.width - width - marginX,
    y: area.y + marginY,
    width,
    height
  };
}

/**
 * 解析上次保存的窗口位置并做多屏越界校正。
 *
 * @param {object|null} saved 持久化的 { x, y, width, height, mode }
 * @param {Array<any>} displays Electron screen.getAllDisplays() 结果
 * @param {{ primaryWorkArea?: object }} [options]
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function resolveWidgetBounds(saved, displays, options = {}) {
  const areas = normalizeWorkAreas(displays);
  const primary = getPrimaryWorkArea(displays, options && options.primaryWorkArea);
  const src = saved && typeof saved === 'object' ? saved : {};
  const savedX = Number(src.x);
  const savedY = Number(src.y);
  const savedW = Number(src.width);
  const savedH = Number(src.height);
  const hasPos = Number.isFinite(savedX) && Number.isFinite(savedY);
  const hasSize = Number.isFinite(savedW) && savedW > 0 && Number.isFinite(savedH) && savedH > 0;

  if (!hasPos) {
    const fallback = defaultWidgetBounds(primary);
    if (!hasSize) return fallback;
    return fitToWorkArea({ ...fallback, width: savedW, height: savedH }, primary);
  }

  const candidate = {
    x: Math.round(savedX),
    y: Math.round(savedY),
    width: hasSize ? Math.round(savedW) : WIDGET_DEFAULT_BOUNDS.width,
    height: hasSize ? Math.round(savedH) : WIDGET_DEFAULT_BOUNDS.height
  };

  if (!areas.length) {
    // 没有显示器信息时只做尺寸兜底，保留原位置
    const width = Math.max(WIDGET_MIN_SIZE.width, candidate.width);
    const height = Math.max(WIDGET_MIN_SIZE.height, candidate.height);
    return { x: candidate.x, y: candidate.y, width, height };
  }

  // 找到与窗口重叠面积最大、且达到最小可见阈值的显示器
  let matched = null;
  let bestArea = 0;
  for (const area of areas) {
    const overlap = intersectRect(candidate, area);
    const minW = Math.min(MIN_VISIBLE_WIDTH, area.width);
    const minH = Math.min(MIN_VISIBLE_HEIGHT, area.height);
    if (overlap.width < minW || overlap.height < minH) continue;
    const score = overlap.width * overlap.height;
    if (score > bestArea) {
      bestArea = score;
      matched = area;
    }
  }

  if (!matched) {
    // 越界（例如外接屏已断开）：校正回主屏右上角工作区，保留原窗口尺寸并收敛进主屏
    const fallback = defaultWidgetBounds(primary);
    return fitToWorkArea(
      {
        ...fallback,
        width: hasSize ? savedW : fallback.width,
        height: hasSize ? savedH : fallback.height
      },
      primary
    );
  }

  return fitToWorkArea(candidate, matched);
}

/**
 * 贴边（dock）模式边界：贴靠目标显示器的左/右边缘。
 * 未显式指定 edge 时，按上次保存的 x 位于显示器左半区还是右半区推断（默认右侧）。
 *
 * @returns {{ x: number, y: number, width: number, height: number, edge: 'left'|'right' }}
 */
export function resolveDockBounds(saved, displays, options = {}) {
  const areas = normalizeWorkAreas(displays);
  const primary = getPrimaryWorkArea(displays, options && options.primaryWorkArea);
  const base = resolveWidgetBounds(saved, displays, options);
  let target = primary;
  let bestArea = 0;
  for (const area of areas) {
    const overlap = intersectRect(base, area);
    const score = overlap.width * overlap.height;
    if (score > bestArea) {
      bestArea = score;
      target = area;
    }
  }
  let edge = options && options.edge === 'left' ? 'left' : options && options.edge === 'right' ? 'right' : '';
  if (!edge) {
    const savedX = saved && typeof saved === 'object' ? Number(saved.x) : NaN;
    edge = Number.isFinite(savedX) && savedX < target.x + target.width / 2 ? 'left' : 'right';
  }
  const x = edge === 'left' ? target.x : target.x + target.width - base.width;
  const y = Math.min(Math.max(base.y, target.y), target.y + target.height - base.height);
  return { x, y, width: base.width, height: base.height, edge };
}
