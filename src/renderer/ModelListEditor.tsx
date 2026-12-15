import { useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Texts } from './i18n';
import { normalizeModelIds, selectedModelId, splitModelIds } from '../shared/model-settings';

export default function ModelListEditor({ ids, defaultModel, disabled, onChange, t }: {
  ids: string[]; defaultModel: string; disabled: boolean; t: Texts;
  onChange: (ids: string[], defaultModel: string) => void;
}) {
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const models = normalizeModelIds(ids);
  const selectedDefault = selectedModelId(models, defaultModel, '');
  function update(next: string[]) { onChange(next, selectedModelId(next, defaultModel, '')); }
  function add() {
    const empty = ids.findIndex(id => !id.trim());
    if (empty >= 0) { inputs.current[empty]?.focus(); return; }
    update([...ids, '']);
    requestAnimationFrame(() => inputs.current[ids.length]?.focus());
  }
  return <div className="model-list-editor">
    <div className="field-label">{t.modelIds}<small>{t.multipleModelsHelp}</small></div>
    {ids.map((id,index) => <div className="model-id-row" key={index}>
      <input ref={element => {inputs.current[index]=element;}} aria-label={`${t.modelIds} ${index+1}`} placeholder="model-id" maxLength={100} disabled={disabled} value={id} onChange={event => {
        const next=ids.map((value,i)=>i===index?event.target.value:value);
        onChange(next,selectedModelId(next,id.trim()===selectedDefault?event.target.value.trim():defaultModel,''));
      }} onPaste={event => {
        const pasted = splitModelIds(event.clipboardData.getData('text'));
        if (pasted.length > 1) { event.preventDefault();update([...ids.slice(0,index),...pasted,...ids.slice(index+1)].slice(0,50)); }
      }}/>
      <button type="button" className="icon-button" aria-label={`${t.removeModel} ${id || index+1}`} title={t.removeModel} disabled={disabled || ids.length===1} onClick={()=>update(ids.filter((_,i)=>i!==index))}><Trash2 size={16}/></button>
    </div>)}
    <button type="button" className="subtle-button" disabled={disabled || ids.length>=50} onClick={add}><Plus size={15}/>{t.addModel}</button>
    <label className="field-label">{t.defaultModel}<select aria-label={t.defaultModel} disabled={disabled || !models.length} value={selectedDefault} onChange={event=>onChange(ids,event.target.value)}>
      {!models.length && <option value="" disabled>{t.addModelFirst}</option>}
      {models.map(id=><option key={id} value={id}>{id}</option>)}
    </select><small>{t.defaultModelHelp}</small></label>
  </div>;
}
