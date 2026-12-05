import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

if (process.platform === 'win32') {
  try {
    spawnSync('chcp.com', ['65001'], { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
}

const bin = join(
  import.meta.dirname,
  '..',
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite'
);

const child = spawn(bin, ['dev'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    LANG: 'zh_CN.UTF-8',
    LC_ALL: 'zh_CN.UTF-8'
  }
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
