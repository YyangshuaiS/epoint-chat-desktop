/**
 * 全局快捷键管理（Alt+Space 呼出/隐藏工作台）。
 */
import { globalShortcut, BrowserWindow } from 'electron';

export function registerShortcuts(getWindow: () => BrowserWindow | null) {
  try {
    globalShortcut.register('Alt+Space', () => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return;
      if (win.isVisible() && win.isFocused()) {
        win.hide();
      } else {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    });
  } catch {
    /* 快捷键被其它软件占用时不阻断启动 */
  }
}

export function unregisterShortcuts() {
  globalShortcut.unregisterAll();
}
