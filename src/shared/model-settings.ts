export function normalizeModelIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map(id => id.trim()).filter(Boolean))];
}

export function splitModelIds(value: string): string[] {
  return normalizeModelIds(value.split(/[\r\n,，]+/));
}

/** Both the displayed selection and the outgoing request must resolve to a configured ID. */
export function selectedModelId(ids: readonly string[], selected: string, defaultModel: string): string {
  const models = normalizeModelIds(ids);
  return models.includes(selected) ? selected : models.includes(defaultModel) ? defaultModel : models[0] ?? '';
}
