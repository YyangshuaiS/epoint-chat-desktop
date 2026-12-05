/**
 * 分级桌面通知：排查得出结论 / 等待回复超时时弹出系统通知，点击直达对应事项。
 */
import { Notification, BrowserWindow } from 'electron';
import type { DesktopRuntime } from './bootstrap.js';

export function setupNotifier({
  runtime,
  getWindow
}: {
  runtime: DesktopRuntime;
  getWindow: () => BrowserWindow | null;
}) {
  return runtime.onEvent((event) => {
    if (!Notification.isSupported()) return;
    const payload = (event.payload || {}) as Record<string, unknown>;

    let title = '';
    let body = '';
    const todoId = String(payload.todoId || '');

    if (event.type === 'invest:concluded') {
      title = '排查已得出结论';
      const itemTitle = String(payload.title || '待办事项');
      const problem = String(payload.problem || '');
      body = problem ? `${itemTitle}：${problem}` : itemTitle;
    } else if (event.type === 'invest:timeout') {
      title = '排查追问等待超时';
      body = `有 ${Number(payload.notified || 1)} 条追问已超过 24 小时未收到对方回复`;
    } else {
      return;
    }

    const notification = new Notification({ title, body });
    notification.on('click', () => {
      const win = getWindow();
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (todoId) {
        win.webContents.send('epcp:event', {
          id: `nav-${Date.now()}`,
          type: 'nav:openTodo',
          payload: { todoId },
          at: Date.now()
        });
      }
    });
    notification.show();
  });
}
