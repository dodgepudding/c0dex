import { Component, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, ChevronDown, Download, FolderOpen, LoaderCircle, RefreshCw, Stethoscope, X } from 'lucide-react';
import { classifyDiagnostic } from '../shared/diagnostic-errors';
import { diagnosticAdvice } from './DiagnosticsPage';

type Locale = 'zh' | 'en';
const words = {
  zh: {
    diagnostics: '查看诊断', reload: '重试加载', reconnect: '重新连接', reconnecting: '正在重连…', dismiss: '关闭提示',
    detail: '原始错误', id: '诊断编号', reloadHelp: '重试加载只重新读取会话记录，不会重发消息或执行命令。',
    crashed: '界面遇到问题', crashHelp: '可以先导出诊断报告，再重新加载界面。', reloadApp: '重新加载界面',
    logs: '打开日志目录', export: '导出脱敏报告', reportFailed: '诊断记录保存失败', actionFailed: '操作失败',
    exported: '报告已保存至', openedLogs: '已打开日志目录', exportCancelled: '已取消导出',
  },
  en: {
    diagnostics: 'View diagnostics', reload: 'Reload chat', reconnect: 'Reconnect', reconnecting: 'Reconnecting…', dismiss: 'Dismiss',
    detail: 'Original error', id: 'Diagnostic ID', reloadHelp: 'Reloading only reads chat history. It does not resend messages or execute commands.',
    crashed: 'The interface encountered a problem', crashHelp: 'You can export a diagnostic report, then reload the interface.', reloadApp: 'Reload interface',
    logs: 'Open log folder', export: 'Export redacted report', reportFailed: 'Unable to save diagnostic record', actionFailed: 'Action failed',
    exported: 'Report saved to', openedLogs: 'Log folder opened', exportCancelled: 'Export cancelled',
  },
} as const;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function parseDiagnosticMessage(value: string): { message: string; diagnosticId?: string } {
  const marker = value.match(/\s*\[C0DEX_DIAGNOSTIC:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\s*$/i);
  return marker ? { message: value.slice(0, marker.index).trim(), diagnosticId: marker[1] } : { message: value };
}

export default function DiagnosticErrorNotice({ message, language, reconnecting = false, canReload = false, canReconnect = false, onDiagnostics, onReload, onReconnect, onDismiss }: {
  message: string; language: Locale; reconnecting?: boolean; canReload?: boolean; canReconnect?: boolean;
  onDiagnostics: () => void; onReload: () => void; onReconnect: () => void; onDismiss: () => void;
}) {
  const t = words[language];
  const parsed = parseDiagnosticMessage(message);
  const guide = diagnosticAdvice(classifyDiagnostic(parsed.message).category, language);
  return <aside className="diagnostic-chat-error" role="alert">
    <div className="diagnostic-chat-error-heading"><AlertCircle size={17} aria-hidden="true"/><strong>{guide.title}</strong><button className="icon-button" aria-label={t.dismiss} onClick={onDismiss}><X size={15} aria-hidden="true"/></button></div>
    <p>{guide.help}</p>
    {parsed.diagnosticId && <div className="diagnostic-error-id">{t.id}: <code>{parsed.diagnosticId}</code></div>}
    <div className="diagnostic-chat-error-actions"><button className="subtle-button" onClick={onDiagnostics}><Stethoscope size={14} aria-hidden="true"/>{t.diagnostics}</button>{canReload && <button className="subtle-button" disabled={reconnecting} title={t.reloadHelp} onClick={onReload}><RefreshCw size={13} aria-hidden="true"/>{t.reload}</button>}{canReconnect && <button className="subtle-button" disabled={reconnecting} onClick={onReconnect}>{reconnecting && <LoaderCircle size={13} className="spin" aria-hidden="true"/>}{reconnecting ? t.reconnecting : t.reconnect}</button>}</div>
    {canReload && <small className="diagnostic-safe-reload">{t.reloadHelp}</small>}
    <details className="diagnostic-error-original"><summary><ChevronDown size={13} aria-hidden="true"/>{t.detail}</summary><pre>{parsed.message}</pre></details>
  </aside>;
}

export function DiagnosticCrashFallback({ message, language, diagnosticId, reportError }: {
  message: string; language: Locale; diagnosticId?: string; reportError?: string;
}) {
  const t = words[language];
  const [pending, setPending] = useState<string | null>(null);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const running = useRef(false);
  async function action(name: string, execute: () => Promise<string | void>) {
    if (running.current) return;
    running.current = true; setPending(name); setResult(''); setError('');
    try { const notice = await execute(); if (notice) setResult(notice); }
    catch (failure) { setError(errorText(failure)); }
    finally { running.current = false; setPending(null); }
  }
  return <main className="diagnostic-fallback"><section className="diagnostic-fallback-card" aria-labelledby="diagnostic-crash-title">
    <div className="diagnostic-fallback-icon"><Stethoscope size={26} aria-hidden="true"/></div><h1 id="diagnostic-crash-title">{t.crashed}</h1><p>{t.crashHelp}</p>
    {diagnosticId && <div className="diagnostic-error-id">{t.id}: <code>{diagnosticId}</code></div>}
    {reportError && <div className="diagnostic-alert" role="alert"><div><strong>{t.reportFailed}</strong><p>{reportError}</p></div></div>}
    {error && <div className="diagnostic-alert" role="alert"><div><strong>{t.actionFailed}</strong><p>{error}</p></div></div>}
    {result && <div className="diagnostic-notice" role="status">{result}</div>}
    <div className="diagnostic-fallback-actions">
      <button className="subtle-button" disabled={!!pending} onClick={() => void action('logs', async () => { await window.c0dex.openDiagnosticsLogs(); return t.openedLogs; })}>{pending === 'logs' ? <LoaderCircle size={15} className="spin" aria-hidden="true"/> : <FolderOpen size={15} aria-hidden="true"/>}{t.logs}</button>
      <button className="subtle-button" disabled={!!pending} onClick={() => void action('export', async () => { const path = await window.c0dex.exportDiagnostics(); return path ? `${t.exported} ${path}` : t.exportCancelled; })}>{pending === 'export' ? <LoaderCircle size={15} className="spin" aria-hidden="true"/> : <Download size={15} aria-hidden="true"/>}{t.export}</button>
      <button className="subtle-button diagnostic-reload-app" disabled={!!pending} onClick={() => void action('reload', async () => { window.location.reload(); })}><RefreshCw size={14} aria-hidden="true"/>{t.reloadApp}</button>
    </div>
    <details className="diagnostic-error-original"><summary><ChevronDown size={13} aria-hidden="true"/>{t.detail}</summary><pre>{message}</pre></details>
  </section></main>;
}

interface BoundaryProps { children: ReactNode; language?: Locale }
interface BoundaryState { message: string | null; diagnosticId?: string; reportError?: string }

export class DiagnosticErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { message: null };
  private alive = false;
  private reported = false;
  static getDerivedStateFromError(error: Error): BoundaryState { return { message: errorText(error) }; }
  componentDidMount() { this.alive = true; }
  componentWillUnmount() { this.alive = false; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.reported) return;
    this.reported = true;
    // Only the message and React component stack leave the renderer. Never serialize props or chat content.
    void (async () => {
      try {
        const diagnosticId = await window.c0dex.reportDiagnostic(errorText(error), info.componentStack ?? '');
        if (this.alive) this.setState({ diagnosticId });
      } catch (failure) {
        if (this.alive) this.setState({ reportError: errorText(failure) });
      }
    })();
  }
  render() {
    if (this.state.message === null) return this.props.children;
    const language = this.props.language ?? (typeof navigator !== 'undefined' && navigator.language.startsWith('zh') ? 'zh' : 'en');
    return <DiagnosticCrashFallback message={this.state.message} language={language} diagnosticId={this.state.diagnosticId} reportError={this.state.reportError}/>;
  }
}
