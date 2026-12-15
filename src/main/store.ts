import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Automation, Preferences, Language, ProviderSettings, ProviderProfile, PermissionMode, ThreadMetadata, TokenUsageBucket, TokenUsageStats, VoiceSettings } from '../shared/types';
import { DEFAULT_THEME, isThemeId, type ThemeId } from '../shared/themes';

interface UsageBucket { inputTokens: number; outputTokens: number; totalTokens: number }
interface StoredUsage { models: Record<string, UsageBucket & { providerId: string; model: string }>; days: Record<string, Record<string, UsageBucket>>; threads: Record<string, Record<string, UsageBucket>>; turns: Record<string, UsageBucket>; snapshots: Record<string, UsageBucket> }
interface Stored { preferences: Preferences; automations: Automation[]; threadProviders: Record<string, string>; threadPermissions: Record<string,PermissionMode>; threadMetadata: Record<string,ThreadMetadata>; previewableImages: string[]; usage: StoredUsage }

const emptyUsage = (): StoredUsage => ({ models: {}, days: {}, threads: {}, turns: {}, snapshots: {} });
const emptyBucket = (): UsageBucket => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
function nonnegative(value: unknown): number { return Number.isFinite(value) && typeof value === 'number' ? Math.max(0, Math.floor(value)) : 0; }
function addBucket(target: UsageBucket, inputTokens: number, outputTokens: number, totalTokens: number): void {
  target.inputTokens += inputTokens; target.outputTokens += outputTokens; target.totalTokens += totalTokens;
}

export class LocalStore {
  private file: string;
  private data: Stored;

  constructor(directory: string) {
    fs.mkdirSync(directory, { recursive: true });
    this.file = path.join(directory, 'state.json');
    const defaults: Stored = { preferences: { control: { browser: false, computer: false }, language: 'system', theme: DEFAULT_THEME, runtimeHome: null, recentProjects: [], lastProject: null, providerProfiles: [], activeProviderId: null, provider: { baseUrl: '', models: [], defaultModel: '', hasApiKey: false, chatCompletionsCompat: false }, voice: { asr: { baseUrl: '', model: '', voice: '', hasApiKey: false }, tts: { baseUrl: '', model: '', voice: '', hasApiKey: false } } }, automations: [], threadProviders: {}, threadPermissions: {}, threadMetadata: {}, previewableImages: [], usage: emptyUsage() };
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Stored>;
      const preferences = saved.preferences;
      this.data = {
        preferences: {
          control: { browser: preferences?.control?.browser === true, computer: preferences?.control?.computer === true },
          language: preferences?.language ?? 'system',
          theme: isThemeId(preferences?.theme) ? preferences.theme : DEFAULT_THEME,
          runtimeHome: typeof preferences?.runtimeHome === 'string' && path.isAbsolute(preferences.runtimeHome) ? preferences.runtimeHome : null,
          recentProjects: preferences?.recentProjects ?? [],
          lastProject: preferences?.lastProject ?? null,
          providerProfiles: preferences?.providerProfiles ?? [],
          activeProviderId: preferences?.activeProviderId ?? null,
          provider: { ...defaults.preferences.provider, ...(preferences?.provider ?? {}), chatCompletionsCompat: preferences?.provider?.chatCompletionsCompat === true },
          voice: {
            asr: { ...defaults.preferences.voice.asr, ...(preferences?.voice?.asr ?? {}) },
            tts: { ...defaults.preferences.voice.tts, ...(preferences?.voice?.tts ?? {}) },
          },
        },
        automations: saved.automations ?? [],
        threadProviders: saved.threadProviders ?? {},
        threadPermissions: saved.threadPermissions ?? {},
        threadMetadata: saved.threadMetadata ?? {},
        previewableImages: Array.isArray(saved.previewableImages) ? saved.previewableImages.filter((item): item is string => typeof item === 'string' && path.isAbsolute(item)).slice(-500) : [],
        usage: { ...emptyUsage(), ...(saved.usage ?? {}) },
      };
    }
    catch { this.data = defaults; }
    const prefs = this.data.preferences;
    // Keep the legacy profile ID stable so its encrypted key can be migrated lazily.
    if (!prefs.providerProfiles.length && prefs.provider.baseUrl) {
      prefs.providerProfiles = [{ ...prefs.provider, id: 'legacy', name: prefs.provider.defaultModel || 'API' }];
      prefs.activeProviderId = 'legacy';
      for (const [thread, url] of Object.entries(this.data.threadProviders)) {
        if (url === prefs.provider.baseUrl) this.data.threadProviders[thread] = `legacy@${url}`;
      }
    }
    this.applyActiveProvider();

  }

  get preferences(): Preferences { return structuredClone(this.data.preferences); }
  get automations(): Automation[] { return structuredClone(this.data.automations); }
  setVoiceSettings(value: VoiceSettings): void { this.data.preferences.voice = structuredClone(value); this.persist(); }
  tokenUsageStats(): TokenUsageStats {
    const usage = this.data.usage;
    const totals = new Map<string, TokenUsageBucket>();
    for (const perModel of Object.values(usage.days)) for (const [key, bucket] of Object.entries(perModel)) {
      const current = totals.get(key) ?? emptyBucket();
      addBucket(current, bucket.inputTokens, bucket.outputTokens, bucket.totalTokens); totals.set(key, current);
    }
    const models = Object.entries(usage.models).map(([key, model]) => ({ ...model, ...(totals.get(key) ?? emptyBucket()) }));
    const days = Object.entries(usage.days).map(([date, perModel]) => {
      const bucket = Object.values(perModel).reduce((sum, value) => { addBucket(sum, value.inputTokens, value.outputTokens, value.totalTokens); return sum; }, emptyBucket());
      return { date, ...bucket };
    }).sort((a, b) => a.date.localeCompare(b.date));
    const threadTotals = Object.fromEntries(Object.entries(usage.threads).map(([threadId, perModel]) => {
      const bucket = Object.values(perModel).reduce((sum, value) => { addBucket(sum, value.inputTokens, value.outputTokens, value.totalTokens); return sum; }, emptyBucket());
      return [threadId, bucket];
    }));
    return { models, days, threadTotals, turns: structuredClone(usage.turns) };
  }
  recordTokenUsageSnapshot(input: { threadId: string; turnId: string; model: string; providerId: string; usage: any; at?: number; turnActive: boolean }): boolean {
    const { threadId, turnId } = input;
    if (!threadId || !turnId) return false;
    const next = { inputTokens: nonnegative(input.usage?.total?.inputTokens), outputTokens: nonnegative(input.usage?.total?.outputTokens), totalTokens: nonnegative(input.usage?.total?.totalTokens) };
    const previous = this.data.usage.snapshots[threadId];
    this.data.usage.snapshots[threadId] = previous ? {
      inputTokens: Math.max(previous.inputTokens, next.inputTokens), outputTokens: Math.max(previous.outputTokens, next.outputTokens), totalTokens: Math.max(previous.totalTokens, next.totalTokens),
    } : next;
    const delta = previous ? {
      inputTokens: Math.max(0, next.inputTokens - previous.inputTokens),
      outputTokens: Math.max(0, next.outputTokens - previous.outputTokens),
      totalTokens: Math.max(0, next.totalTokens - previous.totalTokens),
    } : input.turnActive ? next : emptyBucket();
    if (!delta.totalTokens && !delta.inputTokens && !delta.outputTokens) { this.persist(); return false; }
    const providerId = input.providerId || 'unknown';
    const model = input.model || 'unknown';
    const key = `${providerId}\u0000${model}`;
    const modelBucket = this.data.usage.models[key] ??= { providerId, model, ...emptyBucket() };
    addBucket(modelBucket, delta.inputTokens, delta.outputTokens, delta.totalTokens);
    const dateValue = new Date(input.at ?? Date.now());
    const date = `${dateValue.getFullYear()}-${String(dateValue.getMonth() + 1).padStart(2, '0')}-${String(dateValue.getDate()).padStart(2, '0')}`;
    const dayBucket = this.data.usage.days[date] ??= {};
    const dayModel = dayBucket[key] ??= emptyBucket(); addBucket(dayModel, delta.inputTokens, delta.outputTokens, delta.totalTokens);
    const threadBucket = this.data.usage.threads[threadId] ??= {};
    const threadModel = threadBucket[key] ??= emptyBucket(); addBucket(threadModel, delta.inputTokens, delta.outputTokens, delta.totalTokens);
    const turnKey = `${threadId}:${turnId}`;
    const turnBucket = this.data.usage.turns[turnKey] ??= emptyBucket(); addBucket(turnBucket, delta.inputTokens, delta.outputTokens, delta.totalTokens);
    this.persist(); return true;
  }
  canPreviewImage(file: string): boolean { return this.data.previewableImages.includes(file); }
  trustPreviewImages(files: string[]): void {
    this.data.previewableImages = [...new Set([...this.data.previewableImages, ...files.filter(path.isAbsolute)])].slice(-500);
    this.persist();
  }

  setLanguage(language: Language): void { this.data.preferences.language = language; this.persist(); }
  setControl(value: Preferences['control']): void { this.data.preferences.control = value; this.persist(); }
  setTheme(theme: ThemeId): void {
    if (!isThemeId(theme)) throw new Error('Invalid theme');
    const previous = this.data.preferences.theme;
    this.data.preferences.theme = theme;
    try { this.persist(); } catch (error) { this.data.preferences.theme = previous; throw error; }
  }
  private applyActiveProvider(): void {
    const prefs = this.data.preferences;
    const active = prefs.providerProfiles.find(x => x.id === prefs.activeProviderId);
    if (active) {
      const { id, name, ...provider } = active;
      prefs.provider = provider;
    } else {
      prefs.activeProviderId = null;
      prefs.provider = { baseUrl: '', models: [], defaultModel: '', hasApiKey: false, chatCompletionsCompat: false };
    }
  }
  restoreProviders(preferences: Preferences): void {
    this.data.preferences.providerProfiles = structuredClone(preferences.providerProfiles);
    this.data.preferences.activeProviderId = preferences.activeProviderId;
    this.applyActiveProvider(); this.persist();
  }
  saveProviderProfile(profile: ProviderProfile): void {
    const prefs = this.data.preferences;
    prefs.providerProfiles = [...prefs.providerProfiles.filter(x => x.id !== profile.id), structuredClone(profile)];
    if (!prefs.activeProviderId) prefs.activeProviderId = profile.id;
    this.applyActiveProvider(); this.persist();
  }
  selectProvider(id: string): void {
    if (!this.data.preferences.providerProfiles.some(x => x.id === id)) throw new Error('C0DEX_PROVIDER_missing');
    this.data.preferences.activeProviderId = id;
    this.applyActiveProvider(); this.persist();
  }
  deleteProvider(id: string): void {
    const prefs = this.data.preferences;
    prefs.providerProfiles = prefs.providerProfiles.filter(x => x.id !== id);
    if (prefs.activeProviderId === id) prefs.activeProviderId = prefs.providerProfiles[0]?.id ?? null;
    this.applyActiveProvider(); this.persist();
  }
  setProvider(provider: ProviderSettings): void {
    const id = this.data.preferences.activeProviderId ?? 'legacy';
    this.saveProviderProfile({ ...provider, id, name: this.data.preferences.providerProfiles.find(x => x.id === id)?.name ?? provider.defaultModel });
  }
  setRuntimeHome(directory: string): void {
    if (!path.isAbsolute(directory)) throw new Error('C0DEX_HOME_invalidPath');
    const previous = this.data.preferences.runtimeHome;
    this.data.preferences.runtimeHome = directory;
    try { this.persist(); } catch (error) { this.data.preferences.runtimeHome = previous; throw error; }
  }
  threadMetadata(threadId: string): ThreadMetadata { return structuredClone(this.data.threadMetadata[threadId] ?? {}); }
  updateThreadMetadata(threadId: string, patch: ThreadMetadata): ThreadMetadata {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => !['pinned', 'unread'].includes(key)) || Object.values(patch).some(value => typeof value !== 'boolean')) throw new Error('Invalid chat metadata');
    const previous = this.data.threadMetadata[threadId];
    this.data.threadMetadata[threadId] = { ...previous, ...patch };
    try { this.persist(); } catch (error) { if (previous) this.data.threadMetadata[threadId] = previous; else delete this.data.threadMetadata[threadId]; throw error; }
    return this.threadMetadata(threadId);
  }
  forgetThread(threadId: string): void {
    delete this.data.threadMetadata[threadId]; delete this.data.threadProviders[threadId]; delete this.data.threadPermissions[threadId];
    // Usage remains in the statistics after deleting a chat.
    this.persist();
  }
  bindThread(threadId: string): void { this.data.threadProviders[threadId] = `${this.data.preferences.activeProviderId}@${this.data.preferences.provider.baseUrl}`; this.persist(); }
  threadPermission(threadId: string): PermissionMode { const value=this.data.threadPermissions[threadId];return ['read-only','workspace-write','danger-full-access'].includes(value)?value:'workspace-write'; }
  setThreadPermission(threadId: string, value: PermissionMode): void { this.data.threadPermissions[threadId]=value;this.persist(); }
  threadProviderId(threadId: string): string | null {
    const binding = this.data.threadProviders[threadId];
    return this.data.preferences.providerProfiles.find(x => binding === `${x.id}@${x.baseUrl}`)?.id ?? null;
  }
  isThreadBoundToCurrentProvider(threadId: string): boolean {
    return !!this.data.preferences.activeProviderId && this.threadProviderId(threadId) === this.data.preferences.activeProviderId;
  }
  openProject(projectPath: string): void {
    this.data.preferences.lastProject = projectPath;
    this.data.preferences.recentProjects = [projectPath, ...this.data.preferences.recentProjects.filter(x => x !== projectPath)].slice(0, 20);
    this.persist();
  }
  saveAutomation(input: Omit<Automation, 'id' | 'lastRunAt' | 'lastStatus' | 'lastThreadId'> & { id?: string }): Automation {
    const existing = this.data.automations.find(x => x.id === input.id);
    const item: Automation = { id: input.id ?? crypto.randomUUID(), name: input.name, projectPath: input.projectPath, prompt: input.prompt, cron: input.cron, enabled: input.enabled, lastRunAt: existing?.lastRunAt ?? null, lastStatus: existing?.lastStatus ?? null, lastThreadId: existing?.lastThreadId ?? null };
    this.data.automations = [...this.data.automations.filter(x => x.id !== item.id), item];
    this.persist();
    return item;
  }
  updateAutomation(id: string, patch: Partial<Automation>): void {
    this.data.automations = this.data.automations.map(item => item.id === id ? { ...item, ...patch } : item);
    this.persist();
  }
  deleteAutomation(id: string): void { this.data.automations = this.data.automations.filter(x => x.id !== id); this.persist(); }

  private persist(): void {
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
}
