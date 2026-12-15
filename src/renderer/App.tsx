import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Activity, ArrowDownToLine, ArrowUpRight, AudioLines, Bot, ChartNoAxesCombined, ChevronsDownUp, Check, ChevronDown, ChevronRight, CircleHelp, Clock3, Code2, Command, Copy, FileCode2, FileText, Folder, FolderOpen, GitBranch, GitBranchPlus, GitCompareArrows, KeyRound, Languages, LayoutGrid, LoaderCircle, Mic, MicOff, MoreHorizontal, Music2, Paperclip, Pin, Plus, RefreshCw, Send, Settings2, Shield, ShieldAlert, Sparkles, Square, Stethoscope, TerminalSquare, Trash2, Video, X } from 'lucide-react';
import type { AppState, ApprovalRequest, AttachmentInfo, Automation, CodexEvent, GitState, ThreadSummary, TokenUsageBucket, TokenUsageStats } from '../shared/types';
import { getTexts } from './i18n';
import Terminal from './Terminal';
import ThemePicker from './ThemePicker';
import RuntimeHomeSettings from './RuntimeHomeSettings';
import ControlSettings from './ControlSettings';
import ProviderSettings, { providerError } from './ProviderSettings';
import ActivityStatus from './ActivityStatus';
import ChatImage from './ChatImage';
import { selectedModelId } from '../shared/model-settings';
import { normalizeInlineBase64ImageMarkdown, safeImageUrl } from '../shared/image-preview';
import { DEFAULT_THEME, type ThemeId } from '../shared/themes';
import { applyTheme, rememberTheme } from './themes';
import { appendReasoningSummary, finishReasoningItems, itemsFromThread, mergeChatItems, reasoningLabel, upsertChatItem, type ChatItem } from './chat-items';
import TokenUsagePage from './TokenUsagePage';
import VoiceSettings from './VoiceSettings';
import DiagnosticsPage from './DiagnosticsPage';
import DiagnosticErrorNotice from './DiagnosticErrorNotice';
import { classifyDiagnostic } from '../shared/diagnostic-errors';
import type { RuntimeHealth, RecoveryResult } from '../shared/diagnostics';
import ThreadActionDialog from './ThreadActionDialog';
import { threadTitle, sortThreads, threadIsRunning } from '../shared/thread-actions';
import { startVoiceCapture, type VoiceCapture } from './voice-capture';
import { VoiceReplyQueue, playVoiceAudio } from './voice-reply';

type Screen = 'chat' | 'automations' | 'extensions' | 'usage' | 'diagnostics' | 'settings';
type Inspector = 'changes' | 'terminal';
type AttachedFile = AttachmentInfo & { file?: File };
const ATTACH_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.mp4,.mov,.webm,.mkv,.m4v,.txt,.md,.markdown,.csv,.docx,.pdf,.pptx,.xlsx,.rtf,.html';
function preview(item: ChatItem): string {
  if (item.type === 'userMessage') return (item.content ?? []).map(part => part.type === 'text' ? part.text ?? '' : '').filter(Boolean).join('\n');
  if (item.type === 'commandExecution') return item.command ?? '';
  if (item.type === 'fileChange') return (item.changes ?? []).map(change => change.path ?? change.filePath ?? '').join(', ');
  if (item.type === 'mcpToolCall') return `${item.server ?? ''} / ${item.tool ?? ''}`;
  return item.text ?? '';
}

function formatDate(timestamp?: number | string | null) {
  if (!timestamp) return '—';
  const date = typeof timestamp === 'number' ? new Date(timestamp * 1000) : new Date(timestamp);
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [themeSaving, setThemeSaving] = useState(false);
  const [screen, setScreen] = useState<Screen>('chat');
  const [project, setProject] = useState<string | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadDialog, setThreadDialog] = useState<{ action: 'rename' | 'delete'; thread: ThreadSummary } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [runningChats, setRunningChats] = useState<Set<string>>(new Set());
  const compactionThreads = useRef(new Set<string>());
  const [selectedThread, setSelectedThread] = useState<string | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [turnId, setTurnId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const [models, setModels] = useState<Array<{ id: string; displayName?: string }>>([]);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('medium');
  const [sandbox, setSandbox] = useState('workspace-write');
  const [inspector, setInspector] = useState<Inspector>('changes');
  const [showInspector, setShowInspector] = useState(true);
  const [git, setGit] = useState<GitState | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [usageStats, setUsageStats] = useState<TokenUsageStats | null>(null);
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  const [voiceMode, setVoiceMode] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voicePaused, setVoicePaused] = useState(false);
  const [voiceReplyActive, setVoiceReplyActive] = useState(false);
  const [voiceVisible, setVoiceVisible] = useState(!document.hidden);
  const [error, setError] = useState<string | null>(null);
  const [providerOpen, setProviderOpen] = useState(false);
  const [providerSwitching, setProviderSwitching] = useState(false);
  const [runtimeHealth, setRuntimeHealth] = useState<RuntimeHealth>({ status: 'starting' });
  const [reconnecting, setReconnecting] = useState(false);
  const [threadReload, setThreadReload] = useState(0);
  const [unverifiedChats, setUnverifiedChats] = useState<Set<string>>(new Set());
  const uncertainSends = useRef(new Map<string, { clientId: string; message: string; paths: string[] }>());
  const [threadLoading, setThreadLoading] = useState(false);
  const modelProviderRef = useRef<string | null>(null);

  const [worktreeOpen, setWorktreeOpen] = useState(false);
  const [worktreeName, setWorktreeName] = useState('');
  const [worktreeCreating, setWorktreeCreating] = useState(false);
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationForm, setAutomationForm] = useState({ name: '', cron: '0 9 * * 1-5', prompt: '' });
  const [extensionTab, setExtensionTab] = useState<'skills' | 'plugins' | 'mcp'>('skills');
  const [skills, setSkills] = useState<any[]>([]);
  const [plugins, setPlugins] = useState<any[]>([]);
  const [mcp, setMcp] = useState<any[]>([]);
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [marketplaceSource, setMarketplaceSource] = useState('');
  const scrollEnd = useRef<HTMLDivElement>(null);
  const selectedThreadRef = useRef<string | null>(null);
  const activeTurnRef = useRef<{ threadId: string; turnId: string; startedAt: number } | null>(null);
  const voiceModeRef = useRef(false);
  const voiceCaptureRef = useRef<VoiceCapture | null>(null);
  const voiceGenerationRef = useRef(0);
  const sendVoiceRef = useRef<(text: string) => Promise<void>>(async () => {});
  const finishVoiceRef = useRef<() => Promise<void>>(async () => {});
  const voiceStartingRef = useRef(false);
  const voicePausedRef = useRef(false);
  const spokenItemIdsRef = useRef(new Set<string>());
  const voiceFinishingRef = useRef(false);
  const voiceReplyRef = useRef<VoiceReplyQueue | null>(null);
  const voiceContextRef = useRef({ project, selectedThread, screen });
  const projectRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const newThreadRef = useRef<string | null>(null);
  const t = getTexts(state?.preferences.language ?? 'system');
  const themeId = state?.preferences.theme ?? DEFAULT_THEME;
  const uiLanguage = (state?.preferences.language === 'system' || !state?.preferences.language ? navigator.language.toLowerCase().startsWith('zh') : state.preferences.language === 'zh') ? 'zh' as const : 'en' as const;
  const cancelVoiceCapture = useCallback(() => {
    voiceGenerationRef.current++;
    const capture = voiceCaptureRef.current; voiceCaptureRef.current = null;
    void capture?.cancel().catch(() => {});
    setRecording(false); setRecognizing(false); setVoiceTranscript('');
    voiceReplyRef.current?.cancel();
  }, []);
  useEffect(() => {
    if (!state) return;
    document.documentElement.lang = state.preferences.language === 'system' ? navigator.language : state.preferences.language;
    applyTheme(themeId);
    rememberTheme(themeId);
  }, [state !== null, themeId, state?.preferences.language]);
  useEffect(() => { voiceModeRef.current = voiceMode; }, [voiceMode]);
  useEffect(() => {
    const stopWhenHidden = () => { setVoiceVisible(!document.hidden); if (document.hidden) cancelVoiceCapture(); };
    document.addEventListener('visibilitychange', stopWhenHidden);
    return () => { document.removeEventListener('visibilitychange', stopWhenHidden); cancelVoiceCapture(); };
  }, [cancelVoiceCapture]);
  useEffect(() => {
    const previous = voiceContextRef.current;
    voiceContextRef.current = { project, selectedThread, screen };
    // Keep the voice session when its first utterance creates a new chat.
    if (previous.project === project && previous.screen === screen && previous.selectedThread === null && newThreadRef.current === selectedThread) return;
    if (previous.project !== project || previous.selectedThread !== selectedThread || previous.screen !== screen) {
      setCompacting(!!selectedThread && compactionThreads.current.has(selectedThread));
      cancelVoiceCapture(); voiceModeRef.current = false; setVoiceMode(false);
    }
  }, [project, selectedThread, screen, cancelVoiceCapture]);

  async function selectTheme(theme: ThemeId) {
    if (themeSaving || theme === themeId) return;
    setThemeSaving(true);
    try { await window.c0dex.setTheme(theme); setState(await window.c0dex.state()); }
    catch (reason) { showError(reason); }
    finally { setThemeSaving(false); }
  }

  const showError = useCallback((reason: unknown) => {
    const raw = reason instanceof Error ? reason.message : String(reason);
    const friendly = providerError(reason, getTexts(document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'));
    const marker = raw.match(/\[C0DEX_DIAGNOSTIC:[0-9a-f-]+\]/i)?.[0];
    const message = marker && !friendly.includes(marker) ? `${friendly} ${marker}` : friendly;
    setError(message);
    if (!marker) void window.c0dex.reportDiagnostic(raw.slice(0, 32768)).then(id => setError(current => current === message ? `${message} [C0DEX_DIAGNOSTIC:${id}]` : current)).catch(() => {});
  }, []);
  if (!voiceReplyRef.current) voiceReplyRef.current = new VoiceReplyQueue({
    synthesize: text => window.c0dex.synthesizeSpeech(text),
    play: playVoiceAudio,
    active: setVoiceReplyActive,
    error: reason => { voicePausedRef.current = true; setVoicePaused(true); showError(reason); },
  });
  const threadRefreshRef = useRef(0);
  const refreshThreads = useCallback(async (path: string) => {
    const request = ++threadRefreshRef.current;
    try { const list = await window.c0dex.threads(path); if (projectRef.current === path && request === threadRefreshRef.current) setThreads(list); }
    catch (reason) { if (projectRef.current === path && request === threadRefreshRef.current) showError(reason); }
  }, [showError]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), 3500); return () => clearTimeout(timer); }, [notice]);
  const refreshTokenUsage = useCallback(async () => { try { setUsageStats(await window.c0dex.tokenUsage()); } catch (reason) { showError(reason); } }, [showError]);
  const gitRefreshRef = useRef(0);
  const refreshGit = useCallback(async (path: string) => {
    const request = ++gitRefreshRef.current;
    try {
      const value = await window.c0dex.git(path);
      if (projectRef.current === path && request === gitRefreshRef.current) setGit(value);
    } catch {
      if (projectRef.current === path && request === gitRefreshRef.current) setGit({ worktreeStatus: 'unavailable', branch: '', status: '', diff: '', worktrees: [] });
    }
  }, []);
  const refreshExtensions = useCallback(async (path: string) => {
    const results = await Promise.allSettled([window.c0dex.skills(path), window.c0dex.plugins(path), window.c0dex.mcp()]);
    if (results[0].status === 'fulfilled') setSkills(((results[0].value as any)?.data ?? []).flatMap((entry: any) => entry.skills ?? []));
    if (results[1].status === 'fulfilled') setPlugins(((results[1].value as any)?.marketplaces ?? []).filter((marketplace: any) => !!marketplace.path).flatMap((marketplace: any) => (marketplace.plugins ?? []).map((plugin: any) => ({ ...plugin, marketplacePath: marketplace.path }))));
    if (results[2].status === 'fulfilled') setMcp((results[2].value as any)?.data ?? []);
  }, []);

  useEffect(() => {
    let active = true;
    void window.c0dex.state().then(value => { if (!active) return; setState(value); setProject(value.preferences.lastProject); }).catch(showError);
    const offState = window.c0dex.onState(value => setState(value));
    const offApproval = window.c0dex.onApproval(request => setApprovals(current => [...current.filter(x => x.id !== request.id), request]));
    const offHealth = window.c0dex.onRuntimeHealth(value => { setRuntimeHealth(value); if (value.status !== 'connected') { voicePausedRef.current = true; setVoicePaused(true); cancelVoiceCapture(); } });
    void window.c0dex.diagnostics().then(value => { if (active) setRuntimeHealth(value.runtime); }).catch(() => {});
    const offUsage = window.c0dex.onTokenUsage(value => setUsageStats(value));
    void window.c0dex.tokenUsage().then(value => { if (active) setUsageStats(value); }).catch(showError);
    const offEvent = window.c0dex.onEvent((event: CodexEvent) => {
      const params = event.params as any;
      if (event.method === 'c0dex/openDiagnostics') setScreen('diagnostics');
      if (event.method === 'c0dex/recovered') {
        setBusy(false); setTurnId(null); setCompacting(false); setApprovals([]); activeTurnRef.current = null;
        setThreadReload(current => current + 1);
        if (projectRef.current) void refreshThreads(projectRef.current);
      }
      if (event.method === 'c0dex/runtimeChanged') { setRunningChats(new Set()); void window.c0dex.models().then(setModels).catch(() => {}); }
      if (event.method === 'c0dex/runtimeChanged' && params.runtimeHomeChanged) {
        compactionThreads.current.clear();
        selectedThreadRef.current = null; setSelectedThread(null); setItems([]); setBusy(false); setTurnId(null); setApprovals([]);
        if (projectRef.current) { void refreshThreads(projectRef.current); void refreshExtensions(projectRef.current); }
      }
      if (event.method === 'c0dex/disconnected') setError(String(params.message ?? 'Codex disconnected'));
      if (event.method === 'c0dex/approvalResolved') setApprovals(current => current.filter(x => x.id !== params.id));
      if (event.method === 'thread/name/updated') { threadRefreshRef.current++; setThreads(current => current.map(thread => thread.id === params.threadId ? { ...thread, name: params.threadName } : thread)); }
      if (event.method === 'c0dex/threadMetadata') { threadRefreshRef.current++; setThreads(current => current.map(thread => thread.id === params.threadId ? { ...thread, pinned: params.pinned, unread: params.unread } : thread)); }
      if (event.method === 'thread/deleted') {
        threadRefreshRef.current++;
        setThreads(current => current.filter(thread => thread.id !== params.threadId));
        if (selectedThreadRef.current === params.threadId) { selectedThreadRef.current = null; setSelectedThread(null); setItems([]); setBusy(false); setCompacting(false); setTurnId(null); }
        setThreadDialog(current => current?.thread.id === params.threadId ? null : current);
      }
      if (event.method === 'turn/started') setRunningChats(current => new Set(current).add(params.threadId));
      if (event.method === 'turn/completed') {
        setRunningChats(current => { const next = new Set(current); next.delete(params.threadId); return next; });
        if (compactionThreads.current.delete(params.threadId)) {
          if (params.turn?.status === 'completed') setNotice(getTexts(document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en').chatCompacted);
          else if (params.threadId !== selectedThreadRef.current && params.turn?.error) showError(params.turn.error.message);
        }
        if (params.threadId !== selectedThreadRef.current && projectRef.current) void refreshThreads(projectRef.current);
      }
      if (event.method === 'c0dex/disconnected') { compactionThreads.current.clear(); setRunningChats(new Set()); setCompacting(false); setBusy(false); }
      if (params.threadId !== selectedThreadRef.current) return;
      if (event.method === 'item/agentMessage/delta') {
        spokenItemIdsRef.current.add(String(params.itemId));
        if (voiceModeRef.current && !voicePausedRef.current && !document.hidden) voiceReplyRef.current?.append(String(params.delta ?? ''));
        setItems(current => {
          const index = current.findIndex(x => x.id === params.itemId);
          const next = [...current];
          const turn = activeTurnRef.current;
          const belongsToTurn = !!turn && turn.threadId === params.threadId;
          const metadata = { threadId: params.threadId, turnId: belongsToTurn ? turn!.turnId : undefined, createdAt: belongsToTurn ? turn!.startedAt : Date.now() };
          if (index < 0) next.push({ id: params.itemId, type: 'agentMessage', text: params.delta, ...metadata });
          else next[index] = { ...next[index], ...metadata, text: (next[index].text ?? '') + params.delta };
          return next;
        });
      }
      if ((event.method === 'item/started' || event.method === 'item/completed') && params.item) {
        if (params.item.type === 'contextCompaction') setCompacting(event.method === 'item/started');
        if (event.method === 'item/completed' && params.item.type === 'agentMessage' && !spokenItemIdsRef.current.has(String(params.item.id))) {
          spokenItemIdsRef.current.add(String(params.item.id));
          if (voiceModeRef.current && !voicePausedRef.current && !document.hidden) voiceReplyRef.current?.append(String(params.item.text ?? ''));
        }
        const turn = activeTurnRef.current;
        const belongsToTurn = !!turn && turn.threadId === params.threadId;
        const item: ChatItem = { ...params.item, threadId: params.threadId, turnId: belongsToTurn ? turn!.turnId : undefined, createdAt: belongsToTurn ? turn!.startedAt : Date.now(), ...(params.item.type === 'reasoning' ? { activityState: event.method === 'item/started' ? 'running' as const : 'completed' as const } : {}) };
        setItems(current => upsertChatItem(current, item));
      }
      if (event.method === 'item/reasoning/summaryTextDelta') {
        setItems(current => appendReasoningSummary(current, params.itemId, params.summaryIndex, params.delta));
      }
      if (event.method === 'turn/started') {
        spokenItemIdsRef.current.clear();
        voiceReplyRef.current?.begin();
        const id = String(params.turn?.id ?? '');
        activeTurnRef.current = { threadId: params.threadId, turnId: id, startedAt: (params.turn?.startedAt ?? Date.now() / 1000) * 1000 };
        setBusy(true); setTurnId(id || null);
      }
      if (event.method === 'turn/completed') {
        if (voiceModeRef.current && !voicePausedRef.current && !document.hidden && params.turn?.status !== 'failed' && params.turn?.status !== 'interrupted') voiceReplyRef.current?.finish();
        else voiceReplyRef.current?.cancel();
        const activeTurn = activeTurnRef.current;
        if (activeTurn && activeTurn.threadId === params.threadId && activeTurn.turnId === params.turn?.id) {
          const completedAt = (params.turn?.completedAt ?? Date.now() / 1000) * 1000;
          setItems(current => current.map(item => item.turnId === activeTurn.turnId ? { ...item, createdAt: completedAt } : item));
          activeTurnRef.current = null;
        }
        setBusy(false); setTurnId(null); setCompacting(false);
        setItems(finishReasoningItems);
        if (params.turn?.status === 'failed') { voicePausedRef.current = true; setVoicePaused(true); showError(String(params.turn?.error?.message ?? 'Turn failed')); }
        if (projectRef.current) { void refreshThreads(projectRef.current); void refreshGit(projectRef.current); }
      }
    });
    return () => { active = false; offState(); offApproval(); offUsage(); offHealth(); offEvent(); };
  }, [refreshGit, refreshThreads, showError, cancelVoiceCapture]);

  useEffect(() => { projectRef.current = project; setGit(null); setWorktreeOpen(false); if (project) { void refreshThreads(project); void refreshGit(project); void refreshExtensions(project); } else { setThreads([]); } }, [project, refreshExtensions, refreshGit, refreshThreads]);
  useEffect(() => {
    selectedThreadRef.current = selectedThread;
    if (!selectedThread) { setItems([]); setBusy(false); setThreadLoading(false); return; }
    // A newly created thread has no history; reading it can race with its first turn.
    if (newThreadRef.current === selectedThread) { newThreadRef.current = null; setThreadLoading(false); return; }
    let active = true;
    setItems([]); setThreadLoading(true);
    void window.c0dex.thread(selectedThread).then(thread => {
      if (active) {
        const unverified = uncertainSends.current.get(thread.id);
        if (unverified) {
          const accepted = itemsFromThread(thread).some(item => item.clientId === unverified.clientId);
          if (accepted) { setDraft(value => value === unverified.message ? '' : value); setAttachments(current => current.filter(file => !unverified.paths.includes(file.path))); }
          uncertainSends.current.delete(thread.id);
          setUnverifiedChats(current => { const next = new Set(current); next.delete(thread.id); return next; });
        }
        setBusy(threadIsRunning(thread)); setCompacting(compactionThreads.current.has(thread.id)); setThreadLoading(false); void window.c0dex.state().then(setState); setSandbox(thread.permission ?? 'workspace-write');setItems(current => mergeChatItems(itemsFromThread(thread), current)); }
    }).catch(reason => { if (active) { setThreadLoading(false); showError(reason); } });
    return () => { active = false; };
  }, [selectedThread, threadReload, showError]);
  useEffect(() => { scrollEnd.current?.scrollIntoView({ behavior: 'smooth' }); }, [items.length, items.at(-1)?.text]);
  useEffect(() => {
    const provider = state?.preferences.provider;
    if (!provider) return;
    setModels(provider.models.map(id => ({ id, displayName: id })));
    const id = state?.preferences.activeProviderId ?? null;
    const sameProvider = modelProviderRef.current === id;
    setModel(current => sameProvider && provider.models.includes(current) ? current : provider.defaultModel);
    modelProviderRef.current = id;
  }, [state?.preferences.provider, state?.preferences.activeProviderId]);

  const projectName = project ? project.split(/[\\/]/).filter(Boolean).at(-1) : '';
  const currentThread = threads.find(x => x.id === selectedThread);
  const title = currentThread ? threadTitle(currentThread) : t.newChat;
  const sortedThreads = useMemo(() => sortThreads(threads), [threads]);
  const selectedModel = selectedModelId(models.map(value => value.id), model, state?.preferences.provider.defaultModel ?? '');
  const providerReady = !!state?.preferences.provider.baseUrl && !!state.preferences.provider.defaultModel;

  function recovered(result: RecoveryResult) {
    if (!result.recovered) return;
    setError(null); setBusy(false); setCompacting(false); setTurnId(null); setApprovals([]); activeTurnRef.current = null;
    setThreadReload(value => value + 1);
    setNotice(uiLanguage === 'zh' ? '连接已恢复。请查看已有任务结果后继续。' : 'Connection restored. Review the existing task result before continuing.');
  }
  async function reconnect() {
    if (reconnecting) return;
    setReconnecting(true);
    try { recovered(await window.c0dex.reconnectCore(selectedThread ?? undefined)); }
    catch (reason) { showError(reason); }
    finally { setReconnecting(false); }
  }
  function reloadChat() { if (!selectedThread || threadLoading || busy) return; setError(null); setThreadReload(value => value + 1); }

  async function addFiles(fileList: FileList | File[]) {
    const files = [...fileList];
    if (!files.length) return;
    try {
      const withPaths = files.map(file => ({ file, path: window.c0dex.localFilePath(file) })).filter((entry): entry is { file: File; path: string } => !!entry.path);
      if (withPaths.length !== files.length) throw new Error('Could not access one or more dropped files. Try choosing them with the attachment button.');
      const inspected = await window.c0dex.inspectAttachments(withPaths.map(entry => entry.path));
      const byPath = new Map(withPaths.map(entry => [entry.path, entry.file]));
      const added = inspected.filter(file => !attachments.some(old => old.path === file.path)).map(file => ({ ...file, file: byPath.get(file.path) }));
      if (attachments.length + added.length > 20) throw new Error('You can attach up to 20 files per message');
      setAttachments(current => [...current, ...added]);
    } catch (reason) { showError(reason); }
  }

  async function sampleVideo(file: File): Promise<string[]> {
    const url = URL.createObjectURL(file);
    try {
      const video = document.createElement('video'); video.preload = 'metadata'; video.muted = true; video.src = url;
      await new Promise<void>((resolve, reject) => { video.onloadedmetadata = () => resolve(); video.onerror = () => reject(new Error(`Cannot read video: ${file.name}`)); });
      await new Promise<void>((resolve, reject) => { if (video.readyState >= 2) resolve(); else { video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error(`Cannot decode video: ${file.name}`)); } });
      if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error(`Cannot read video duration: ${file.name}`);
      const count = Math.min(8, Math.max(1, Math.ceil(video.duration / 15)));
      const frames: string[] = [];
      for (let i = 0; i < count; i++) {
        const time = count === 1 ? 0 : (video.duration * i) / (count - 1);
        const targetTime = Math.min(time, Math.max(0, video.duration - 0.1));
        if (Math.abs(video.currentTime - targetTime) > 0.05) {
          video.currentTime = targetTime;
          await new Promise<void>((resolve, reject) => { video.onseeked = () => resolve(); video.onerror = () => reject(new Error(`Cannot sample video: ${file.name}`)); });
        }
        const scale = Math.min(1, 1024 / video.videoWidth, 1024 / video.videoHeight);
        const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(video.videoWidth * scale)); canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
        let frame = canvas.toDataURL('image/jpeg', 0.72);
        if (frame.length > 1_500_000) frame = canvas.toDataURL('image/jpeg', 0.5);
        frames.push(frame);
      }
      return frames;
    } finally { URL.revokeObjectURL(url); }
  }

  useEffect(() => {
    if (!lightbox) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setLightbox(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [lightbox]);
  const worktreeMessages = {
    notRepository: t.worktreeNotRepository, noCommits: t.worktreeNoCommits, gitUnavailable: t.worktreeGitUnavailable,
    unavailable: t.worktreeUnavailable, invalidName: t.worktreeInvalidName, exists: t.worktreeExists, createFailed: t.worktreeCreateFailed,
  };
  const worktreeNotice = !git ? t.loading : git.worktreeStatus === 'ready' ? null : worktreeMessages[git.worktreeStatus];

  function openProvider() { setProviderOpen(true); }
  async function selectProvider(id: string) {
    if (providerSwitching) return;
    setProviderSwitching(true);
    try {
      await window.c0dex.selectProvider(id);
      setState(await window.c0dex.state());
      selectedThreadRef.current = null; setSelectedThread(null); setItems([]);
    } finally { setProviderSwitching(false); }
  }

  async function chooseProject() { try { const path = await window.c0dex.chooseProject(); if (path) { setProject(path); setSelectedThread(null); setScreen('chat'); } } catch (reason) { showError(reason); } }
  async function openProject(path: string) { try { await window.c0dex.openProject(path); setProject(path); setSelectedThread(null); setScreen('chat'); } catch (reason) { showError(reason); } }
  async function createThread() { if (!project) return; try { const thread = await window.c0dex.newThread(project, selectedModel || undefined, sandbox); newThreadRef.current = thread.id; selectedThreadRef.current = thread.id; setBusy(false); setSelectedThread(thread.id); setItems([]); setScreen('chat'); await refreshThreads(project); } catch (reason) { showError(reason); } }
  async function copyReply(item: ChatItem) {
    try {
      await navigator.clipboard.writeText(item.text ?? '');
      setCopiedItemId(item.id);
      window.setTimeout(() => setCopiedItemId(current => current === item.id ? null : current), 1600);
    } catch (reason) { showError(reason); }
  }
  async function branchReply(threadId?: string, turnId?: string) {
    if (!threadId || !turnId) return;
    try {
      const thread = await window.c0dex.forkThread(threadId, turnId);
      selectedThreadRef.current = thread.id;
      setBusy(false); setTurnId(null); setSelectedThread(thread.id); setItems([]); setScreen('chat');
      if (projectRef.current) await refreshThreads(projectRef.current);
    } catch (reason) { showError(reason); }
  }
  function toggleVoiceMode() {
    if (voiceMode) {
      voiceModeRef.current = false; setVoiceMode(false);
      cancelVoiceCapture();
      return;
    }
    const voice = state?.preferences.voice;
    if (!voice?.asr.baseUrl || !voice.asr.model || !voice.tts.baseUrl || !voice.tts.model) { setScreen('settings'); setError(t.voiceSetupRequired); return; }
    voicePausedRef.current = false; setVoicePaused(false); setError(null);
    voiceModeRef.current = true; setVoiceMode(true);
  }
  async function compactChat(threadId = selectedThread) {
    if (!threadId || compactionThreads.current.has(threadId) || providerSwitching) return;
    const selected = threadId === selectedThreadRef.current;
    if (selected && (busy || compacting || threadLoading)) return;
    compactionThreads.current.add(threadId);
    setRunningChats(current => new Set(current).add(threadId));
    if (selected) { cancelVoiceCapture(); voicePausedRef.current = true; setVoicePaused(true); setCompacting(true); setBusy(true); }
    setError(null);
    try { await window.c0dex.compactThread(threadId); }
    catch (reason) {
      compactionThreads.current.delete(threadId);
      setRunningChats(current => { const next = new Set(current); next.delete(threadId); return next; });
      if (threadId === selectedThreadRef.current) { setCompacting(false); setBusy(false); }
      showError(reason);
    }
  }
  function openChat(thread: ThreadSummary) {
    setBusy(runningChats.has(thread.id) || threadIsRunning(thread));
    setSelectedThread(thread.id); setScreen('chat');
    if (thread.unread) void window.c0dex.updateThreadMetadata(thread.id, { unread: false }).catch(showError);
  }
  async function showChatMenu(thread: ThreadSummary) {
    try {
      const action = await window.c0dex.showThreadMenu(thread.id);
      if (action === 'rename' || action === 'delete') { setThreadDialog({ action, thread }); return; }
      if (action === 'compact') await compactChat(thread.id);
      if (action === 'copy') { await window.c0dex.copyThreadMarkdown(thread.id); setNotice(t.chatMarkdownCopied); }
    } catch (reason) { showError(reason); }
  }
  async function submitThreadDialog(name: string) {
    if (!threadDialog) return;
    const { action, thread } = threadDialog;
    try {
      if (action === 'rename') {
        await window.c0dex.renameThread(thread.id, name);
        setThreads(current => current.map(value => value.id === thread.id ? { ...value, name } : value));
      } else {
        await window.c0dex.deleteThread(thread.id);
        setThreads(current => current.filter(value => value.id !== thread.id));
        if (selectedThreadRef.current === thread.id) { selectedThreadRef.current = null; setSelectedThread(null); setItems([]); setBusy(false); setTurnId(null); }
      }
      setThreadDialog(null);
    } catch (reason) { showError(reason); throw reason; }
  }
  async function finishVoiceRecording() {
    if (voiceCaptureRef.current && !voiceFinishingRef.current) {
      voiceFinishingRef.current = true;
      const capture = voiceCaptureRef.current;
      const generation = voiceGenerationRef.current;
      setRecording(false); setRecognizing(true);
      try {
        const transcript = (await capture.finish()).trim();
        if (generation !== voiceGenerationRef.current || !voiceModeRef.current) return;
        if (!transcript) throw new Error(t.voiceEmptyTranscript);
        setDraft(transcript); setVoiceTranscript(''); await sendVoiceRef.current(transcript);
      } catch (reason) { if (generation === voiceGenerationRef.current) { voicePausedRef.current = true; setVoicePaused(true); showError(reason); } }
      finally {
        voiceFinishingRef.current = false;
        if (voiceCaptureRef.current === capture) voiceCaptureRef.current = null;
        if (generation === voiceGenerationRef.current) setRecognizing(false);
      }
    }
  }
  finishVoiceRef.current = finishVoiceRecording;
  async function startVoiceRecording() {
    if (voiceStartingRef.current || voiceCaptureRef.current || recognizing || busy || !voiceModeRef.current || voicePausedRef.current || document.hidden) return;
    const config = state?.preferences.voice.asr;
    const mode = config?.asrMode ?? (config?.model.startsWith('sherpa-onnx-streaming-') ? 'websocket-float32' : 'upload');
    if (!navigator.mediaDevices?.getUserMedia || (mode === 'upload' && typeof MediaRecorder === 'undefined') || (mode !== 'upload' && typeof AudioWorkletNode === 'undefined')) { voicePausedRef.current = true; setVoicePaused(true); setError(t.microphoneNotSupported); return; }
    const generation = ++voiceGenerationRef.current;
    voiceStartingRef.current = true;
    setRecognizing(true); setVoiceTranscript('');
    try {
      const capture = await startVoiceCapture(mode, text => {
        if (generation === voiceGenerationRef.current) setVoiceTranscript(text);
      }, reason => { if (generation === voiceGenerationRef.current) { voicePausedRef.current = true; setVoicePaused(true); cancelVoiceCapture(); showError(reason); } }, () => {
        if (generation === voiceGenerationRef.current) void finishVoiceRef.current();
      }, () => {
        if (generation === voiceGenerationRef.current) cancelVoiceCapture();
      });
      if (generation !== voiceGenerationRef.current || !voiceModeRef.current || voicePausedRef.current || document.hidden) { await capture.cancel(); return; }
      voiceCaptureRef.current = capture; setRecording(true);
    } catch (reason) { if (generation === voiceGenerationRef.current) { voicePausedRef.current = true; setVoicePaused(true); showError(reason); } }
    finally { voiceStartingRef.current = false; if (generation === voiceGenerationRef.current) setRecognizing(false); }
  }
  function toggleVoicePause() {
    const paused = !voicePaused;
    voicePausedRef.current = paused; setVoicePaused(paused);
    if (paused) cancelVoiceCapture();
  }
  useEffect(() => {
    if (runtimeHealth.status === 'connected' && voiceMode && !voicePaused && voiceVisible && screen === 'chat' && project && providerReady && !providerOpen && !providerSwitching && !threadLoading && !busy && !recognizing && !recording && !voiceReplyActive) void startVoiceRecording();
  }, [runtimeHealth.status, voiceMode, voicePaused, voiceVisible, screen, project, providerReady, providerOpen, providerSwitching, threadLoading, busy, recognizing, recording, voiceReplyActive]);
  useEffect(() => { if (providerOpen || providerSwitching) cancelVoiceCapture(); }, [providerOpen, providerSwitching, cancelVoiceCapture]);
  async function send(promptOverride?: string) {
    const message = promptOverride ?? draft;
    if (runtimeHealth.status !== 'connected' || (selectedThread && unverifiedChats.has(selectedThread)) || !project || (!message.trim() && !attachments.length) || busy || (recording && !promptOverride) || providerSwitching || threadLoading || sendingRef.current) return;
    sendingRef.current = true;
    const files = attachments; const clientId = crypto.randomUUID(); const localId = `local-${clientId}`; setDraft(''); setAttachments([]); setBusy(true);
    let attemptedThreadId: string | null = null;
    try {
      let id = selectedThread;
      if (!id) { const thread = await window.c0dex.newThread(project, selectedModel || undefined, sandbox); id = thread.id; newThreadRef.current = id; selectedThreadRef.current = id; setSelectedThread(id); }
      setItems(current => upsertChatItem(current, { id: localId, clientId, pending: true, type: 'userMessage', content: [{ type: 'text', text: message }, ...files.filter(file => file.kind === 'image').map(file => ({ type: 'localImage', path: file.path }))] }));
      const videoFrames: Record<string, string[]> = {};
      for (const file of files.filter(file => file.kind === 'video')) {
        if (!file.file) throw new Error(`Cannot access video file: ${file.name}. Remove it and add it again.`);
        videoFrames[file.path] = await sampleVideo(file.file);
      }
      attemptedThreadId = id;
      const result = await window.c0dex.send(id, message, { model: selectedModel || undefined, effort, attachmentPaths: files.map(file => file.path), videoFrames, clientUserMessageId: clientId, permission: sandbox as any }) as any;
      setTurnId(result?.turn?.id ?? null);
      await refreshThreads(project);
    } catch (reason) {
      const category = classifyDiagnostic(reason instanceof Error ? reason.message : String(reason)).category;
      if (attemptedThreadId && (category === 'core_disconnected' || category === 'network')) {
        uncertainSends.current.set(attemptedThreadId, { clientId, message, paths: files.map(file => file.path) });
        setUnverifiedChats(current => new Set(current).add(attemptedThreadId!));
      }
      if (promptOverride && voiceModeRef.current) { voicePausedRef.current = true; setVoicePaused(true); } setBusy(false); setDraft(message); setAttachments(files); setItems(current => current.filter(item => item.id !== localId)); showError(reason); }
    finally { sendingRef.current = false; }
  }
  sendVoiceRef.current = send;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && project && providerReady && !providerOpen) {
        event.preventDefault();
        void createThread();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [project, providerReady, providerOpen, selectedModel, sandbox]);
  async function respond(request: ApprovalRequest, choice: 'accept' | 'acceptForSession' | 'decline' | 'cancel', answer?: string) {
    try { await window.c0dex.approval(request.id, request.method, choice, answer); setApprovals(current => current.filter(x => x.id !== request.id)); }
    catch (reason) { showError(reason); }
  }
  async function createWorktree() {
    if (!project || git?.worktreeStatus !== 'ready' || worktreeCreating || !worktreeName.trim()) return;
    setWorktreeCreating(true);
    try { const path = await window.c0dex.createWorktree(project, worktreeName); setWorktreeOpen(false); setWorktreeName(''); await openProject(path); }
    catch (reason) {
      const code = String(reason).match(/C0DEX_WORKTREE_(\w+)/)?.[1] as keyof typeof worktreeMessages | undefined;
      showError(code && worktreeMessages[code] ? worktreeMessages[code] : t.worktreeCreateFailed);
      await refreshGit(project);
    } finally { setWorktreeCreating(false); }
  }
  async function saveAutomation() {
    if (!project) return;
    try { await window.c0dex.saveAutomation({ ...automationForm, projectPath: project, enabled: true }); setAutomationOpen(false); setAutomationForm({ name: '', cron: '0 9 * * 1-5', prompt: '' }); setState(await window.c0dex.state()); }
    catch (reason) { showError(reason); }
  }
  async function addMarketplace() {
    if (!project) return;
    try {
      await window.c0dex.addMarketplace(marketplaceSource);
      setMarketplaceSource('');
      await refreshExtensions(project);
    } catch (reason) { showError(reason); }
  }

  return <div className="app-shell" data-platform={state?.platform}>
    <div className="window-drag-strip" aria-hidden="true"/>
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">C<span>0</span></div><span>C0dex</span><button className="icon-button sidebar-menu" title={t.settings} onClick={() => setScreen('settings')}><MoreHorizontal size={17}/></button></div>
      <button className="new-chat" onClick={() => void createThread()} disabled={!project || !providerReady}><Plus size={17}/>{t.newChat}<span className="keycap">{state?.platform === 'darwin' ? '⌘ N' : 'Ctrl N'}</span></button>
      <div className="sidebar-section-label">{t.projects}<button className="icon-button" title={t.addProject} onClick={() => void chooseProject()}><Plus size={15}/></button></div>
      <div className="project-list">
        {(state?.preferences.recentProjects ?? []).map(path => <button key={path} className={`project-row ${project === path ? 'active' : ''}`} onClick={() => void openProject(path)}><Folder size={16}/><span>{path.split(/[\\/]/).filter(Boolean).at(-1)}</span></button>)}
        {!state?.preferences.recentProjects.length && <button className="empty-project" onClick={() => void chooseProject()}><FolderOpen size={19}/>{t.openProject}</button>}
      </div>
      {project && <><div className="sidebar-section-label recent-label">{t.chats}<button className="icon-button" onClick={() => void refreshThreads(project)} title={t.refresh}><RefreshCw size={13}/></button></div>
        <div className="thread-list">{sortedThreads.map(thread => <button key={thread.id} className={`thread-row ${selectedThread === thread.id && screen === 'chat' ? 'selected' : ''} ${thread.unread ? 'unread' : ''}`} onClick={() => openChat(thread)} onContextMenu={event => { event.preventDefault(); void showChatMenu(thread); }} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); void showChatMenu(thread); } }} title={threadTitle(thread)} aria-haspopup="menu"><span className="thread-dot" aria-label={thread.unread ? t.markUnread : undefined}/><span className="thread-title">{threadTitle(thread)}</span>{thread.pinned && <Pin className="thread-pin" size={12} aria-label={t.pinChat}/>} {(runningChats.has(thread.id) || threadIsRunning(thread)) && <LoaderCircle size={12} className="spin thread-running" aria-label={t.working}/>}</button>)}</div></>}
      <div className="sidebar-bottom">
        <button className={`nav-row ${screen === 'diagnostics' ? 'selected' : ''}`} onClick={() => setScreen('diagnostics')}><Stethoscope size={17}/>{t.diagnostics}</button>
        <button className={`nav-row ${screen === 'usage' ? 'selected' : ''}`} onClick={() => { setScreen('usage'); void refreshTokenUsage(); }}><ChartNoAxesCombined size={17}/>{t.tokenUsage}</button>
        <button className={`nav-row ${screen === 'automations' ? 'selected' : ''}`} onClick={() => setScreen('automations')}><Clock3 size={17}/>{t.automations}</button>
        <button className={`nav-row ${screen === 'extensions' ? 'selected' : ''}`} onClick={() => { setScreen('extensions'); if (project) void refreshExtensions(project); }}><LayoutGrid size={17}/>{t.extensions}</button>
        <button className={`nav-row ${screen === 'settings' ? 'selected' : ''}`} onClick={() => setScreen('settings')}><Settings2 size={17}/>{t.settings}</button>
        <div className="sidebar-account" onClick={openProvider} role="button" tabIndex={0}><div className="avatar">{providerReady ? '✓' : 'C'}</div><div><strong>{t.providerSetup}</strong><small>{providerReady ? state?.preferences.provider.defaultModel : t.notConfigured}</small></div><ChevronRight size={15}/></div>
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="topbar-title"><span className="crumb">{screen === 'chat' ? projectName || t.projects : screen === 'automations' ? t.automations : screen === 'extensions' ? t.extensions : screen === 'usage' ? t.tokenUsage : screen === 'diagnostics' ? t.diagnostics : t.settings}</span>{screen === 'chat' && project && <><ChevronRight size={15} className="muted"/><strong>{title}</strong></>}</div>
        <div className="topbar-actions">{screen === 'chat' && project && <>{selectedThread && <button className="icon-button" title={compacting ? t.compactingChat : t.compactChat} aria-label={t.compactChat} disabled={busy || compacting || threadLoading || providerSwitching} onClick={() => void compactChat()}>{compacting ? <LoaderCircle size={17} className="spin"/> : <ChevronsDownUp size={17}/>}</button>}<button className="subtle-button" title={t.worktrees} aria-label={`${t.worktrees}${git?.branch ? ` · ${git.branch}` : ''}`} onClick={() => { setWorktreeOpen(true); setGit(null); void refreshGit(project); }}><GitBranch size={15}/>{git?.branch || t.worktrees}<ChevronDown size={13}/></button><button className={`icon-button ${showInspector ? 'pressed' : ''}`} title={t.diff} onClick={() => setShowInspector(!showInspector)}><GitCompareArrows size={18}/></button></>}<button className={`local-pill ${runtimeHealth.status === 'disconnected' ? 'runtime-offline' : ''}`} title={t.openDiagnostics} onClick={() => setScreen('diagnostics')}><span/>{runtimeHealth.status === 'disconnected' ? t.coreOffline : runtimeHealth.status === 'recovering' ? t.coreRecovering : t.localOnly}</button></div>
      </header>
      {screen === 'chat' ? <div className="workspace">
        <section className="chat-pane">
          {!project ? <div className="welcome"><div className="welcome-symbol">C<span>0</span></div><h1>{t.welcome}</h1><p>{t.welcomeSub}</p><button className="primary-button" onClick={() => void chooseProject()}><FolderOpen size={17}/>{t.openProject}</button>{!providerReady && <button className="subtle-button welcome-config" onClick={openProvider}><KeyRound size={16}/>{t.notConfigured}</button>}</div>
              : <><div className="chat-scroll">{!selectedThread && items.length === 0 ? <div className="thread-empty"><div className="sparkle-disc"><Sparkles size={28}/></div><h2>{projectName}</h2><p>{t.noChat}</p></div> : <div className="messages">{items.filter(x => ['userMessage','agentMessage','plan','commandExecution','fileChange','mcpToolCall','reasoning'].includes(x.type)).map(item => <Message key={item.id} item={item} thinkingLabel={t.thinking} t={t} usage={item.turnId ? usageStats?.turns[`${item.threadId}:${item.turnId}`] : undefined} copied={copiedItemId === item.id} onCopy={() => void copyReply(item)} onBranch={() => void branchReply(item.threadId, item.turnId)} onZoom={(src, alt) => setLightbox({ src, alt })}/>) }{busy && <div className="thinking"><LoaderCircle size={15} className="spin"/> {compacting ? t.compactingChat : t.working}</div>}<div ref={scrollEnd}/></div>}</div>
              <div className="composer-wrap">{selectedThread && unverifiedChats.has(selectedThread) && <div className="diagnostic-pending-send" role="status"><span>{uiLanguage === 'zh' ? '发送结果尚未确认。请先重新加载会话，避免重复执行任务。' : 'Delivery is uncertain. Reload this chat before sending again to avoid duplicate work.'}</span><button className="subtle-button" disabled={threadLoading || busy} onClick={reloadChat}>{uiLanguage === 'zh' ? '重试加载' : 'Reload chat'}</button></div>}{selectedThread && <div className="session-usage"><span>{t.tokenInput} {new Intl.NumberFormat().format(usageStats?.threadTotals[selectedThread]?.inputTokens ?? 0)}</span><span>{t.tokenOutput} {new Intl.NumberFormat().format(usageStats?.threadTotals[selectedThread]?.outputTokens ?? 0)}</span><span>{t.tokenTotal} {new Intl.NumberFormat().format(usageStats?.threadTotals[selectedThread]?.totalTokens ?? 0)}</span></div>}<div className={`composer ${draggingFiles ? 'composer-dragging' : ''}`} onDragEnter={event => { if (Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); setDraggingFiles(true); } }} onDragOver={event => { if (Array.from(event.dataTransfer.types).includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false); }} onDrop={event => { event.preventDefault(); setDraggingFiles(false); void addFiles(event.dataTransfer.files); }}>
                <input ref={fileInput} type="file" multiple accept={ATTACH_ACCEPT} hidden onChange={event => { if (event.target.files) void addFiles(event.target.files); event.target.value = ''; }}/>
                {draggingFiles && <div className="composer-drop-hint">Drop files to attach</div>}
                <textarea value={draft} onChange={event => setDraft(event.target.value)} placeholder={t.composer} rows={3} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}/>
                {voiceMode && <div className={`voice-conversation-status ${recording ? 'voice-listening' : ''}`} role="status" aria-live="polite"><span className="voice-indicator"/><span>{voicePaused ? t.voicePaused : recognizing ? (voiceStartingRef.current ? t.speechConnecting : t.speechRecognizing) : voiceReplyActive ? t.voiceSpeaking : busy ? t.voiceThinking : recording ? t.voiceListening : t.voiceWaiting}</span>{recording && <button className="voice-finish" onClick={() => void finishVoiceRecording()}>{t.voiceSendNow}</button>}</div>}
                {voiceMode && voiceTranscript && <div className="voice-live-transcript" role="status" aria-live="polite"><Mic size={13}/><span>{voiceTranscript}</span></div>}
                {attachments.length > 0 && <div className="attachments">{attachments.map(file => <div className="composer-attachment" key={file.path}>{file.kind === 'image' ? <ChatImage path={file.path} alt={file.name} className="composer-image" onZoom={(src, alt) => setLightbox({ src, alt })} unavailableLabel={t.unavailableImage}/> : <div className={`attachment-kind attachment-${file.kind}`}>{file.kind === 'audio' ? <Music2 size={19}/> : file.kind === 'video' ? <Video size={19}/> : <FileText size={19}/>}</div>}<span className="composer-file" title={file.name}>{file.name}<small>{(file.size / 1024 / 1024).toFixed(file.size < 1024 * 1024 ? 0 : 1)} MB</small></span><button className="remove-attachment" aria-label={t.removeAttachment} title={t.removeAttachment} onClick={() => setAttachments(current => current.filter(x => x.path !== file.path))}><X size={13}/></button></div>)}</div>}
                <div className="composer-toolbar"><div className="composer-options"><button className="tool-icon" title="Attach files" onClick={() => fileInput.current?.click()}><Paperclip size={16}/></button><button className={`tool-icon voice-mode-button ${voiceMode ? 'voice-mode-active' : ''}`} title={voiceMode ? t.disableVoice : t.enableVoice} aria-label={t.voiceMode} aria-pressed={voiceMode} onClick={toggleVoiceMode}><AudioLines size={16}/></button>{voiceMode && <button className={`tool-icon voice-record-button ${recording ? 'voice-recording' : ''}`} title={voicePaused ? t.voiceResume : t.voicePause} aria-label={voicePaused ? t.voiceResume : t.voicePause} aria-pressed={voicePaused} onClick={toggleVoicePause}>{voicePaused ? <MicOff size={16}/> : <Mic size={16}/>}</button>}<select aria-label={t.providerSetup} title={t.providerSetup} value={state?.preferences.activeProviderId ?? ''} disabled={busy || threadLoading || providerSwitching || !state?.preferences.providerProfiles.length} onChange={event => void selectProvider(event.target.value).catch(showError)}>{!state?.preferences.providerProfiles.length && <option value="" disabled>{t.notConfigured}</option>}{state?.preferences.providerProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select><select aria-label={t.model} value={selectedModel} disabled={!models.length} onChange={event => setModel(event.target.value)}>{!models.length && <option value="" disabled>{t.notConfigured}</option>}{models.map(value => <option key={value.id} value={value.id}>{value.displayName || value.id}</option>)}</select><select aria-label={t.effort} value={effort} onChange={event => setEffort(event.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="xhigh">Xhigh</option></select><select aria-label={t.permission} value={sandbox} onChange={event => setSandbox(event.target.value)}><option value="read-only">{t.readOnly}</option><option value="workspace-write">{t.workspaceWrite}</option><option value="danger-full-access">{t.fullAccess}</option></select></div>{busy && turnId && selectedThread ? <button className="send-button stop-button" onClick={() => { if (voiceModeRef.current) { voicePausedRef.current = true; setVoicePaused(true); voiceReplyRef.current?.cancel(); } void window.c0dex.interrupt(selectedThread, turnId).catch(showError); }} title={t.stop}><Square size={14} fill="currentColor"/></button> : <button className="send-button" onClick={() => providerReady ? void send() : openProvider()} disabled={providerSwitching || threadLoading || recognizing || recording || (providerReady && (runtimeHealth.status !== 'connected' || !!(selectedThread && unverifiedChats.has(selectedThread)))) || (providerReady && !draft.trim() && !attachments.length)} title={providerReady ? t.send : t.notConfigured}><Send size={16}/></button>}</div>
              </div></div></>}
        </section>
        {project && showInspector && <aside className="inspector"><div className="inspector-tabs"><button className={inspector === 'changes' ? 'active' : ''} onClick={() => { setInspector('changes'); void refreshGit(project); }}><GitCompareArrows size={15}/>{t.diff}</button><button className={inspector === 'terminal' ? 'active' : ''} onClick={() => setInspector('terminal')}><TerminalSquare size={15}/>{t.terminal}</button><button className="inspector-refresh" onClick={() => void refreshGit(project)} title={t.refresh}><RefreshCw size={14}/></button></div>{inspector === 'terminal' ? <Terminal projectPath={project} themeId={themeId}/> : <div className="diff-pane"><div className="diff-summary"><span>{git?.branch ?? '—'}</span><span>{(git?.status.match(/^/gm) ?? []).length - 1} files</span></div>{git?.status && <pre className="status-list">{git.status}</pre>}{git?.diff ? <pre className="diff-text">{git.diff.split('\n').map((line, index) => <div className={line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'remove' : line.startsWith('@@') ? 'hunk' : line.startsWith('diff ') ? 'file-heading' : ''} key={index}>{line || ' '}</div>)}</pre> : <div className="inspector-empty"><FileCode2 size={26}/>{t.noChanges}</div>}</div>}</aside>}
      </div> : screen === 'diagnostics' ? <DiagnosticsPage state={state} language={uiLanguage} selectedThreadId={selectedThread} onRecovered={recovered}/> : screen === 'usage' ? <TokenUsagePage stats={usageStats} profiles={state?.preferences.providerProfiles ?? []} t={t}/> : screen === 'automations' ? <section className="content-page"><div className="page-heading"><div><div className="eyebrow">WORKFLOWS</div><h1>{t.automations}</h1><p>{t.windowClose}</p></div><button className="primary-button" disabled={!project} onClick={() => setAutomationOpen(true)}><Plus size={16}/>{t.addAutomation}</button></div><div className="card-list">{!state?.automations.length && <div className="empty-card"><Clock3 size={24}/>{t.emptyAutomations}</div>}{state?.automations.map(job => <div className="automation-card" key={job.id}><div className="automation-icon"><Clock3 size={19}/></div><div className="automation-info"><strong>{job.name}</strong><span>{job.projectPath.split(/[\\/]/).at(-1)} · {job.cron}</span><small>{t.lastRun}: {formatDate(job.lastRunAt)} · {job.lastStatus ?? '—'}</small></div><button className="icon-button" title={t.remove} onClick={() => void window.c0dex.deleteAutomation(job.id).then(() => window.c0dex.state()).then(setState).catch(showError)}><Trash2 size={17}/></button></div>)}</div></section>
        : screen === 'extensions' ? <section className="content-page"><div className="page-heading"><div><div className="eyebrow">CUSTOMIZE</div><h1>{t.extensions}</h1><p>Extend the local Codex runtime with skills, plugins, and tools.</p></div><button className="subtle-button" disabled={!project} onClick={() => project && void refreshExtensions(project)}><RefreshCw size={15}/>{t.refresh}</button></div>{!project ? <div className="empty-card">{t.emptyExtensions}</div> : <><div className="segment"><button className={extensionTab === 'skills' ? 'active' : ''} onClick={() => setExtensionTab('skills')}>{t.skills} <b>{skills.length}</b></button><button className={extensionTab === 'plugins' ? 'active' : ''} onClick={() => setExtensionTab('plugins')}>{t.plugins} <b>{plugins.length}</b></button><button className={extensionTab === 'mcp' ? 'active' : ''} onClick={() => setExtensionTab('mcp')}>{t.mcp} <b>{mcp.length}</b></button></div>{extensionTab === 'plugins' && <div className="mcp-add"><input aria-label={t.marketplaceSource} placeholder={t.marketplaceSource} value={marketplaceSource} onChange={event => setMarketplaceSource(event.target.value)}/><button className="primary-button" disabled={!marketplaceSource.trim()} onClick={() => void addMarketplace()}>{t.addMarketplace}</button></div>}<div className="card-list">{extensionTab === 'skills' && (skills.length ? skills.map(skill => <div className="extension-card" key={skill.path ?? skill.name}><div className="extension-icon"><Sparkles size={19}/></div><div><strong>{skill.name}</strong><small>{skill.description ?? skill.path}</small></div></div>) : <div className="empty-card">No skills found in this project.</div>)}{extensionTab === 'plugins' && (plugins.length ? plugins.map(plugin => <div className="extension-card" key={plugin.id}><div className="extension-icon"><LayoutGrid size={19}/></div><div><strong>{plugin.name}</strong><small>{plugin.version ?? plugin.id}</small></div><button className="subtle-button" onClick={() => void (plugin.installed ? window.c0dex.uninstallPlugin(plugin.id) : window.c0dex.installPlugin(plugin.name, plugin.marketplacePath ?? undefined)).then(() => refreshExtensions(project)).catch(showError)}>{plugin.installed ? t.remove : t.install}</button></div>) : <div className="empty-card">No plugins found in configured local marketplaces.</div>)}{extensionTab === 'mcp' && <><div className="mcp-add"><input placeholder={t.serverName} value={mcpName} onChange={event => setMcpName(event.target.value)}/><input placeholder={t.serverUrl} value={mcpUrl} onChange={event => setMcpUrl(event.target.value)}/><button className="primary-button" onClick={() => void window.c0dex.setMcp(mcpName, mcpUrl).then(() => { setMcpName(''); setMcpUrl(''); return refreshExtensions(project); }).catch(showError)}>{t.addServer}</button></div>{mcp.map(server => <div className="extension-card" key={server.name}><div className="extension-icon"><Activity size={19}/></div><div><strong>{server.name}</strong><small>{server.httpOrigin ?? 'Local'} · {server.runtimeStatus ?? 'Configured'}</small></div><button className="icon-button" title={t.remove} onClick={() => void window.c0dex.removeMcp(server.name).then(() => refreshExtensions(project)).catch(showError)}><Trash2 size={16}/></button></div>)}</>}</div></>}</section>
          : <section className="content-page settings-page"><div className="page-heading"><div><div className="eyebrow">PREFERENCES</div><h1>{t.settings}</h1><p>{t.settingsSubtitle}</p></div></div><ThemePicker selected={themeId} saving={themeSaving || !state} onSelect={theme => void selectTheme(theme)} t={t}/><div className="settings-group"><h3><Languages size={18}/>{t.language}</h3><select value={state?.preferences.language ?? 'system'} onChange={event => void window.c0dex.setLanguage(event.target.value as any).catch(showError)}><option value="system">{t.languageSystem}</option><option value="zh">{t.languageZh}</option><option value="en">{t.languageEn}</option></select></div><RuntimeHomeSettings state={state} t={t} onSaved={setState}/><ControlSettings state={state}/><div className="settings-group"><h3><Stethoscope size={18}/>{t.diagnostics}</h3><p>{t.diagnosticsHelp}</p><button className="subtle-button" onClick={() => setScreen('diagnostics')}>{t.openDiagnostics}</button></div>{state && <VoiceSettings state={state} t={t} onSaved={setState}/>}<div className="settings-group"><h3><KeyRound size={18}/>{t.providerSetup}</h3><p>{t.providerNote}</p>{providerReady && <p>{state?.preferences.provider.baseUrl} · {state?.preferences.provider.defaultModel} · {state?.preferences.provider.hasApiKey ? 'API Key saved' : 'No API Key'} · {state.preferences.provider.chatCompletionsCompat ? t.chatCompletionsCompat : 'Responses API'}</p>}<button className="subtle-button" onClick={openProvider}>{providerReady ? t.configured : t.notConfigured}<ArrowUpRight size={14}/></button></div><div className="settings-group"><h3><CircleHelp size={18}/>{t.about}</h3><p>C0dex 0.1.19 · Codex core {state?.codexVersion ?? '—'}</p><p>Independent open-source client. Not affiliated with OpenAI.</p></div></section>}
    </main>
    {threadDialog && <ThreadActionDialog key={`${threadDialog.action}:${threadDialog.thread.id}`} {...threadDialog} t={t} onClose={() => setThreadDialog(null)} onSubmit={submitThreadDialog}/>}
    {notice && !error && <div className="toast chat-notice" role="status"><Check size={16}/><span>{notice}</span><button aria-label={t.cancel} onClick={() => setNotice(null)}><X size={15}/></button></div>}
    {error && <DiagnosticErrorNotice message={error} language={uiLanguage} reconnecting={reconnecting || runtimeHealth.status === 'recovering'} canReload={!!selectedThread && !threadLoading && !busy} canReconnect={!busy && !threadLoading && !providerSwitching} onDiagnostics={() => { setScreen('diagnostics'); setError(null); }} onReload={reloadChat} onReconnect={() => void reconnect()} onDismiss={() => setError(null)}/>}
    {lightbox && <div className="image-lightbox" role="dialog" aria-modal="true" aria-label={t.imagePreview} onMouseDown={event => { if (event.target === event.currentTarget) setLightbox(null); }}><button className="image-lightbox-close" aria-label={t.cancel} title={t.cancel} onClick={() => setLightbox(null)}><X size={21}/></button><img src={lightbox.src} alt={lightbox.alt}/><span>{lightbox.alt}</span></div>}
    {approvals.length > 0 && <div className="modal-scrim"><div className="approval-modal"><div className="modal-icon warning"><Shield size={22}/></div><div className="eyebrow">C0DEX · ACTION REQUIRED</div><h2>{t.approvals}</h2><p>{approvals[0].method.replaceAll('/', ' / ')}</p>{['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(approvals[0].method) && <p>{t.sessionApprovalHelp}</p>}<pre>{JSON.stringify(approvals[0].params, null, 2)}</pre>{approvals[0].method === 'item/tool/requestUserInput' ? <ApprovalQuestion request={approvals[0]} onAnswer={answer => void respond(approvals[0], 'accept', answer)} onDeny={() => void respond(approvals[0], 'decline')}/> : <div className="modal-actions"><button className="subtle-button" onClick={() => void respond(approvals[0], 'decline')}>{t.deny}</button>{approvals[0].method !== 'mcpServer/elicitation/request' && <button className="subtle-button" onClick={() => void respond(approvals[0], 'acceptForSession')}>{t.allowSession}</button>}<button className="primary-button" onClick={() => void respond(approvals[0], 'accept')}>{t.approve}</button></div>}</div></div>}
    {providerOpen && state && <ProviderSettings state={state} t={t} onSaved={value => { if (value.preferences.activeProviderId !== state.preferences.activeProviderId) { selectedThreadRef.current = null; setSelectedThread(null); setItems([]); } setState(value); }} onSelect={selectProvider} onClose={() => setProviderOpen(false)}/>}
    {worktreeOpen && <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget && !worktreeCreating) setWorktreeOpen(false); }}><div className="small-modal"><button className="close-modal" disabled={worktreeCreating} onClick={() => setWorktreeOpen(false)}><X size={18}/></button><div className="modal-icon"><GitBranch size={22}/></div><h2>{t.worktrees}</h2><p>{t.worktreeHelp}</p>{worktreeNotice && <p role="status">{worktreeNotice}</p>}<div className="worktree-list">{git?.worktrees.map(value => <div key={value.path}><GitBranch size={15}/><span>{value.branch || value.path.split(/[\\/]/).at(-1)}</span><button disabled={worktreeCreating} onClick={() => void openProject(value.path)}>{t.open}</button></div>)}</div>{git?.worktreeStatus === 'ready' && <label className="field-label">{t.worktreeName}<input disabled={worktreeCreating} value={worktreeName} onChange={event => setWorktreeName(event.target.value)} placeholder="feature-name"/></label>}<button className="wide-primary" disabled={git?.worktreeStatus !== 'ready' || !worktreeName.trim() || worktreeCreating} onClick={() => void createWorktree()}>{worktreeCreating ? <LoaderCircle size={16} className="spin"/> : <Plus size={16}/>} {worktreeCreating ? t.creating : t.newWorktree}</button>{worktreeNotice && <button className="subtle-button" disabled={!git} onClick={() => { if (project) { setGit(null); void refreshGit(project); } }}><RefreshCw size={14}/>{t.refresh}</button>}</div></div>}
    {automationOpen && <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) setAutomationOpen(false); }}><div className="small-modal"><button className="close-modal" onClick={() => setAutomationOpen(false)}><X size={18}/></button><div className="modal-icon"><Clock3 size={22}/></div><h2>{t.addAutomation}</h2><label className="field-label">{t.name}<input value={automationForm.name} onChange={event => setAutomationForm(x => ({ ...x, name: event.target.value }))}/></label><label className="field-label">{t.schedule}<input value={automationForm.cron} onChange={event => setAutomationForm(x => ({ ...x, cron: event.target.value }))}/><small>{t.cronHelp}</small></label><label className="field-label">{t.prompt}<textarea rows={5} value={automationForm.prompt} onChange={event => setAutomationForm(x => ({ ...x, prompt: event.target.value }))}/></label><button className="wide-primary" disabled={!automationForm.name.trim() || !automationForm.prompt.trim()} onClick={() => void saveAutomation()}>{t.save}</button></div></div>}
  </div>;
}

function Message({ item, thinkingLabel, t, onZoom, usage, copied, onCopy, onBranch }: { item: ChatItem; thinkingLabel: string; t: ReturnType<typeof getTexts>; onZoom: (src: string, alt: string) => void; usage?: TokenUsageBucket; copied: boolean; onCopy: () => void; onBranch: () => void }) {
  if (item.type === 'userMessage') return <div className="message user-message"><div className="message-content">{preview(item) && <span className="message-user-text">{preview(item)}</span>}<div className="chat-image-grid">{(item.content ?? []).map((part, index) => part.type === 'localImage' && part.path ? <ChatImage key={`${part.path}-${index}`} path={part.path} alt={part.path.split(/[\\/]/).at(-1)} onZoom={onZoom} unavailableLabel={t.unavailableImage}/> : part.type === 'image' && part.data ? <ChatImage key={index} src={part.data} mimeType={part.mimeType} alt={part.name ?? t.imagePreview} onZoom={onZoom} unavailableLabel={t.unavailableImage}/> : part.type === 'image_url' && (part.image_url?.url ?? part.url) ? <ChatImage key={index} src={part.image_url?.url ?? part.url} alt={part.image_url?.detail ?? t.imagePreview} onZoom={onZoom} unavailableLabel={t.unavailableImage}/> : null)}</div></div></div>;
  if (item.type === 'agentMessage' || item.type === 'plan') return <div className="message agent-message"><div className="agent-glyph">C0</div><div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={(url, key, node) => key === 'src' && node.tagName === 'img' ? safeImageUrl(url) ?? '' : defaultUrlTransform(url)} components={{ img: ({ src, alt }) => <ChatImage src={src} alt={alt} onZoom={onZoom} unavailableLabel={t.unavailableImage}/> }}>{normalizeInlineBase64ImageMarkdown(item.text ?? '')}</ReactMarkdown><div className="chat-image-grid">{(item.content ?? []).map((part, index) => part.type === 'image' && part.data ? <ChatImage key={index} src={part.data} mimeType={part.mimeType} alt={part.name ?? t.imagePreview} onZoom={onZoom} unavailableLabel={t.unavailableImage}/> : part.type === 'localImage' && part.path ? <ChatImage key={index} path={part.path} alt={part.path.split(/[\\/]/).at(-1)} onZoom={onZoom} unavailableLabel={t.unavailableImage}/> : null)}</div>{item.type === 'agentMessage' && <div className="message-footer"><span className="reply-time">{item.createdAt ? new Date(item.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—'}</span>{usage && <span className="reply-usage">↑ {new Intl.NumberFormat().format(usage.inputTokens)} · ↓ {new Intl.NumberFormat().format(usage.outputTokens)}</span>}<div className="reply-actions"><button className="icon-button" title={copied ? t.copiedMarkdown : t.copyMarkdown} aria-label={copied ? t.copiedMarkdown : t.copyMarkdown} onClick={onCopy}>{copied ? <Check size={15}/> : <Copy size={15}/>}</button><button className="icon-button" title={t.branchChat} aria-label={t.branchChat} disabled={!item.threadId || !item.turnId} onClick={onBranch}><GitBranchPlus size={16}/></button></div></div>}</div></div>;
  if (item.type === 'reasoning') {
    const label = reasoningLabel(item, thinkingLabel);
    return label ? <div className="activity-item"><Sparkles size={15}/><span>{label}</span></div> : null;
  }
  return <details className="activity-item" open={item.error ? true : undefined}><summary>{item.type === 'commandExecution' ? <Command size={15}/> : item.type === 'fileChange' ? <FileCode2 size={15}/> : <LayoutGrid size={15}/>}<span>{preview(item) || item.type}</span><ActivityStatus status={item.status} error={!!item.error} t={t}/><ChevronDown size={14}/></summary>{item.error && <pre role="alert">{item.error.message}</pre>}{item.result?.content?.map((part,index)=>part.type==='text'?<pre key={index}>{part.text}</pre>:part.type==='image'&&part.data&&['image/png','image/jpeg','image/webp'].includes(part.mimeType??'')?<ChatImage key={index} src={part.data} mimeType={part.mimeType} alt={t.imagePreview} onZoom={onZoom} unavailableLabel={t.unavailableImage}/>:null)}{item.output && <pre>{item.output}</pre>}{(item as any).aggregatedOutput && <pre>{(item as any).aggregatedOutput}</pre>}</details>;
}

function ApprovalQuestion({ request, onAnswer, onDeny }: { request: ApprovalRequest; onAnswer: (answer: string) => void; onDeny: () => void }) {
  const question = ((request.params.questions as any[]) ?? [])[0];
  const [answer, setAnswer] = useState('');
  return <div><p>{question?.question ?? ''}</p>{question?.options?.map((option: any) => <button className="answer-option" key={option.label} onClick={() => onAnswer(option.label)}>{option.label}<small>{option.description}</small></button>)}<input className="answer-input" value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Your answer"/><div className="modal-actions"><button className="subtle-button" onClick={onDeny}>Cancel</button><button className="primary-button" onClick={() => onAnswer(answer)} disabled={!answer.trim()}>Answer</button></div></div>;
}
