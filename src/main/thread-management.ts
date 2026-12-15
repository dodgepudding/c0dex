import fs from 'node:fs';
import path from 'node:path';

/** Some management methods in the pinned core require a loaded thread.
 * Restore only the local runtime, without starting a turn or changing its provider.
 */
export async function manageThread(client: { request(method: string, params: unknown): Promise<any> }, method: 'thread/name/set' | 'thread/delete', params: { threadId: string; name?: string }): Promise<boolean> {
  try { await client.request(method, params); return false; }
  catch (error) {
    if (!(error instanceof Error) || !/thread not loaded:/i.test(error.message)) throw error;
  }
  await client.request('thread/resume', { threadId: params.threadId, excludeTurns: true });
  try { await client.request(method, params); }
  finally { await client.request('thread/unsubscribe', { threadId: params.threadId }); }
  return true;
}

/** Deletion resolves both session roots, even when no chat has ever been archived. */
export async function deleteStoredThread(client: { request(method: string, params: unknown): Promise<any> }, threadId: string, runtimeHome: string): Promise<void> {
  for (const directory of ['sessions', 'archived_sessions']) {
    fs.mkdirSync(path.join(runtimeHome, directory), { recursive: true, mode: 0o700 });
  }
  await manageThread(client, 'thread/delete', { threadId });
}
