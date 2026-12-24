/**
 * 绕过 Electron 对 .asar 路径的虚拟文件系统劫持。
 *
 * 在 Electron 主进程里，默认 node:fs 会把外部 app.asar 当成虚拟目录，
 * 导致 openSync/statSync/copyFileSync/renameSync 抛 EISDIR/Invalid package。
 * 这里在 Electron 环境下自动使用内置的 original-fs，在纯 Node CLI 下回落 node:fs。
 */
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';

let rawFs = nodeFs;
if (process.versions && process.versions.electron) {
  try {
    const req = createRequire(import.meta.url);
    rawFs = req('original-fs');
  } catch {
    rawFs = nodeFs;
  }
}

export default rawFs;
export const {
  openSync,
  readSync,
  writeSync,
  closeSync,
  statSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync
} = rawFs;
