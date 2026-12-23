import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import { App } from './App';
import { OaWidgetApp } from './features/oa/OaWidgetApp';
import { ErrorBoundary } from './components/ErrorBoundary';

const isOaWidget = new URLSearchParams(window.location.search).get('view') === 'oa-widget';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary title={isOaWidget ? 'OA 桌面浮窗渲染异常' : '新点通讯工作台渲染异常'}>
      {isOaWidget ? <OaWidgetApp /> : <App />}
    </ErrorBoundary>
  </StrictMode>
);
