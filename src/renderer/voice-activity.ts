/** Conservative energy gate for hands-free utterance boundaries, using audio time. */
export class VoiceActivity {
  private noise = 0.002;
  private voiced = 0;
  private silence = 0;
  private duration = 0;
  private active = false;
  private ended = false;
  private waiting = 0;

  constructor(private onEnd: () => void, private onIdle?: () => void) {}

  push(samples: Float32Array, sampleRate = 16000): void {
    if (this.ended || !samples.length) return;
    const elapsed = samples.length / sampleRate * 1000;
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const rms = Math.sqrt(energy / samples.length);
    const speaking = rms > Math.max(0.012, this.noise * 3);
    if (!this.active) {
      this.waiting += elapsed;
      if (speaking) this.voiced += elapsed;
      else { this.voiced = Math.max(0, this.voiced - elapsed * 2); this.noise = this.noise * 0.95 + Math.min(rms, 0.01) * 0.05; }
      if (this.voiced >= 250) { this.active = true; this.duration = this.voiced; }
      else if (this.onIdle && this.waiting >= 60000) { this.ended = true; this.onIdle(); }
      return;
    }
    this.duration += elapsed;
    this.silence = speaking ? 0 : this.silence + elapsed;
    if (this.silence >= 800 || this.duration >= 30000) {
      this.ended = true;
      this.onEnd();
    }
  }
}
