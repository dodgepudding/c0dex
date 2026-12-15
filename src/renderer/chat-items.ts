import type { ThreadSummary } from '../shared/types';

export type ChatItem = {
  id: string;
  type: string;
  clientId?: string | null;
  pending?: boolean;
  activityState?: 'running' | 'completed';
  summary?: string[];
  text?: string;
  command?: string;
  output?: string;
  status?: string;
  content?: any[];
  changes?: any[];
  server?: string;
  tool?: string;
  error?: { message: string } | null;
  result?: { content?: Array<{type?:string;text?:string;data?:string;mimeType?:string}> } | null;
  threadId?: string;
  turnId?: string;
  createdAt?: number;
};

/** Match echoes by their client ID, preserving intentional repeated messages. */
export function upsertChatItem(items: ChatItem[], incoming: ChatItem): ChatItem[] {
  const index = items.findIndex(item => item.id === incoming.id || (
    item.type === 'userMessage' && incoming.type === 'userMessage'
    && !!item.clientId && item.clientId === incoming.clientId
  ));
  if (index < 0) return [...items, incoming];
  // A late local update must not replace an already confirmed server item.
  if (incoming.pending && !items[index].pending) return items;
  const next = [...items];
  next[index] = incoming.type === 'reasoning' && items[index].activityState === 'completed'
    ? { ...incoming, activityState: 'completed' }
    : incoming;
  return next;
}

export function mergeChatItems(history: ChatItem[], live: ChatItem[]): ChatItem[] {
  return live.reduce(upsertChatItem, history);
}

export function itemsFromThread(thread: ThreadSummary): ChatItem[] {
  const result: ChatItem[] = [];
  for (const turn of (thread.turns ?? []) as Array<{ id?: string; status?: string; startedAt?: number | null; completedAt?: number | null; items?: ChatItem[] }>) {
    const createdAt = ((turn.completedAt ?? turn.startedAt) ?? 0) * 1000 || undefined;
    for (const item of turn.items ?? []) result.push({ ...item, ...(thread.id ? { threadId: thread.id } : {}), ...(turn.id ? { turnId: turn.id } : {}), ...(createdAt !== undefined ? { createdAt } : {}), ...(item.type === 'reasoning' ? { activityState: turn.status === 'inProgress' ? 'running' as const : 'completed' as const } : {}) });
  }
  return result;
}

export function appendReasoningSummary(items: ChatItem[], itemId: string, summaryIndex: number, delta: string): ChatItem[] {
  if (!Number.isInteger(summaryIndex) || summaryIndex < 0 || summaryIndex > 1000) return items;
  const existing = items.find(item => item.id === itemId);
  const summary = [...(existing?.summary ?? [])];
  summary[summaryIndex] = (summary[summaryIndex] ?? '') + delta;
  return upsertChatItem(items, { ...existing, id: itemId, type: 'reasoning', summary, activityState: existing?.activityState ?? 'running' });
}

export function finishReasoningItems(items: ChatItem[]): ChatItem[] {
  return items.map(item => item.type === 'reasoning' && item.activityState === 'running'
    ? { ...item, activityState: 'completed' }
    : item);
}

/** Only model-provided public summaries are displayed; absent summaries are normal. */
export function reasoningLabel(item: ChatItem, thinkingLabel: string): string | null {
  const summary = (item.summary ?? []).map(part => part.trim()).filter(Boolean).join('\n');
  return summary || (item.activityState === 'running' ? thinkingLabel : null);
}
