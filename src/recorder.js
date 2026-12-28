// Microphone recorder: 16 kHz mono PCM, crash-safe (chunks saved while recording).
import { SR, float32ToInt16 } from "./audio.js";

export class Recorder {
  constructor({ onLevel, onChunk, settings }) {
    this.onLevel = onLevel; this.onChunk = onChunk; this.settings = settings;
    this.pending = []; this.pendingLen = 0; this.total = 0; this.paused = false;
  }

  async start() {
    const s = this.settings;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        noiseSuppression: s.noiseSuppression,
        echoCancellation: s.echoCancellation,
        autoGainControl: s.autoGain,
        sampleRate: { ideal: 48000 },
      },
    });
    // Let the browser resample to 16 kHz with proper anti-aliasing.
    try { this.ctx = new AudioContext({ sampleRate: SR, latencyHint: "interactive" }); }
    catch { this.ctx = new AudioContext(); }
    this.rate = this.ctx.sampleRate;
    await this.ctx.audioWorklet.addModule(new URL("recorder-worklet.js", document.baseURI).href);
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "recorder-processor");
    this.node.port.onmessage = (e) => this._onData(e.data);
    this.src.connect(this.node);
    // keep the graph alive without audible output
    const mute = this.ctx.createGain(); mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
    if (this.settings.keepScreenOn && "wakeLock" in navigator) {
      try { this.wake = await navigator.wakeLock.request("screen"); } catch {}
    }
    this._vis = () => {
      if (document.visibilityState === "visible" && this.settings.keepScreenOn && (!this.wake || this.wake.released)) this._reWake();
    };
    document.addEventListener("visibilitychange", this._vis);
  }

  async _reWake() { try { this.wake = await navigator.wakeLock.request("screen"); } catch {} }

  _onData({ samples, peak, rms }) {
    let data = samples;
    if (this.rate !== SR) data = downsample(samples, this.rate, SR);
    this.total += data.length;
    this.pending.push(data); this.pendingLen += data.length;
    this.onLevel?.(peak, rms, this.total / SR);
    if (this.pendingLen >= SR * 5) this.flush();
  }

  flush() {
    if (!this.pendingLen) return;
    const f = new Float32Array(this.pendingLen);
    let o = 0;
    for (const p of this.pending) { f.set(p, o); o += p.length; }
    this.pending = []; this.pendingLen = 0;
    this.onChunk?.(float32ToInt16(f));
  }

  pause() { this.paused = true; this.node?.port.postMessage("pause"); }
  resume() { this.paused = false; this.node?.port.postMessage("resume"); }

  async stop() {
    this.flush();
    this.src?.disconnect(); this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close();
    try { await this.wake?.release(); } catch {}
    document.removeEventListener("visibilitychange", this._vis);
    return this.total / SR;
  }
}

// Fallback (only if the browser refused a 16 kHz context): windowed-sinc-free averaging decimator.
function downsample(x, from, to) {
  const ratio = from / to, n = Math.floor(x.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio), b = Math.min(x.length, Math.floor((i + 1) * ratio));
    let s = 0; for (let j = a; j < b; j++) s += x[j];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}
