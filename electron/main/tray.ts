/**
 * Windows 系统托盘管理。
 */
import { app, Menu, nativeImage, Tray, BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let tray: Tray | null = null;

function createTrayIcon() {
  try {
    const svgPath = join(app.getAppPath(), 'resources', 'icon.svg');
    const svgText = readFileSync(svgPath, 'utf8');
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svgText).toString('base64')}`;
    const img = nativeImage.createFromDataURL(dataUrl);
    if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
  } catch {
    /* 使用内置纯色小图标兜底 */
  }
  const fallback =
    'data:image/svg+xml;base64,' +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#315EFB"/><circle cx="8" cy="8" r="3.5" fill="#fff"/></svg>'
    ).toString('base64');
  return nativeImage.createFromDataURL(fallback);
}

export function setupTray({
  getWindow,
  onSync,
  onQuit
}: {
  getWindow: () => BrowserWindow | null;
  onSync: () => void;
  onQuit: () => void;
}) {
  if (tray) return tray;
  tray = new Tray(createTrayIcon());
  tray.setToolTip('新点通讯工作台');

  const showWindow = () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const menu = Menu.buildFromTemplate([
    { label: '打开工作台', click: showWindow },
    { label: '立即同步消息', click: onSync },
    { type: 'separator' },
    { label: '退出', click: onQuit }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  return tray;
}

export function destroyTray() {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}
