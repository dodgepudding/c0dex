import type { ThreadSummary } from '../shared/types';
import { threadTitle } from '../shared/thread-actions';

/** Use a longer fence than any literal backticks in tool output. Never truncate the transcript. */
function fenced(text: string, language = ''): string {
  const longest = (text.match(/`+/g) ?? []).reduce((max, value) => Math.max(max, value.length), 0);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}
function json(value: unknown): string { return fenced(JSON.stringify(value, null, 2) ?? '', 'json'); }
function timestamp(value: unknown): string {
  if (typeof value !== 'number' && typeof value !== 'string') return '';
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}
function content(parts: any[]): string {
  return parts.map(part => part.type === 'text' || part.type === 'input_text' ? String(part.text ?? '') : json(part)).join('\n\n');
}

export function threadMarkdown(thread: ThreadSummary, language: 'zh' | 'en' = 'en'): string {
  const zh = language === 'zh';
  const labels: Record<string, string> = {
    userMessage: zh ? '用户' : 'User', agentMessage: 'C0dex', plan: zh ? '计划' : 'Plan',
    reasoning: zh ? '思考摘要' : 'Reasoning summary', commandExecution: zh ? '命令执行' : 'Command execution',
    fileChange: zh ? '文件改动' : 'File changes', mcpToolCall: zh ? '工具调用' : 'Tool call',
    contextCompaction: zh ? '上下文压缩' : 'Context compaction',
  };
  const lines = [`# ${threadTitle(thread).replace(/[\r\n]+/g, ' ')}`, '', `- ID: ${thread.id}`, `- ${zh ? '项目' : 'Project'}: ${thread.cwd}`, ''];
  for (const [index, raw] of (thread.turns ?? []).entries()) {
    const turn = raw as any;
    lines.push(`## ${zh ? '第' : 'Turn '}${index + 1}${zh ? ' 轮' : ''}`, '');
    const time = timestamp(turn.startedAt ?? turn.createdAt);
    if (time) lines.push(time, '');
    if (turn.status) lines.push(`${zh ? '状态' : 'Status'}: ${turn.status}`, '');
    for (const item of turn.items ?? []) {
      lines.push(`### ${labels[item.type] ?? item.type ?? 'Item'}`, '');
      if (item.type === 'userMessage') lines.push(content(item.content ?? []));
      else if (item.type === 'agentMessage' || item.type === 'plan') {
        lines.push(String(item.text ?? ''));
        if (item.content?.length) lines.push('', content(item.content));
      } else if (item.type === 'reasoning') {
        lines.push((item.summary ?? []).map((part: any) => typeof part === 'string' ? part : part.text ?? '').join('\n\n'));
      } else lines.push(json(item));
      lines.push('');
    }
    if (turn.error) lines.push(`### ${zh ? '错误' : 'Error'}`, '', json(turn.error), '');
    // Preserve any turn payload from newer core versions that has no item list.
    if (!Array.isArray(turn.items)) lines.push(json(turn), '');
  }
  return lines.join('\n');
}

/** Page through the entire persisted history, including tool items, rather than the UI's loaded slice. */
export async function readThreadHistory(client: { request(method: string, params: unknown): Promise<any> }, threadId: string): Promise<ThreadSummary> {
  const { thread } = await client.request('thread/read', { threadId, includeTurns: false });
  const turns: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    let page;
    try { page = await client.request('thread/turns/list', { threadId, cursor, limit: 100, sortDirection: 'asc', itemsView: 'full' }); }
    catch (error) {
      // The pinned core requires a loaded thread for paging. Hydrate saved chats without
      // resuming them, switching their provider, or starting a model request.
      if (error instanceof Error && /thread not loaded:/i.test(error.message)) {
        return (await client.request('thread/read', { threadId, includeTurns: true })).thread;
      }
      throw error;
    }
    turns.push(...page.data);
    cursor = page.nextCursor ?? null;
    if (cursor && seen.has(cursor)) throw new Error('Chat history pagination did not advance');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { ...thread, turns };
}
