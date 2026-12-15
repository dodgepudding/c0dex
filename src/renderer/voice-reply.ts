export interface VoiceAudio { data: string; mimeType: string }
export interface VoicePlayback { done: Promise<void>; stop(): void }

function speakable(text: string): string {
  return text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(?:https?:\/\/|data:)[^\s]+/g, '').replace(/[*_`#>|]/g, '').trim();
}

/** Emits complete sentences early; code blocks are kept out of speech. */
export class SpeechSentences {
  private buffer = '';
  private ready = '';
  private fence = '';
  push(delta: string, final = false): string[] {
    this.buffer += delta;
    const output: string[] = [];
    while (this.buffer) {
      const marker = this.buffer.match(/^[ \t]*(```|~~~)/)?.[1];
      if (this.fence || marker) {
        const end = this.buffer.indexOf('\n');
        if (end < 0 && !final) break;
        this.buffer = end < 0 ? '' : this.buffer.slice(end + 1);
        if (marker) this.fence = this.fence === marker ? '' : this.fence || marker;
        continue;
      }
      const boundary = /[。！？!?]\s*|\.(?=\s|$)|\n/.exec(this.buffer);
      let end = boundary ? boundary.index + boundary[0].length : 0;
      if (!end && this.buffer.length > 240) {
        const space = this.buffer.lastIndexOf(' ', 240);
        end = space > 120 ? space + 1 : 240;
      }
      if (!end && final) end = this.buffer.length;
      if (!end) break;
      this.ready += speakable(this.buffer.slice(0, end)) + ' ';
      this.buffer = this.buffer.slice(end);
      if (this.ready.trim().length >= 8) { output.push(this.ready.trim()); this.ready = ''; }
    }
    if (final && this.ready.trim()) { output.push(this.ready.trim()); this.ready = ''; }
    return output;
  }
}

/** Serial playback with one synthesis chain, allowing next audio to load while playing. */
export class VoiceReplyQueue {
  private generation = 0;
  private sentences = new SpeechSentences();
  private synthesis: Promise<VoiceAudio | null> = Promise.resolve(null);
  private playback: Promise<void> = Promise.resolve();
  private player: VoicePlayback | null = null;
  private pending = 0;
  private failed = false;

  constructor(private dependencies: {
    synthesize(text: string): Promise<VoiceAudio>;
    play(audio: VoiceAudio): VoicePlayback;
    active(value: boolean): void;
    error(reason: unknown): void;
  }) {}

  begin(): void { this.cancel(); }
  append(delta: string): void { for (const text of this.sentences.push(delta)) this.enqueue(text); }
  finish(): void { for (const text of this.sentences.push('', true)) this.enqueue(text); }
  cancel(): void {
    this.generation++;
    this.player?.stop(); this.player = null;
    this.pending = 0; this.failed = false; this.sentences = new SpeechSentences();
    this.synthesis = Promise.resolve(null); this.playback = Promise.resolve();
    this.dependencies.active(false);
  }

  private enqueue(text: string): void {
    if (this.failed || !text.trim()) return;
    const generation = this.generation;
    this.pending++; this.dependencies.active(true);
    const audio = this.synthesis = this.synthesis.then(async () => {
      if (generation !== this.generation || this.failed) return null;
      try { return await this.dependencies.synthesize(text); }
      catch (reason) { if (generation === this.generation) { this.failed = true; this.dependencies.error(reason); } return null; }
    });
    this.playback = this.playback.then(async () => {
      const result = await audio;
      if (!result || generation !== this.generation || this.failed) return;
      const player = this.dependencies.play(result);
      this.player = player;
      await player.done;
      if (this.player === player) this.player = null;
    }).catch(reason => {
      if (generation === this.generation) { this.failed = true; this.dependencies.error(reason); }
    }).finally(() => {
      if (generation !== this.generation) return;
      this.pending--;
      if (!this.pending) this.dependencies.active(false);
    });
  }
}

export function playVoiceAudio(audio: VoiceAudio): VoicePlayback {
  const player = new Audio(`data:${audio.mimeType};base64,${audio.data}`);
  let stopped = false;
  let resolveDone: () => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    player.onended = () => resolve();
    player.onerror = () => reject(new Error('Voice audio playback failed'));
    void player.play().catch(reason => { if (!stopped) reject(reason); });
  });
  return { done, stop() { stopped = true; player.pause(); player.onended = null; player.onerror = null; player.removeAttribute('src'); player.load(); resolveDone!(); } };
}
