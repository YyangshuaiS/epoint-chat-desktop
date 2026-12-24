import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import { App } from './App';
import { OaWidgetApp } from './features/oa/OaWidgetApp';
import { ErrorBoundary } from './components/ErrorBoundary';
import { invoke } from './lib/ipc';

const isOaWidget = new URLSearchParams(window.location.search).get('view') === 'oa-widget';

// 前端未捕获异常上报到主进程 desktop.log，便于用户导出日志排查问题
let lastReportedAt = 0;
function reportRendererError(source: string, message: string, stack = '') {
  const now = Date.now();
  if (now - lastReportedAt < 1000) return;
  lastReportedAt = now;
  invoke('diagnostics.logClientError', { source, message, stack }).catch(() => {
    /* ignore */
  });
}

window.addEventListener('error', (event) => {
  const err = event.error;
  reportRendererError(
    isOaWidget ? 'oa-widget:error' : 'window:error',
    event.message || (err instanceof Error ? err.message : String(err || '未知渲染错误')),
    err instanceof Error ? err.stack || '' : `${event.filename || ''}:${event.lineno || 0}:${event.colno || 0}`
  );
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  reportRendererError(
    isOaWidget ? 'oa-widget:rejection' : 'window:rejection',
    reason instanceof Error ? reason.message : String(reason || '未处理的 Promise 拒绝'),
    reason instanceof Error ? reason.stack || '' : ''
  );
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary title={isOaWidget ? 'OA 桌面浮窗渲染异常' : '新点通讯工作台渲染异常'}>
      {isOaWidget ? <OaWidgetApp /> : <App />}
    </ErrorBoundary>
  </StrictMode>
);
