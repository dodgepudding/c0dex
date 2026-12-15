import { Notification } from 'electron';
import { Cron } from 'croner';
import type { CodexRpc } from './rpc';
import type { LocalStore } from './store';
import type { Automation } from '../shared/types';
import { contextConfig } from '../shared/context-settings';

export class AutomationScheduler {
  private jobs = new Map<string, Cron>();
  private active = new Set<string>();
  constructor(private readonly store: LocalStore, private readonly rpc: CodexRpc, private readonly changed: () => void, private readonly onFailure?: (error: unknown, threadId?: string) => void) {}

  start(): void { this.refresh(); }
  get isRunning(): boolean { return this.active.size > 0; }
  stop(): void { for (const job of this.jobs.values()) job.stop(); this.jobs.clear(); }

  refresh(): void {
    this.stop();
    if (!this.store.preferences.provider.baseUrl || !this.store.preferences.provider.defaultModel) { this.changed(); return; }
    for (const automation of this.store.automations.filter(x => x.enabled)) {
      try {
        this.jobs.set(automation.id, new Cron(automation.cron, { protect: true }, () => void this.run(automation)));
      } catch { this.store.updateAutomation(automation.id, { lastStatus: 'failed' }); }
    }
    this.changed();
  }

  async run(automation: Automation): Promise<void> {
    if (this.active.has(automation.id)) return;
    this.active.add(automation.id);
    this.store.updateAutomation(automation.id, { lastRunAt: new Date().toISOString(), lastStatus: 'running' });
    this.changed();
    let threadId: string | undefined;
    try {
      const provider = this.store.preferences.provider;
      if (!provider.baseUrl || !provider.defaultModel) throw new Error('Configure a model provider first');
      await this.rpc.start();
      const result = await this.rpc.request('thread/start', { cwd: automation.projectPath, modelProvider: 'c0dex_custom', model: provider.defaultModel, config: contextConfig(provider, provider.defaultModel), approvalPolicy: 'on-request', sandbox: 'workspace-write' });
      threadId = String(result.thread.id);
      this.store.bindThread(threadId);
      this.store.updateAutomation(automation.id, { lastThreadId: threadId });
      let stopWaiting = () => {};
      const completed = new Promise<{ id: string; status: string }>((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('Task timed out')); }, 6 * 60 * 60 * 1000);
        const onNotification = (event: { method: string; params: any }) => {
          if (event.method === 'turn/completed' && event.params.threadId === threadId) { cleanup(); resolve({ id: event.params.turn?.id, status: event.params.turn?.status ?? 'failed' }); }
        };
        const onDisconnected = (message: string) => { cleanup(); reject(new Error(`Core disconnected during scheduled task: ${message || 'connection interrupted'}`)); };
        const cleanup = () => { clearTimeout(timer); this.rpc.off('notification', onNotification); this.rpc.off('disconnected', onDisconnected); };
        stopWaiting = cleanup;
        this.rpc.on('notification', onNotification);
        this.rpc.once('disconnected', onDisconnected);
      });
      let started; let finished;
      try {
        // Both promises get handlers before yielding, including a core exit before the start response.
        [started, finished] = await Promise.all([this.rpc.request('turn/start', { threadId, model: provider.defaultModel, input: [{ type: 'text', text: automation.prompt, text_elements: [] }] }), completed]);
      } catch (error) { stopWaiting(); throw error; }
      const status = finished.id === started.turn.id ? finished.status : 'failed';
      this.store.updateAutomation(automation.id, { lastStatus: status === 'completed' ? 'completed' : 'failed' });
      this.notify(automation.name, status === 'completed' ? 'Task completed' : `Task ${status}`);
    } catch (error) {
      this.store.updateAutomation(automation.id, { lastStatus: 'failed' });
      this.onFailure?.(error, threadId);
      this.notify(automation.name, error instanceof Error ? error.message : 'Task failed');
    } finally {
      this.active.delete(automation.id);
      this.changed();
    }
  }

  private notify(title: string, body: string): void {
    if (Notification.isSupported()) new Notification({ title: `C0dex · ${title}`, body }).show();
  }
}
