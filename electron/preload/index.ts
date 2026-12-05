/**
 * Preload 安全桥接：向 Renderer 暴露强类型 window.epcp。
 */
import { contextBridge, ipcRenderer } from 'electron';

export interface EpcpEvent {
  id: string;
  type: string;
  payload: unknown;
  at: number;
}

const api = {
  invoke<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    return ipcRenderer.invoke('epcp:invoke', { op, args }).then((res: { ok: boolean; data?: T; error?: string }) => {
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || '请求失败');
      }
      return res.data as T;
    });
  },
  onEvent(listener: (event: EpcpEvent) => void): () => void {
    const wrapped = (_: unknown, event: EpcpEvent) => listener(event);
    ipcRenderer.on('epcp:event', wrapped);
    return () => ipcRenderer.removeListener('epcp:event', wrapped);
  }
};

contextBridge.exposeInMainWorld('epcp', api);
