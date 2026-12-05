export interface EpcpEvent {
  id: string;
  type: string;
  payload: Record<string, any>;
  at: number;
}

export interface EpcpBridge {
  invoke<T = any>(op: string, args?: Record<string, unknown>): Promise<T>;
  onEvent(listener: (event: EpcpEvent) => void): () => void;
}

declare global {
  interface Window {
    epcp: EpcpBridge;
  }
}

export function invoke<T = any>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!window.epcp) {
    return Promise.reject(new Error('IPC 桥接未就绪'));
  }
  return window.epcp.invoke<T>(op, args);
}

export function subscribeEvents(listener: (event: EpcpEvent) => void): () => void {
  if (!window.epcp) return () => {};
  return window.epcp.onEvent(listener);
}
