import type { ProviderSettings } from './types';

export const DEFAULT_CONTEXT_WINDOW = 131072;
export const MIN_CONTEXT_WINDOW = 4096;
export const MAX_CONTEXT_WINDOW = 2000000;

export function contextWindow(provider: Pick<ProviderSettings, 'modelContextWindows'>, model: string): number {
  const value = provider.modelContextWindows?.[model];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_CONTEXT_WINDOW && value <= MAX_CONTEXT_WINDOW ? value : DEFAULT_CONTEXT_WINDOW;
}

export function contextConfig(provider: Pick<ProviderSettings, 'modelContextWindows'>, model: string) {
  const capacity = contextWindow(provider, model);
  return { model_context_window: capacity, model_auto_compact_token_limit: Math.floor(capacity * 0.75) };
}

export function normalizeContextWindows(value: unknown, models: string[]): Record<string, number> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid model context settings');
  const entries = Object.entries(value).filter(([model]) => models.includes(model));
  for (const [, limit] of entries) if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < MIN_CONTEXT_WINDOW || limit > MAX_CONTEXT_WINDOW) throw new Error(`Context window must be an integer between ${MIN_CONTEXT_WINDOW} and ${MAX_CONTEXT_WINDOW} tokens`);
  return Object.fromEntries(entries);
}
