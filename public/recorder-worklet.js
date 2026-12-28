// Collects mic samples and posts them in ~100 ms blocks, plus a level value.
class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = [];
    this.len = 0;
    this.paused = false;
    this.port.onmessage = (e) => { if (e.data === "pause") this.paused = true; if (e.data === "resume") this.paused = false; };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && !this.paused) {
      this.buf.push(new Float32Array(ch));
      this.len += ch.length;
      if (this.len >= sampleRate / 10) {
        const out = new Float32Array(this.len);
        let o = 0, peak = 0, sum = 0;
        for (const b of this.buf) { out.set(b, o); o += b.length; }
        for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; sum += out[i] * out[i]; }
        this.port.postMessage({ samples: out, peak, rms: Math.sqrt(sum / out.length) }, [out.buffer]);
        this.buf = []; this.len = 0;
      }
    }
    return true;
  }
}
registerProcessor("recorder-processor", RecorderProcessor);
