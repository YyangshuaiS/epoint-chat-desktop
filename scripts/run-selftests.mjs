import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const scripts = [
  'selftest-items.mjs',
  'selftest-flow.mjs',
  'selftest-report.mjs',
  'selftest-immediate.mjs',
  'selftest-config.mjs',
  'selftest-project-people.mjs',
  'selftest-member-config.mjs',
  'selftest-investigation.mjs',
  'selftest-autoresolve.mjs',
  'selftest-p2.mjs',
  'selftest-project-cwd.mjs',
  'selftest-agent-discover.mjs',
  'selftest-claude-engine.mjs',
  'selftest-oa-m1.mjs',
  'selftest-oa-m2-m3.mjs',
  'selftest-oa-m4-m6.mjs',
  'selftest-oa-m5.mjs',
  'selftest-oa-mail-deep.mjs',
  'selftest-bugfix-regressions.mjs',
  'selftest-updater.mjs',
  'selftest-settings-nav.mjs',
  'selftest-perf-unresponsive.mjs'
];

let failed = 0;
for (const name of scripts) {
  const full = join(import.meta.dirname, name);
  const res = spawnSync(process.execPath, [full], { stdio: 'inherit' });
  if (res.status !== 0) {
    failed += 1;
    console.error(`[FAIL] ${name} exited with ${res.status}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed}/${scripts.length} selftest(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${scripts.length} selftests passed!`);
