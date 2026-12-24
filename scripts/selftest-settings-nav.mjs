/**
 * 前端设置二级菜单、导航栏检测更新入口与渲染层事件防抖自测。
 *
 * 覆盖：
 * 1. NavRail.tsx 在「系统设置」上方渲染独立「检测更新」入口、绑定 checkForUpdates/openModal 且移除设置按钮重复徽标
 * 2. SettingsView.tsx 采用左右双栏布局，严格按序定义 10 个二级菜单（「应用版本与在线更新」置底），
 *    仅在对应分组懒加载 patch.inspect / loadLogInfo / AgentsSection
 * 3. appStore.ts 导出 SettingsSection / openSettingsSection；UpdateModal.tsx 跳转 openSettingsSection('update')；
 *    CommandPalette.tsx 包含「检查应用更新」快捷命令
 * 4. App.tsx 与 OaWidgetApp.tsx 对高频 IPC 推送事件做防抖合并，且在卸载清理中 clearTimeout
 *
 * 运行：node scripts/selftest-settings-nav.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(import.meta.dirname, '..');
const read = (relPath) => readFileSync(join(repoRoot, relPath), 'utf8');

// ================================================================ 1. NavRail 手动检测更新入口
{
  const src = read('src/components/layout/NavRail.tsx');

  assert.ok(src.includes('useUpdaterStore'), 'NavRail 应读取 useUpdaterStore');
  assert.ok(src.includes('checkForUpdates'), 'NavRail 应绑定 checkForUpdates');
  assert.ok(src.includes('openModal'), 'NavRail 应绑定 openModal');
  assert.ok(src.includes('检测更新'), 'NavRail 应渲染「检测更新」入口');
  assert.ok(src.includes('检测中…'), 'NavRail 检测中态应显示「检测中…」');
  assert.ok(src.includes('animate-spin'), 'NavRail 检测中态应旋转图标');
  assert.ok(src.includes('disabled={updateChecking}'), 'NavRail 检测中态应禁用重复点击');
  assert.ok(src.includes("'有更新'") && src.includes("'待重启'"), 'NavRail 应展示更新状态徽标');

  // 「检测更新」按钮必须在「系统设置」按钮之前
  const updateBtnIdx = src.indexOf('onClick={handleCheckUpdateClick}');
  const settingsBtnIdx = src.indexOf("onClick={() => setTab('settings')}");
  assert.ok(updateBtnIdx > 0, 'NavRail 应存在 handleCheckUpdateClick 按钮');
  assert.ok(settingsBtnIdx > updateBtnIdx, '「检测更新」入口应位于「系统设置」按钮正上方');

  // 「系统设置」按钮上不应再重复挂载更新徽标
  const settingsBtnTail = src.slice(settingsBtnIdx);
  assert.ok(!settingsBtnTail.includes('updateHasAction'), '「系统设置」按钮不应重复渲染更新状态徽标');
  assert.ok(!settingsBtnTail.includes('updateBadgeLabel'), '「系统设置」按钮不应重复引用 updateBadgeLabel');

  console.log('PASS  [1] NavRail 独立「检测更新」入口位置、状态与防重复徽标');
}

// ================================================================ 2. SettingsView 左右双栏与懒加载
{
  const src = read('src/features/settings/SettingsView.tsx');

  // 验证 10 个二级菜单项及严格顺序
  const sectionsMatch = src.match(/export const SETTINGS_SECTIONS[\s\S]*?=\s*\[([\s\S]*?)\];/);
  assert.ok(sectionsMatch, 'SettingsView 应定义 SETTINGS_SECTIONS 菜单配置');
  const sectionBlock = sectionsMatch[1];

  const ids = [...sectionBlock.matchAll(/id:\s*'([a-z]+)'/g)].map((m) => m[1]);
  const expectedIds = [
    'model',
    'oa',
    'params',
    'patch',
    'projects',
    'agents',
    'bindings',
    'sensitive',
    'diagnostics',
    'update'
  ];
  assert.deepEqual(ids, expectedIds, 'SettingsView 左侧二级菜单应严格包含 10 项且按规定排序');

  const labels = [...sectionBlock.matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(labels[0], '模型与 API 配置', '第 1 项应为「模型与 API 配置」');
  assert.equal(labels[labels.length - 1], '应用版本与在线更新', '最后一项应为「应用版本与在线更新」');

  // 左右双栏结构
  assert.ok(src.includes('w-[208px]'), 'SettingsView 左侧二级菜单宽度应为 w-[208px]');
  assert.ok(src.includes('flex-1 min-w-0 overflow-y-auto'), 'SettingsView 右侧内容区应可独立滚动');
  assert.ok(src.includes('mt-auto') && src.includes('bottomSection'), '「应用版本与在线更新」应独立置底');

  // 初始挂载 useEffect 不应直接触发 loadPatch / patch.inspect / loadLogInfo
  const mountEffectMatch = src.match(/useEffect\(\(\)\s*=>\s*\{([\s\S]*?)\},\s*\[\]\);/);
  assert.ok(mountEffectMatch, 'SettingsView 应有初始挂载 useEffect');
  assert.ok(!mountEffectMatch[1].includes('loadPatch'), 'SettingsView 初始挂载时绝不能直接调用 loadPatch');
  assert.ok(!mountEffectMatch[1].includes('patch.inspect'), 'SettingsView 初始挂载时绝不能直接调用 patch.inspect');
  assert.ok(!mountEffectMatch[1].includes('loadLogInfo'), 'SettingsView 初始挂载时绝不能直接调用 loadLogInfo');

  // patch 仅在 settingsSection === 'patch' 时懒加载
  assert.ok(
    /settingsSection\s*!==\s*'patch'[\s\S]*?loadPatch\(/.test(src),
    "SettingsView 应在 settingsSection === 'patch' 时才懒加载 loadPatch"
  );

  // diagnostics 仅在 settingsSection === 'diagnostics' 时懒加载 loadLogInfo(150)
  assert.ok(
    /settingsSection\s*!==\s*'diagnostics'[\s\S]*?loadLogInfo\(150\)/.test(src),
    "SettingsView 应在 settingsSection === 'diagnostics' 时才懒加载 loadLogInfo(150)"
  );

  // AgentsSection 仅在 settingsSection === 'agents' 时渲染
  assert.ok(
    /settingsSection\s*===\s*'agents'\s*\?\s*<AgentsSection\s*\/>/.test(src),
    "AgentsSection 应仅在 settingsSection === 'agents' 时渲染"
  );
  // ProjectsSection 仅在 settingsSection === 'projects' 时渲染
  assert.ok(
    /settingsSection\s*===\s*'projects'\s*\?[\s\S]*?<ProjectsSection/.test(src),
    "ProjectsSection 应仅在 settingsSection === 'projects' 时渲染"
  );

  console.log('PASS  [2] SettingsView 10 项二级菜单顺序、置底更新项与按需懒加载');
}

// ================================================================ 3. appStore / UpdateModal / CommandPalette
{
  const storeSrc = read('src/stores/appStore.ts');
  assert.ok(storeSrc.includes('export type SettingsSection'), 'appStore 应导出 SettingsSection 类型');
  for (const key of ['model', 'oa', 'params', 'patch', 'projects', 'agents', 'bindings', 'sensitive', 'diagnostics', 'update']) {
    assert.ok(storeSrc.includes(`'${key}'`), `SettingsSection 应包含 '${key}'`);
  }
  assert.ok(storeSrc.includes("settingsSection: 'model'"), "settingsSection 默认值应为 'model'");
  assert.ok(storeSrc.includes('setSettingsSection:'), 'appStore 应实现 setSettingsSection');
  assert.ok(
    /openSettingsSection:\s*\([^)]+\)\s*=>\s*set\(\{\s*tab:\s*'settings',\s*settingsSection\s*\}\)/.test(storeSrc),
    "openSettingsSection 应同时设置 tab: 'settings' 与 settingsSection"
  );

  const modalSrc = read('src/components/UpdateModal.tsx');
  assert.ok(modalSrc.includes("openSettingsSection('update')"), "UpdateModal 应调用 openSettingsSection('update')");
  assert.ok(!modalSrc.includes("setTab('settings')"), "UpdateModal 不应再直接调用 setTab('settings')");

  const paletteSrc = read('src/components/layout/CommandPalette.tsx');
  assert.ok(paletteSrc.includes('检查应用更新'), 'CommandPalette 应提供「检查应用更新」快捷操作');
  assert.ok(paletteSrc.includes('useUpdaterStore'), 'CommandPalette 应接入 useUpdaterStore');
  assert.ok(paletteSrc.includes('前往系统设置'), 'CommandPalette 应保留「前往系统设置」入口');

  console.log('PASS  [3] appStore / UpdateModal / CommandPalette 更新与设置直达联动');
}

// ================================================================ 4. App.tsx 与 OaWidgetApp.tsx 渲染层事件防抖与卸载清理
{
  const appSrc = read('src/App.tsx');
  assert.ok(appSrc.includes('workbenchRefreshTimerRef'), 'App.tsx 应为工作台事件刷新维护防抖计时器');
  assert.ok(appSrc.includes('oaRefreshTimerRef'), 'App.tsx 应为 OA 事件刷新维护防抖计时器');
  assert.ok(
    /useAppStore\.getState\(\)\.tab\s*!==\s*'oa'/.test(appSrc),
    "App.tsx 仅应在 tab === 'oa' 时触发 useOaStore.getState().refreshFromEvent()"
  );
  assert.ok(
    appSrc.includes('scheduleWorkbenchRefresh') && appSrc.includes('scheduleOaRefresh'),
    'App.tsx 应通过防抖调度函数合并事件刷新'
  );
  assert.ok(
    appSrc.includes('window.clearTimeout(workbenchRefreshTimerRef.current)') &&
      appSrc.includes('window.clearTimeout(oaRefreshTimerRef.current)'),
    'App.tsx 应在卸载 cleanup 中清理所有防抖计时器'
  );
  // Toast 通知仍应即时触发
  assert.ok(
    appSrc.includes("notify('success', '排查已得出结论，请查看详情')") &&
      appSrc.includes("notify('info', `OA 提醒：") &&
      appSrc.includes("notify('warning', `OA 紧急事项（P0）："),
    'App.tsx 应保持 toast 通知即时弹出'
  );

  const widgetSrc = read('src/features/oa/OaWidgetApp.tsx');
  assert.ok(widgetSrc.includes('oaRefreshTimerRef'), 'OaWidgetApp.tsx 应为 refreshOa 维护防抖计时器');
  assert.ok(widgetSrc.includes('todoRefreshTimerRef'), 'OaWidgetApp.tsx 应为 loadTodos 维护防抖计时器');
  assert.ok(
    widgetSrc.includes('scheduleRefreshOa') && widgetSrc.includes('scheduleLoadTodos'),
    'OaWidgetApp.tsx 应通过防抖函数调度 refreshOa 与 loadTodos'
  );
  assert.ok(
    widgetSrc.includes('window.clearTimeout(oaRefreshTimerRef.current)') &&
      widgetSrc.includes('window.clearTimeout(todoRefreshTimerRef.current)'),
    'OaWidgetApp.tsx 应在卸载 cleanup 中清理所有防抖计时器'
  );

  console.log('PASS  [4] App.tsx 与 OaWidgetApp.tsx 渲染层事件防抖与卸载清理');
}

console.log('\nALL SETTINGS-NAV SELFTESTS PASSED (4/4)');
