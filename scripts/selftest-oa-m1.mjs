/**
 * M1 自测：OA 消息中心基础设施。
 *
 * 验证项：
 * 1. SQLite v7 迁移创建 5 张 OA 表（oa_messages / oa_verdicts / oa_rules / oa_schedules / oa_auto_logs）
 * 2. 总开关 oaWidgetEnabled 默认关闭时，syncOnce 不发请求直接跳过
 * 3. MockOaAdapter 回放入库、重复同步幂等（unchanged）、内容变更触发 updated、系统机器人模板指纹一致
 * 4. openUrl 拒绝非 http/https 协议，合法链接走适配器并写审计日志
 * 5. patch-mcp OA 补丁对原生源码与已打旧补丁源码均幂等生效
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, SCHEMA_VERSION } from '../core/store/db.js';
import { resolveConfig } from '../core/config.js';
import { OaService } from '../core/oa/service.js';
import { MockOaAdapter, MOCK_OA_RAW_MESSAGES } from '../core/oa/mock-adapter.js';
import { PATCHES, applyEdit } from './patch-mcp/patches.js';

const workDir = mkdtempSync(join(tmpdir(), 'epcp-oa-m1-'));
const dbFile = join(workDir, 'panel.db');

try {
  // 1. DB >= v8 迁移
  const store = await openStore(dbFile);
  assert.ok(SCHEMA_VERSION >= 8, `SCHEMA_VERSION 应 >= 8，实际 ${SCHEMA_VERSION}`);
  const verRow = store.get('PRAGMA user_version');
  assert.equal(Number(verRow && verRow.user_version), SCHEMA_VERSION, 'user_version 应与 SCHEMA_VERSION 一致');
  const tables = new Set(
    store.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name)
  );
  for (const name of ['oa_messages', 'oa_verdicts', 'oa_rules', 'oa_schedules', 'oa_auto_logs', 'oa_mail_details']) {
    assert.ok(tables.has(name), `缺少数据表 ${name}`);
  }

  // 2. 总开关默认关闭保护
  const config = resolveConfig({ oaUseMock: true });
  assert.equal(config.oaWidgetEnabled, false, 'oaWidgetEnabled 默认应为 false');
  assert.equal(config.oaAutoHandleEnabled, false, 'oaAutoHandleEnabled 默认应为 false');
  assert.equal(config.oaAutoHandleDryRun, true, 'oaAutoHandleDryRun 默认应为 true');

  const mock = new MockOaAdapter();
  const oa = new OaService({ store, config, bridge: null, adapter: mock, logger: console });

  const skipped = await oa.syncOnce();
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'disabled');

  // 3. 开启总开关后首次同步 + 幂等重复同步 + 内容变更更新
  config.oaWidgetEnabled = true;
  const firstRun = await oa.syncOnce();
  assert.equal(firstRun.skipped, false);
  assert.equal(firstRun.inserted, MOCK_OA_RAW_MESSAGES.length);
  assert.equal(firstRun.updated, 0);

  const secondRun = await oa.syncOnce();
  assert.equal(secondRun.inserted, 0);
  assert.equal(secondRun.updated, 0);
  assert.equal(secondRun.unchanged, MOCK_OA_RAW_MESSAGES.length);

  // 验证两条不同 IP 的系统机器人运维告警生成相同 templateKey（支撑后续同源折叠）
  const listRes = oa.listMessages({ typeGuid: 'type-mail-notice' });
  const m1 = listRes.items.find((x) => x.messageGuid === 'mock-msg-001');
  const m2 = listRes.items.find((x) => x.messageGuid === 'mock-msg-002');
  assert.ok(m1 && m2, '应查到 mock-msg-001 与 mock-msg-002');
  assert.equal(m1.templateKey, m2.templateKey, '同类系统机器人告警应归入相同 templateKey');

  // 模拟反馈链内容变更 → 触发 updated=1
  const mutated = MOCK_OA_RAW_MESSAGES.map((m) =>
    m.messageguid === 'mock-msg-006'
      ? { ...m, messagecontent: m.messagecontent + '<p>补充：请顺便核对导出字段。</p>' }
      : m
  );
  mock.fixtures = mutated;
  const thirdRun = await oa.syncOnce();
  assert.equal(thirdRun.inserted, 0);
  assert.equal(thirdRun.updated, 1);

  // 4. openUrl 协议校验与审计留痕
  await assert.rejects(() => oa.openUrl('javascript:alert(1)'), /http\/https/);
  const openRes = await oa.openUrl(m1.linkUrl, m1.title);
  assert.equal(openRes.ok, true);
  assert.equal(mock.openedUrls.length, 1);
  const auditRow = store.get("SELECT action, target FROM audit WHERE action = 'oa.openUrl'");
  assert.ok(auditRow, 'openUrl 应写入 audit 审计日志');

  // 5. patch-mcp 幂等性验证（分别模拟原生代码与二次升级）
  const fakeToolsSrc = [
    'function getTools() {',
    '    return [',
    '    ];',
    '}',
    '',
    '/**',
    ' * 执行 MCP 工具',
    ' */',
    'function run(name, args) {',
    '    switch (name) {',
    "        case 'search_contacts':",
    '            return executeSearchContacts(args);',
    '    }',
    '}',
    'const ch = [',
    "        'mcp:search-contacts-reply',",
    '];',
    '/**',
    ' * 执行搜索联系人/群组',
    ' */',
    'function executeSearchContacts() {}',
    'module.exports = {',
    '    initIpcReplyListener,',
    '};'
  ].join('\n');

  const toolsPatch = PATCHES.find((p) => p.file === '/src/modules/mcp/mcp-tools.js');
  let patched = fakeToolsSrc;
  for (const edit of toolsPatch.edits) {
    const r = applyEdit(patched, edit);
    assert.equal(r.ok, true, `首次补丁失败：${edit.name}`);
    patched = r.text;
  }
  assert.equal(toolsPatch.applied(patched), true);
  assert.equal(toolsPatch.upgraded(patched), true);

  // 再次执行所有 edit，必须全部 skipped 且产物不变
  let repatched = patched;
  for (const edit of toolsPatch.edits) {
    const r = applyEdit(repatched, edit);
    assert.equal(r.ok, true);
    assert.equal(r.skipped, true, `二次升级应幂等跳过：${edit.name}`);
    repatched = r.text;
  }
  assert.equal(repatched, patched);

  store.close();
  console.log('[PASS] selftest-oa-m1');
} finally {
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* Windows 下 SQLite 句柄释放偶发延迟，忽略临时目录清理错误 */
  }
}
