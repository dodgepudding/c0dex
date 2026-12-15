import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { DiagnosticErrorBoundary } from './DiagnosticErrorNotice';
import './style.css';
import './window-chrome.css';
import './themes.css';
import './storage.css';
import './provider.css';
import './images.css';
import './usage.css';
import './voice.css';
import './thread-actions.css';
import './diagnostics.css';
import { applyTheme, initialTheme } from './themes';
import '@xterm/xterm/css/xterm.css';

function reportUnhandled(message: string, details?: string) {
  void window.c0dex.reportDiagnostic(message.slice(0, 32768), details?.slice(0, 65536)).catch(() => {});
}
window.addEventListener('error', event => reportUnhandled(event.error instanceof Error ? event.error.message : event.message, event.error instanceof Error ? event.error.stack : undefined));
window.addEventListener('unhandledrejection', event => reportUnhandled(event.reason instanceof Error ? event.reason.message : String(event.reason), event.reason instanceof Error ? event.reason.stack : undefined));
applyTheme(initialTheme());
createRoot(document.getElementById('root')!).render(<React.StrictMode><DiagnosticErrorBoundary><App /></DiagnosticErrorBoundary></React.StrictMode>);
