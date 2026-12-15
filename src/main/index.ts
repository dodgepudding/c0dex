import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, Tray, Menu, session, clipboard, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { CodexRpc } from './rpc';
import { DiagnosticStore, redactDiagnosticText } from './diagnostics';
import { RecoveryGate, retrySafeRead } from './recovery';
import { probeModelService } from './service-probe';
import type { DiagnosticInput, RuntimeHealth } from '../shared/diagnostics';
import { LocalStore } from './store';
import { getTexts } from '../renderer/i18n';
import { threadIsRunning, threadMenuItems } from '../shared/thread-actions';
import { readThreadHistory, threadMarkdown } from './thread-markdown';
import { manageThread, deleteStoredThread } from './thread-management';
import { AutomationScheduler } from './automations';
import { createWorktree, gitState, removeWorktree } from './git';
import { CredentialStore } from './credentials';
import { Cron } from 'croner';
import type { ApprovalRequest, AppState, ThreadSummary, ThreadMenuAction, ThreadMetadata, Language, ProviderInput, VoiceSettings, VoiceSettingsInput, SpeechServiceInput } from '../shared/types';
import { getTheme, isThemeId } from '../shared/themes';
import { defaultRuntimeHome, initializeRuntimeHome, prepareHomeChange, validateHomeChange } from './runtime-home';
import { ChatCompletionsCompatServer } from './chat-completions-compat';
import { ResponsesProxyServer } from './responses-proxy';
import { LocalControl } from './control';
import { permissionSettings, approvalResponse, SessionApprovals } from './permissions';
import { previewImageMime } from '../shared/image-preview';
import { OfficeParser } from 'officeparser';
import { SpeechStreams, speechEndpoint, speechError, synthesizeSpeech } from './speech';
import { contextConfig, normalizeContextWindows } from '../shared/context-settings';
import type { AttachmentInfo, AttachmentKind } from '../shared/types';

const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, '../..');
app.setName('C0dex');
app.setPath('userData', path.join(app.getPath('appData'), 'C0dex'));
let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let rpc: CodexRpc;
let store: LocalStore;
let scheduler: AutomationScheduler;
let credentials: CredentialStore;
let compatProxy: ChatCompletionsCompatServer | null = null;
let responsesProxy: ResponsesProxyServer | null = null;
let control: LocalControl;
let speechStreams: SpeechStreams;
const knownSecrets = new Set<string>();
const recovery = new RecoveryGate();
let runtimeHealth: RuntimeHealth = { status: 'starting' };
function secretsForDiagnostics(): string[] {
  if (store && credentials) for (const id of [...store.preferences.providerProfiles.map(profile => profile.id), 'voice-asr', 'voice-tts']) {
    try { const key = credentials.read(id); if (key) knownSecrets.add(key); } catch { /* Diagnostics must work even if secure storage is unavailable. */ }
  }
  if (compatProxy) knownSecrets.add(compatProxy.apiKey);
  if (responsesProxy) knownSecrets.add(responsesProxy.apiKey);
  if (control) knownSecrets.add(control.bridge.token);
  return [...knownSecrets];
}
const diagnostics = new DiagnosticStore(path.join(app.getPath('userData'), 'logs'), {
  secrets: secretsForDiagnostics,
  onRecord: record => { if (app.isReady()) broadcast('c0dex:diagnostic', record); },
});
function setRuntimeHealth(status: RuntimeHealth['status'], lastErrorId?: string): void {
  runtimeHealth = { ...runtimeHealth, status, ...(status === 'connected' ? { lastConnectedAt: new Date().toISOString(), lastErrorId: undefined } : lastErrorId ? { lastErrorId } : {}) };
  broadcast('c0dex:runtime-health', runtimeHealth);
}
function recordDiagnostic(input: DiagnosticInput) {
  return diagnostics.record({ providerId: store?.preferences.activeProviderId ?? undefined, ...input });
}
function diagnosticError(reason: unknown): string { return reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason); }
function handle(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    // IPC arguments can contain prompts, files or secrets; only explicit safe metadata is logged.
    if (channel === 'c0dex:save-provider' && typeof args[0]?.apiKey === 'string' && args[0].apiKey.trim()) knownSecrets.add(args[0].apiKey.trim());
    if (channel === 'c0dex:save-voice-settings') for (const kind of ['asr', 'tts']) if (typeof args[0]?.[kind]?.apiKey === 'string' && args[0][kind].apiKey.trim()) knownSecrets.add(args[0][kind].apiKey.trim());
    try { return await handler(event, ...args); }
    catch (reason) {
      const entry = recordDiagnostic({ source: 'app', level: 'error', method: channel, message: diagnosticError(reason), details: reason instanceof Error ? reason.stack : undefined });
      throw new Error(`${entry.message} [C0DEX_DIAGNOSTIC:${entry.id}]`);
    }
  });
}
process.on('uncaughtExceptionMonitor', (error, origin) => { recordDiagnostic({ source: 'app', level: 'error', message: `Unhandled main-process failure (${origin})`, details: error.stack ?? error.message }); });
const approvals = new Map<string | number, ApprovalRequest>();
const sessionApprovals = new SessionApprovals();
let coreHome = defaultRuntimeHome();
let homeChanging = false;
let providerChanging = false;
let homeStartupError: string | null = null;
const activeTurns = new Set<string>();
const loadedThreads = new Set<string>();
const activeTerminals = new Set<string>();
const pendingModelsByThread = new Map<string, string>();
const currentModelsByThread = new Map<string, string>();
const modelsByTurn = new Map<string, string>();
const turnKey = (threadId: string, turnId: string) => `${threadId}:${turnId}`;
function ensureThreadIdle(threadId: string): void {
  if ([...activeTurns].some(id => modelsByTurn.has(turnKey(threadId, id)))) throw new Error('This chat already has an active task');
}

function requireThreadId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new Error('Invalid chat');
  return value;
}
function uiLanguage(): 'zh' | 'en' {
  const language = store.preferences.language;
  return language === 'system' ? (app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en') : language;
}
function ensureChatIdle(thread: ThreadSummary): void {
  ensureThreadIdle(thread.id);
  if (pendingModelsByThread.has(thread.id) || threadIsRunning(thread)) throw new Error(getTexts(uiLanguage()).chatBusy);
}

function runtimePath(): string {
  if (process.env.C0DEX_BIN) return process.env.C0DEX_BIN;
  const platform = process.platform;
  const arch = process.arch;
  const triple = platform === 'darwin' ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin` : platform === 'win32' ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc` : `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`;
  const base = app.isPackaged ? path.join(process.resourcesPath, 'codex') : path.join(root, 'build/codex');
  return path.join(base, 'vendor', triple, 'bin', platform === 'win32' ? 'codex.exe' : 'codex');
}

function state(): AppState {
  return { preferences: store.preferences, automations: store.automations, platform: process.platform, codexVersion: '0.159.2', runtimeHome: coreHome, defaultRuntimeHome: defaultRuntimeHome(), runtimeHomeError: homeStartupError };
}
function broadcast(channel: string, value: unknown): void {
  for (const item of BrowserWindow.getAllWindows()) item.webContents.send(channel, value);
}
function changed(): void { broadcast('c0dex:state', state()); }
function requirePath(value: unknown): string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || !fs.existsSync(value)) throw new Error('Invalid project path');
  return fs.realpathSync(value);
}
const attachmentKinds: Record<string, AttachmentKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image',
  mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', ogg: 'audio', opus: 'audio',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', m4v: 'video',
  txt: 'text', md: 'text', markdown: 'text', csv: 'document', docx: 'document', pdf: 'document', pptx: 'document', xlsx: 'document', rtf: 'document', html: 'document',
};
function inspectAttachment(value: unknown): AttachmentInfo {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('Invalid attachment path');
  const real = fs.realpathSync(value);
  const stat = fs.statSync(real);
  const extension = path.extname(real).slice(1).toLowerCase();
  const kind = attachmentKinds[extension];
  if (!stat.isFile() || !kind) throw new Error(`Unsupported attachment: ${path.basename(real)}`);
  const limit = kind === 'video' ? 250 * 1024 * 1024 : kind === 'audio' ? 100 * 1024 * 1024 : kind === 'image' ? 15 * 1024 * 1024 : 40 * 1024 * 1024;
  if (stat.size > limit) throw new Error(`File is too large (limit ${Math.round(limit / 1024 / 1024)} MB): ${path.basename(real)}`);
  return { path: real, name: path.basename(real), kind, size: stat.size };
}

function normalizeSpeechService(value: SpeechServiceInput, label: string) {
  const baseUrl = String(value.baseUrl ?? '').trim().replace(/\/+$/, '');
  const model = String(value.model ?? '').trim();
  const voice = String(value.voice ?? '').trim();
  const asrMode = label === 'ASR' ? value.asrMode ?? (model.startsWith('sherpa-onnx-streaming-') ? 'websocket-float32' : 'upload') : undefined;
  if (asrMode && !['upload', 'websocket-pcm16', 'websocket-float32'].includes(asrMode)) throw new Error('Invalid ASR connection mode');
  if (!!baseUrl !== !!model) throw new Error(`${label}: configure both an API URL and model, or leave both empty`);
  if (baseUrl) {
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new Error(`${label}: enter a valid HTTP(S) API URL`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`${label}: use an HTTP(S) base URL without embedded credentials, query, or fragment`);
  }
  return { baseUrl, model, voice, asrMode };
}
async function ready(): Promise<CodexRpc> {
  if (recovery.running) throw new Error('C0DEX_RECOVERY_busy');
  if (providerChanging) throw new Error('C0DEX_PROVIDER_busy');
  if (homeChanging) throw new Error('C0DEX_HOME_busy');
  const client = rpc;
  await client.start();
  if (providerChanging) throw new Error('C0DEX_PROVIDER_busy');
  if (homeChanging || client !== rpc) throw new Error('C0DEX_HOME_busy');
  return client;
}

async function syncCompatProxy(): Promise<void> {
  const needsResponses = !store.preferences.provider.chatCompletionsCompat;
  if (needsResponses && !responsesProxy) {
    responsesProxy = new ResponsesProxyServer(() => store.preferences.provider.baseUrl, () => credentials.read(store.preferences.activeProviderId), input => recordDiagnostic(input));
    try { await responsesProxy.start(); } catch (error) { responsesProxy = null; throw error; }
  } else if (!needsResponses && responsesProxy) { const proxy = responsesProxy; responsesProxy = null; await proxy.stop(); }

  const shouldRun = store.preferences.provider.chatCompletionsCompat;
  if (shouldRun && !compatProxy) {
    compatProxy = new ChatCompletionsCompatServer(() => store.preferences.provider.baseUrl, () => credentials.read(store.preferences.activeProviderId), input => recordDiagnostic(input));
    try { await compatProxy.start(); } catch (error) { compatProxy = null; throw error; }
  } else if (!shouldRun && compatProxy) {
    const server = compatProxy; compatProxy = null; await server.stop();
  }
}

function makeRpc(codexHome = coreHome): CodexRpc {
  const provider = store.preferences.provider;
  const baseUrl = provider.chatCompletionsCompat ? (compatProxy?.baseUrl ?? 'http://127.0.0.1:1/v1') : responsesProxy?.baseUrl ?? 'http://127.0.0.1:1/v1';
  const args = ['app-server', '--listen', 'stdio://',
    '-c', 'model_provider="c0dex_custom"',
    '-c', 'model_providers.c0dex_custom.name="C0dex custom API"',
    '-c', `model_providers.c0dex_custom.base_url=${JSON.stringify(baseUrl)}`,
    '-c', 'model_providers.c0dex_custom.wire_api="responses"',
    '-c', 'model_providers.c0dex_custom.requires_openai_auth=false',
    '-c', 'model_providers.c0dex_custom.supports_websockets=false',
  ];
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: codexHome };
  if (control) {
    env.C0DEX_CONTROL_TOKEN = control.bridge.token;
    args.push('-c', `mcp_servers.c0dex_control.url=${JSON.stringify(control.bridge.url)}`,
      '-c', 'mcp_servers.c0dex_control.bearer_token_env_var="C0DEX_CONTROL_TOKEN"',
      '-c', `mcp_servers.c0dex_control.enabled=${store.preferences.control.browser || store.preferences.control.computer}`,
      '-c', 'mcp_servers.c0dex_control.tool_timeout_sec=180');
  }
  if (provider.chatCompletionsCompat && compatProxy) {
    env.C0DEX_COMPAT_LOCAL_KEY = compatProxy.apiKey;
    args.push('-c', 'model_providers.c0dex_custom.env_key="C0DEX_COMPAT_LOCAL_KEY"');
  } else if (responsesProxy && !provider.chatCompletionsCompat) {
    env.C0DEX_PROVIDER_API_KEY = responsesProxy.apiKey;
    args.push('-c', 'model_providers.c0dex_custom.env_key="C0DEX_PROVIDER_API_KEY"');
  }
  if (provider.defaultModel) args.push('-c', `model=${JSON.stringify(provider.defaultModel)}`);
  for (const [key, value] of Object.entries(contextConfig(provider, provider.defaultModel))) args.push('-c', `${key}=${value}`);
  const client = new CodexRpc(runtimePath(), args, env);
  client.on('diagnostic', (input: DiagnosticInput) => recordDiagnostic(input));
  client.on('stderr', (line: string) => recordDiagnostic({ source: 'core', level: /\b(ERROR|error|fatal|panic)\b/.test(line) ? 'error' : 'warn', message: 'Core process output', details: line }));
  client.on('ready', () => { if (client === rpc) { setRuntimeHealth(recovery.running ? 'recovering' : 'connected'); recordDiagnostic({ source: 'core', level: 'info', message: 'Core connection established' }); } });
  client.on('notification', event => {
    if (event.method === 'thread/started' && event.params.thread?.id) loadedThreads.add(String(event.params.thread.id));
    if (event.method === 'thread/closed') loadedThreads.delete(String(event.params.threadId));
    if (event.method === 'turn/started') {
      const threadId = String(event.params.threadId ?? '');
      const id = String(event.params.turn?.id ?? '');
      if (id) {
        activeTurns.add(id);
        modelsByTurn.set(turnKey(threadId, id), pendingModelsByThread.get(threadId) ?? currentModelsByThread.get(threadId) ?? store.preferences.provider.defaultModel);
      }
    }
    if (event.method === 'model/rerouted') {
      const threadId = String(event.params.threadId ?? ''); const id = String(event.params.turnId ?? ''); const model = String(event.params.toModel ?? '');
      if (threadId && id && model) modelsByTurn.set(turnKey(threadId, id), model);
    }
    if (event.method === 'turn/completed') activeTurns.delete(String(event.params.turn?.id));
    const failure = event.method === 'error' ? event.params.error ?? event.params : event.method === 'turn/completed' ? event.params.turn?.error : null;
    if (failure) {
      const entry = recordDiagnostic({ source: 'core', level: event.params.willRetry ? 'warn' : 'error', message: String(failure.message ?? 'Task failed'), details: JSON.stringify(failure), threadId: event.params.threadId, turnId: event.params.turn?.id ?? event.params.turnId, model: modelsByTurn.get(turnKey(event.params.threadId, event.params.turn?.id ?? event.params.turnId)) ?? currentModelsByThread.get(event.params.threadId) });
      if (typeof failure.message === 'string') failure.message = `${entry.message} [C0DEX_DIAGNOSTIC:${entry.id}]`;
      if (failure.additionalDetails) failure.additionalDetails = redactDiagnosticText(String(failure.additionalDetails), secretsForDiagnostics());
    }
    if (event.method === 'thread/tokenUsage/updated' && typeof event.params.threadId === 'string' && typeof event.params.turnId === 'string') {
      const threadId = event.params.threadId; const id = event.params.turnId;
      const model = modelsByTurn.get(turnKey(threadId, id)) ?? pendingModelsByThread.get(threadId) ?? currentModelsByThread.get(threadId) ?? store.preferences.provider.defaultModel;
      const providerId = store.threadProviderId(threadId) ?? store.preferences.activeProviderId ?? 'unknown';
      if (store.recordTokenUsageSnapshot({ threadId, turnId: id, model, providerId, usage: event.params.tokenUsage, turnActive: modelsByTurn.has(turnKey(threadId, id)) })) broadcast('c0dex:token-usage', store.tokenUsageStats());
    }
    broadcast('c0dex:event', event);
  });
  client.on('serverRequest', (request: ApprovalRequest) => {
    if (sessionApprovals.allows(request)) { client.respond(request.id,approvalResponse(request,'acceptForSession')); return; }
    approvals.set(request.id, request); broadcast('c0dex:approval-request', request);
  });
  client.on('disconnected', message => {
    if (rpc === client) { activeTurns.clear(); loadedThreads.clear(); activeTerminals.clear(); approvals.clear(); sessionApprovals.clear(); control?.stop(); }
    const entry = recordDiagnostic({ source: 'core', level: 'error', message: 'Core connection interrupted', details: message });
    if (client === rpc) setRuntimeHealth('disconnected', entry.id);
    broadcast('c0dex:event', { method: 'c0dex/disconnected', params: { message: `${entry.details ?? entry.message} [C0DEX_DIAGNOSTIC:${entry.id}]` } });
  });
  return client;
}

async function switchRuntime(startScheduler = true): Promise<void> {
  if (homeChanging) throw new Error('C0DEX_HOME_busy');
  setRuntimeHealth(recovery.running ? 'recovering' : 'starting');
  try {
    scheduler?.stop(); approvals.clear(); sessionApprovals.clear();
    await rpc?.stop();
    activeTurns.clear(); loadedThreads.clear(); activeTerminals.clear();
    await syncCompatProxy();
    rpc = makeRpc();
    scheduler = new AutomationScheduler(store, rpc, changed, (error, threadId) => recordDiagnostic({ source: 'app', level: 'error', method: 'automation/run', message: 'Scheduled task failed', details: diagnosticError(error), threadId }));
    await rpc.start();
    if (startScheduler) scheduler.start();
    broadcast('c0dex:event', { method: 'c0dex/runtimeChanged', params: {} });
  } catch (error) {
    const entry = recordDiagnostic({ source: 'recovery', level: 'error', message: 'Core restart failed', details: diagnosticError(error) });
    setRuntimeHealth(rpc?.connected ? 'connected' : 'disconnected', entry.id); throw error;
  }
}

function ensureProviderIdle(): void {
  if (recovery.running || providerChanging || homeChanging || activeTurns.size || activeTerminals.size || approvals.size || scheduler?.isRunning || rpc?.hasPendingRequests) throw new Error('C0DEX_PROVIDER_busy');
}
async function changeProviders(action: () => void, restart: boolean, keyId?: string): Promise<void> {
  if (restart) ensureProviderIdle();
  else if (providerChanging || homeChanging) throw new Error('C0DEX_PROVIDER_busy');
  const previous = store.preferences;
  const previousKey = keyId ? credentials.read(keyId) : null;
  providerChanging = true;
  try {
    action();
    if (restart) { control.stop(); await switchRuntime(); }
    changed();
  } catch (error) {
    store.restoreProviders(previous);
    if (keyId) { if (previousKey === null) credentials.clear(keyId); else credentials.write(previousKey, keyId); }
    if (restart) await switchRuntime().catch(() => {});
    changed();
    throw error;
  } finally { providerChanging = false; }
}
async function selectProvider(id: string): Promise<void> {
  if (id === store.preferences.activeProviderId) return;
  if (!store.preferences.providerProfiles.some(x => x.id === id)) throw new Error('C0DEX_PROVIDER_missing');
  await changeProviders(() => store.selectProvider(id), true);
}
async function deleteProvider(id: string): Promise<void> {
  if (!store.preferences.providerProfiles.some(x => x.id === id)) throw new Error('C0DEX_PROVIDER_missing');
  await changeProviders(() => { store.deleteProvider(id); credentials.clear(id); }, id === store.preferences.activeProviderId, id);
}

function createWindow(): void {
  if (window && !window.isDestroyed()) { window.show(); window.focus(); return; }
  window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 640,
    title: 'C0dex', backgroundColor: getTheme(store.preferences.theme).colors.background,
    icon: path.join(root, 'assets/icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'win32' ? { autoHideMenuBar: true } : {}),
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 12 } } : {}),
    webPreferences: { preload: path.join(directory, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  if (process.platform === 'win32') {
    window.removeMenu();
    window.setMenuBarVisibility(false);
  }
  window.on('close', event => { if (!quitting) { event.preventDefault(); window?.hide(); } });
  window.on('closed', () => { window = null; });
  const voiceOwner = window.webContents.id;
  window.webContents.on('render-process-gone', (_, details) => recordDiagnostic({ source: 'renderer', level: 'error', message: 'Application renderer exited', details: JSON.stringify(details) }));
  window.on('unresponsive', () => recordDiagnostic({ source: 'renderer', level: 'warn', message: 'Application renderer is unresponsive' }));
  window.webContents.on('did-fail-load', (_, code, description) => recordDiagnostic({ source: 'renderer', level: 'error', message: 'Application page failed to load', details: `${code}: ${description}` }));
  window.webContents.once('destroyed', () => speechStreams?.cancelOwner(voiceOwner));
  if (app.isPackaged) void window.loadFile(path.join(root, 'dist/index.html'));
  else void window.loadURL('http://127.0.0.1:5173');
}

function createTray(): void {
  const icon = nativeImage.createFromPath(path.join(root, 'assets/icon.png')).resize({ width: 18, height: 18 });
  tray = new Tray(icon);
  tray.setToolTip('C0dex');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open C0dex', click: () => createWindow() },
    { label: uiLanguage() === 'zh' ? '诊断中心' : 'Diagnostics', click: () => { createWindow(); broadcast('c0dex:event', { method: 'c0dex/openDiagnostics', params: {} }); } },
    { label: 'Stop browser / computer control', click: () => control?.stop() },
    { label: 'Quit C0dex', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', () => createWindow());
}

function registerIpc(): void {
  handle('c0dex:diagnostics', () => ({ logDirectory: diagnostics.directory, storageError: diagnostics.storageError, entries: diagnostics.records(), runtime: runtimeHealth }));
  handle('c0dex:diagnostics-open-logs', async () => {
    if (diagnostics.storageError) throw new Error(diagnostics.storageError);
    const failure = await shell.openPath(diagnostics.directory); if (failure) throw new Error(failure);
  });
  handle('c0dex:diagnostics-copy', (_, id: unknown) => {
    if (typeof id !== 'string' || id.length > 100) throw new Error('Invalid diagnostic ID');
    const entry = diagnostics.records().find(item => item.id === id); if (!entry) throw new Error('Diagnostic entry is no longer available');
    clipboard.writeText(JSON.stringify(entry, null, 2));
  });
  handle('c0dex:diagnostics-export', async () => {
    const result = await dialog.showSaveDialog(window!, { title: uiLanguage() === 'zh' ? '导出脱敏诊断报告' : 'Export redacted diagnostic report', defaultPath: `C0dex-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePath) return null;
    const metadata = { appVersion: app.getVersion(), coreVersion: state().codexVersion, platform: process.platform, arch: process.arch, runtimeHome: coreHome, runtime: runtimeHealth, services: store.preferences.providerProfiles.map(profile => ({ id: profile.id, name: profile.name, baseUrl: profile.baseUrl, models: profile.models, defaultModel: profile.defaultModel, hasApiKey: profile.hasApiKey, chatCompletionsCompat: profile.chatCompletionsCompat })) };
    fs.writeFileSync(result.filePath, diagnostics.exportReport(metadata), { mode: 0o600 });
    return result.filePath;
  });
  handle('c0dex:diagnostics-report', (_, message: unknown, details?: unknown) => {
    if (typeof message !== 'string' || message.length > 32_768 || (details !== undefined && (typeof details !== 'string' || details.length > 65_536))) throw new Error('Invalid diagnostic report');
    return recordDiagnostic({ source: 'renderer', level: 'error', message, details: details as string | undefined }).id;
  });
  handle('c0dex:diagnostics-test-service', async (_, providerId?: unknown) => {
    if (providerId !== undefined && typeof providerId !== 'string') throw new Error('Invalid service ID');
    const profile = store.preferences.providerProfiles.find(item => item.id === (providerId ?? store.preferences.activeProviderId));
    if (!profile) throw new Error('C0DEX_PROVIDER_missing');
    return probeModelService(profile, credentials.read(profile.id), input => recordDiagnostic(input));
  });
  handle('c0dex:reconnect-core', async (_, value?: unknown) => {
    const threadId = value === undefined ? undefined : requireThreadId(value);
    return recovery.run(() => providerChanging || homeChanging || !!(activeTurns.size || activeTerminals.size || approvals.size || scheduler?.isRunning || rpc?.hasPendingRequests), async () => {
      if (threadId && !store.isThreadBoundToCurrentProvider(threadId)) throw new Error('C0DEX_PROVIDER_threadMismatch');
      setRuntimeHealth('recovering');
      recordDiagnostic({ source: 'recovery', level: 'info', message: 'Reconnecting core without replaying tasks', threadId });
      try {
        control.stop(); await switchRuntime(false);
        if (threadId) {
          const result = await rpc.request('thread/read', { threadId, includeTurns: false });
          const provider = store.preferences.provider;
          const model = currentModelsByThread.get(threadId) || result.thread.model || provider.defaultModel;
          const permission = permissionSettings(store.threadPermission(threadId));
          await rpc.request('thread/resume', { threadId, model, modelProvider: 'c0dex_custom', config: contextConfig(provider, model), sandbox: permission.mode, approvalPolicy: permission.approvalPolicy, excludeTurns: true });
          loadedThreads.add(threadId); currentModelsByThread.set(threadId, model);
        }
        setRuntimeHealth('connected');
        recordDiagnostic({ source: 'recovery', level: 'info', message: 'Core and saved conversation restored; no task was resent', threadId });
        broadcast('c0dex:event', { method: 'c0dex/recovered', params: { threadId } });
        return { recovered: true, threadId };
      } catch (error) {
        const entry = recordDiagnostic({ source: 'recovery', level: 'error', message: 'Core recovery failed', details: diagnosticError(error), threadId });
        setRuntimeHealth(rpc?.connected ? 'connected' : 'disconnected', entry.id); throw error;
      } finally { if (rpc?.connected) scheduler.start(); }
    });
  });
  handle('c0dex:control-status', () => control.status());
  handle('c0dex:control-stop', () => {sessionApprovals.clear();control.stop();});
  handle('c0dex:control-permissions', () => control.permissionsSettings());
  handle('c0dex:control-extension', () => control.openExtension());
  handle('c0dex:control-pairing', () => {
    if (!store.preferences.control.browser) throw new Error('Enable Chrome control first');
    return control.bridge.pairing();
  });
  handle('c0dex:set-control', async (_, value: unknown) => {
    const settings = value as {browser?: unknown; computer?: unknown};
    if (!settings || typeof settings.browser !== 'boolean' || typeof settings.computer !== 'boolean') throw new Error('Invalid control settings');
    if (recovery.running || providerChanging || activeTurns.size || scheduler.isRunning || homeChanging) throw new Error('Finish running tasks before changing control settings. You can stop control immediately at any time.');
    control.stop();
    store.setControl({browser:settings.browser,computer:settings.computer});
    if (!settings.browser) control.bridge.disconnect();
    control.resume(); changed();
    await switchRuntime();
  });
  handle('c0dex:state', () => state());
  handle('c0dex:token-usage', () => store.tokenUsageStats());
  handle('c0dex:language', (_, language: Language) => { if (!['system', 'zh', 'en'].includes(language)) throw new Error('Invalid language'); store.setLanguage(language); changed(); });
  handle('c0dex:theme', (_, theme: unknown) => {
    if (!isThemeId(theme)) throw new Error('Invalid theme');
    store.setTheme(theme);
    nativeTheme.themeSource = getTheme(theme).mode;
    for (const item of BrowserWindow.getAllWindows()) item.setBackgroundColor(getTheme(theme).colors.background);
    changed();
  });
  handle('c0dex:choose-runtime-home', async () => {
    const result = await dialog.showOpenDialog(window!, { defaultPath: coreHome, properties: ['openDirectory', 'createDirectory', 'showHiddenFiles'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handle('c0dex:runtime-home', async (_, value: unknown, copyData: unknown) => {
    if (typeof copyData !== 'boolean') throw new Error('C0DEX_HOME_invalidPath');
    if (recovery.running || providerChanging || homeChanging || activeTurns.size || activeTerminals.size || approvals.size || scheduler.isRunning || rpc.hasPendingRequests) throw new Error('C0DEX_HOME_busy');
    const target = validateHomeChange(coreHome, value, copyData);
    if (target === coreHome && !homeStartupError) return;
    const previous = coreHome;
    homeChanging = true;
    loadedThreads.clear();
    sessionApprovals.clear();
    scheduler.stop();
    try {
      await rpc.stop();
      prepareHomeChange(previous, target, copyData);
      rpc = makeRpc(target);
      await rpc.start();
      store.setRuntimeHome(target);
      coreHome = target;
      homeStartupError = null;
      scheduler = new AutomationScheduler(store, rpc, changed, (error, threadId) => recordDiagnostic({ source: 'app', level: 'error', method: 'automation/run', message: 'Scheduled task failed', details: diagnosticError(error), threadId }));
      scheduler.start();
      changed();
      broadcast('c0dex:event', { method: 'c0dex/runtimeChanged', params: { runtimeHomeChanged: true } });
    } catch (error) {
      await rpc.stop().catch(() => {});
      rpc = makeRpc(previous);
      scheduler = new AutomationScheduler(store, rpc, changed, (error, threadId) => recordDiagnostic({ source: 'app', level: 'error', method: 'automation/run', message: 'Scheduled task failed', details: diagnosticError(error), threadId }));
      await rpc.start().catch(() => {});
      scheduler.start();
      if (error instanceof Error && error.message.startsWith('C0DEX_HOME_')) throw error;
      throw new Error('C0DEX_HOME_switchFailed');
    } finally { homeChanging = false; }
  });
  handle('c0dex:choose-project', async () => {
    const result = await dialog.showOpenDialog(window!, { properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const project = requirePath(result.filePaths[0]); store.openProject(project); changed(); return project;
  });
  handle('c0dex:open-project', (_, value: string) => { store.openProject(requirePath(value)); changed(); });
  handle('c0dex:threads', async (_, projectPath: string) => {
    const client = await ready(); const cwd = requirePath(projectPath); const items: unknown[] = []; let cursor: string | null = null;
    do { const response = await client.request('thread/list', { cwd, cursor, limit: 100, sortKey: 'updated_at', sortDirection: 'desc' }); items.push(...(response.data ?? [])); cursor = response.nextCursor ?? null; } while (cursor && items.length < 500);
    return items.map(item => ({ ...(item as ThreadSummary), ...store.threadMetadata((item as ThreadSummary).id) }));
  });
  handle('c0dex:thread', async (_, threadId: string) => {
    const providerId = store.threadProviderId(threadId);
    if (providerId) await selectProvider(providerId);
    const result = await retrySafeRead('thread/read', async () => (await ready()).request('thread/read', { threadId, includeTurns: true }), () => recordDiagnostic({ source: 'recovery', level: 'info', message: 'Retrying read-only conversation load', threadId, method: 'thread/read' }));
    return { ...result.thread, ...store.threadMetadata(threadId), providerId, permission: store.threadPermission(threadId) };
  });
  handle('c0dex:thread-menu', async (event, value: string) => {
    const threadId = requireThreadId(value);
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed()) return null;
    const { thread } = await (await ready()).request('thread/read', { threadId, includeTurns: false });
    const summary = { ...thread, ...store.threadMetadata(threadId) };
    const running = threadIsRunning(summary) || pendingModelsByThread.has(threadId) || [...activeTurns].some(id => modelsByTurn.has(turnKey(threadId, id)));
    const items = threadMenuItems(summary, getTexts(uiLanguage()), running);
    if (owner.isDestroyed()) return null;
    return new Promise<ThreadMenuAction | null>((resolve, reject) => {
      const template: Electron.MenuItemConstructorOptions[] = items.flatMap(item => [
        ...(item.action === 'delete' ? [{ type: 'separator' as const }] : []),
        { label: item.label, enabled: item.enabled, click: () => {
          try {
            if (item.action === 'pin' || item.action === 'unread') {
              const previous = store.threadMetadata(threadId);
              const metadata = store.updateThreadMetadata(threadId, item.action === 'pin' ? { pinned: !previous.pinned } : { unread: !previous.unread });
              broadcast('c0dex:event', { method: 'c0dex/threadMetadata', params: { threadId, ...metadata } });
            }
            resolve(item.action);
          } catch (error) { reject(error); }
        } },
      ]);
      Menu.buildFromTemplate(template).popup({ window: owner, callback: () => resolve(null) });
    });
  });
  handle('c0dex:rename-thread', async (_, value: string, name: string) => {
    const threadId = requireThreadId(value);
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 200 || /[\r\n]/.test(name)) throw new Error('Invalid chat name');
    if (await manageThread(await ready(), 'thread/name/set', { threadId, name: name.trim() })) loadedThreads.delete(threadId);
    broadcast('c0dex:event', { method: 'thread/name/updated', params: { threadId, threadName: name.trim() } });
  });
  handle('c0dex:thread-metadata', async (_, value: string, patch: ThreadMetadata) => {
    const threadId = requireThreadId(value);
    await (await ready()).request('thread/read', { threadId, includeTurns: false });
    const metadata = store.updateThreadMetadata(threadId, patch);
    broadcast('c0dex:event', { method: 'c0dex/threadMetadata', params: { threadId, ...metadata } });
    return metadata;
  });
  handle('c0dex:copy-thread-markdown', async (_, value: string) => {
    const threadId = requireThreadId(value);
    const thread = await readThreadHistory(await ready(), threadId);
    clipboard.writeText(threadMarkdown(thread, uiLanguage()));
  });
  handle('c0dex:delete-thread', async (_, value: string) => {
    const threadId = requireThreadId(value);
    const client = await ready();
    const { thread } = await client.request('thread/read', { threadId, includeTurns: false });
    ensureChatIdle(thread);
    await deleteStoredThread(client, threadId, coreHome);
    store.forgetThread(threadId);
    loadedThreads.delete(threadId); currentModelsByThread.delete(threadId); sessionApprovals.clear(threadId);
    broadcast('c0dex:event', { method: 'thread/deleted', params: { threadId } });
  });
  handle('c0dex:new-thread', async (_, projectPath: string, model?: string, sandbox?: string) => {
    const provider = store.preferences.provider;
    if (!provider.baseUrl || !provider.defaultModel) throw new Error('Configure an API address and model first');
    const chosen = model || provider.defaultModel;
    if (!provider.models.includes(chosen)) throw new Error('Model is not configured');
    const permissions = permissionSettings(sandbox || 'workspace-write');
    const result = await (await ready()).request('thread/start', { cwd: requirePath(projectPath), model: chosen, config: contextConfig(provider, chosen), modelProvider: 'c0dex_custom', sandbox: permissions.mode, approvalPolicy: permissions.approvalPolicy });
    loadedThreads.add(result.thread.id);
    currentModelsByThread.set(result.thread.id, chosen);
    store.bindThread(result.thread.id);
    store.setThreadPermission(result.thread.id,permissions.mode);
    return {...result.thread,permission:permissions.mode};
  });
  handle('c0dex:fork-thread', async (_, threadId: string, lastTurnId: string) => {
    if (typeof threadId !== 'string' || typeof lastTurnId !== 'string' || !threadId || !lastTurnId) throw new Error('Invalid branch source');
    const providerId = store.threadProviderId(threadId);
    if (providerId) await selectProvider(providerId);
    const client = await ready();
    const existing = await client.request('thread/read', { threadId, includeTurns: false });
    if (existing.thread?.modelProvider !== 'c0dex_custom') throw new Error('This chat belongs to a different model provider');
    const provider = store.preferences.provider;
    const model = existing.thread.model || provider.defaultModel;
    const permissions = permissionSettings(store.threadPermission(threadId));
    const result = await client.request('thread/fork', { threadId, lastTurnId, cwd: existing.thread.cwd, model, config: contextConfig(provider, model), modelProvider: 'c0dex_custom', sandbox: permissions.mode, approvalPolicy: permissions.approvalPolicy, excludeTurns: false });
    const forked = result.thread;
    loadedThreads.add(forked.id);
    currentModelsByThread.set(forked.id, result.model || model);
    store.bindThread(forked.id);
    store.setThreadPermission(forked.id, permissions.mode);
    return { ...forked, providerId, permission: permissions.mode };
  });
  handle('c0dex:send', async (_, threadId: string, text: string, options?: { model?: string; effort?: string; attachmentPaths?: string[]; videoFrames?: Record<string, string[]>; clientUserMessageId?: string; permission?: string }) => {
    ensureThreadIdle(threadId);
    const provider = store.preferences.provider;
    if (!provider.baseUrl || !provider.defaultModel) throw new Error('Configure an API address and model first');
    const chosen = options?.model || provider.defaultModel;
    if (!provider.models.includes(chosen)) throw new Error('Model is not configured');
    const existing = await (await ready()).request('thread/read', { threadId, includeTurns: false });
    if (existing.thread?.modelProvider !== 'c0dex_custom') throw new Error('This chat belongs to a different model provider');
    if (!store.isThreadBoundToCurrentProvider(threadId)) throw new Error('C0DEX_PROVIDER_threadMismatch');
    const attachments = (options?.attachmentPaths ?? []).map(inspectAttachment);
    if (attachments.length > 20) throw new Error('You can attach up to 20 files per message');
    for (const file of attachments) if (!store.canPreviewImage(file.path)) throw new Error('Attachment is no longer available; please add it again');
    if (!text.trim() && !attachments.length) throw new Error('Message is empty');
    let messageText = text;
    const input: unknown[] = [];
    for (const file of attachments) {
      if (file.kind === 'image') { input.push({ type: 'localImage', path: file.path }); messageText += `${messageText.trim() ? '\n\n' : ''}[Image attached: ${file.name}]`; }
      else if (file.kind === 'audio') { input.push({ type: 'localAudio', path: file.path }); messageText += `${messageText.trim() ? '\n\n' : ''}[Audio attached: ${file.name}]`; }
      else if (file.kind === 'text' || file.kind === 'document') {
        let extracted: string;
        if (path.extname(file.path).toLowerCase() === '.txt' || path.extname(file.path).toLowerCase() === '.md' || path.extname(file.path).toLowerCase() === '.markdown') extracted = fs.readFileSync(file.path, 'utf8');
        else {
          const ast = await OfficeParser.parseOffice(fs.readFileSync(file.path), { ocr: false, pdfParserConfig: { separateProcess: false, maxTimeMs: 30_000 } });
          extracted = (await ast.to('text')).value;
        }
        const clipped = extracted.slice(0, 120_000);
        messageText += `${messageText.trim() ? '\n\n' : ''}---\n[Attached file: ${file.name}]\n${clipped}${extracted.length > clipped.length ? '\n[Document text truncated at 120,000 characters]' : ''}`;
      } else if (file.kind === 'video') {
        const frames = options?.videoFrames?.[file.path] ?? [];
        if (!frames.length) throw new Error(`Could not read video frames: ${file.name}. Try another video format.`);
        if (frames.length > 8 || frames.some(frame => typeof frame !== 'string' || !frame.startsWith('data:image/jpeg;base64,') || frame.length > 1_500_000)) throw new Error('Invalid video preview frames');
        input.push(...frames.map(url => ({ type: 'image', url })));
        messageText += `${messageText.trim() ? '\n\n' : ''}[Video attached: ${file.name}. The model receives ${frames.length} sampled video frames; the audio track is not included.]`;
      }
    }
    input.unshift({ type: 'text', text: messageText, text_elements: [] });
    const permission = permissionSettings(options?.permission ?? store.threadPermission(threadId));
    pendingModelsByThread.set(threadId, chosen);
    const previousModel = currentModelsByThread.get(threadId);
    if (permission.mode !== store.threadPermission(threadId)) sessionApprovals.clear(threadId);
    let result: any;
    try {
      if (!loadedThreads.has(threadId) || previousModel !== chosen) {
        // Loaded threads ignore resume config overrides; unload an idle thread first.
        if (loadedThreads.has(threadId)) {
          await (await ready()).request('thread/unsubscribe', { threadId });
          loadedThreads.delete(threadId);
        }
        await (await ready()).request('thread/resume', { threadId, cwd: existing.thread.cwd, model: chosen, config: contextConfig(provider, chosen), modelProvider: 'c0dex_custom', sandbox: permission.mode, approvalPolicy: permission.approvalPolicy });
        loadedThreads.add(threadId);
      }
      currentModelsByThread.set(threadId, chosen);
      result = await (await ready()).request('turn/start', { threadId, input, model: chosen, effort: options?.effort || null, clientUserMessageId: options?.clientUserMessageId ?? null,sandboxPolicy:permission.sandboxPolicy,approvalPolicy:permission.approvalPolicy });
    }
    finally { pendingModelsByThread.delete(threadId); }
    store.setThreadPermission(threadId,permission.mode);
    return result;
  });
  handle('c0dex:interrupt', async (_, threadId: string, turnId: string) => { sessionApprovals.clear(threadId); control.stop(); await (await ready()).request('turn/interrupt', { threadId, turnId }); });
  handle('c0dex:models', () => store.preferences.provider.models.map(id => ({ id, displayName: id })));
  handle('c0dex:compact-thread', async (_, threadId: string) => {
    if (typeof threadId !== 'string' || !threadId) throw new Error('Invalid chat');
    ensureThreadIdle(threadId);
    const providerId = store.threadProviderId(threadId);
    if (providerId) await selectProvider(providerId);
    const client = await ready();
    const existing = await client.request('thread/read', { threadId, includeTurns: false });
    ensureChatIdle(existing.thread);
    if (existing.thread?.modelProvider !== 'c0dex_custom' || !store.isThreadBoundToCurrentProvider(threadId)) throw new Error('C0DEX_PROVIDER_threadMismatch');
    const model = currentModelsByThread.get(threadId) || existing.thread.model || store.preferences.provider.defaultModel;
    const permission = permissionSettings(store.threadPermission(threadId));
    if (!loadedThreads.has(threadId)) {
      await client.request('thread/resume', { threadId, cwd: existing.thread.cwd, model, config: contextConfig(store.preferences.provider, model), modelProvider: 'c0dex_custom', sandbox: permission.mode, approvalPolicy: permission.approvalPolicy });
      loadedThreads.add(threadId); currentModelsByThread.set(threadId, model);
    }
    await client.request('thread/compact/start', { threadId });
  });
  handle('c0dex:save-provider', async (_, value: ProviderInput) => {
    if (!value || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80 || typeof value.baseUrl !== 'string' || !Array.isArray(value.models)) throw new Error('Invalid provider configuration');
    const prefs = store.preferences;
    if (value.id && !prefs.providerProfiles.some(x => x.id === value.id)) throw new Error('C0DEX_PROVIDER_missing');
    if (!value.id && prefs.providerProfiles.length >= 50) throw new Error('Maximum 50 services');
    let url: URL;
    try { url = new URL(value.baseUrl.trim()); } catch { throw new Error('Enter a valid API base URL'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) throw new Error('Use an HTTP(S) base URL without embedded credentials, query, or fragment');
    const models = [...new Set(value.models.map(x => String(x).trim()).filter(Boolean))];
    if (!models.length || models.length > 50 || models.some(x => x.length > 100)) throw new Error('Add 1–50 valid model IDs');
    const defaultModel = String(value.defaultModel ?? '').trim();
    if (!models.includes(defaultModel)) throw new Error('Choose a default model from the list');
    const modelContextWindows = normalizeContextWindows(value.modelContextWindows, models);
    const id = value.id || randomUUID();
    const restart = !prefs.activeProviderId || id === prefs.activeProviderId;
    await changeProviders(() => {
      if (value.clearApiKey) credentials.clear(id);
      if (value.apiKey?.trim()) credentials.write(value.apiKey.trim(), id);
      store.saveProviderProfile({ id, name: value.name.trim(), baseUrl: url.toString().replace(/\/$/, ''), models, defaultModel, modelContextWindows, hasApiKey: !!credentials.read(id), chatCompletionsCompat: value.chatCompletionsCompat === true });
    }, restart, id);
  });
  handle('c0dex:save-voice-settings', (_, value: VoiceSettingsInput) => {
    if (!value || !value.asr || !value.tts) throw new Error('Invalid voice service settings');
    const asr = normalizeSpeechService(value.asr, 'ASR');
    const tts = normalizeSpeechService(value.tts, 'TTS');
    const oldAsrKey = credentials.read('voice-asr'); const oldTtsKey = credentials.read('voice-tts');
    try {
      if (value.asr.clearApiKey) credentials.clear('voice-asr');
      if (value.asr.apiKey?.trim()) credentials.write(value.asr.apiKey.trim(), 'voice-asr');
      if (value.tts.clearApiKey) credentials.clear('voice-tts');
      if (value.tts.apiKey?.trim()) credentials.write(value.tts.apiKey.trim(), 'voice-tts');
      const voice: VoiceSettings = {
        asr: { ...asr, voice: '', hasApiKey: !!credentials.read('voice-asr') },
        tts: { ...tts, hasApiKey: !!credentials.read('voice-tts') },
      };
      store.setVoiceSettings(voice); changed(); return state();
    } catch (error) {
      try { if (oldAsrKey) credentials.write(oldAsrKey, 'voice-asr'); else credentials.clear('voice-asr'); } catch { /* Preserve the original save error. */ }
      try { if (oldTtsKey) credentials.write(oldTtsKey, 'voice-tts'); else credentials.clear('voice-tts'); } catch { /* Preserve the original save error. */ }
      throw error;
    }
  });
  handle('c0dex:recognize-speech', async (_, audio: ArrayBuffer, mimeType: string) => {
    const config = store.preferences.voice.asr;
    if (!config.baseUrl || !config.model) throw new Error('Configure an ASR URL and model in Settings first');
    if (!(audio instanceof ArrayBuffer) || audio.byteLength < 1 || audio.byteLength > 25 * 1024 * 1024) throw new Error('Audio must be between 1 byte and 25 MB');
    if (typeof mimeType !== 'string' || !mimeType.startsWith('audio/')) throw new Error('Unsupported audio recording format');
    const form = new FormData();
    form.append('model', config.model);
    const extension = mimeType.includes('webm') ? 'webm' : mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : 'mp3';
    form.append('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `recording.${extension}`);
    const key = credentials.read('voice-asr');
    const response = await fetch(speechEndpoint(config.baseUrl, 'audio/transcriptions'), { method: 'POST', headers: key ? { Authorization: `Bearer ${key}` } : undefined, body: form, signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw speechError(response, await response.text());
    const result = await response.json() as { text?: unknown };
    if (typeof result.text !== 'string') throw new Error('ASR response did not contain a text field');
    return result.text;
  });
  handle('c0dex:synthesize-speech', async (_, text: string) => {
    return synthesizeSpeech(store.preferences.voice.tts, credentials.read('voice-tts'), text);
  });
  handle('c0dex:speech-stream-start', event => speechStreams.start(store.preferences.voice.asr, credentials.read('voice-asr'), event.sender.id));
  ipcMain.on('c0dex:speech-stream-write', (event, id: string, samples: ArrayBuffer) => {
    try { speechStreams.write(id, samples, event.sender.id); }
    catch (reason) {
      event.sender.send('c0dex:speech-transcript', { sessionId: id, text: '', isFinal: false, error: reason instanceof Error ? reason.message : String(reason) });
      try { speechStreams.cancel(id, event.sender.id); } catch { /* It may already have closed. */ }
    }
  });
  handle('c0dex:speech-stream-finish', (event, id: string) => speechStreams.finish(id, event.sender.id));
  handle('c0dex:speech-stream-cancel', (event, id: string) => speechStreams.cancel(id, event.sender.id));
  handle('c0dex:select-provider', (_, id: string) => selectProvider(id));
  handle('c0dex:delete-provider', (_, id: string) => deleteProvider(id));
  handle('c0dex:clear-provider', async () => { const id = store.preferences.activeProviderId; if (id) await deleteProvider(id); });
  handle('c0dex:approval', async (_, id: string | number, method: string, choice: string, answer?: string) => {
    const pending = approvals.get(id);
    if (!pending || pending.method !== method) throw new Error('Approval request is no longer active');
    const decision = ['accept', 'acceptForSession', 'decline', 'cancel'].includes(choice) ? choice : 'decline';
    const result = approvalResponse(pending,decision,answer);
    (await ready()).respond(id, result);
    if (decision === 'acceptForSession') sessionApprovals.remember(pending);
    approvals.delete(id);
    broadcast('c0dex:event', { method: 'c0dex/approvalResolved', params: { id } });
  });
  handle('c0dex:git', (_, projectPath: string) => gitState(requirePath(projectPath)));
  handle('c0dex:create-worktree', (_, projectPath: string, name: string) => createWorktree(requirePath(projectPath), name, app.getPath('userData')));
  handle('c0dex:remove-worktree', (_, projectPath: string, target: string) => removeWorktree(requirePath(projectPath), target, app.getPath('userData')));
  handle('c0dex:skills', async (_, projectPath: string) => (await ready()).request('skills/list', { cwds: [requirePath(projectPath)], forceReload: true }));
  handle('c0dex:plugins', async (_, projectPath: string) => (await ready()).request('plugin/list', { cwds: [requirePath(projectPath)] }));
  handle('c0dex:add-marketplace', async (_, source: string) => {
    if (typeof source !== 'string' || !source.trim()) throw new Error('Enter a local directory or public repository URL');
    const value = source.trim();
    if (path.isAbsolute(value)) {
      if (!fs.existsSync(value) || !fs.statSync(value).isDirectory()) throw new Error('Marketplace path must be an existing directory');
    } else {
      let url: URL;
      try { url = new URL(value); } catch { throw new Error('Enter a valid public repository URL'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || !url.pathname || url.pathname === '/') throw new Error('Use a public HTTPS repository URL');
    }
    return (await ready()).request('marketplace/add', { source: value });
  });
  handle('c0dex:install-plugin', async (_, name: string, marketplacePath?: string) => (await ready()).request('plugin/install', { pluginName: name, marketplacePath: marketplacePath || null, installAttemptId: randomUUID() }));
  handle('c0dex:uninstall-plugin', async (_, id: string) => (await ready()).request('plugin/uninstall', { pluginId: id }));
  handle('c0dex:mcp', async () => (await ready()).request('mcpServerStatus/list', { limit: 100 }));
  handle('c0dex:set-mcp', async (_, name: string, url: string) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(name) || !/^https?:\/\//.test(url)) throw new Error('Enter a valid MCP name and URL');
    await (await ready()).request('config/value/write', { keyPath: `mcp_servers.${name}.url`, value: url, mergeStrategy: 'upsert' });
    await rpc.request('config/mcpServer/reload', {});
  });
  handle('c0dex:remove-mcp', async (_, name: string) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid MCP name');
    await (await ready()).request('config/value/write', { keyPath: `mcp_servers.${name}.enabled`, value: false, mergeStrategy: 'upsert' });
    await rpc.request('config/mcpServer/reload', {});
  });
  handle('c0dex:automations', () => store.automations);
  handle('c0dex:save-automation', (_, value: any) => {
    if (!value || typeof value.name !== 'string' || typeof value.prompt !== 'string' || typeof value.cron !== 'string') throw new Error('Invalid automation');
    if (!value.name.trim() || !value.prompt.trim()) throw new Error('Enter a name and task');
    try { new Cron(value.cron).stop(); } catch { throw new Error('Enter a valid cron schedule'); }
    requirePath(value.projectPath);
    const result = store.saveAutomation(value); scheduler.refresh(); return result;
  });
  handle('c0dex:delete-automation', (_, id: string) => { store.deleteAutomation(id); scheduler.refresh(); });
  handle('c0dex:terminal-start', async (_, projectPath: string, cols: number, rows: number) => {
    const cwd = requirePath(projectPath);
    const processId = randomUUID();
    const command = process.platform === 'win32' ? ['powershell.exe', '-NoLogo'] : [process.env.SHELL || '/bin/zsh', '-l'];
    const client = await ready();
    activeTerminals.add(processId);
    void client.request('command/exec', { command, cwd, processId, tty: true, streamStdin: true, streamStdoutStderr: true, size: { cols: Math.max(20, cols), rows: Math.max(5, rows) }, disableTimeout: true, sandboxPolicy: { type: 'dangerFullAccess' } }).catch(error => broadcast('c0dex:event', { method: 'c0dex/terminalError', params: { processId, message: error.message } })).finally(() => activeTerminals.delete(processId));
    return processId;
  });
  handle('c0dex:terminal-write', async (_, processId: string, data: string) => { await (await ready()).request('command/exec/write', { processId, deltaBase64: Buffer.from(data).toString('base64') }); });
  handle('c0dex:terminal-resize', async (_, processId: string, cols: number, rows: number) => { await (await ready()).request('command/exec/resize', { processId, size: { cols, rows } }); });
  handle('c0dex:terminal-stop', async (_, processId: string) => { await (await ready()).request('command/exec/terminate', { processId }); });
  handle('c0dex:inspect-attachments', (_, paths: unknown) => {
    if (!Array.isArray(paths) || paths.length > 20) throw new Error('Select up to 20 files');
    const files = [...new Set(paths.map(inspectAttachment))];
    store.trustPreviewImages(files.map(file => file.path));
    return files;
  });
  handle('c0dex:image-preview', (_, value: unknown) => {
    if (typeof value !== 'string' || !path.isAbsolute(value) || !store.canPreviewImage(value)) throw new Error('C0DEX_IMAGE_unavailable');
    const file = fs.realpathSync(value);
    if (file !== value) throw new Error('C0DEX_IMAGE_unavailable');
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 15 * 1024 * 1024) throw new Error(stat.size > 15 * 1024 * 1024 ? 'C0DEX_IMAGE_tooLarge' : 'C0DEX_IMAGE_unavailable');
    const image = fs.readFileSync(file);
    const mimeType = previewImageMime(image);
    if (!mimeType) return null;
    return `data:${mimeType};base64,${image.toString('base64')}`;
  });
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = permission === 'media' ? (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? [] : [];
    callback(permission === 'media' && mediaTypes.includes('audio') && !mediaTypes.includes('video') && webContents === window?.webContents);
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => permission === 'media' && webContents === window?.webContents);
  store = new LocalStore(app.getPath('userData'));
  recordDiagnostic({ source: 'app', level: 'info', message: 'C0dex started', details: `version=${app.getVersion()} platform=${process.platform} arch=${process.arch}` });
  const legacyHome = path.join(app.getPath('userData'), 'codex-home');
  try {
    coreHome = initializeRuntimeHome(store.preferences.runtimeHome, legacyHome);
    if (store.preferences.runtimeHome !== coreHome) store.setRuntimeHome(coreHome);
  } catch (error) {
    coreHome = store.preferences.runtimeHome ?? (fs.existsSync(legacyHome) ? legacyHome : defaultRuntimeHome());
    homeStartupError = error instanceof Error ? error.message : 'C0DEX_HOME_switchFailed';
    recordDiagnostic({ source: 'app', level: 'error', message: 'User workspace initialization failed', details: homeStartupError });
  }
  credentials = new CredentialStore(app.getPath('userData'));
  speechStreams = new SpeechStreams((owner, event) => {
    const target = BrowserWindow.getAllWindows().find(item => item.webContents.id === owner);
    if (target && !target.webContents.isDestroyed()) {
      if (event.error) {
        const entry = recordDiagnostic({ source: 'app', level: 'error', method: 'speech/stream', providerId: 'voice-asr', model: store.preferences.voice.asr.model, message: event.error, requestId: event.sessionId });
        target.webContents.send('c0dex:speech-transcript', { ...event, error: `${entry.message} [C0DEX_DIAGNOSTIC:${entry.id}]` });
      } else target.webContents.send('c0dex:speech-transcript', event);
    }
  });
  control = new LocalControl(app.isPackaged ? path.join(process.resourcesPath,'control') : path.join(root,'build/control'), () => store.preferences, () => window, () => broadcast('c0dex:control-status', control?.status()));
  await control.bridge.start();
  try { await syncCompatProxy(); }
  catch (error) { homeStartupError ??= `Compatibility adapter: ${error instanceof Error ? error.message : 'failed to start'}`; }
  nativeTheme.themeSource = getTheme(store.preferences.theme).mode;
  rpc = makeRpc();
  scheduler = new AutomationScheduler(store, rpc, changed, (error, threadId) => recordDiagnostic({ source: 'app', level: 'error', method: 'automation/run', message: 'Scheduled task failed', details: diagnosticError(error), threadId }));
  registerIpc(); createWindow(); createTray(); scheduler.start();
  void rpc.start().catch(error => { const entry = recordDiagnostic({ source: 'core', level: 'error', message: 'Core startup failed', details: diagnosticError(error) }); setRuntimeHealth('disconnected', entry.id); broadcast('c0dex:event', { method: 'c0dex/disconnected', params: { message: `${entry.details} [C0DEX_DIAGNOSTIC:${entry.id}]` } }); });
  app.on('activate', () => createWindow());
});

app.on('before-quit', () => { quitting = true; speechStreams?.closeAll(); scheduler?.stop(); void control?.close(); void compatProxy?.stop(); void responsesProxy?.stop(); void rpc?.stop(); });
