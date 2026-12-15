import { CircleCheck, CircleX, CircleHelp, Clock3, LoaderCircle, Ban } from 'lucide-react';
import { activityState } from '../shared/activity-status';
import type { Texts } from './i18n';
export default function ActivityStatus({ status, error, t }: { status?: string; error?: boolean; t: Texts }) {
  const state = activityState(status, error);
  const icons = { completed: CircleCheck, failed: CircleX, running: LoaderCircle, canceled: Ban, waiting: Clock3, unknown: CircleHelp };
  const labels = { completed: t.statusCompleted, failed: t.statusFailed, running: t.statusRunning, canceled: t.statusCanceled, waiting: t.statusWaiting, unknown: t.statusUnknown };
  const Icon = icons[state];
  return <span className={`activity-status status-${state}`} role="img" aria-label={labels[state]} title={labels[state]}><Icon size={17} aria-hidden="true" className={state === 'running' ? 'spin' : undefined}/></span>;
}
