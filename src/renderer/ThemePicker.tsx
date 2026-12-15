import type { CSSProperties } from 'react';
import { Check, Palette } from 'lucide-react';
import { THEMES, themeVariables, type ThemeId } from '../shared/themes';
import type { Texts } from './i18n';

export default function ThemePicker({ selected, saving, onSelect, t }: { selected: ThemeId; saving: boolean; onSelect: (id: ThemeId) => void; t: Texts }) {
  return <div className="settings-group theme-settings">
    <div className="theme-heading"><h3><Palette size={18}/>{t.appearance}</h3><span role="status">{saving ? t.themeSaving : t.themeSaved}</span></div>
    <p>{t.themeHelp}</p>
    <div className="theme-grid" role="radiogroup" aria-label={t.appearance}>
      {THEMES.map(theme => <label className={`theme-card ${selected === theme.id ? 'selected' : ''}`} key={theme.id}>
        <input type="radio" name="theme" value={theme.id} checked={selected === theme.id} disabled={saving} onChange={() => onSelect(theme.id)} aria-label={`${t.themeNames[theme.id]} · ${theme.mode === 'dark' ? t.themeDark : t.themeLight}`}/>
        <span className="theme-preview" aria-hidden="true" style={themeVariables(theme) as CSSProperties}>
          <span className="preview-sidebar"><i/><i/><i/></span>
          <span className="preview-main"><span className="preview-topbar"/><span className="preview-bubble"/><span className="preview-reply"/><span className="preview-composer"><i/></span></span>
        </span>
        <span className="theme-card-label"><span><strong>{t.themeNames[theme.id]}</strong><small>{theme.mode === 'dark' ? t.themeDark : t.themeLight}</small></span><span className="theme-check">{selected === theme.id && <Check size={14}/>}</span></span>
      </label>)}
    </div>
  </div>;
}
