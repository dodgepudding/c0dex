import type { DiagnosticSnapshot, DiagnosticRecord, RuntimeHealth, ServiceProbeResult, RecoveryResult } from './diagnostics';

export type Language = 'system' | 'zh' | 'en';
export type PermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access';
import type { ThemeId } from './themes';

export interface ProviderSettings {
  baseUrl: string;
  models: string[];
  defaultModel: string;
  hasApiKey: boolean;
  chatCompletionsCompat: boolean;
  modelContextWindows?: Record<string, number>;
}

export interface ProviderProfile extends ProviderSettings { id: string; name: string }
export interface ProviderInput { id?: string; name: string; baseUrl: string; models: string[]; defaultModel: string; apiKey?: string; clearApiKey?: boolean; chatCompletionsCompat: boolean; modelContextWindows?: Record<string, number> }

export type AsrMode = 'upload' | 'websocket-pcm16' | 'websocket-float32';
export interface SpeechServiceSettings { baseUrl: string; model: string; voice: string; hasApiKey: boolean; asrMode?: AsrMode }
export interface SpeechServiceInput extends Omit<SpeechServiceSettings, 'hasApiKey'> { apiKey?: string; clearApiKey?: boolean }
export interface VoiceSettings { asr: SpeechServiceSettings; tts: SpeechServiceSettings }
export interface VoiceSettingsInput { asr: SpeechServiceInput; tts: SpeechServiceInput }
export interface SpeechTranscript { sessionId: string; text: string; isFinal: boolean; error?: string }

export interface Preferences {
  control: { browser: boolean; computer: boolean };
  language: Language;
  theme: ThemeId;
  runtimeHome: string | null;
  recentProjects: string[];
  lastProject: string | null;
  provider: ProviderSettings;
  providerProfiles: ProviderProfile[];
  activeProviderId: string | null;
  voice: VoiceSettings;
}

export interface Automation {
  id: string;
  name: string;
  projectPath: string;
  prompt: string;
  cron: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: 'completed' | 'failed' | 'running' | null;
  lastThreadId: string | null;
}

export interface AppState {
  preferences: Preferences;
  automations: Automation[];
  platform: NodeJS.Platform;
  codexVersion: string | null;
  runtimeHome: string;
  defaultRuntimeHome: string;
  runtimeHomeError: string | null;
}

export interface CodexEvent {
  method: string;
  params: Record<string, unknown>;
}

export interface ApprovalRequest {
  id: string | number;
  method: string;
  params: Record<string, unknown>;
}

export type ThreadMenuAction = 'rename' | 'pin' | 'unread' | 'compact' | 'copy' | 'delete';
export interface ThreadMetadata { pinned?: boolean; unread?: boolean }

export interface ThreadSummary {
  name?: string | null;
  pinned?: boolean;
  unread?: boolean;
  providerId?: string | null;
  permission?: PermissionMode;
  id: string;
  preview: string;
  cwd: string;
  updatedAt: number;
  status?: unknown;
  turns?: unknown[];
}

export interface ModelSummary {
  id: string;
  displayName?: string;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: unknown[];
}

export type AttachmentKind = 'image' | 'audio' | 'video' | 'document' | 'text';
export interface AttachmentInfo { path: string; name: string; kind: AttachmentKind; size: number }

export interface GitState {
  worktreeStatus: 'ready' | 'notRepository' | 'noCommits' | 'gitUnavailable' | 'unavailable';
  branch: string;
  status: string;
  diff: string;
  worktrees: Array<{ path: string; branch: string; head: string }>;
}

export interface TokenUsageBucket { inputTokens: number; outputTokens: number; totalTokens: number }
export interface TokenUsageModelBucket extends TokenUsageBucket { providerId: string; model: string }
export interface TokenUsageStats {
  models: TokenUsageModelBucket[];
  days: Array<TokenUsageBucket & { date: string }>;
  threadTotals: Record<string, TokenUsageBucket>;
  turns: Record<string, TokenUsageBucket>;
}

export interface C0dexApi {
  diagnostics(): Promise<DiagnosticSnapshot>;
  openDiagnosticsLogs(): Promise<void>;
  exportDiagnostics(): Promise<string | null>;
  copyDiagnostic(id: string): Promise<void>;
  testModelService(providerId?: string): Promise<ServiceProbeResult>;
  reconnectCore(threadId?: string): Promise<RecoveryResult>;
  reportDiagnostic(message: string, details?: string): Promise<string>;
  onDiagnostic(handler: (record: DiagnosticRecord) => void): () => void;
  onRuntimeHealth(handler: (health: RuntimeHealth) => void): () => void;
  controlStatus(): Promise<ControlStatus>;
  setControl(value: { browser: boolean; computer: boolean }): Promise<void>;
  controlPairing(): Promise<string>;
  openControlExtension(): Promise<void>;
  controlPermissions(): Promise<void>;
  stopControl(): Promise<void>;
  state(): Promise<AppState>;
  setLanguage(language: Language): Promise<void>;
  setTheme(theme: ThemeId): Promise<void>;
  chooseRuntimeHome(): Promise<string | null>;
  setRuntimeHome(path: string, copyData: boolean): Promise<void>;
  chooseProject(): Promise<string | null>;
  openProject(path: string): Promise<void>;
  threads(projectPath: string): Promise<ThreadSummary[]>;
  thread(threadId: string): Promise<ThreadSummary>;
  newThread(projectPath: string, model?: string, sandbox?: string): Promise<ThreadSummary>;
  send(threadId: string, text: string, options?: { model?: string; effort?: string; attachmentPaths?: string[]; videoFrames?: Record<string, string[]>; clientUserMessageId?: string; permission?: PermissionMode }): Promise<unknown>;
  interrupt(threadId: string, turnId: string): Promise<void>;
  models(): Promise<ModelSummary[]>;
  saveProvider(value: ProviderInput): Promise<void>;
  saveVoiceSettings(value: VoiceSettingsInput): Promise<AppState>;
  recognizeSpeech(audio: ArrayBuffer, mimeType: string): Promise<string>;
  synthesizeSpeech(text: string): Promise<{ data: string; mimeType: string }>;
  startSpeechStream(): Promise<string>;
  writeSpeechStream(sessionId: string, samples: ArrayBuffer): void;
  finishSpeechStream(sessionId: string): Promise<string>;
  cancelSpeechStream(sessionId: string): Promise<void>;
  onSpeechTranscript(handler: (event: SpeechTranscript) => void): () => void;
  clearProvider(): Promise<void>;
  selectProvider(id: string): Promise<void>;
  deleteProvider(id: string): Promise<void>;
  approval(id: string | number, method: string, choice: 'accept' | 'acceptForSession' | 'decline' | 'cancel', answer?: string): Promise<void>;
  git(projectPath: string): Promise<GitState>;
  createWorktree(projectPath: string, name: string): Promise<string>;
  removeWorktree(projectPath: string, path: string): Promise<void>;
  skills(projectPath: string): Promise<unknown>;
  plugins(projectPath: string): Promise<unknown>;
  addMarketplace(source: string): Promise<unknown>;
  installPlugin(name: string, marketplacePath?: string): Promise<unknown>;
  uninstallPlugin(id: string): Promise<unknown>;
  mcp(): Promise<unknown>;
  setMcp(name: string, url: string): Promise<void>;
  removeMcp(name: string): Promise<void>;
  automations(): Promise<Automation[]>;
  saveAutomation(value: Omit<Automation, 'id' | 'lastRunAt' | 'lastStatus' | 'lastThreadId'> & { id?: string }): Promise<Automation>;
  deleteAutomation(id: string): Promise<void>;
  tokenUsage(): Promise<TokenUsageStats>;
  forkThread(threadId: string, lastTurnId: string): Promise<ThreadSummary>;
  compactThread(threadId: string): Promise<void>;
  showThreadMenu(threadId: string): Promise<ThreadMenuAction | null>;
  renameThread(threadId: string, name: string): Promise<void>;
  updateThreadMetadata(threadId: string, patch: ThreadMetadata): Promise<ThreadMetadata>;
  copyThreadMarkdown(threadId: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  terminalStart(projectPath: string, cols: number, rows: number): Promise<string>;
  terminalWrite(processId: string, data: string): Promise<void>;
  terminalResize(processId: string, cols: number, rows: number): Promise<void>;
  terminalStop(processId: string): Promise<void>;
  localFilePath(file: File): string | null;
  inspectAttachments(paths: string[]): Promise<AttachmentInfo[]>;
  onTokenUsage(handler: (stats: TokenUsageStats) => void): () => void;
  imagePreview(path: string): Promise<string | null>;
  onEvent(handler: (event: CodexEvent) => void): () => void;
  onApproval(handler: (request: ApprovalRequest) => void): () => void;
  onState(handler: (state: AppState) => void): () => void;
}

export interface ControlStatus {
  hostPath?: string;
  permissionError?: string;
  browserConnected: boolean;
  accessibility: boolean;
  screenRecording: string;
  nativeAvailable: boolean;
  stopped: boolean;
  activity: Array<{ time: string; tool: string; status: string }>;
}

declare global {
  interface Window { c0dex: C0dexApi }
}
