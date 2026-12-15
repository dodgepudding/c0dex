import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Pencil, Trash2, X } from 'lucide-react';
import type { ThreadSummary } from '../shared/types';
import type { Texts } from './i18n';
import { threadTitle } from '../shared/thread-actions';

export default function ThreadActionDialog({ action, thread, t, onClose, onSubmit }: {
  action: 'rename' | 'delete'; thread: ThreadSummary; t: Texts;
  onClose: () => void; onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(threadTitle(thread));
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const input = dialog.current?.querySelector('input');
    if (input) { input.focus(); input.select(); }
    else dialog.current?.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="modal-scrim" onMouseDown={event => { if (!saving && event.target === event.currentTarget) onClose(); }}>
    <form ref={dialog} className="small-modal thread-action-dialog" role="dialog" aria-modal="true" aria-labelledby="thread-action-title" onKeyDown={event => {
      if (event.key === 'Escape' && !saving) { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') {
        const controls = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? [])];
        const first = controls[0]; const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }} onSubmit={event => {
      event.preventDefault(); if (saving || (action === 'rename' && !name.trim())) return;
      setSaving(true); void onSubmit(name.trim()).catch(() => {}).finally(() => setSaving(false));
    }}>
      <button type="button" className="close-modal" disabled={saving} aria-label={t.cancel} onClick={onClose}><X size={18}/></button>
      <div className="modal-icon">{action === 'rename' ? <Pencil size={22}/> : <Trash2 size={22}/>}</div>
      <h2 id="thread-action-title">{action === 'rename' ? t.renameChat : t.deleteChatTitle}</h2>
      {action === 'rename' ? <label className="field-label">{t.chatName}<input value={name} maxLength={200} disabled={saving} required onChange={event => setName(event.target.value.replace(/[\r\n]/g, ' '))}/></label> : <p>{t.deleteChatHelp.replace('{name}', threadTitle(thread))}</p>}
      <div className="modal-actions"><button type="button" data-cancel className="subtle-button" disabled={saving} onClick={onClose}>{t.cancel}</button><button className={action === 'delete' ? 'primary-button thread-delete-confirm' : 'primary-button'} type="submit" disabled={saving || (action === 'rename' && !name.trim())}>{saving && <LoaderCircle size={14} className="spin"/>}{action === 'rename' ? t.save : t.deleteChat}</button></div>
    </form>
  </div>;
}
