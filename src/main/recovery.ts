/** Only metadata/history reads may be repeated automatically. Never replay a turn or tool call. */
const READ_METHODS = new Set(['thread/read', 'thread/list', 'thread/turns/list', 'thread/items/list']);
export async function retrySafeRead<T>(method: string, action: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  if (!READ_METHODS.has(method)) throw new Error('Only read-only history operations may be retried');
  try { return await action(); }
  catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    if (!/not connected|app-server exited|app-server stopped|ECONNRESET|EPIPE|socket hang up|core disconnected/i.test(message)) throw error;
    onRetry?.(error);
    return action();
  }
}

export class RecoveryGate {
  private active = false;
  get running(): boolean { return this.active; }
  async run<T>(busy: () => boolean, restore: () => Promise<T>): Promise<T> {
    if (this.active || busy()) throw new Error('C0DEX_RECOVERY_busy');
    this.active = true;
    try { return await restore(); }
    finally { this.active = false; }
  }
}
