import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, ChevronDown, Copy, Download, FolderOpen, Info, LoaderCircle, PlugZap, RefreshCw, ShieldCheck, Stethoscope, TriangleAlert } from 'lucide-react';
import type { AppState } from '../shared/types';
import type { DiagnosticCategory, DiagnosticRecord, DiagnosticSnapshot, RecoveryResult, RuntimeHealth, ServiceProbeResult } from '../shared/diagnostics';

type Locale = 'zh' | 'en';
type LevelFilter = 'issues' | 'all' | DiagnosticRecord['level'];
const words = {
  zh: {
    title: '诊断中心', subtitle: '查看错误原因、检查模型服务，并恢复中断的连接。', runtime: '运行核心',
    starting: '正在启动', connected: '已连接', disconnected: '连接已断开', recovering: '正在恢复',
    lastConnected: '最近连接', reconnect: '重新连接核心', restore: '恢复当前会话', noThread: '打开一个会话后可恢复该会话',
    recoveryHelp: '恢复会保留聊天记录，不会自动重新发送消息或重复执行命令。仍有任务或终端运行时，需要先停止后再重连。',
    restored: '已恢复会话。请检查最后一次执行结果，再决定是否继续发送。', reconnected: '核心连接已恢复。',
    service: '模型服务检查', serviceLabel: '选择服务', test: '测试连接', testing: '正在检查…',
    serviceHelp: '检查已保存服务的模型列表接口（GET /models）。连接成功不代表该模型支持工具调用、图片或音频。',
    noService: '请先在设置中保存模型服务。', probeOk: '服务可以访问', probeFailed: '服务检查失败', elapsed: '耗时',
    modelsUnavailable: '模型列表接口不可用', modelsUnavailableHelp: '该服务未提供模型列表接口（404/405）。无法据此判断生成接口是否可用，可核对服务文档后进行实际会话测试。', probeConnected: '已成功访问模型列表接口。', probeConnectionFailed: '无法访问模型列表接口，请展开下方对应诊断记录查看原因。',
    recent: '最近诊断记录', refresh: '刷新记录', openLogs: '打开日志目录', export: '导出脱敏报告', privacy: '日志和导出报告会隐藏常见凭据。分享前请检查内容，必要时移除其他敏感信息。',
    issues: '错误和警告', all: '全部记录', error: '错误', warn: '警告', info: '信息', filter: '筛选记录',
    empty: '暂无诊断记录。', noMatches: '没有符合筛选条件的记录。', loading: '正在读取诊断记录…',
    loadFailed: '无法读取诊断日志，请重试或打开日志目录。', storageFailed: '诊断日志无法写入磁盘', storageFailedHelp: '当前仍可查看内存中的记录，但应用退出后可能丢失。请检查日志目录的写入权限和磁盘空间。', retry: '重试', details: '底层详情',
    copy: '复制详情', copied: '已复制详情', model: '模型', provider: '服务', source: '来源', method: '操作', thread: '会话', turn: '轮次',
    request: '请求 ID', status: 'HTTP 状态', record: '诊断 ID', exported: '报告已保存至', suggestion: '建议',
    actionFailed: '操作失败', currentHome: '用户空间', version: '核心版本', unknown: '未知',
  },
  en: {
    title: 'Diagnostics', subtitle: 'Inspect errors, check model services, and restore interrupted connections.', runtime: 'Runtime core',
    starting: 'Starting', connected: 'Connected', disconnected: 'Disconnected', recovering: 'Recovering',
    lastConnected: 'Last connected', reconnect: 'Reconnect core', restore: 'Restore current chat', noThread: 'Open a chat to restore it',
    recoveryHelp: 'Recovery keeps chat history. It does not resend messages or repeat commands. Stop any active tasks and terminals before reconnecting.',
    restored: 'Chat restored. Check the last execution result before sending another message.', reconnected: 'Core connection restored.',
    service: 'Model service check', serviceLabel: 'Select a service', test: 'Test connection', testing: 'Checking…',
    serviceHelp: 'Checks the saved service’s model list endpoint (GET /models). Success does not confirm tool calling, image, or audio support.',
    noService: 'Save a model service in Settings first.', probeOk: 'Service is reachable', probeFailed: 'Service check failed', elapsed: 'Elapsed',
    modelsUnavailable: 'Model list endpoint unavailable', modelsUnavailableHelp: 'This service does not provide a model list endpoint (404/405). This does not determine whether generation works. Check the service documentation, then test a chat.', probeConnected: 'The model list endpoint responded successfully.', probeConnectionFailed: 'Unable to reach the model list endpoint. Open the corresponding diagnostic record below for details.',
    recent: 'Recent diagnostic records', refresh: 'Refresh records', openLogs: 'Open log folder', export: 'Export redacted report', privacy: 'Logs and reports hide common credentials. Review the contents and remove any other sensitive information before sharing.',
    issues: 'Errors and warnings', all: 'All records', error: 'Error', warn: 'Warning', info: 'Info', filter: 'Filter records',
    empty: 'No diagnostic records yet.', noMatches: 'No records match this filter.', loading: 'Loading diagnostics…',
    loadFailed: 'Unable to read diagnostic logs. Retry or open the log folder.', storageFailed: 'Diagnostic logs cannot be saved to disk', storageFailedHelp: 'Records are still available in memory but may be lost when the app exits. Check log folder permissions and available disk space.', retry: 'Retry', details: 'Underlying details',
    copy: 'Copy details', copied: 'Details copied', model: 'Model', provider: 'Service', source: 'Source', method: 'Operation', thread: 'Chat', turn: 'Turn',
    request: 'Request ID', status: 'HTTP status', record: 'Diagnostic ID', exported: 'Report saved to', suggestion: 'Suggestion',
    actionFailed: 'Action failed', currentHome: 'User workspace', version: 'Core version', unknown: 'Unknown',
  },
} as const;

const advice: Record<DiagnosticCategory, Record<Locale, { title: string; help: string }>> = {
  authentication: {
    zh: { title: '认证失败', help: '检查该服务的 API Key、访问权限和有效期，保存后重新测试连接。' },
    en: { title: 'Authentication failed', help: 'Check the service API key, permissions, and expiry, then save and test the connection again.' },
  },
  rate_limit: {
    zh: { title: '服务限流或额度不足', help: '检查服务额度和并发限制，稍后重试或切换可用服务；重复发送可能继续被限流。' },
    en: { title: 'Rate or quota limit', help: 'Check service quota and concurrency limits. Wait before retrying or choose another available service.' },
  },
  context_length: {
    zh: { title: '上下文容量不足', help: '在会话菜单中压缩上下文，并检查模型的上下文容量设置；缩短过大的附件或工具输出。' },
    en: { title: 'Context capacity exceeded', help: 'Compact the chat context and check the model context limit. Reduce large attachments or tool output.' },
  },
  model_not_found: {
    zh: { title: '模型不可用', help: '核对模型 ID 是否与服务端一致，检查该账号是否有权使用，并确认服务地址。' },
    en: { title: 'Model unavailable', help: 'Verify the exact model ID, account access, and service URL.' },
  },
  network: {
    zh: { title: '网络或服务连接异常', help: '检查网络、代理和服务地址，测试连接后再继续。超时不代表服务端一定停止了执行。' },
    en: { title: 'Network or service connection error', help: 'Check the network, proxy, and service URL, then test the connection. A timeout does not confirm that the server stopped processing.' },
  },
  core_disconnected: {
    zh: { title: '核心连接中断', help: '重新连接核心或恢复当前会话；先检查最后一次执行结果，避免重复执行已有操作。' },
    en: { title: 'Core disconnected', help: 'Reconnect the core or restore the current chat. Inspect the last execution result to avoid repeating operations.' },
  },
  permission: {
    zh: { title: '权限不足', help: '检查项目目录权限、会话审批设置，以及系统的辅助功能、录屏或麦克风权限。' },
    en: { title: 'Permission denied', help: 'Check project access, chat approvals, and system accessibility, screen recording, or microphone permissions.' },
  },
  configuration: {
    zh: { title: '配置异常', help: '检查服务地址、接口兼容模式、模型配置及用户空间目录；修正后保存并测试。' },
    en: { title: 'Configuration error', help: 'Check the service URL, API compatibility mode, model settings, and user workspace. Save changes and test again.' },
  },
  busy: {
    zh: { title: '仍有任务运行', help: '等待或停止正在运行的任务，关闭活动终端后再尝试重连。' },
    en: { title: 'Tasks still running', help: 'Wait for or stop active tasks and close active terminals before reconnecting.' },
  },
  unknown: {
    zh: { title: '其他运行问题', help: '展开底层详情查看原始错误；可复制详情或导出脱敏报告进一步排查。' },
    en: { title: 'Other runtime issue', help: 'Expand the underlying details. Copy the details or export a redacted report for further investigation.' },
  },
};

export function diagnosticAdvice(category: DiagnosticCategory, language: Locale) {
  return (advice[category] ?? advice.unknown)[language];
}

export function mergeDiagnosticEntries(existing: DiagnosticRecord[], incoming: DiagnosticRecord[]): DiagnosticRecord[] {
  const records = new Map(existing.map(record => [record.id, record]));
  for (const record of incoming) records.set(record.id, record);
  return [...records.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500);
}

const dateTime = (value: string, locale: Locale) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en', { hour12: false });
};
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function DiagnosticRecordCard({ record, language, providerName, copied, busy, onCopy }: {
  record: DiagnosticRecord; language: Locale; providerName?: string; copied?: boolean; busy?: boolean; onCopy: (id: string) => void;
}) {
  const t = words[language];
  const guide = diagnosticAdvice(record.category, language);
  const Icon = record.level === 'error' ? AlertCircle : record.level === 'warn' ? TriangleAlert : Info;
  const fields: [string, string | number | undefined][] = [
    [t.status, record.httpStatus], [t.request, record.requestId], [t.model, record.model], [t.provider, providerName ?? record.providerId],
    [t.source, record.source], [t.method, record.method], [t.thread, record.threadId], [t.turn, record.turnId], [t.record, record.id],
  ];
  return <article className={`diagnostic-record diagnostic-${record.level}`}>
    <div className="diagnostic-record-heading"><span className="diagnostic-severity"><Icon size={15} aria-hidden="true"/>{t[record.level]}</span><strong>{record.level === 'info' && record.category === 'unknown' ? t.info : guide.title}</strong><time dateTime={record.at}>{dateTime(record.at, language)}</time></div>
    <p className="diagnostic-message">{record.message}</p>
    {record.level !== 'info' && <p className="diagnostic-advice"><b>{t.suggestion}：</b>{guide.help}</p>}
    <div className="diagnostic-record-actions"><button className="subtle-button" disabled={busy} onClick={() => onCopy(record.id)}><Copy size={13} aria-hidden="true"/>{copied ? t.copied : t.copy}</button></div>
    <details className="diagnostic-details"><summary><ChevronDown size={14} aria-hidden="true"/>{t.details}</summary><dl>{fields.filter(([, value]) => value !== undefined && value !== '').map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{record.details && <pre>{record.details}</pre>}</details>
  </article>;
}

export function DiagnosticServiceProbe({ result, language }: { result: ServiceProbeResult; language: Locale }) {
  const t = words[language];
  const endpointUnavailable = result.message === 'models_endpoint_unavailable';
  const title = result.ok ? t.probeOk : endpointUnavailable ? t.modelsUnavailable : t.probeFailed;
  const message = result.message === 'connected' ? t.probeConnected : endpointUnavailable ? t.modelsUnavailableHelp : result.message === 'connection_failed' ? t.probeConnectionFailed : result.message;
  return <div className={`diagnostic-probe ${result.ok ? 'diagnostic-probe-ok' : endpointUnavailable ? 'diagnostic-probe-unknown' : 'diagnostic-probe-failed'}`} role="status"><strong>{title}</strong><p>{message}</p><span>{t.elapsed} {Math.round(result.elapsedMs)} ms{result.httpStatus !== undefined ? ` · HTTP ${result.httpStatus}` : ''}</span>{result.requestId && <span>{t.request}: {result.requestId}</span>}</div>;
}

export default function DiagnosticsPage({ state, language, selectedThreadId, onRecovered }: {
  state: AppState | null; language: Locale; selectedThreadId?: string | null; onRecovered?: (result: RecoveryResult) => void;
}) {
  const t = words[language];
  const [snapshot, setSnapshot] = useState<DiagnosticSnapshot | null>(null);
  const [entries, setEntries] = useState<DiagnosticRecord[]>([]);
  const [health, setHealth] = useState<RuntimeHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<LevelFilter>('issues');
  const [providerId, setProviderId] = useState(state?.preferences.activeProviderId ?? '');
  const [pending, setPending] = useState<string | null>(null);
  const [probe, setProbe] = useState<ServiceProbeResult | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const pendingAction = useRef(false);
  const mounted = useRef(false);
  const healthRevision = useRef(0);
  const requestSequence = useRef(0);
  const profiles = state?.preferences.providerProfiles ?? [];
  const serviceId = profiles.some(profile => profile.id === providerId) ? providerId : profiles.find(profile => profile.id === state?.preferences.activeProviderId)?.id ?? profiles[0]?.id ?? '';
  const readSnapshot = useCallback(async () => {
    const sequence = ++requestSequence.current;
    const revision = healthRevision.current;
    setLoading(true); setLoadError('');
    try {
      const next = await window.c0dex.diagnostics();
      if (!mounted.current || sequence !== requestSequence.current) return;
      setSnapshot(next); setEntries(current => mergeDiagnosticEntries(next.entries, current));
      if (revision === healthRevision.current) setHealth(next.runtime);
    } catch (error) { if (mounted.current && sequence === requestSequence.current) setLoadError(errorMessage(error)); }
    finally { if (mounted.current && sequence === requestSequence.current) setLoading(false); }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const offRecord = window.c0dex.onDiagnostic(record => setEntries(current => mergeDiagnosticEntries(current, [record])));
    const offHealth = window.c0dex.onRuntimeHealth(next => { healthRevision.current++; setHealth(next); });
    void readSnapshot();
    return () => { mounted.current = false; requestSequence.current++; offRecord(); offHealth(); };
  }, [readSnapshot]);

  async function perform(action: string, task: () => Promise<void>) {
    if (pendingAction.current) return;
    pendingAction.current = true;
    setPending(action); setActionError(''); setNotice('');
    try { await task(); }
    catch (error) { if (mounted.current) setActionError(errorMessage(error)); }
    finally { pendingAction.current = false; if (mounted.current) setPending(null); }
  }
  const recover = (restore: boolean) => void perform(restore ? 'restore' : 'reconnect', async () => {
    const result = await window.c0dex.reconnectCore(restore ? selectedThreadId ?? undefined : undefined);
    if (!mounted.current) return;
    setNotice(result.recovered ? t.restored : t.reconnected); onRecovered?.(result); await readSnapshot();
  });
  const filtered = entries.filter(record => filter === 'all' || (filter === 'issues' ? record.level !== 'info' : record.level === filter));
  const runtimeBusy = health?.status === 'starting' || health?.status === 'recovering';
  const controlsDisabled = !!pending;
  return <section className="content-page diagnostics-page" aria-labelledby="diagnostics-title">
    <div className="page-heading"><div><div className="eyebrow">C0DEX</div><h1 id="diagnostics-title">{t.title}</h1><p>{t.subtitle}</p></div><Stethoscope size={25} aria-hidden="true"/></div>
    <div className="diagnostic-toolbar"><button className="subtle-button" disabled={controlsDisabled} onClick={() => void perform('logs', async () => { await window.c0dex.openDiagnosticsLogs(); })}><FolderOpen size={15} aria-hidden="true"/>{t.openLogs}</button><button className="subtle-button" disabled={controlsDisabled} onClick={() => void perform('export', async () => { const path = await window.c0dex.exportDiagnostics(); if (path && mounted.current) setNotice(`${t.exported} ${path}`); })}>{pending === 'export' ? <LoaderCircle size={15} className="spin" aria-hidden="true"/> : <Download size={15} aria-hidden="true"/>}{t.export}</button><button className="subtle-button" disabled={loading || controlsDisabled} onClick={() => void readSnapshot()}><RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true"/>{t.refresh}</button></div>
    <p className="diagnostic-privacy"><ShieldCheck size={14} aria-hidden="true"/>{t.privacy}</p>
    {actionError && <div className="diagnostic-alert" role="alert"><AlertCircle size={17} aria-hidden="true"/><div><strong>{t.actionFailed}</strong><p>{actionError}</p></div></div>}
    {notice && <div className="diagnostic-notice" role="status"><CheckCircle2 size={16} aria-hidden="true"/><span>{notice}</span></div>}
    {snapshot?.storageError && <div className="diagnostic-alert" role="alert"><TriangleAlert size={17} aria-hidden="true"/><div><strong>{t.storageFailed}</strong><p>{t.storageFailedHelp}</p><p>{snapshot.storageError}</p></div></div>}
    <div className="diagnostic-panels">
      <section className="diagnostic-panel"><div className="diagnostic-panel-heading"><h2><PlugZap size={17} aria-hidden="true"/>{t.runtime}</h2><span className={`diagnostic-health diagnostic-health-${health?.status ?? 'starting'}`} role="status"><i/>{health ? t[health.status] : t.loading}</span></div>
        <dl className="diagnostic-runtime-data"><div><dt>{t.version}</dt><dd>{state?.codexVersion ?? t.unknown}</dd></div>{health?.lastConnectedAt && <div><dt>{t.lastConnected}</dt><dd>{dateTime(health.lastConnectedAt, language)}</dd></div>}{state?.runtimeHome && <div><dt>{t.currentHome}</dt><dd title={state.runtimeHome}>{state.runtimeHome}</dd></div>}</dl>
        <div className="diagnostic-recovery-actions"><button className="subtle-button" disabled={controlsDisabled || runtimeBusy} onClick={() => recover(false)}>{pending === 'reconnect' && <LoaderCircle size={14} className="spin" aria-hidden="true"/>}{t.reconnect}</button><button className="subtle-button" title={selectedThreadId ? undefined : t.noThread} disabled={controlsDisabled || runtimeBusy || !selectedThreadId} onClick={() => recover(true)}>{pending === 'restore' && <LoaderCircle size={14} className="spin" aria-hidden="true"/>}{t.restore}</button></div><p className="diagnostic-help">{t.recoveryHelp}</p>
      </section>
      <section className="diagnostic-panel"><div className="diagnostic-panel-heading"><h2><CheckCircle2 size={17} aria-hidden="true"/>{t.service}</h2></div><div className="diagnostic-service-controls"><select aria-label={t.serviceLabel} value={serviceId} disabled={controlsDisabled || !profiles.length} onChange={event => { setProviderId(event.target.value); setProbe(null); }}>{!profiles.length && <option value="">{t.noService}</option>}{profiles.map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}</select><button className="subtle-button" disabled={controlsDisabled || !serviceId} onClick={() => void perform('probe', async () => { setProbe(null); const result = await window.c0dex.testModelService(serviceId); if (mounted.current) setProbe(result); })}>{pending === 'probe' ? <LoaderCircle size={14} className="spin" aria-hidden="true"/> : <Check size={14} aria-hidden="true"/>}{pending === 'probe' ? t.testing : t.test}</button></div><p className="diagnostic-help">{t.serviceHelp}</p>
        {probe && <DiagnosticServiceProbe result={probe} language={language}/>}
      </section>
    </div>
    <div className="diagnostic-list-heading"><h2>{t.recent}<span>{entries.length}</span></h2><select aria-label={t.filter} value={filter} onChange={event => setFilter(event.target.value as LevelFilter)}>{(['issues', 'all', 'error', 'warn', 'info'] as const).map(value => <option key={value} value={value}>{t[value]}</option>)}</select></div>
    {loadError ? <div className="diagnostic-alert" role="alert"><TriangleAlert size={17} aria-hidden="true"/><div><strong>{t.loadFailed}</strong><p>{loadError}</p><button className="subtle-button" disabled={loading} onClick={() => void readSnapshot()}>{t.retry}</button></div></div> : loading && !snapshot ? <div className="empty-card" role="status"><LoaderCircle size={17} className="spin" aria-hidden="true"/>{t.loading}</div> : null}
    {!loading && !loadError && !filtered.length && <div className="empty-card">{entries.length ? t.noMatches : t.empty}</div>}
    <div className="diagnostic-record-list">{filtered.map(record => <DiagnosticRecordCard key={record.id} record={record} language={language} providerName={profiles.find(profile => profile.id === record.providerId)?.name} copied={copiedId === record.id} busy={controlsDisabled} onCopy={id => void perform(`copy:${id}`, async () => { await window.c0dex.copyDiagnostic(id); if (mounted.current) { setCopiedId(id); setNotice(t.copied); } })}/>)}</div>
    {snapshot?.logDirectory && <p className="diagnostic-log-path"><FolderOpen size={13} aria-hidden="true"/>{snapshot.logDirectory}</p>}
  </section>;
}
