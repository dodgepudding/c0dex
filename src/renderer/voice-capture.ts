import type { AsrMode } from '../shared/types';
import workletUrl from './voice-recorder.worklet.js?url&no-inline';
import { VoiceActivity } from './voice-activity';

export interface VoiceCapture { finish(): Promise<string>; cancel(): Promise<void> }

export async function startVoiceCapture(mode: AsrMode, onTranscript: (text: string) => void, onError: (reason: unknown) => void, onSpeechEnd?: () => void, onIdle?: () => void): Promise<VoiceCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const stopTracks = () => stream.getTracks().forEach(track => track.stop());
  const activity = onSpeechEnd ? new VoiceActivity(() => queueMicrotask(onSpeechEnd), onIdle ? () => queueMicrotask(onIdle) : undefined) : null;
  if (mode === 'upload') {
    let context: AudioContext | undefined; let source: MediaStreamAudioSourceNode | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stopMonitor = () => { clearInterval(timer); source?.disconnect(); if (context && context.state !== 'closed') void context.close().catch(() => {}); };
    try {
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = []; let canceled = false; let ending = false;
      let rejectStop: ((reason: Error) => void) | undefined;
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      const cancel = async () => {
        canceled = true; rejectStop?.(new Error('Speech recording was canceled'));
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
        stopTracks(); stopMonitor();
      };
      recorder.onerror = () => { const error = new Error('Microphone recording failed'); rejectStop?.(error); if (!ending) onError(error); void cancel(); };
      recorder.start();
      if (activity) {
        context = new AudioContext();
        source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = Math.min(32768, 2 ** Math.ceil(Math.log2(context.sampleRate / 10)));
        source.connect(analyser); await context.resume();
        const samples = new Float32Array(analyser.fftSize);
        const rate = context.sampleRate;
        timer = setInterval(() => {
          if (canceled || ending) return;
          analyser.getFloatTimeDomainData(samples);
          activity.push(samples.subarray(Math.max(0, samples.length - Math.round(rate / 10))), rate);
        }, 100);
      }
      return {
        cancel,
        async finish() {
          if (ending || canceled) throw new Error('Speech recording is no longer active');
          ending = true; stopMonitor();
          const blob = await new Promise<Blob>((resolve, reject) => {
            rejectStop = reject;
            recorder.onstop = () => { stopTracks(); resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })); };
            recorder.stop();
          });
          try { return await window.c0dex.recognizeSpeech(await blob.arrayBuffer(), blob.type); }
          finally { stopTracks(); chunks.length = 0; }
        },
      };
    } catch (reason) { stopTracks(); stopMonitor(); throw reason; }
  }

  let id: string | null = null; let context: AudioContext | null = null; let source: MediaStreamAudioSourceNode | null = null;
  let node: AudioWorkletNode | null = null; let mute: GainNode | null = null;
  let offTranscript: (() => void) | undefined; let canceled = false; let ending = false;
  let resolveFlush: (() => void) | undefined;
  const cleanup = async (cancelRemote: boolean) => {
    stopTracks(); source?.disconnect(); node?.disconnect(); mute?.disconnect(); offTranscript?.();
    if (context && context.state !== 'closed') await context.close();
    if (id && cancelRemote) await window.c0dex.cancelSpeechStream(id).catch(() => {});
  };
  try {
    id = await window.c0dex.startSpeechStream();
    offTranscript = window.c0dex.onSpeechTranscript(event => {
      if (event.sessionId !== id || canceled) return;
      if (event.error) {
        canceled = true;
        if (!ending) onError(new Error(event.error));
        void cleanup(true);
      } else onTranscript(event.text);
    });
    try { context = new AudioContext({ sampleRate: 16000 }); } catch { context = new AudioContext(); }
    await context.audioWorklet.addModule(workletUrl);
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, 'c0dex-voice-recorder');
    mute = context.createGain(); mute.gain.value = 0;
    node.port.onmessage = event => {
      if (event.data.type === 'samples' && !canceled && id) {
        window.c0dex.writeSpeechStream(id, event.data.samples);
        if (!ending) activity?.push(new Float32Array(event.data.samples));
      }
      if (event.data.type === 'flushed') resolveFlush?.();
    };
    node.onprocessorerror = () => { canceled = true; if (!ending) onError(new Error('Microphone audio processing failed')); void cleanup(true); };
    source.connect(node); node.connect(mute); mute.connect(context.destination);
    await context.resume();
    if (canceled) throw new Error('Speech recording could not start');
    return {
      async cancel() { canceled = true; await cleanup(true); },
      async finish() {
        if (ending || canceled || !id || !node) throw new Error('Speech recording is no longer active');
        ending = true; source?.disconnect(); stopTracks();
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => reject(new Error('Microphone audio processing timed out')), 1000);
            resolveFlush = () => { window.clearTimeout(timeout); resolve(); };
            node!.port.postMessage('flush');
          });
          return await window.c0dex.finishSpeechStream(id);
        } finally { canceled = true; await cleanup(true); }
      },
    };
  } catch (reason) { canceled = true; await cleanup(true); throw reason; }
}
