export type ActivityState = 'completed' | 'failed' | 'running' | 'canceled' | 'waiting' | 'unknown';
export function activityState(status?: string, hasError = false): ActivityState {
  if (hasError || status === 'failed' || status === 'error') return 'failed';
  if (status === 'completed' || status === 'success' || status === 'succeeded') return 'completed';
  if (status === 'inProgress' || status === 'running' || status === 'in_progress') return 'running';
  if (['canceled', 'cancelled', 'interrupted', 'declined'].includes(status ?? '')) return 'canceled';
  if (['pending', 'queued', 'waiting', 'awaitingApproval'].includes(status ?? '')) return 'waiting';
  return 'unknown';
}
