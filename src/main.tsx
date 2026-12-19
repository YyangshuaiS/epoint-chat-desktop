import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import { App } from './App';
import { OaWidgetApp } from './features/oa/OaWidgetApp';

const isOaWidget = new URLSearchParams(window.location.search).get('view') === 'oa-widget';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isOaWidget ? <OaWidgetApp /> : <App />}</StrictMode>
);
