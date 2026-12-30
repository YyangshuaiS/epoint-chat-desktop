/**
 * M5 自测：OA 桌面独立浮窗小工具 + 主面板「OA 消息归纳」模块页 + 设置页总开关与联动。
 *
 * 覆盖：
 * 1. core/oa/widget-bounds.js 多屏越界校正纯函数（默认右上角、合法保留、外接屏断开回主屏、
 *    最小尺寸、贴边左/右边缘、负坐标副屏、小工作区收敛等）
 * 2. 主进程浮窗管理器与 IPC 集成点（无边框透明、?view=oa-widget、bounds 持久化、
 *    三种模式、oaWidget.* 白名单 op、updateConfig 联动、事件广播、退出销毁）
 * 3. 前端浮窗视图 / 主面板模块页 / 导航与事件通道 / 设置页 OA 分区关键集成点
 * 4. 渲染进程零凭据接触、所有 OA invokes 均为白名单 op
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DOCK_EDGE_TRIGGER_PX,
  DOCK_LEAVE_PADDING_PX,
  WIDGET_DEFAULT_BOUNDS,
  WIDGET_MIN_SIZE,
  WIDGET_MODES,
  defaultWidgetBounds,
  fitToWorkArea,
  isPointInDockTrigger,
  isPointInRect,
  normalizeWidgetMode,
  normalizeWorkAreas,
  resolveDockBounds,
  resolveDockWorkArea,
  resolveWidgetBounds
} from '../core/oa/widget-bounds.js';

const root = join(import.meta.dirname, '..');
function source(relPath) {
  return readFileSync(join(root, relPath), 'utf8');
}
function assertHas(text, needle, label) {
  assert.ok(text.includes(needle), `${label || '文件'}应包含：${needle}`);
}
function assertNotHas(text, needle, label) {
  assert.ok(!text.includes(needle), `${label || '文件'}不应包含：${needle}`);
}

// ---------------------------------------------------------------- 1. 窗口边界纯函数

const primaryDisplay = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const secondaryDisplay = { workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };
const leftDisplay = { workArea: { x: -1920, y: 0, width: 1920, height: 1080 } };

assert.deepEqual(WIDGET_MODES, ['pin', 'dock', 'desktop']);
assert.deepEqual(WIDGET_DEFAULT_BOUNDS, { width: 380, height: 640 });
assert.deepEqual(WIDGET_MIN_SIZE, { width: 320, height: 420 });

assert.equal(normalizeWidgetMode('pin'), 'pin');
assert.equal(normalizeWidgetMode('dock'), 'dock');
assert.equal(normalizeWidgetMode('desktop'), 'desktop');
assert.equal(normalizeWidgetMode('unknown'), 'pin', '非法模式应回退到 pin');
assert.equal(normalizeWidgetMode('', 'dock'), 'dock');
assert.equal(normalizeWidgetMode(null, 'bad'), 'pin');

assert.equal(normalizeWorkAreas([primaryDisplay]).length, 1);
assert.equal(normalizeWorkAreas([{ bounds: { x: 1, y: 2, width: 3, height: 4 } }])[0].width, 3);
assert.equal(normalizeWorkAreas([null, { workArea: { x: 0, y: 0, width: 0, height: 10 } }]).length, 0);

// 主屏右上角工作区默认位置
const def = defaultWidgetBounds(primaryDisplay.workArea);
assert.deepEqual(def, { x: 1524, y: 16, width: 380, height: 640 });

// 无保存记录 → 主屏右上角
assert.deepEqual(resolveWidgetBounds(null, [primaryDisplay]), def, '首次打开应位于主屏右上角');
assert.deepEqual(resolveWidgetBounds({}, [primaryDisplay]), def);

// 合法位置保留（副屏内）
const onSecondary = resolveWidgetBounds({ x: 2200, y: 120, width: 380, height: 640, mode: 'pin' }, [
  primaryDisplay,
  secondaryDisplay
]);
assert.deepEqual(onSecondary, { x: 2200, y: 120, width: 380, height: 640 }, '副屏可见位置应保留');

// 外接屏断开（越界）→ 校正回主屏右上角工作区
const disconnected = resolveWidgetBounds({ x: 2200, y: 120, width: 380, height: 640 }, [primaryDisplay]);
assert.deepEqual(disconnected, def, '外接屏断开后应校正回主屏右上角');

// 完全越界（负坐标 / 超大坐标）→ 校正回主屏右上角
assert.deepEqual(resolveWidgetBounds({ x: -900, y: 300, width: 380, height: 640 }, [primaryDisplay]), def);
assert.deepEqual(resolveWidgetBounds({ x: 5000, y: 100, width: 380, height: 640 }, [primaryDisplay]), def);

// 越界时保留原尺寸并收敛进主屏右上角
const offWithSize = resolveWidgetBounds({ x: 5000, y: 100, width: 400, height: 700 }, [primaryDisplay]);
assert.deepEqual(offWithSize, { x: 1520, y: 16, width: 400, height: 700 });

// 部分出界但可见区域足够 → 收敛回当前屏幕工作区
const clipped = resolveWidgetBounds({ x: 1800, y: 500, width: 380, height: 640 }, [primaryDisplay]);
assert.deepEqual(clipped, { x: 1540, y: 400, width: 380, height: 640 });

// 仅露出极窄边缘（<96px）→ 视为越界，回到主屏右上角
const sliver = resolveWidgetBounds({ x: 1900, y: 500, width: 380, height: 640 }, [primaryDisplay]);
assert.deepEqual(sliver, def);

// 尺寸过小 → 强制不小于最小尺寸
const tiny = resolveWidgetBounds({ x: 100, y: 100, width: 100, height: 100 }, [primaryDisplay]);
assert.deepEqual(tiny, { x: 100, y: 100, width: 320, height: 420 });

// 负坐标副屏（左侧显示器）保留
const onLeft = resolveWidgetBounds({ x: -1800, y: 50, width: 380, height: 640 }, [primaryDisplay, leftDisplay]);
assert.deepEqual(onLeft, { x: -1800, y: 50, width: 380, height: 640 });

// 小工作区：宽高收敛进工作区
const smallWork = resolveWidgetBounds({ x: 100, y: 100, width: 380, height: 640 }, [
  { workArea: { x: 0, y: 0, width: 800, height: 500 } }
]);
assert.deepEqual(smallWork, { x: 100, y: 0, width: 380, height: 500 });

// 无显示器信息时只做尺寸兜底
const noDisplays = resolveWidgetBounds({ x: 100, y: 100, width: 100, height: 100 }, []);
assert.deepEqual(noDisplays, { x: 100, y: 100, width: 320, height: 420 });
assert.deepEqual(fitToWorkArea({ x: 0, y: 0, width: 100, height: 100 }, primaryDisplay.workArea), {
  x: 0,
  y: 0,
  width: 320,
  height: 420
});

// 贴边（dock）边界：右侧 / 左侧 / 显式指定 / 越界回主屏右侧
const dockRight = resolveDockBounds({ x: 1500, y: 100, width: 380, height: 640 }, [primaryDisplay]);
assert.deepEqual(dockRight, { x: 1540, y: 100, width: 380, height: 640, edge: 'right' });
const dockLeft = resolveDockBounds({ x: 100, y: 100, width: 380, height: 640 }, [primaryDisplay]);
assert.deepEqual(dockLeft, { x: 0, y: 100, width: 380, height: 640, edge: 'left' });
const dockForcedLeft = resolveDockBounds({ x: 1500, y: 100, width: 380, height: 640 }, [primaryDisplay], {
  edge: 'left'
});
assert.deepEqual(dockForcedLeft, { x: 0, y: 100, width: 380, height: 640, edge: 'left' });
const dockDefault = resolveDockBounds(null, [primaryDisplay]);
assert.equal(dockDefault.edge, 'right');
assert.equal(dockDefault.x, 1540);
assert.equal(dockDefault.y, 16);
const dockClampedY = resolveDockBounds({ x: 1500, y: 900, width: 380, height: 640 }, [primaryDisplay]);
assert.equal(dockClampedY.y, 400);

// 贴边热区与鼠标命中纯函数（收起后移到侧边自动弹出 + 展开后移出自动收起）
assert.equal(DOCK_EDGE_TRIGGER_PX, 8);
assert.equal(DOCK_LEAVE_PADDING_PX, 20);
assert.deepEqual(
  resolveDockWorkArea({ x: 2200, y: 120, width: 380, height: 640 }, [primaryDisplay, secondaryDisplay]),
  secondaryDisplay.workArea,
  '副屏停靠应解析到副屏工作区'
);
assert.deepEqual(
  resolveDockWorkArea({ x: 2200, y: 120, width: 380, height: 640 }, [primaryDisplay]),
  primaryDisplay.workArea,
  '副屏断开后应回退到主屏工作区'
);

// 右侧停靠热区：紧贴右边命中、离开热区不命中、底部任务栏区域不误触、DPI 取整 +1px 容差命中
assert.equal(isPointInDockTrigger({ x: 1919, y: 300 }, primaryDisplay.workArea, 'right'), true);
assert.equal(isPointInDockTrigger({ x: 1912, y: 300 }, primaryDisplay.workArea, 'right'), true);
assert.equal(isPointInDockTrigger({ x: 1921, y: 300 }, primaryDisplay.workArea, 'right'), true);
assert.equal(isPointInDockTrigger({ x: 1900, y: 300 }, primaryDisplay.workArea, 'right'), false);
assert.equal(isPointInDockTrigger({ x: 1919, y: 1060 }, primaryDisplay.workArea, 'right'), false, '任务栏下方不应误触发');

// 左侧停靠与负坐标副屏左侧热区
assert.equal(isPointInDockTrigger({ x: 0, y: 200 }, primaryDisplay.workArea, 'left'), true);
assert.equal(isPointInDockTrigger({ x: 8, y: 200 }, primaryDisplay.workArea, 'left'), true);
assert.equal(isPointInDockTrigger({ x: 20, y: 200 }, primaryDisplay.workArea, 'left'), false);
assert.equal(isPointInDockTrigger({ x: -1920, y: 300 }, leftDisplay.workArea, 'left'), true);
assert.equal(isPointInDockTrigger({ x: -1900, y: 300 }, leftDisplay.workArea, 'left'), false);

// 展开态窗口命中（含 20px 外扩容差）
const expandedRect = { x: 1540, y: 100, width: 380, height: 640 };
assert.equal(isPointInRect({ x: 1600, y: 300 }, expandedRect, 0), true);
assert.equal(isPointInRect({ x: 1525, y: 300 }, expandedRect, DOCK_LEAVE_PADDING_PX), true);
assert.equal(isPointInRect({ x: 1510, y: 300 }, expandedRect, DOCK_LEAVE_PADDING_PX), false);

// 多屏 + 副屏竖屏（负 Y 偏移 / 纵向较长）：停靠、唤醒热区、光标纵向对齐、外接屏断开回主屏右侧
const portraitRightDisplay = { workArea: { x: 1920, y: -420, width: 1080, height: 1880 } };
const portraitLeftDisplay = { workArea: { x: -1080, y: -420, width: 1080, height: 1880 } };
const dockPortraitRight = resolveDockBounds(
  { x: 2520, y: -300, width: 380, height: 640 },
  [primaryDisplay, portraitRightDisplay]
);
assert.deepEqual(
  dockPortraitRight,
  { x: 2620, y: -300, width: 380, height: 640, edge: 'right' },
  '右侧竖屏副屏右半区应贴紧副屏右边缘并保留负 Y 坐标'
);
assert.deepEqual(
  resolveDockWorkArea(dockPortraitRight, [primaryDisplay, portraitRightDisplay]),
  portraitRightDisplay.workArea
);
assert.equal(
  isPointInDockTrigger({ x: 2999, y: -350 }, portraitRightDisplay.workArea, 'right'),
  true,
  '右侧竖屏上方负 Y 侧边应命中热区'
);
assert.equal(
  isPointInDockTrigger({ x: 2999, y: 1300 }, portraitRightDisplay.workArea, 'right'),
  true,
  '右侧竖屏下方侧边应命中热区'
);
assert.equal(
  isPointInDockTrigger({ x: 1919, y: 300 }, portraitRightDisplay.workArea, 'right'),
  false,
  '主屏右侧边不应误触发停靠在副屏右侧的小工具'
);
// 竖屏中下部唤醒：光标超出原 [-300, 340] 区间时，纵向自动对齐到光标附近并夹紧在竖屏工作区
const dockPortraitMid = resolveDockBounds(dockPortraitRight, [primaryDisplay, portraitRightDisplay], {
  edge: 'right',
  anchorY: 800
});
assert.equal(dockPortraitMid.x, 2620);
assert.equal(dockPortraitMid.y, 480, '光标在竖屏 y=800 唤醒时应居中对齐到 800-320=480');
const dockPortraitBottom = resolveDockBounds(dockPortraitRight, [primaryDisplay, portraitRightDisplay], {
  edge: 'right',
  anchorY: 1200
});
assert.equal(dockPortraitBottom.x, 2620);
assert.equal(dockPortraitBottom.y, 820, '光标靠近竖屏底部 y=1200 唤醒时应夹紧至底边上限 1460-640=820');
// 光标仍在原窗口区间内时保持原 Y 不跳动
const dockPortraitKeepY = resolveDockBounds(dockPortraitRight, [primaryDisplay, portraitRightDisplay], {
  edge: 'right',
  anchorY: 100
});
assert.equal(dockPortraitKeepY.y, -300, '光标落在原窗口纵向区间内时应保持原 Y 不变');
// 左侧竖屏副屏停靠 + 外接屏断开回退主屏右上角（不误判为左侧）
const dockPortraitLeft = resolveDockBounds(
  { x: -1000, y: 200, width: 380, height: 640 },
  [primaryDisplay, portraitLeftDisplay]
);
assert.deepEqual(dockPortraitLeft, { x: -1080, y: 200, width: 380, height: 640, edge: 'left' });
assert.equal(isPointInDockTrigger({ x: -1080, y: 1200 }, portraitLeftDisplay.workArea, 'left'), true);
const dockDisconnectedToPrimary = resolveDockBounds(dockPortraitLeft, [primaryDisplay]);
assert.equal(dockDisconnectedToPrimary.edge, 'right', '左侧副屏断开后应回退到主屏右侧');
assert.equal(dockDisconnectedToPrimary.x, 1540);

// ---------------------------------------------------------------- 2. 主进程浮窗与 IPC

const widgetMain = source('electron/main/oa-widget.ts');
assertHas(widgetMain, 'export class OaWidgetManager', 'oa-widget.ts');
assertHas(widgetMain, 'frame: false', 'oa-widget.ts');
assertHas(widgetMain, 'transparent: true', 'oa-widget.ts');
assertHas(widgetMain, 'minWidth: WIDGET_MIN_SIZE.width', 'oa-widget.ts');
assertHas(widgetMain, 'minHeight: WIDGET_MIN_SIZE.height', 'oa-widget.ts');
assertHas(widgetMain, 'view=oa-widget', 'oa-widget.ts');
assertHas(widgetMain, "query: { view: 'oa-widget' }", 'oa-widget.ts');
assertHas(widgetMain, "const SETTINGS_KEY = 'oaWidgetBounds'", 'oa-widget.ts');
assertHas(widgetMain, 'screen.getAllDisplays()', 'oa-widget.ts');
assertHas(widgetMain, 'resolveWidgetBounds', 'oa-widget.ts');
assertHas(widgetMain, 'resolveDockBounds', 'oa-widget.ts');
assertHas(widgetMain, 'setAlwaysOnTop', 'oa-widget.ts');
assertHas(widgetMain, 'pin: true', 'oa-widget.ts');
assertHas(widgetMain, 'desktop: false', 'oa-widget.ts');
assertHas(widgetMain, 'setMode(mode: string)', 'oa-widget.ts');
assertHas(widgetMain, "next === 'dock'", 'oa-widget.ts');
assertHas(widgetMain, 'syncWithConfig()', 'oa-widget.ts');
assertHas(widgetMain, 'sendEvent(event: PanelEvent)', 'oa-widget.ts');
assertHas(widgetMain, "webContents.send('epcp:event', event)", 'oa-widget.ts');
assertHas(widgetMain, 'destroy()', 'oa-widget.ts');
assertHas(widgetMain, 'persistBounds()', 'oa-widget.ts');
assertHas(widgetMain, 'win.hide()', 'oa-widget.ts');
assertHas(widgetMain, 'dockExpanded', 'oa-widget.ts');
assertHas(widgetMain, 'blur', 'oa-widget.ts');
assertHas(widgetMain, 'getCursorScreenPoint', 'oa-widget.ts');
assertHas(widgetMain, 'isPointInDockTrigger', 'oa-widget.ts');
assertHas(widgetMain, 'isPointInRect', 'oa-widget.ts');
assertHas(widgetMain, 'resolveDockWorkArea', 'oa-widget.ts');
assertHas(widgetMain, 'pollDockCursor', 'oa-widget.ts');

const mainIndex = source('electron/main/index.ts');
assertHas(mainIndex, "import { OaWidgetManager } from './oa-widget.js'", 'index.ts');
assertHas(mainIndex, 'new OaWidgetManager({ runtime })', 'index.ts');
assertHas(mainIndex, 'oaWidget', 'index.ts');
assertHas(mainIndex, 'oaWidget.syncWithConfig()', 'index.ts');
assertHas(mainIndex, 'oaWidget.destroy()', 'index.ts');
assertHas(mainIndex, "app.on('before-quit'", 'index.ts');

const ipcMain = source('electron/main/ipc.ts');
for (const op of [
  "'oaWidget.show'",
  "'oaWidget.hide'",
  "'oaWidget.toggle'",
  "'oaWidget.setMode'",
  "'oaWidget.getState'",
  "'oaWidget.openMain'"
]) {
  assertHas(ipcMain, op, 'ipc.ts');
}
assertHas(ipcMain, 'syncWithConfig()', 'ipc.ts');
assertHas(ipcMain, "op === 'updateConfig'", 'ipc.ts');
assertHas(ipcMain, 'oaWidget?.sendEvent(event)', 'ipc.ts');
assertHas(ipcMain, 'registerIpc', 'ipc.ts');
assertHas(ipcMain, 'oaWidget?: OaWidgetManager', 'ipc.ts');

// ---------------------------------------------------------------- 3. 前端视图与页面集成

const mainTsx = source('src/main.tsx');
assertHas(mainTsx, 'URLSearchParams', 'main.tsx');
assertHas(mainTsx, "'view'", 'main.tsx');
assertHas(mainTsx, "'oa-widget'", 'main.tsx');
assertHas(mainTsx, '<OaWidgetApp', 'main.tsx');

const widgetApp = source('src/features/oa/OaWidgetApp.tsx');
assertHas(widgetApp, 'OA 待办小工具', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'groupByTemplate: true', 'OaWidgetApp.tsx');
assertHas(widgetApp, '已合并 ', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'collapsedCount', 'OaWidgetApp.tsx');
assertHas(widgetApp, '邮件已读·持续追踪', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'P0 紧急必办', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'P1 重要关注', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'P2 一般提醒', 'OaWidgetApp.tsx');
assertHas(widgetApp, '已自动办理', 'OaWidgetApp.tsx');
assertHas(widgetApp, '已自动过滤', 'OaWidgetApp.tsx');
assertHas(widgetApp, '捞回并记住', 'OaWidgetApp.tsx');
assertHas(widgetApp, "'rescue'", 'OaWidgetApp.tsx');
assertHas(widgetApp, "'oaUpdateVerdict'", 'OaWidgetApp.tsx');
assertHas(widgetApp, 'remember: true', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'Dry-Run', 'OaWidgetApp.tsx');
assertHas(widgetApp, '真实执行', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'oaWidget.setMode', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'oaWidget.openMain', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'oaWidget.hide', 'OaWidgetApp.tsx');
assertHas(widgetApp, "'oa:updated'", 'OaWidgetApp.tsx');
assertHas(widgetApp, "'oa:remind'", 'OaWidgetApp.tsx');
assertHas(widgetApp, "'oa:p0_alert'", 'OaWidgetApp.tsx');
assertHas(widgetApp, 'app-drag', 'OaWidgetApp.tsx');
assertHas(widgetApp, 'app-no-drag', 'OaWidgetApp.tsx');

const oaUi = source('src/features/oa/oaUi.ts');
for (const label of ['邮件通知', '邮件反馈', '待办通知', '系统提醒', '任务提醒', '项目告警']) {
  assertHas(oaUi, label, 'oaUi.ts');
}
assertHas(oaUi, '邮件已读·持续追踪', 'oaUi.ts');
assertHas(oaUi, 'formatDdl', 'oaUi.ts');

const oaView = source('src/features/oa/OaView.tsx');
for (const label of ['待办归纳', '本地规则配置', '自动办理日志', '诊断与状态']) {
  assertHas(oaView, label, 'OaView.tsx');
}
for (const label of ['待处理', '已完成', '已过滤', '全部']) {
  assertHas(oaView, label, 'OaView.tsx');
}
assertHas(oaView, '同步并研判', 'OaView.tsx');
assertHas(oaView, '批量归并清理', 'OaView.tsx');
assertHas(oaView, '打开桌面小工具', 'OaView.tsx');
assertHas(oaView, '执行一次 Dry-Run 演练', 'OaView.tsx');
assertHas(oaView, '立即执行自动接收确认', 'OaView.tsx');
assertHas(oaView, '设计评分', 'OaView.tsx');
assertHas(oaView, '捞回并记住', 'OaView.tsx');
assertHas(oaView, 'oaAutoHandleEnabled', 'OaView.tsx');
assertHas(oaView, 'oaAutoHandleDryRun', 'OaView.tsx');
assertHas(oaView, 'capabilities', 'OaView.tsx');

const oaStore = source('src/stores/oaStore.ts');
for (const op of ['oaListMessages', 'oaListRules', 'oaSaveRule', 'oaDeleteRule', 'oaListAutoLogs', 'oaRunAutoHandle', 'oaListSchedules', 'oaBulkCleanup', 'oaUpdateVerdict', 'oaSync', 'oaTriage', 'oaStatus']) {
  assertHas(oaStore, op, 'oaStore.ts');
}
assertHas(oaStore, 'groupByTemplate: true', 'oaStore.ts 主面板应支持同源模板折叠');
assertHas(oaStore, 'remaining', 'oaStore.ts 手动同步并研判应按 remaining 循环排空');
assertHas(widgetApp, 'allowWhenDisabled: true', 'OaWidgetApp.tsx 手动刷新应支持总开关关闭时研判');
assertHas(widgetApp, 'remaining', 'OaWidgetApp.tsx 手动刷新应按 remaining 循环排空');

const appStore = source('src/stores/appStore.ts');
assertHas(appStore, "'oa'", 'appStore.ts');

const navRail = source('src/components/layout/NavRail.tsx');
assertHas(navRail, "id: 'oa'", 'NavRail.tsx');
assertHas(navRail, 'OA 归纳', 'NavRail.tsx');

const appTsx = source('src/App.tsx');
assertHas(appTsx, "from './features/oa/OaView'", 'App.tsx');
assertHas(appTsx, '<OaView />', 'App.tsx');
assertHas(appTsx, "'nav:openOa'", 'App.tsx');
assertHas(appTsx, "'oa:updated'", 'App.tsx');
assertHas(appTsx, "tab === 'oa'", 'App.tsx');

const palette = source('src/components/layout/CommandPalette.tsx');
assertHas(palette, "setTab('oa')", 'CommandPalette.tsx');
assertHas(palette, 'OA 消息归纳', 'CommandPalette.tsx');
assertHas(palette, 'OA 桌面待办小工具', 'CommandPalette.tsx');

const settingsView = source('src/features/settings/SettingsView.tsx');
assertHas(settingsView, 'OA 消息归纳与桌面待办小工具', 'SettingsView.tsx');
for (const key of [
  'oaWidgetEnabled',
  'oaPollIntervalSec',
  'oaMaskSensitive',
  'oaUseMock',
  'oaDndEnabled',
  'oaDndStart',
  'oaDndEnd',
  'oaAutoHandleEnabled',
  'oaAutoHandleDryRun',
  'oaAutoHandleDailyLimit'
]) {
  assertHas(settingsView, key, 'SettingsView.tsx');
}
assertHas(settingsView, '立即打开浮窗', 'SettingsView.tsx');
assertHas(settingsView, '隐藏浮窗', 'SettingsView.tsx');
assertHas(settingsView, '任务接收确认', 'SettingsView.tsx');
assertHas(settingsView, "invoke<any>('oaWidget.getState')", 'SettingsView.tsx');
assertHas(settingsView, "invoke<any>('oaWidget.show')", 'SettingsView.tsx');
assertHas(settingsView, "invoke<any>('oaWidget.hide')", 'SettingsView.tsx');
assertHas(settingsView, 'DeepSeek 官方 API 配置', 'SettingsView.tsx 现有模型配置应保留');

// ---------------------------------------------------------------- 4. 安全边界：零凭据接触 + IPC 白名单

const workbenchTodoFeed = source('src/features/oa/widget/WorkbenchTodoFeed.tsx');
const widgetSkeletons = source('src/features/oa/widget/WidgetSkeletons.tsx');

const rendererFiles = {
  'OaWidgetApp.tsx': widgetApp,
  'WorkbenchTodoFeed.tsx': workbenchTodoFeed,
  'WidgetSkeletons.tsx': widgetSkeletons,
  'OaView.tsx': oaView,
  'oaUi.ts': oaUi,
  'oaStore.ts': oaStore,
  'oa-widget.ts': widgetMain
};
for (const [name, text] of Object.entries(rendererFiles)) {
  for (const forbidden of ['aes_token', 'document.cookie', 'setting_rong', 'nodeIntegration: true']) {
    assertNotHas(text, forbidden, `${name} 不应接触凭据/不安全配置`);
  }
}

const allowedOps = new Set([
  'oaStatus',
  'oaListTypes',
  'oaSync',
  'oaListMessages',
  'oaOpenUrl',
  'oaTriage',
  'oaUpdateVerdict',
  'oaListRules',
  'oaSaveRule',
  'oaDeleteRule',
  'oaTickSchedules',
  'oaListSchedules',
  'oaBulkCleanup',
  'oaRunAutoHandle',
  'oaListAutoLogs',
  'oaGetMailGroup',
  'oaFetchMailDetail',
  'oaUpdateGroupVerdict',
  'oaWidget.show',
  'oaWidget.hide',
  'oaWidget.toggle',
  'oaWidget.setMode',
  'oaWidget.getState',
  'oaWidget.openMain',
  'getSettings',
  'listTodos',
  'scanTodos',
  'completeTodo',
  'dismissTodo'
]);
const invokeRe = /invoke(?:<[^>\n]*>)?\(\s*['"]([^'"]+)['"]/g;
for (const [name, text] of Object.entries({
  'OaWidgetApp.tsx': widgetApp,
  'WorkbenchTodoFeed.tsx': workbenchTodoFeed,
  'WidgetSkeletons.tsx': widgetSkeletons,
  'OaView.tsx': oaView,
  'oaStore.ts': oaStore
})) {
  let match;
  while ((match = invokeRe.exec(text))) {
    const op = match[1];
    assert.ok(allowedOps.has(op), `${name} 使用了非白名单 op：${op}`);
  }
}

// ---------------------------------------------------------------- 5. DESIGN.md + shadcn/ui + 双标签与主题改版验收

const designDoc = source('DESIGN.md');
assertHas(designDoc, 'style: mira', 'DESIGN.md');
assertHas(designDoc, 'base: radix', 'DESIGN.md');
assertHas(designDoc, 'iconLibrary: lucide', 'DESIGN.md');

const componentsJson = source('components.json');
assertHas(componentsJson, 'mira', 'components.json');
assertHas(componentsJson, '"lucide"', 'components.json');
assertHas(componentsJson, 'src/styles/tokens.css', 'components.json');

const tokensCss = source('src/styles/tokens.css');
assertHas(tokensCss, '--bg-base: #f5f7fa;', 'tokens.css 应保留浅色遗留变量');
assertHas(tokensCss, '--bg-base: #0f1115;', 'tokens.css 应保留深色遗留变量');
assertHas(tokensCss, '@import "./widget-theme.css";', 'tokens.css 应引入 widget-theme.css');

const widgetThemeCss = source('src/styles/widget-theme.css');
assertHas(widgetThemeCss, '@custom-variant dark', 'widget-theme.css');
assertHas(widgetThemeCss, '--signal-p0:', 'widget-theme.css');
assertHas(widgetThemeCss, '--signal-done:', 'widget-theme.css');
assertHas(widgetThemeCss, '@utility type-widget-title', 'widget-theme.css');
assertHas(widgetThemeCss, '@utility type-widget-mono', 'widget-theme.css');

for (const uiFile of [
  'button.tsx',
  'badge.tsx',
  'tabs.tsx',
  'card.tsx',
  'scroll-area.tsx',
  'collapsible.tsx',
  'select.tsx',
  'tooltip.tsx',
  'separator.tsx',
  'skeleton.tsx'
]) {
  const uiSrc = source(`src/components/ui/${uiFile}`);
  assert.ok(uiSrc.length > 0, `src/components/ui/${uiFile} 应存在`);
}

// 双标签、主题切换与主窗口深链
assertHas(widgetApp, '消息事项', 'OaWidgetApp.tsx 应包含消息事项标签');
assertHas(widgetApp, 'oa-widget-tab', 'OaWidgetApp.tsx 应持久化分类标签');
assertHas(widgetApp, 'oa-widget-theme', 'OaWidgetApp.tsx 应支持浮窗主题切换与持久化');
assertHas(widgetApp, 'epcp-theme', 'OaWidgetApp.tsx 应同步主窗口主题');
assertHas(widgetApp, "'listTodos'", 'OaWidgetApp.tsx 应拉取消息待办');
assertHas(widgetApp, "'scanTodos'", 'OaWidgetApp.tsx 应支持扫描消息待办');
assertHas(widgetApp, "'completeTodo'", 'OaWidgetApp.tsx 应支持完成消息待办');
assertHas(widgetApp, "'dismissTodo'", 'OaWidgetApp.tsx 应支持忽略消息待办');
assertHas(widgetApp, "'item:updated'", 'OaWidgetApp.tsx 应订阅工作台事件');
assertHas(workbenchTodoFeed, '待我拍板', 'WorkbenchTodoFeed.tsx 应分组展示待我拍板');
assertHas(workbenchTodoFeed, '置顶与排查中', 'WorkbenchTodoFeed.tsx 应分组展示置顶与排查中');
assertHas(workbenchTodoFeed, '打开工单', 'WorkbenchTodoFeed.tsx 应支持打开工单');
assertHas(ipcMain, "'nav:openTodo'", 'ipc.ts oaWidget.openMain 应支持工作台深链');
assertHas(appStore, 'epcp-theme', 'appStore.ts 应持久化主窗口主题');

// 禁止旧版左侧粗条纹与原始 Unicode Emoji
const mailGroupDetail = source('src/features/oa/widget/OaMailGroupDetail.tsx');
assertHas(mailGroupDetail, '近期提醒邮件明细', 'OaMailGroupDetail.tsx 应包含二级明细列表');
assertHas(mailGroupDetail, '返回列表', 'OaMailGroupDetail.tsx 应包含返回按钮');
assertHas(widgetApp, 'oaGetMailGroup', 'OaWidgetApp.tsx 应支持下钻查看邮件明细');
assertHas(settingsView, 'oaMailDeepFetchEnabled', 'SettingsView.tsx 应暴露邮件深度解析开关');
for (const [name, text] of Object.entries({
  'OaWidgetApp.tsx': widgetApp,
  'WorkbenchTodoFeed.tsx': workbenchTodoFeed,
  'WidgetSkeletons.tsx': widgetSkeletons,
  'OaMailGroupDetail.tsx': mailGroupDetail
})) {
  for (const banned of ['border-l-[3px]', '⏰', '⚡', '🛡', '<select', 'aes_token', 'document.cookie']) {
    assertNotHas(text, banned, `${name} 应遵守 DESIGN.md 与安全红线`);
  }
}

// 设置页 OA 分区只允许使用白名单中的 oaWidget.* / updateConfig
const settingsSectionStart = settingsView.indexOf('handleToggleOaWidget');
const settingsSectionEnd = settingsView.indexOf('handleSaveBindings');
const settingsOaSnippet = settingsSectionStart >= 0 && settingsSectionEnd > settingsSectionStart
  ? settingsView.slice(settingsSectionStart, settingsSectionEnd)
  : '';
assertHas(settingsOaSnippet, "invoke<any>('oaWidget.show')", 'SettingsView OA 分区');
assertHas(settingsOaSnippet, "invoke<any>('oaWidget.hide')", 'SettingsView OA 分区');
assertHas(settingsOaSnippet, "invoke<any>('updateConfig'", 'SettingsView OA 分区');

console.log('[PASS] OA M5 selftest: widget bounds, electron widget manager, IPC, OaView, OaWidgetApp, settings integration');
