import { useEffect, useState } from 'react';
import { AudioLines, KeyRound, Mic, Volume2 } from 'lucide-react';
import type { AppState, SpeechServiceInput, VoiceSettingsInput } from '../shared/types';
import type { Texts } from './i18n';

const fromState = (value: AppState['preferences']['voice']): VoiceSettingsInput => ({
  asr: { ...value.asr, asrMode: value.asr.asrMode ?? (value.asr.model.startsWith('sherpa-onnx-streaming-') ? 'websocket-float32' : 'upload'), apiKey: '', clearApiKey: false },
  tts: { ...value.tts, apiKey: '', clearApiKey: false },
});

export default function VoiceSettings({ state, t, onSaved }: { state: AppState; t: Texts; onSaved: (state: AppState) => void }) {
  const [form, setForm] = useState(() => fromState(state.preferences.voice));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setForm(fromState(state.preferences.voice)); }, [state.preferences.voice]);

  function update(kind: 'asr' | 'tts', patch: Partial<SpeechServiceInput>) {
    setForm(current => ({ ...current, [kind]: { ...current[kind], ...patch } }));
  }

  async function save() {
    if (saving) return;
    setSaving(true); setError('');
    try {
      const result = await window.c0dex.saveVoiceSettings(form);
      onSaved(result); setForm(fromState(result.preferences.voice));
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setSaving(false); }
  }

  return <div className="settings-group voice-settings">
    <h3><AudioLines size={18}/>{t.voiceSettings}</h3>
    <p>{t.voiceHelp}</p>
    <div className="voice-service-grid">
      {(['asr', 'tts'] as const).map(kind => {
        const config = form[kind]; const saved = state.preferences.voice[kind]; const isAsr = kind === 'asr';
        return <section className="voice-service-card" key={kind}>
          <h4>{isAsr ? <Mic size={16}/> : <Volume2 size={16}/>} {isAsr ? t.asrSettings : t.ttsSettings}</h4>
          <p>{isAsr ? t.asrHelp : t.ttsHelp}</p>
          <label className="field-label">{t.speechApiAddress}<input disabled={saving} value={config.baseUrl} onChange={event => update(kind, { baseUrl: event.target.value })} placeholder="https://your-api.example/v1"/></label>
          <label className="field-label">{t.speechModel}<input disabled={saving} value={config.model} onChange={event => update(kind, { model: event.target.value, ...(isAsr && event.target.value.startsWith('sherpa-onnx-streaming-') ? { asrMode: 'websocket-float32' as const } : {}) })} placeholder={isAsr ? 'whisper-1' : 'edge-tts'}/></label>
          {isAsr && <label className="field-label">{t.asrConnection}<select disabled={saving} value={config.asrMode ?? 'upload'} onChange={event => update(kind, { asrMode: event.target.value as SpeechServiceInput['asrMode'] })}><option value="upload">{t.asrUpload}</option><option value="websocket-pcm16">{t.asrPcm16}</option><option value="websocket-float32">{t.asrSherpa}</option></select><small>{t.asrStreamHelp}</small></label>}
          {!isAsr && <label className="field-label">{t.ttsVoice}<input disabled={saving} value={config.voice} onChange={event => update(kind, { voice: event.target.value })} placeholder={config.model === 'edge-tts' ? 'zh-CN-YunxiNeural' : 'alloy'}/></label>}
          <label className="field-label"><span className="voice-key-label"><KeyRound size={13}/>{t.apiKey}</span><input type="password" autoComplete="new-password" disabled={saving} value={config.apiKey ?? ''} onChange={event => update(kind, { apiKey: event.target.value, clearApiKey: false })} placeholder={saved.hasApiKey ? t.keepApiKey : t.optionalApiKey}/></label>
          {saved.hasApiKey && <label className="provider-compat"><input type="checkbox" disabled={saving} checked={config.clearApiKey === true} onChange={event => update(kind, { clearApiKey: event.target.checked })}/><span>{t.removeApiKey}</span></label>}
        </section>;
      })}
    </div>
    {error && <p className="provider-error" role="alert">{error}</p>}
    <button className="wide-primary voice-save" disabled={saving} onClick={() => void save()}>{saving ? t.savingProvider : t.saveVoiceSettings}</button>
  </div>;
}
