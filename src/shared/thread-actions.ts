import type { ThreadMenuAction, ThreadSummary } from './types';

export function threadTitle(thread: Pick<ThreadSummary, 'id' | 'name' | 'preview'>): string {
  return thread.name || thread.preview || thread.id.slice(0, 8);
}
export function sortThreads(threads: ThreadSummary[]): ThreadSummary[] {
  return [...threads].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
export function threadIsRunning(thread: Pick<ThreadSummary, 'status' | 'turns'>): boolean {
  const status = thread.status as { type?: string } | undefined;
  return status?.type === 'active' || (thread.turns ?? []).some(turn => (turn as { status?: string }).status === 'inProgress');
}
export function threadMenuItems(thread: ThreadSummary, t: {
  renameChat: string; pinChat: string; unpinChat: string; markUnread: string; markRead: string;
  compactContext: string; copyChatMarkdown: string; deleteChat: string;
}, running = threadIsRunning(thread)): Array<{ action: ThreadMenuAction; label: string; enabled: boolean }> {
  return [
    { action: 'rename', label: t.renameChat, enabled: true },
    { action: 'pin', label: thread.pinned ? t.unpinChat : t.pinChat, enabled: true },
    { action: 'unread', label: thread.unread ? t.markRead : t.markUnread, enabled: true },
    { action: 'compact', label: t.compactContext, enabled: !running },
    { action: 'copy', label: t.copyChatMarkdown, enabled: true },
    { action: 'delete', label: t.deleteChat, enabled: !running },
  ];
}
