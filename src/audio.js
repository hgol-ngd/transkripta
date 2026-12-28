// Audio helpers (work in window and worker).
export const SR = 16000;

export function int16ToFloat32(i16) {
  const f = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768;
  return f;
}

export function float32ToInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return out;
}

// 2nd-order Butterworth high-pass (removes rumble / handling noise) + gain normalisation.
export function preprocess(x, sr = SR, cutoff = 80) {
  const y = new Float32Array(x.length);
  const w0 = (2 * Math.PI * cutoff) / sr, cos = Math.cos(w0), alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = b0;
  const a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  // normalise using the 99.9th percentile of |y| so single clicks don't dominate
  const step = Math.max(1, Math.floor(y.length / 200000));
  const sample = [];
  for (let i = 0; i < y.length; i += step) sample.push(Math.abs(y[i]));
  sample.sort((a, b) => a - b);
  const ref = sample[Math.floor(sample.length * 0.999)] || 1;
  const gain = Math.min(20, 0.9 / Math.max(ref, 1e-4));
  for (let i = 0; i < y.length; i++) y[i] = Math.max(-1, Math.min(1, y[i] * gain));
  return y;
}

export function encodeWav(i16, sr = SR) {
  const buf = new ArrayBuffer(44 + i16.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + i16.length * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, i16.length * 2, true);
  new Int16Array(buf, 44).set(i16);
  return new Blob([buf], { type: "audio/wav" });
}

// Decode any audio file (mp3, m4a, wav, ogg...) to 16 kHz mono Float32 (window only).
export async function decodeFileTo16k(file) {
  const ab = await file.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await ctx.decodeAudioData(ab);
  ctx.close();
  const len = Math.ceil(decoded.duration * SR);
  const off = new OfflineAudioContext(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return rendered.getChannelData(0);
}

export function fmtTime(sec) {
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  const mm = String(m).padStart(h ? 2 : 1, "0"), ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
