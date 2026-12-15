import { useEffect, useState } from 'react';
import { FolderOpen, HardDrive, LoaderCircle } from 'lucide-react';
import type { AppState } from '../shared/types';
import type { Texts } from './i18n';

export default function RuntimeHomeSettings({ state, t, onSaved }: { state: AppState | null; t: Texts; onSaved: (state: AppState) => void }) {
  const [directory, setDirectory] = useState('');
  const [copyData, setCopyData] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const errorText = (reason: unknown) => {
    const code = String(reason).match(/C0DEX_HOME_(\w+)/)?.[1] as keyof Texts['storageErrors'] | undefined;
    return code && t.storageErrors[code] ? t.storageErrors[code] : t.storageErrors.switchFailed;
  };
  useEffect(() => { setDirectory(state?.runtimeHome ?? ''); }, [state?.runtimeHome]);

  async function browse() {
    try { const selected = await window.c0dex.chooseRuntimeHome(); if (selected) { setDirectory(selected); setError(null); setSaved(false); } }
    catch (reason) { setError(errorText(reason)); }
  }
  async function save() {
    if (saving || !directory.trim()) return;
    setSaving(true); setError(null); setSaved(false);
    try { await window.c0dex.setRuntimeHome(directory, copyData); onSaved(await window.c0dex.state()); setSaved(true); }
    catch (reason) { setError(errorText(reason)); }
    finally { setSaving(false); }
  }
  return <div className="settings-group storage-settings">
    <h3><HardDrive size={18}/>{t.storageTitle}</h3><p>{t.storageHelp}</p>
    <label className="field-label">{t.storagePath}<div className="storage-path"><input aria-label={t.storagePath} value={directory} disabled={saving || !state} onChange={event => { setDirectory(event.target.value); setSaved(false); setError(null); }} placeholder="~/.c0dex"/><button className="subtle-button" disabled={saving || !state} onClick={() => void browse()}><FolderOpen size={14}/>{t.storageBrowse}</button></div></label>
    <div className="storage-default"><span>{t.storageDefault}: {state?.defaultRuntimeHome ?? '~/.c0dex'}</span><button className="subtle-button" disabled={saving || !state} onClick={() => { setDirectory(state?.defaultRuntimeHome ?? ''); setSaved(false); setError(null); }}>{t.storageReset}</button></div>
    <label className="storage-copy"><input type="checkbox" checked={copyData} disabled={saving} onChange={event => setCopyData(event.target.checked)}/>{t.storageCopy}</label><p>{t.storageCopyHelp}</p>
    <button className="primary-button" disabled={saving || !state || !directory.trim() || (directory.trim() === state.runtimeHome && !state.runtimeHomeError)} onClick={() => void save()}>{saving && <LoaderCircle size={14} className="spin"/>}{saving ? t.storageSaving : t.storageSave}</button>
    {(error || state?.runtimeHomeError) && <p className="storage-error" role="alert">{error ?? errorText(state?.runtimeHomeError)}</p>}{saved && <p className="storage-success" role="status">{t.storageSaved}</p>}
  </div>;
}
