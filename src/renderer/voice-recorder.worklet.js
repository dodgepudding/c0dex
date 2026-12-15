// Browser audio input is resampled continuously to 16 kHz mono.
class VoiceRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.remaining = this.ratio;
    this.sum = 0;
    this.weight = 0;
    this.frame = new Float32Array(1600);
    this.offset = 0;
    this.port.onmessage = event => {
      if (event.data === 'flush') {
        if (this.weight > 0) this.append(this.sum / this.weight);
        this.send();
        this.port.postMessage({ type: 'flushed' });
      }
    };
  }
  append(value) {
    this.frame[this.offset++] = value;
    if (this.offset === this.frame.length) this.send();
  }
  send() {
    if (!this.offset) return;
    const samples = this.frame.slice(0, this.offset).buffer;
    this.port.postMessage({ type: 'samples', samples }, [samples]);
    this.offset = 0;
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let index = 0; index < channels[0].length; index++) {
      let sample = 0;
      for (const channel of channels) sample += channel[index] || 0;
      sample /= channels.length;
      let available = 1;
      while (available > 1e-8) {
        const take = Math.min(available, this.remaining);
        this.sum += sample * take;
        this.weight += take;
        available -= take;
        this.remaining -= take;
        if (this.remaining < 1e-8) {
          this.append(this.sum / this.weight);
          this.sum = 0; this.weight = 0; this.remaining = this.ratio;
        }
      }
    }
    return true;
  }
}
registerProcessor('c0dex-voice-recorder', VoiceRecorderProcessor);
