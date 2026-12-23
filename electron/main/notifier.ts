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
    const messageGuid = String(payload.messageGuid || '');

    if (event.type === 'invest:concluded') {
      title = '排查已得出结论';
      const itemTitle = String(payload.title || '待办事项');
      const problem = String(payload.problem || '');
      body = problem ? `${itemTitle}：${problem}` : itemTitle;
    } else if (event.type === 'invest:timeout') {
      title = '排查追问等待超时';
      body = `有 ${Number(payload.notified || 1)} 条追问已超过 24 小时未收到对方回复`;
    } else if (event.type === 'oa:p0_alert') {
      title = 'OA 紧急事项（P0）';
      body = String(payload.title || '有新的未读 P0 紧急事项');
    } else if (event.type === 'oa:remind') {
      const itemTitle = String(payload.title || 'OA 事项');
      const ddlAt = Number(payload.ddlAt || 0);
      title = payload.kind === 'ddl_1h' ? 'OA 事项临期提醒' : 'OA 日程提醒';
      body = ddlAt > 0 ? `${itemTitle}（截止 ${formatDeadline(ddlAt)}）` : itemTitle;
    } else {
      return;
    }

    const notification = new Notification({ title, body });
    notification.on('click', () => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return;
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
      } else if (messageGuid) {
        win.webContents.send('epcp:event', {
          id: `nav-${Date.now()}`,
          type: 'nav:openOa',
          payload: { messageGuid },
          at: Date.now()
        });
      }
    });
    notification.show();
  });
}

function formatDeadline(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
