import { useState } from 'react';
import { Check, KeyRound, Plus, Trash2, X } from 'lucide-react';
import type { AppState, ProviderInput, ProviderProfile } from '../shared/types';
import type { Texts } from './i18n';
import ModelListEditor from './ModelListEditor';
import { normalizeModelIds, selectedModelId } from '../shared/model-settings';
import { DEFAULT_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW } from '../shared/context-settings';

const empty = (): ProviderInput => ({ name: '', baseUrl: '', models: [''], defaultModel: '', apiKey: '', clearApiKey: false, chatCompletionsCompat: false });
const edit = (profile?: ProviderProfile): ProviderInput => profile ? { ...profile, models: [...profile.models], apiKey: '', clearApiKey: false } : empty();
export function providerError(reason: unknown, t: Texts): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (message.includes('C0DEX_PROVIDER_busy')) return t.providerBusy;
  if (message.includes('C0DEX_PROVIDER_missing')) return t.providerMissing;
  if (message.includes('C0DEX_PROVIDER_threadMismatch')) return t.providerThreadMismatch;
  if (/context_length_exceeded|context window|leaves no room to answer|ContextWindowExceeded/i.test(message)) return t.contextExceeded;
  return message;
}

export default function ProviderSettings({ state, t, onSaved, onSelect, onClose }: {
  state: AppState; t: Texts; onSaved: (state: AppState) => void;
  onSelect: (id: string) => Promise<void>; onClose: () => void;
}) {
  const profiles = state.preferences.providerProfiles;
  const [form, setForm] = useState(() => edit(profiles.find(x => x.id === state.preferences.activeProviderId)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const selected = profiles.find(x => x.id === form.id);
  const current = selected?.id === state.preferences.activeProviderId;
  async function run(action: () => Promise<void>) {
    if (saving) return;
    setSaving(true); setError('');
    try { await action(); } catch (reason) { setError(providerError(reason, t)); }
    finally { setSaving(false); }
  }
  return <div className="modal-scrim" onMouseDown={event => { if (!saving && event.target === event.currentTarget) onClose(); }}>
    <div className="small-modal provider-modal" role="dialog" aria-modal="true" aria-label={t.providerSetup}>
      <button className="close-modal" aria-label={t.cancel} disabled={saving} onClick={onClose}><X size={18}/></button>
      <div className="modal-icon"><KeyRound size={22}/></div><h2>{t.providerSetup}</h2><p>{t.providerProfilesHelp}</p>
      <div className="provider-layout">
        <nav className="provider-list" aria-label={t.providerSetup}>
          {profiles.map(profile => <button disabled={saving} className={form.id === profile.id ? 'selected' : ''} key={profile.id} onClick={() => { setForm(edit(profile)); setError(''); setConfirmDelete(false); }}>
            <span><strong>{profile.name}</strong><small>{profile.baseUrl}</small></span>{profile.id === state.preferences.activeProviderId && <Check size={16} aria-label={t.activeProvider}/>}
          </button>)}
          <button disabled={saving || profiles.length >= 50} onClick={() => { setForm(empty()); setError(''); setConfirmDelete(false); }}><Plus size={16}/>{t.addProvider}</button>
        </nav>
        <div className="provider-editor">
          <label className="field-label">{t.providerName}<input autoComplete="off" maxLength={80} disabled={saving} value={form.name} onChange={event => setForm(value => ({ ...value, name: event.target.value }))} placeholder={t.providerNamePlaceholder}/></label>
          <label className="field-label">{t.apiAddress}<input disabled={saving} value={form.baseUrl} onChange={event => setForm(value => ({ ...value, baseUrl: event.target.value }))} placeholder="https://your-api.example/v1"/></label>
          <label className="field-label">{t.apiKey}<input type="password" autoComplete="new-password" disabled={saving} value={form.apiKey} onChange={event => setForm(value => ({ ...value, apiKey: event.target.value }))} placeholder={selected?.hasApiKey ? t.keepApiKey : t.optionalApiKey}/></label>
          {selected?.hasApiKey && <label className="provider-compat"><input type="checkbox" disabled={saving} checked={form.clearApiKey} onChange={event => setForm(value => ({ ...value, clearApiKey: event.target.checked }))}/><span>{t.removeApiKey}</span></label>}
          <ModelListEditor ids={form.models} defaultModel={form.defaultModel} disabled={saving} t={t} onChange={(models, defaultModel) => setForm(value => ({ ...value, models, defaultModel }))}/>
          <details className="provider-context-settings"><summary>{t.contextSettings}</summary><p>{t.contextSettingsHelp}</p>{normalizeModelIds(form.models).map(model => <label className="field-label" key={model}>{model}<input type="number" aria-label={`${model} ${t.contextWindow}`} min={MIN_CONTEXT_WINDOW} max={MAX_CONTEXT_WINDOW} step={1} disabled={saving} value={form.modelContextWindows?.[model] ?? ''} placeholder={String(DEFAULT_CONTEXT_WINDOW)} onChange={event => {
            const input = event.target.value;
            setForm(value => { const windows = { ...value.modelContextWindows }; if (!input) delete windows[model]; else windows[model] = Number(input); return { ...value, modelContextWindows: windows }; });
          }}/></label>)}</details>
          <label className="provider-compat"><input type="checkbox" disabled={saving} checked={form.chatCompletionsCompat} onChange={event => setForm(value => ({ ...value, chatCompletionsCompat: event.target.checked }))}/><span><strong>{t.chatCompletionsCompat}</strong><small>{t.chatCompletionsCompatHelp}</small></span></label>
          {error && <p className="provider-error" role="alert">{error}</p>}
          <button className="wide-primary" disabled={saving || !form.name.trim() || !form.baseUrl.trim() || !normalizeModelIds(form.models).length} onClick={() => void run(async () => {
            const models = normalizeModelIds(form.models);
            await window.c0dex.saveProvider({ ...form, models, defaultModel: selectedModelId(models, form.defaultModel, '') });
            const next = await window.c0dex.state(); onSaved(next);
            const saved = form.id ? next.preferences.providerProfiles.find(x => x.id === form.id) : next.preferences.providerProfiles.find(x => !profiles.some(old => old.id === x.id));
            setForm(edit(saved));
          })}>{saving ? t.savingProvider : t.saveProvider}</button>
          {selected && <div className="provider-actions"><button className="subtle-button" disabled={saving || current} onClick={() => void run(() => onSelect(selected.id))}><Check size={15}/>{current ? t.activeProvider : t.useProvider}</button><button className="text-danger" disabled={saving} onClick={() => setConfirmDelete(true)}><Trash2 size={15}/>{t.clearProvider}</button></div>}
          {confirmDelete && selected && <div className="provider-delete-confirm"><p>{t.deleteProviderHelp.replace('{name}', selected.name)}</p><button className="text-danger" disabled={saving} onClick={() => void run(async () => {
            await window.c0dex.deleteProvider(selected.id);
            const next = await window.c0dex.state(); onSaved(next);
            setForm(edit(next.preferences.providerProfiles.find(x => x.id === next.preferences.activeProviderId))); setConfirmDelete(false);
          })}>{t.remove}</button><button className="subtle-button" disabled={saving} onClick={() => setConfirmDelete(false)}>{t.cancel}</button></div>}
        </div>
      </div>
    </div>
  </div>;
}
