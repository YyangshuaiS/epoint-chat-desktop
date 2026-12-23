# `epoint-chat-desktop` 23 项只读审查缺陷修复实施计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 分 4 个阶段修复只读审查报告（`gm_1797867091572_c2ce83`）核实的全部 23 项 Bug（高 7 / 中 11 / 低 5）及 2 项附带工程缺陷（`bootstrap.ts` 事件双发、`tsconfig` 启用真实类型检查后的历史基线错误），并补齐可重复执行的自动化回归自测。

**Architecture:** 遵循仓库既有分层（`core/` 纯 Node ESM 核心引擎 + `electron/main/` Electron 主进程与 IPC 壳层 + `src/` React 19/Zustand 渲染层 + `scripts/selftest-*.mjs` 纯 Node 回归自测），优先落地安全红线、数据一致性与启动/同步阻断项，再收口主进程协议边界与前端竞态/容错，最后启用真实 `typecheck` 闸门与全量构建验收。所有修改保持现有 ESM 模块风格与中文注释，新增自测夹具严禁包含真实项目名、人名或凭证。

**Tech Stack:** Electron 35、Node.js >= 22.5 (`node:sqlite`, `node:child_process`)、TypeScript 5.7、React 19、Zustand 5、Tailwind CSS v4、electron-vite 3。

---

## 0. 执行前确认项与基线核实

在动手修改前，以下 3 项已在当前工作区（`flyingfish`，分支 `YyangshuaiS/oa-message-widget-plan`）源码核实，需特别注意：

1. **[决策点 — H1 与现有自测存在设计冲突]**
   - `core/oa/auto-handler.js:1-47` 注释与 `matchHighRisk()` 声明高风险流程硬编码拒绝，但 `OaAutoHandler.run()`（第 526-535 行）跳过了步骤 2。
   - **关键历史事实**：`scripts/selftest-oa-m4-m6.mjs:565-586` 显式写有注释 `// 取消高风险关键词硬拦截后，含业务词（如支付/审批/合同）的开发任务接收确认可正常命中`，并断言「`【任务接收确认】支付接口优化`」可正常通过。
   - **方案 A（推荐：分级红线）**：恢复步骤 2 高风险检查，但区分「流程风险」与「开发任务业务词」：对**非 `task_confirm` 插件**无条件全文本调用 `matchHighRisk(msg.title, msg.contentText, msg.typeName)`；对 `task_confirm` 仅检查 `typeName`（如审批/报销/人事/发文类通知）及明确非任务确认页的标题，同时继续依赖页面 DOM 指纹（`#btnReceive` + 无未知必填项）做终态保护；同步更新 `auto-handler.js` 头部注释与 `selftest-oa-m4-m6.mjs` 用例使三者一致。
   - **方案 B（严格恢复全量硬拦截）**：按评审原文无条件拦截 `matchHighRisk(msg.title, msg.contentText, msg.typeName)`，写 `status: 'rejected_high_risk'`，同步将 `selftest-oa-m4-m6.mjs:565-586` 断言改回 `rejected_high_risk`（副作用：标题含「支付/审批/合同/金额」的开发任务接收确认将被拒绝自动确认）。
   - *Task 2 默认按方案 A 编写，若确认采用方案 B，直接按 Task 2 内备注替换判断条件即可。*

2. **[基线发现 — M11 启用真实 `typecheck` 会暴露既有 TS 错误]**
   - 实测 `npx tsc -p tsconfig.node.json --noEmit` 与 `npx tsc -p tsconfig.web.json --noEmit` 目前均以 `rc=2` 失败：
     - `tsconfig.node.json` 开启了 `composite: true` 但 `include` 未覆盖被导入的 `core/**/*.js` 与 `scripts/patch-mcp/**/*.js`，产生大量 `TS6307`。
     - 另存在 4 处真实 TS 错误：`electron/main/bootstrap.ts:226,232,233,372-440`、`electron/main/ipc.ts:82,97,109`、`electron/main/patch-service.ts:154`、`src/features/settings/ProjectsSection.tsx:155`。
   - Task 10 将一并修复上述配置与类型错误，确保 `pnpm run typecheck` 真正零错误通过。

3. **[环境差异 — L5 `pnpm-workspace.yaml`]**
   - 当前 worktree（`flyingfish`）根目录下不存在 `pnpm-workspace.yaml`（系主仓 `C:\gemini\epoint-chat-desktop` 的未跟踪本地文件）。Task 11 末尾包含针对主仓的检查与清理指令。

---

## 全量问题 → Task 映射总览

| 阶段 | Task | 覆盖问题 ID | 核心改动文件 |
| --- | --- | --- | --- |
| Phase 1：安全红线与启动/同步阻断 | Task 1 | **H2** | `scripts/patch-mcp/client-detect.js` |
| | Task 2 | **H1** | `core/oa/auto-handler.js`, `scripts/selftest-oa-m4-m6.mjs` |
| | Task 3 | **H3**, **L2** | `core/sync/syncer.js` |
| | Task 4 | **H4**, **M3** | `electron/main/index.ts`, `electron/main/ipc.ts`, `electron/main/notifier.ts`, `electron/main/shortcuts.ts` |
| Phase 2：主进程协议、核心引擎与存储加固 | Task 5 | **M1**, **M2**, **M7** | `core/api/routes.js`, `electron/main/ipc.ts`, `electron/main/ide-opener.ts`, `electron/main/oa-widget.ts`, `src/features/settings/SettingsView.tsx` |
| | Task 6 | **M4**, **M5(后端)**, **L1** | `core/parse/message.js`, `core/send/sender.js`, `core/store/db.js` |
| | Task 7 | **M6**, **M8**, **L4**, 附带双发事件 | `electron/main/deepseek-llm.ts`, `core/engines/claude-code.js`, `electron/main/bootstrap.ts`, `electron/main/ide-opener.ts`, `scripts/selftest-claude-engine.mjs` |
| Phase 3：前端竞态、容错与类型检查 | Task 8 | **H5**, **H7(工作台)**, **M5(前端)**, **M9(1)**, **L3(1)** | `src/stores/workbenchStore.ts`, `src/features/workbench/WorkbenchView.tsx` |
| | Task 9 | **H6**, **H7(全局)**, **M5(OA)**, **M9(2-4)**, **M10**, **L3(2-3)** | `src/components/ErrorBoundary.tsx`, `src/main.tsx`, `src/App.tsx`, `src/features/messages/MessagesView.tsx`, `src/components/layout/TitleBar.tsx`, `src/features/settings/AgentsSection.tsx`, `src/features/oa/OaView.tsx`, `src/features/oa/OaWidgetApp.tsx`, `src/features/oa/widget/OaMailGroupDetail.tsx`, `src/stores/oaStore.ts`, `src/features/settings/ProjectsSection.tsx`, `src/components/layout/CommandPalette.tsx`, `src/stores/appStore.ts` |
| | Task 10 | **M11** + TS 基线清理 | `package.json`, `tsconfig.node.json`, `src/features/settings/SettingsView.tsx`, `src/App.tsx`, `src/features/audit/AuditView.tsx`, `src/features/reports/ReportsView.tsx`, `electron/main/bootstrap.ts`, `electron/main/ipc.ts`, `electron/main/patch-service.ts`, `src/features/settings/ProjectsSection.tsx` |
| Phase 4：回归自测与总验收 | Task 11 | 全量回归 + **L5** | `scripts/selftest-bugfix-regressions.mjs`, `scripts/run-selftests.mjs` |

---

## Phase 1：安全红线、核心同步与启动竞态修复

### Task 1: [H2] 修复 `client-detect.js` PowerShell / cmd 命令注入漏洞

**Files:**
- Modify: `scripts/patch-mcp/client-detect.js:1-10, 118-165`
- Test: `scripts/selftest-bugfix-regressions.mjs`（在 Task 11 统一汇总或本步先建雏形）

**Step 1: 准备最小回归验证脚本（先红后绿）**
在 `scripts/selftest-bugfix-regressions.mjs` 中编写针对 `client-detect.js` 的静态/运行校验：
- 导入 `inspectClientRunning` 传入恶意路径 `C:\\fake\\$(calc)" & echo pwned`（不能触发 `cmd.exe` 执行或抛出未捕获异常）。
- 源码断言 `client-detect.js` 不再使用 `execSync(\`powershell` 拼接字符串，而是使用 `execFileSync('powershell', ...)` + `EPOINT_CLIENT_DIR`。

**Step 2: 修改 `scripts/patch-mcp/client-detect.js`**
- 将顶部导入由 `execSync` 补充为 `execFileSync`（`stopClient` 中 `taskkill` 也同步改为 `execFileSync('taskkill', ['/PID', String(pid), '/F', '/T'], ...)`）。
- 改写 `clientProcessIds(clientDir = '', mcpPort = ...)`:
  ```js
  function clientProcessIds(clientDir = '', mcpPort = Number(process.env.EPOINT_MCP_PORT) || 9527) {
    const port = Math.max(1, Math.min(65535, Math.trunc(Number(mcpPort) || 9527)));
    const normalizedDir = clientDir ? normalize(String(clientDir)) : '';
    const script = [
      '$ids = New-Object System.Collections.Generic.List[int]',
      '$dir = $env:EPOINT_CLIENT_DIR',
      'try {',
      '  Get-Process -ErrorAction SilentlyContinue | Where-Object {',
      '    $_.Path -and (',
      '      ($dir -and $_.Path.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase)) -or',
      "      $_.Path -like '*\\EpointMsg\\*'",
      '    )',
      '  } | ForEach-Object { $ids.Add($_.Id) }',
      '} catch {}',
      `try { Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { if ($_.OwningProcess -gt 0) { $ids.Add([int]$_.OwningProcess) } } } catch {}`,
      '$ids | Select-Object -Unique'
    ].join('; ');
    try {
      const out = execFileSync('powershell', ['-NoProfile', '-Command', script], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, EPOINT_CLIENT_DIR: normalizedDir }
      });
      return out
        .split(/\r?\n/)
        .map((line) => Number(line.trim()))
        .filter((id) => Number.isInteger(id) && id > 0);
    } catch {
      return [];
    }
  }
  ```

**Step 3: 验证**
Run: `node scripts/selftest-bugfix-regressions.mjs`
Expected: `client-detect` 命令注入防护用例 PASS。

**Step 4: Commit**
```bash
git add scripts/patch-mcp/client-detect.js scripts/selftest-bugfix-regressions.mjs
git commit -m "fix(security): prevent PowerShell command injection in clientProcessIds"
```

---

### Task 2: [H1] 补齐 OA 自动办理高风险流程红线校验（需确认方案 A / B）

**Files:**
- Modify: `core/oa/auto-handler.js:1-47, 520-555`
- Modify: `scripts/selftest-oa-m4-m6.mjs:530-590`

**Step 1: 确认红线策略并更新自测（先红后绿）**
- **若采用方案 A（推荐：分级红线，兼容既有开发任务接收确认自测）**：
  - 在 `scripts/selftest-oa-m4-m6.mjs` 的 M6 段落新增：
    1. 非 `task_confirm` 自定义白名单插件遇到含高风险词消息 → 必须写入 `status: 'rejected_high_risk'` 且不调用 `executeDryRun`/`executeLive`。
    2. `task_confirm` 遇到 `typeName` 本身命中高风险（如「报销审批」「人事审批」「正式发文」）的消息 → 必须写入 `status: 'rejected_high_risk'`。
    3. 保留开发任务 `typeName: '任务提醒'` + `title: '【任务接收确认】支付接口优化'` 走页面指纹校验放行（与业务需求一致）。
- **若采用方案 B（严格恢复全量硬拦截）**：
  - 将 `scripts/selftest-oa-m4-m6.mjs:565-586` 中 4 条高风险消息及 `risk-live-approval` 的期望状态全部改为 `rejected_high_risk`，且验证 `is_read` 仍为 `0`。

**Step 2: 运行现有自测确认新增用例先失败**
Run: `node scripts/selftest-oa-m4-m6.mjs`
Expected: 新增高风险拦截断言 FAIL。

**Step 3: 修改 `core/oa/auto-handler.js:526-535`**
在 `// 1) 插件白名单匹配` 之后、`// 3) 页面指纹校验` 之前插入步骤 `2)`：
```js
      // 2) 高风险流程硬编码红线校验（不可被配置绕过）
      // 方案 A：非 task_confirm 插件全文本强检；task_confirm 仅放行标题中的开发业务词，
      // 但 typeName 命中审批/资金/人事/发文流程时仍无条件硬拒绝。
      // （若选用方案 B，直接改为：const highRisk = matchHighRisk(msg.title, msg.contentText, msg.typeName);）
      const highRisk =
        pluginId === 'task_confirm' && !plugin.enforceFullHighRiskText
          ? matchHighRisk(msg.typeName)
          : matchHighRisk(msg.title, msg.contentText, msg.typeName);
      if (highRisk) {
        logs.push(
          this._writeLog({
            messageGuid: msg.messageGuid,
            pluginId,
            mode: dryRun ? 'dry_run' : 'live',
            status: 'rejected_high_risk',
            reason: `命中高风险流程红线（${highRisk.label}），无条件拒绝自动办理`,
            linkUrl: msg.linkUrl,
            pageFingerprint: '',
            createdAt: now
          })
        );
        todayCount += 1;
        processed += 1;
        continue;
      }
```
同步更新 `core/oa/auto-handler.js` 文件头部注释，精确说明该红线策略。

**Step 4: 验证**
Run: `node scripts/selftest-oa-m4-m6.mjs`
Expected: 退出码 0，全部断言 PASS。

**Step 5: Commit**
```bash
git add core/oa/auto-handler.js scripts/selftest-oa-m4-m6.mjs
git commit -m "fix(oa): enforce high-risk guardrail step in OaAutoHandler.run"
```

---

### Task 3: [H3, L2] 修复会话增量同步 `complete=1` 重复向上翻页与 `enrichNames` N+1 查询

**Files:**
- Modify: `core/sync/syncer.js:149-195, 330-398`
- Test: `scripts/selftest-bugfix-regressions.mjs`

**Step 1: 添加回归测试（先红后绿）**
构造带 mock `bridge.history` 计数器的 `Syncer` 实例：
1. 预置 `sync_state`（`complete = 1, oldest_loaded = 1000, newest_loaded = 2000`）与本地消息。
2. 模拟增量同步时 `fetchDownward` 拉到 1 条新消息（`sentTime = 3000`）。
3. 断言 `bridge.history` 仅被调用向下增量拉取（`before: false`），**绝不再发起** `before: true` 向上历史翻页，且同步后 `sync_state.complete` 仍保持 `1`。
4. 断言 `enrichNames()` 批量解析多个未知 sender 时，对 `profiles` 表仅查询一次（非 N+1）。

**Step 2: 修改 `core/sync/syncer.js`**
1. 第 159-166 行修改为：
   ```js
    // 历史续拉：
    // - complete = 1：历史上已完整拉到底，增量同步只需 fetchDownward，跳过向上翻页
    // - complete = 0 且有 oldest_loaded：从已加载最早时间继续向上续拉
    // - 首次同步（无 state）：从 localNewest || 0 开始向上拉取
    if (state && Number(state.complete) === 1) {
      hasMore = false;
    } else if (state && !Number(state.complete) && Number(state.oldest_loaded) > 0) {
      cursor = Number(state.oldest_loaded);
    } else {
      cursor = localNewest || 0;
    }
   ```
2. 第 334-336 行优化 N+1：
   ```js
    const knownProfiles = this.profileNames();
    const unknown = rows
      .map((row) => row.senderId)
      .filter((id) => id && id.length > 8 && !knownProfiles.has(id));
   ```
3. 删除第 392-394 行未使用的死代码 `function total(list)`。

**Step 3: 验证**
Run: `node scripts/selftest-bugfix-regressions.mjs; node scripts/selftest-flow.mjs`
Expected: 均 PASS。

**Step 4: Commit**
```bash
git add core/sync/syncer.js scripts/selftest-bugfix-regressions.mjs
git commit -m "fix(sync): skip upward history paging when complete=1 and avoid N+1 profile lookup"
```

---

### Task 4: [H4, M3] 修复单实例锁阻断、`whenReady` 异常兜底与 `mainWindow` 销毁防护

**Files:**
- Modify: `electron/main/index.ts:1-231`
- Modify: `electron/main/ipc.ts:80-105, 330-355`
- Modify: `electron/main/notifier.ts:44-66`
- Modify: `electron/main/shortcuts.ts:6-20`

**Step 1: 修改 `electron/main/index.ts`**
1. 导入 `dialog`（`import { app, BrowserWindow, dialog, shell } from 'electron';`）。
2. 新增安全获取主窗口辅助函数：
   ```ts
   function getLiveMainWindow(): BrowserWindow | null {
     return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
   }
   ```
3. 在 `createWindow()` 中监听 `closed` 释放引用：
   ```ts
   mainWindow.on('closed', () => {
     mainWindow = null;
   });
   ```
4. 将 `app.on('second-instance', ...)`、`app.whenReady().then(...).catch(...)`、`app.on('before-quit', ...)` 全部包裹在 `if (!gotLock) { app.quit(); } else { ... }` 中，确保双开时第二个实例绝不注册 `whenReady` 与初始化 SQLite。
5. `second-instance` 中改为通过 `getLiveMainWindow()` 操作窗口；`registerIpc`、`setupNotifier`、`registerShortcuts`、`setupTray` 全部传入 `() => getLiveMainWindow()`。
6. 为 `app.whenReady().then(...)` 补全 `.catch((error) => { ... })`：记录错误日志、`dialog.showErrorBox('启动失败', ...)`，然后 `isQuitting = true; app.quit();`。

**Step 2: 补齐下游模块 `isDestroyed()` 检查**
- `electron/main/ipc.ts:80-105`：`dialog.pickDirectory` / `dialog.pickFile` 先判断 `const win = getWindow(); const liveWin = win && !win.isDestroyed() ? win : undefined;`（注意：Electron `showOpenDialog` 重载在无父窗口时应传单参数 `dialog.showOpenDialog(options)`，传 `undefined` 会触发 TS2345！统一写成 `liveWin ? dialog.showOpenDialog(liveWin, opts) : dialog.showOpenDialog(opts)`，顺手消除 TS2345）。
- `electron/main/ipc.ts:330-355`：`window.minimize`/`toggleMaximize`/`isMaximized`/`close` 均做 `if (!win || win.isDestroyed())` 防护。
- `electron/main/notifier.ts:45-64` & `electron/main/shortcuts.ts:9-18`：判断 `if (!win || win.isDestroyed()) return;`。

**Step 3: 验证**
Run: `node scripts/selftest-oa-m5.mjs`
Expected: PASS（且不破坏任何字面断言）。

**Step 4: Commit**
```bash
git add electron/main/index.ts electron/main/ipc.ts electron/main/notifier.ts electron/main/shortcuts.ts
git commit -m "fix(electron): gate app startup on single-instance lock and guard destroyed windows"
```

---

## Phase 2：主进程协议边界、核心引擎与存储加固

### Task 5: [M1, M2, M7] 修复 `updateConfig` 错误语义、外部路径边界/URL 编码及 `OaWidgetManager.setMode()`

**Files:**
- Modify: `core/api/routes.js:390-405`
- Modify: `electron/main/ipc.ts:152-165, 432-445`
- Modify: `electron/main/ide-opener.ts:110-155`
- Modify: `electron/main/oa-widget.ts:551-578`
- Modify: `src/features/settings/SettingsView.tsx:1140-1160`
- Test: `scripts/selftest-bugfix-regressions.mjs`

**Step 1: [M1] 统一 `updateConfig` 校验失败语义**
- `core/api/routes.js:391-398`：将两处 `return { ok: false, error: ... }` 改为 `throw new Error(...)`，使 `dispatch()` 统一返回 `{ ok: false, error }` 而非 `{ ok: true, data: { ok: false, error } }`。
- `electron/main/ipc.ts:433`：保留防御性检查 `if (op === 'updateConfig' && result.ok && (result.data as { ok?: boolean } | null)?.ok !== false)`，防止未来同类 handler 再次触发误联动。
- `src/features/settings/SettingsView.tsx:1143-1155`：将「选择安装目录」按钮 `onClick` 用 `try / catch` 包裹，失败时 `notify('error', ...)`，避免未捕获异常。

**Step 2: [M2] 限制 `desktop.openExternal` 与 `ide.openLocation` 路径边界并做 URL 编码**
- `electron/main/ipc.ts:153-163` (`desktop.openExternal`)：
  - 允许 `https://`、`http://`、`vscode://` 协议调用 `shell.openExternal`。
  - 对于本地路径 `shell.openPath(target)`：
    1. 解析 `resolved = resolve(target)`，拒绝 UNC 路径（`^\\\\`）及危险可执行扩展名（`.exe`, `.bat`, `.cmd`, `.com`, `.msi`, `.ps1`, `.vbs`, `.js`, `.wsf`, `.scr`, `.lnk`）。
    2. 校验 `resolved` 必须位于白名单根目录内（`dataDir(runtime.config)`、已配置项目的 `repoProject`/`repoProvince`/`repoProduct`/`agentCwd`、或 `runtime.config.clientDir`），越界则 `throw new Error('拒绝打开允许目录范围之外的路径')`。
- `electron/main/ide-opener.ts:111-150` (`openCodeLocation`)：
  - 引入 `resolve, relative`（from `node:path`），新增 `isPathInsideRoot(candidateAbs, rootDir)`：用 `relative(resolve(rootDir), resolve(candidateAbs))` 判断不以 `..` 开头且非绝对路径。
  - 若 `isAbsolute(rawPath)`：必须命中至少一个 `candidateRoots` 内且存在，禁止放行任意绝对路径。
  - 若为相对路径：拼接 `const candidate = resolve(root, cleanRel);`，必须先满足 `isPathInsideRoot(candidate, root)` 且 `existsSync(candidate)`。
  - 第 137 / 146 行对 `vscode://file/` 与 `cursor://file/` 路径进行分段编码：
    ```ts
    const encodedPath = normalized
      .split('/')
      .map((seg, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
      .join('/');
    await shell.openExternal(`vscode://file/${encodedPath}:${lineArg}`);
    ```
    （`cursor://file/` 同理，确保 Windows 盘符 `C:` 不被编成 `C%3A` 而中文和空格被正确编码）。

**Step 3: [M7] 修复 `OaWidgetManager.setMode()` 在总开关关闭时误建隐藏窗口**
- `electron/main/oa-widget.ts:551-577`：
  - 变更 `this.mode = next; this.dockSuspended = false;` 后，先检查 `if (this.runtime.config?.oaWidgetEnabled !== true)`：若总开关关闭，仅将 `mode` 落盘到 `oaWidgetBounds` 设置、调用 `this.emitState()` 并直接 `return { ...this.getState(), ok: true }`，**绝不调用 `this.ensureWindow()`**。

**Step 4: 验证**
Run: `node scripts/selftest-config.mjs; node scripts/selftest-oa-m5.mjs; node scripts/selftest-bugfix-regressions.mjs`
Expected: 全部 PASS。

**Step 5: Commit**
```bash
git add core/api/routes.js electron/main/ipc.ts electron/main/ide-opener.ts electron/main/oa-widget.ts src/features/settings/SettingsView.tsx
git commit -m "fix(ipc): enforce path boundaries, fix updateConfig error envelope and widget setMode guard"
```

---

### Task 6: [M4, M5(后端), L1] 修复 `@提及` 误判、发送内存并发锁与 SQLite 稳定性

**Files:**
- Modify: `core/parse/message.js:130-185`
- Modify: `core/send/sender.js:20-35, 155-235`
- Modify: `core/store/db.js:222-265, 330-345`
- Test: `scripts/selftest-bugfix-regressions.mjs`

**Step 1: 编写回归测试（先红后绿）**
在 `scripts/selftest-bugfix-regressions.mjs` 中覆盖：
1. `[M4]` 名片/自定义消息 `content = { type: 1, userId: 'u_card_owner' }`（无 `mentionedInfo`）调用 `mentionedOf(raw, content)` 必须返回 `{ userIds: [], all: false }`；标准 `content = { mentionedInfo: { type: 1 } }` 返回 `{ userIds: [], all: true }`；`normalizeMessage({ messageUId: 'u1', conversationType: 0, targetId: 't1' })` 返回 `conversationType === 1` 且 `conversationId === '1_t1'`。
2. `[M5]` 并发调用两次相同内容的 `sender.deliver(...)`（mock `bridge.sendMessage` 延迟 50ms），第 2 次必须立即被 `inFlight` 锁拦截（返回 `{ ok: false, code: 'IN_FLIGHT', ... }` 或去重），`bridge.sendMessage` 仅被调用 1 次。
3. `[L1]` `store.transaction(() => store.transaction(() => ...))` 嵌套事务正常提交；内层抛错仅回滚到 savepoint 不破坏外层事务；`PRAGMA busy_timeout` 返回 `5000`；清理过期备份时连带删除 `.db-wal` 和 `.db-shm`。

**Step 2: 修改 `core/parse/message.js:130-185`**
```js
export function mentionedOf(raw, content) {
  const candidates = [
    content && content.mentionedInfo,
    content && content.mentionInfo,
    content && content.mentioned,
    raw && raw.mentionedInfo,
    raw && raw.mentionInfo,
    raw && raw.mentioned
  ];
  for (const info of candidates) {
    if (!info || typeof info !== 'object') continue;
    const rawList = info.userIdList || info.userIds || info.userId || info.users || [];
    const list = (Array.isArray(rawList) ? rawList : [rawList])
      .map((item) => (typeof item === 'string' ? item : item && (item.id || item.userId || item.user_id)))
      .filter(Boolean)
      .map((item) => String(item));
    const all = Number(info.type) === 1 || info.all === true || info.allMembers === true;
    if (list.length || all) return { userIds: list, all };
  }
  return { userIds: [], all: false };
}
```
在 `normalizeMessage()` 第 169 行统一：
```js
const conversationType = Number(pick(raw, 'conversationType') ?? fallbackConv.conversationType ?? 1) || 1;
```

**Step 3: 修改 `core/send/sender.js`**
- 在 `Sender` 构造函数初始化 `this.inFlight = new Set();`。
- 在 `deliver()` 计算出 `idempotencyKey` 后立即检查：
  ```js
  if (this.inFlight.has(idempotencyKey)) {
    return { ok: false, code: 'IN_FLIGHT', message: '相同内容正在发送中，请勿重复提交' };
  }
  this.inFlight.add(idempotencyKey);
  try {
    // 原有判重、限流、发送与审计逻辑
  } finally {
    this.inFlight.delete(idempotencyKey);
  }
  ```

**Step 4: 修改 `core/store/db.js`**
1. 第 226 行后新增：`db.exec('PRAGMA busy_timeout = 5000');`。
2. 为 `store` 增加 `let txDepth = 0;`，改写 `transaction(fn)` 使用 `SAVEPOINT` 支持嵌套事务：
   ```js
   transaction(fn) {
     const depth = txDepth;
     const sp = `sp_${depth}`;
     txDepth += 1;
     db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${sp}`);
     try {
       const result = fn();
       db.exec(depth === 0 ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
       return result;
     } catch (error) {
       try {
         if (depth === 0) db.exec('ROLLBACK');
         else {
           db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
           db.exec(`RELEASE SAVEPOINT ${sp}`);
         }
       } catch {
         /* 回滚失败时保留原始错误 */
       }
       throw error;
     } finally {
       txDepth = Math.max(0, txDepth - 1);
     }
   },
   ```
3. 第 336-340 行清理过期备份时同步清理 `-wal` 与 `-shm`：
   ```js
   for (const name of files.slice(6)) {
     rmSync(join(dir, name), { force: true });
     rmSync(join(dir, `${name}-wal`), { force: true });
     rmSync(join(dir, `${name}-shm`), { force: true });
   }
   ```

**Step 5: 验证**
Run: `node scripts/selftest-bugfix-regressions.mjs; node scripts/selftest-items.mjs; node scripts/selftest-flow.mjs`
Expected: 全部 PASS。

**Step 6: Commit**
```bash
git add core/parse/message.js core/send/sender.js core/store/db.js scripts/selftest-bugfix-regressions.mjs
git commit -m "fix(core): fix mention parsing, add sender in-flight lock, harden SQLite transactions"
```

---

### Task 7: [M6, M8, L4, 附带双发事件] 修复 LLM 熔断/取消、Claude Code Windows 参数转义、日志轮转与事件去重

**Files:**
- Modify: `electron/main/deepseek-llm.ts:390-470`
- Modify: `core/engines/claude-code.js:58-76, 165-252`
- Modify: `electron/main/bootstrap.ts:55-75, 215-230`
- Modify: `electron/main/ide-opener.ts:50-65`
- Modify: `scripts/selftest-claude-engine.mjs`

**Step 1: [M6] 修复 `electron/main/deepseek-llm.ts`**
1. 第 394-396 行先判断外部主动取消再判断超时：
   ```ts
   } catch (error) {
     if (request.signal?.aborted) {
       throw new Error('模型请求已取消');
     }
     if (controller.signal.aborted) {
       throw new Error(`模型调用超时（${Math.round(timeoutMs / 1000)} 秒未完成）`);
     }
     throw error;
   }
   ```
2. 第 460-463 行备选模型也失败时，重置 `this.primaryCooldownUntil = 0;`（避免主备双故障时后续 2 分钟持续绕过主模型直打已故障的备选模型）。
3. 同步检查第 421-428 行：冷却期内直连备选失败时，若为连通性/5xx 错也清零 `this.primaryCooldownUntil = 0`，让下次调用可重新探测主模型。

**Step 2: [M8] 修复 `core/engines/claude-code.js`**
1. `buildCommand`（第 62-75 行）：在 Windows `.cmd/.bat` 分支对每个参数规范化去除非盘符根目录的尾随反斜杠（如 `D:\repo\` → `D:\repo`，但保留 `D:\` 转为 `D:/`），彻底避免 `\"` 转义吞掉闭合引号：
   ```js
   const sanitizeWinCmdArg = (arg) => {
     const s = String(arg);
     if (/^[a-zA-Z]:\\+$/.test(s)) return `${s.slice(0, 2)}/`;
     return s.replace(/\\+$/, '');
   };
   ```
2. `Gate.acquire(limit, signal)`（第 168-175 行）：支持 `signal` 中断排队等待，若排队期间被 abort 则从 `waiters` 移除并立即 reject `new Error('排查已被取消')`。
3. `runClaudeCode`（第 211-248 行）：在 `gate.acquire(concurrency, signal)` 前与 `spawn()` 前均先判 `if (signal?.aborted) throw new Error('排查已被取消');`，杜绝已取消请求还去拉起子进程。
4. 在 `scripts/selftest-claude-engine.mjs` 补充尾随反斜杠参数测试与提前 `AbortController.abort()` 取消测试。

**Step 3: [L4 + 附带] 修复 `bootstrap.ts` 日志轮转与双发事件、移除 `ide-opener.ts` 个人路径**
1. `electron/main/bootstrap.ts:61-65`：写入 `desktop.log` 前每 64 次写入或按简单大小检查 `statSync(logPath).size > 5 * 1024 * 1024`（5MB）时轮转至 `desktop.log.1`（覆盖旧 `.1`），防止日志无限膨胀。
2. `electron/main/bootstrap.ts:219-224`：先核查全 `src/` 与 `electron/` 监听的所有事件名均为冒号风格（如 `invest:phase`、`invest:debounce`、`invest:concluded`、`invest:round`、`invest:stopped`、`invest:timeout`），移除重复广播 `if (type !== normalized) emit(type, payload);`，统一只发 `emit(normalized, payload)`。
3. `electron/main/ide-opener.ts:50-65`：移除硬编码的个人开发机路径 `'C:\\eclipse4.15.20200908\\eclipse4.15\\eclipse\\eclipse.exe'`，改为支持环境变量 `process.env.ECLIPSE_HOME` + 通用默认路径（`C:\eclipse\eclipse.exe`、`D:\eclipse\eclipse.exe`）。

**Step 4: 验证**
Run: `node scripts/selftest-claude-engine.mjs; node scripts/selftest-llm.mjs; node scripts/selftest-investigation.mjs`
Expected: 全部 PASS。

**Step 5: Commit**
```bash
git add electron/main/deepseek-llm.ts core/engines/claude-code.js electron/main/bootstrap.ts electron/main/ide-opener.ts scripts/selftest-claude-engine.mjs
git commit -m "fix(engine): fix LLM abort/failover reset, Claude cmd escaping, log rotation and duplicate events"
```

---

## Phase 3：前端竞态、崩溃兜底、交互修复与类型检查

### Task 8: [H5, H7(工作台), M5(前端), M9(1), L3(1)] 加固工作台 Store 与 View

**Files:**
- Modify: `src/stores/workbenchStore.ts:145-357`
- Modify: `src/features/workbench/WorkbenchView.tsx:100-190`

**Step 1: 修改 `src/stores/workbenchStore.ts`**
1. 引入 `useAppStore`（通过 `useAppStore.getState().notify('error', ...)` 统一报错），在 store state 中新增 `detailReqSeq: number`（初始 `0`）。
2. **[H5] `selectTodo(todoId)`**：
   ```ts
   selectTodo: async (todoId) => {
     if (!todoId) return;
     const seq = get().detailReqSeq + 1;
     set({ selectedId: todoId, loadingDetail: true, detailReqSeq: seq });
     try {
       const detail = await invoke<TodoDetail>('openTodo', { todoId });
       if (get().detailReqSeq !== seq || get().selectedId !== todoId) return;
       set((s) => {
         const nextTexts = { ...s.draftTexts };
         if (detail?.draft && nextTexts[todoId] === undefined) {
           nextTexts[todoId] = detail.draft.replyText || detail.draft.content || '';
         }
         return { detail, draftTexts: nextTexts };
       });
     } catch (error) {
       if (get().detailReqSeq === seq) {
         useAppStore.getState().notify('error', `加载事项详情失败：${error instanceof Error ? error.message : String(error)}`);
       }
     } finally {
       if (get().detailReqSeq === seq) {
         set({ loadingDetail: false });
       }
     }
   },
   ```
3. **[M9-1] `loadList()`**：修正 3 分支遗漏（当原 `current` 不在新 `items` 中且 `items.length > 0` 时，自动切到 `items[0].id`）：
   ```ts
   if (current && items.some((x) => x.id === current)) {
     await get().selectTodo(current);
   } else if (items.length) {
     await get().selectTodo(items[0].id);
   } else {
     set({ selectedId: '', detail: null });
   }
   ```
   同时为 `loadList()` 补齐 `catch` 弹出错误 Toast。
4. **[H5 + M5] `sendDraft()` & 写操作防重入**：
   - `sendDraft` 入口强校验：`if (get().busyOp) return null; if (!detail?.draft || !todoId || detail.todo?.id !== todoId) return null;`。
   - `startInvestigation`、`stopInvestigation`、`createManualDraft`、`saveDraft`、`completeTodo`、`dismissTodo`、`reviewSingleResolution` 入口均加 `if (get().busyOp) return;` 防重入。
5. **[H7] 补齐其余异步方法异常捕获**：`flushDebounce`、`togglePin`、`setDueAt`、`toggleSendMode`、`clearSuspected`、`startInvestigation`、`stopInvestigation`、`createManualDraft`、`saveDraft`、`completeTodo`、`dismissTodo` 均捕获异常并 `notify('error', ...)`（`setDueAt` 返回 `boolean` 供调用方判断是否成功）。

**Step 2: 修改 `src/features/workbench/WorkbenchView.tsx`**
1. **[H7] `pickDuePreset`（第 177-185 行）**：改为 `async`，`const ok = await setDueAt(todo.id, d.getTime());`，仅当 `ok` 为真时关闭菜单并弹 `notify('success', ...)`。
2. **[L3] 倒计时 `setInterval`（第 113-118 行）**：每次 tick 检查 `if (now >= activeDebounce.fireAt) { clearInterval(id); }`，到期立即停止定时器避免每秒全量重渲染。

**Step 3: Commit**
```bash
git add src/stores/workbenchStore.ts src/features/workbench/WorkbenchView.tsx
git commit -m "fix(workbench): prevent selectTodo race, guard sendDraft, handle async errors and stop expired timer"
```

---

### Task 9: [H6, H7(全局), M5(OA), M9(2-4), M10, L3(2-3)] 全局 ErrorBoundary、消息/OA/浮窗/项目管理修复

**Files:**
- Create: `src/components/ErrorBoundary.tsx`
- Modify: `src/main.tsx`
- Modify: `src/features/messages/MessagesView.tsx:40-108`
- Modify: `src/components/layout/TitleBar.tsx:155-178`
- Modify: `src/features/settings/AgentsSection.tsx:128-140`
- Modify: `src/features/oa/OaView.tsx:240-252`
- Modify: `src/features/oa/OaWidgetApp.tsx:390-430`
- Modify: `src/features/oa/widget/OaMailGroupDetail.tsx:210-250`
- Modify: `src/stores/oaStore.ts:225-242`
- Modify: `src/features/settings/ProjectsSection.tsx:15-175, 270-315, 415-430`
- Modify: `src/components/layout/CommandPalette.tsx:25-38`
- Modify: `src/stores/appStore.ts:110-123`

> **注意（来自 Hindsight 工程契约）**：修改 `OaWidgetApp.tsx` 与 `src/features/oa/widget/` 时，必须保持 `scripts/selftest-oa-m5.mjs` 的字面断言与 IPC 白名单扫描通过，严禁引入不在白名单的 `invoke` op 或裸露凭证字段。

**Step 1: [H7] 新增 `src/components/ErrorBoundary.tsx` 并在 `src/main.tsx` 接入**
- 创建类组件 `ErrorBoundary`，捕获 `getDerivedStateFromError` / `componentDidCatch`，渲染简洁暗色/主题兼容兜底界面（含错误摘要与「重新加载界面」按钮 `window.location.reload()`）。
- 在 `src/main.tsx` 中用 `<ErrorBoundary>` 分别包裹 `<OaWidgetApp />` 与 `<App />`。

**Step 2: [H6] 修复 `src/features/messages/MessagesView.tsx`**
- 新增 `const convReqSeqRef = useRef(0);`、`const msgReqSeqRef = useRef(0);`、`const selectedIdRef = useRef('');`、`const scrollTimerRef = useRef<number | null>(null);`。
- `selectedId` 更新时同步写入 `selectedIdRef.current`。
- `loadConversations` 递增 `convReqSeqRef.current`，响应返回后若 `seq !== convReqSeqRef.current` 直接丢弃；使用 `selectedIdRef.current` 避免闭包读到旧值。
- `loadMessages` 递增 `msgReqSeqRef.current`，响应返回后若 `seq !== msgReqSeqRef.current` 直接丢弃；设置滚动前先 `if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)`，并在卸载 `useEffect(() => () => { ... }, [])` 中清理。

**Step 3: [H7] 修复 `TitleBar.tsx` 与 `AgentsSection.tsx` 未捕获 IPC**
- `TitleBar.tsx:157-173`：三个窗口按钮 `invoke('window.*').catch(() => {})`。
- `AgentsSection.tsx:133`：`invoke('shell.showItemInFolder', { path: agent.configDir }).catch((e) => notify('error', e instanceof Error ? e.message : String(e)))`。

**Step 4: [M5(OA), M9-2/3/4] 修复 OA 主视图、浮窗详情与 `oaStore`**
- `src/stores/oaStore.ts:229`：`runAutoHandle` 入口加 `if (get().autoRunning) return null;` 防重入。
- `src/features/oa/OaView.tsx:243-248`：当 `!visibleMessages.length` 时若 `selectedGuid` 非空则调用 `oa.selectMessage('')` 清空残留详情，而不是直接 `return`。
- `src/features/oa/OaWidgetApp.tsx:392-426`：
  - 新增 `groupReqSeqRef = useRef(0)` 与 `selectedGroupGuidRef = useRef('')`（同步跟踪当前 `selectedGroupGuid`）。
  - `openMailGroup` 递增 `groupReqSeqRef.current`，响应返回后校验 `seq === groupReqSeqRef.current && selectedGroupGuidRef.current === messageGuid` 才写入 `groupData`。
  - `handleFetchMailDetail` 完成后，仅当 `selectedGroupGuidRef.current === messageGuid` 时才再调用 `openMailGroup(messageGuid)`，用户已返回列表时仅 `refreshOa()` 不再强拉回详情。
- `src/features/oa/widget/OaMailGroupDetail.tsx:210-250`：将 `mailDetail.labels`、`mailDetail.toUsers`、`mailDetail.ccUsers`、`mailDetail.attachments` 统一以 `const labels = Array.isArray(mailDetail.labels) ? mailDetail.labels : [];` 等判空提取后再使用。

**Step 5: [M10] 修复 `src/features/settings/ProjectsSection.tsx`**
- 在 `ProjectDraft` 中增加前端内部字段 `_uid: string`、`aliasesText: string`、`keywordsText: string`、`writableModulesText: string`（在 `newProject()` / `normalizeLoaded()` 初始化 `_uid: crypto.randomUUID?.() || ...`，在 `handleSave()` 提交前剥离这些前端辅助字段）。
- 卡片 `key` 改为 `key={p._uid}`，彻底解决编辑 `p.id` 导致组件卸载失焦。
- `aliases`/`keywords`/`writableModules` 三个 `<input>` 全部改为受控 `value={p.aliasesText}` + `onChange` 同步更新 `aliasesText` 与 `aliases`（导入 JSON 覆盖时同步更新对应 `*Text` 字段）。

**Step 6: [L3] 清理 `CommandPalette.tsx` 与 `appStore.ts` 定时器**
- `CommandPalette.tsx:29-35`：记录 `const timer = window.setTimeout(...)`，在 `useEffect` cleanup 返回 `() => clearTimeout(timer)`。
- `appStore.ts:114-122`：用模块级 `const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()` 管理 toast 自动关闭 timer，在 `dismissToast(id)` 中主动 `clearTimeout` 并删除引用。

**Step 7: 验证**
Run: `node scripts/selftest-oa-m5.mjs`
Expected: PASS（确认所有 M5 浮窗契约断言与 IPC 白名单扫描全绿）。

**Step 8: Commit**
```bash
git add src/components/ErrorBoundary.tsx src/main.tsx src/features/messages/MessagesView.tsx src/components/layout/TitleBar.tsx src/features/settings/AgentsSection.tsx src/features/oa/OaView.tsx src/features/oa/OaWidgetApp.tsx src/features/oa/widget/OaMailGroupDetail.tsx src/stores/oaStore.ts src/features/settings/ProjectsSection.tsx src/components/layout/CommandPalette.tsx src/stores/appStore.ts
git commit -m "fix(ui): add ErrorBoundary, fix async races, stabilize project keys and clean timers"
```

---

### Task 10: [M11] 修复 `SettingsView`/`App`/`AuditView`/`ReportsView` 竞态吞错并启用真实双端 `typecheck`

**Files:**
- Modify: `package.json:12`
- Modify: `tsconfig.node.json`
- Modify: `src/features/settings/SettingsView.tsx:98-115`
- Modify: `src/App.tsx:20-55`
- Modify: `src/features/audit/AuditView.tsx:1-25`
- Modify: `src/features/reports/ReportsView.tsx:25-40`
- Modify: `electron/main/bootstrap.ts:226, 232-233, 370-445`
- Modify: `electron/main/ipc.ts:109`
- Modify: `electron/main/patch-service.ts:154`
- Modify: `src/features/settings/ProjectsSection.tsx:155`

**Step 1: 修复 4 个前端组件的初始化竞态、定时器与吞错**
1. `SettingsView.tsx:98-113`：`loadAll()` 返回读取到的 `clientDir`（`return String(st?.clientDir || '')`），初始化 `useEffect` 改为串行先 `const dir = await loadAll(); await loadPatch(dir);`，确保首次检测用到已保存的自定义 `clientDir`。
2. `App.tsx:37-44`：新增 `syncDoneTimerRef = useRef<number | null>(null)`；每次收到 `sync:progress` 时先清理旧 timer；当 `phase === 'done'` 时设置新 timer，并在 `useEffect` cleanup 中清理。
3. `AuditView.tsx:9-16`：引入 `useAppStore` 的 `notify`，校验 `const list = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : []; setRows(list);`，`catch (e)` 弹 `notify('error', ...)`。
4. `ReportsView.tsx:28-35`：`loadLatest()` 的 `catch (e)` 改为 `notify('error', `加载历史日报失败：${e instanceof Error ? e.message : String(e)}`)`。

**Step 2: 启用真实 `typecheck` 并清零历史 TS 错误**
1. `package.json:12` 改为：
   ```json
   "typecheck": "tsc -p tsconfig.node.json --noEmit && tsc -p tsconfig.web.json --noEmit"
   ```
2. `tsconfig.node.json` 补齐 `include` 覆盖所有被主进程静态导入的 JS 模块（或移除 `composite: true` / 保留 `composite: true` 并将 `"core/**/*.js"`, `"scripts/patch-mcp/**/*.js"` 加入 `include`，推荐在 `tsconfig.node.json` 中显式配置 `"include": ["electron.vite.config.ts", "electron/**/*.ts", "core/**/*.js", "scripts/patch-mcp/**/*.js"]` 且 `"checkJs": false`，消除全部 TS6307）。
3. 清理 4 处既有 TS 报错：
   - `electron/main/bootstrap.ts:226`：为 `items` 做局部类型注解或 `(items as any).investigator = investigator;`；第 232-233 行 `new OaService({ ... } as any)` 或给 `OaService` 构造函数补 JSDoc 类型；第 370-445 行对 `poll` 断言 `const poll: Record<string, any> | null = await oa.pollOnce();`。
   - `electron/main/ipc.ts:109`：明确 `customAgents` 数组类型为 `unknown[]`。
   - `electron/main/patch-service.ts:154`：改为 `(check.errors || []).join('；')`。
   - `src/features/settings/ProjectsSection.tsx:155`：`merged.importedMembers = Boolean(next[at].importedMembers);`。

**Step 3: 验证双端类型检查完全通过**
Run: `pnpm run typecheck`
Expected: `tsc -p tsconfig.node.json --noEmit` 与 `tsc -p tsconfig.web.json --noEmit` 均以退出码 0 通过，0 errors。

**Step 4: Commit**
```bash
git add package.json tsconfig.node.json src/features/settings/SettingsView.tsx src/App.tsx src/features/audit/AuditView.tsx src/features/reports/ReportsView.tsx electron/main/bootstrap.ts electron/main/ipc.ts electron/main/patch-service.ts src/features/settings/ProjectsSection.tsx
git commit -m "fix(build): enable real node/web typecheck and fix view init race and swallowed errors"
```

---

## Phase 4：全量回归自测、构建与主仓检查

### Task 11: 注册回归自测脚本、全量构建验证与 L5 主仓核验

**Files:**
- Finalize: `scripts/selftest-bugfix-regressions.mjs`
- Modify: `scripts/run-selftests.mjs`

**Step 1: 完善并注册 `scripts/selftest-bugfix-regressions.mjs`**
确保覆盖本轮全部核心后端/协议修复（使用完全匿名化测试数据，不含任何真实项目名/人名/凭证）：
- H1：`OaAutoHandler` 高风险红线拦截验证
- H2：`client-detect.js` 无命令注入（`execFileSync` + 环境变量）
- H3：`Syncer` `complete=1` 跳过向上历史翻页
- M1：`routes.js` `updateConfig` 校验失败返回外层 `ok: false`
- M4：`mentionedOf` 不误判名片/自定义消息、`conversationType=0` 归一化为 `1`
- M5：`Sender.deliver` 内存 `inFlight` 锁防并发重发
- L1：`db.js` `busy_timeout = 5000`、嵌套 `SAVEPOINT` 事务、过期备份 `-wal` 清理

在 `scripts/run-selftests.mjs` 的 `scripts` 数组中注册 `'selftest-bugfix-regressions.mjs'`。

**Step 2: 运行全量验证闸门**
Run:
```powershell
node scripts/run-selftests.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm run build
```
Expected:
- `All 19 selftests passed!`（原 18 个 + 新增 1 个回归自测，0 failures）
- `pnpm run typecheck` 退出码 0（0 TS errors）
- `pnpm run build`（main + preload + renderer）退出码 0

**Step 3: 脱敏与补丁语法复查**
- 检查本次所有新增/修改文件中不含真实客户/项目/个人敏感信息，不向渲染层泄露任何 OA Token/Cookie。
- 检查 `scripts/patch-mcp/` 下补丁脚本无语法问题。

**Step 4: [L5] 主仓 `pnpm-workspace.yaml` 处理**
- 确认当前 worktree 无 `pnpm-workspace.yaml`。
- 若同步合入主仓 `C:\gemini\epoint-chat-desktop`，执行：
  ```powershell
  # 检查主仓未跟踪的 pnpm-workspace.yaml，若确为 pnpm 10 占位模板则移除，保持与 CI pnpm 9 一致
  Test-Path C:\gemini\epoint-chat-desktop\pnpm-workspace.yaml
  ```

**Step 5: Final Commit**
```bash
git add scripts/selftest-bugfix-regressions.mjs scripts/run-selftests.mjs
git commit -m "test: add regression selftests for 23 code review fixes"
```

---

## 手工冒烟检查清单（Electron 窗口验收）

完成自动化闸门后，在桌面端快速点验以下 5 条高价值路径：
1. **双开保护（H4）**：应用已运行时再次双击启动，确认仅唤起已有主窗口、不出现 `SQLITE_BUSY` 日志。
2. **工作台切换与发送（H5/H7/M9）**：快速在多条事项间来回点击，确认右侧详情与底部草稿始终对齐当前选中项；设置截止时间后确认刷新不丢。
3. **OA 浮窗模式切换（M7/M9）**：关闭「启用 OA 桌面浮窗」开关后在设置页切换模式，确认后台不产生隐藏窗口；开启后点进邮件详情快速返回列表再点拉取，确认不会把页面强拉回详情。
4. **项目管理编辑（M10）**：修改任意项目 `id` 确认不失焦；导入 JSON 覆盖已有项目后确认别名/关键词输入框即时更新。
5. **外部链接/IDE 跳转（M2）**：点击含中文/空格路径的代码定位链接确认可在 VS Code / Cursor 正常打开；尝试非法越界路径确认被拦截并弹 Toast。
