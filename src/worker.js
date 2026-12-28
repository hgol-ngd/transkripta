// All heavy lifting (models) happens here, off the UI thread.
import {
  env,
  pipeline,
  AutoProcessor,
  AutoModel,
  AutoModelForAudioFrameClassification,
} from "@huggingface/transformers";
import { ASR_MODELS, SEG_MODEL, EMB_MODEL, LLM_MODELS } from "./models.js";
import { SR, preprocess } from "./audio.js";
import { cleanWindowSegments, joinAcrossWindows, assignSpeakers, buildTurns, normalize } from "./diarize.js";
import { cleanTranscript, acceptCorrection } from "./textclean.js";
import { nameSpeakersFromIntros } from "./names.js";

env.allowLocalModels = false;
// Ship the ONNX runtime with the app (no CDN, works offline)
if (!import.meta.env?.VITE_ORT_CDN && !(typeof process !== "undefined" && process.versions?.node) && env.backends?.onnx?.wasm) {
  const ortBase = new URL("../ort/", import.meta.url).href;
  env.backends.onnx.wasm.wasmPaths = {
    mjs: ortBase + "ort-wasm-simd-threaded.asyncify.mjs",
    wasm: ortBase + "ort-wasm-simd-threaded.asyncify.wasm",
  };
}
env.useBrowserCache = typeof caches !== "undefined";

const IS_NODE = typeof process !== "undefined" && !!process.versions?.node;
const CPU = IS_NODE ? "cpu" : "wasm";
let device = null; // 'webgpu' | 'wasm'
let hasF16 = false;
const cache = new Map(); // key -> loaded model objects
let cancelled = false;

const post = (msg) => self.postMessage(msg);

async function detectDevice() {
  if (device) return device;
  try {
    if (self.navigator?.gpu) {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        device = "webgpu";
        hasF16 = adapter.features.has("shader-f16");
        return device;
      }
    }
  } catch (e) { /* fall through */ }
  device = "wasm";
  return device;
}

// Aggregated download progress per model
function progressCb(label) {
  const files = new Map();
  return (p) => {
    if (p.status === "progress" && p.total) {
      files.set(p.file, { loaded: p.loaded, total: p.total });
      let l = 0, t = 0;
      for (const f of files.values()) { l += f.loaded; t += f.total; }
      post({ type: "download", label, loaded: l, total: t });
    } else if (p.status === "ready") {
      post({ type: "download", label, done: true });
    }
  };
}

function pickDtype(spec) {
  const d = spec[device] ?? spec.wasm;
  if (device === "webgpu" && !hasF16) {
    // no fp16 shader support -> avoid fp16 weights
    if (d === "fp16") return "fp32";
    if (d === "q4f16") return "q4";
    if (typeof d === "object") {
      const o = { ...d };
      for (const k in o) { if (o[k] === "fp16") o[k] = "fp32"; if (o[k] === "q4f16") o[k] = "q4"; }
      return o;
    }
  }
  return d;
}

async function getSeg() {
  if (cache.has("seg")) return cache.get("seg");
  const cb = progressCb("Sprechererkennung (Segmentierung)");
  const processor = await AutoProcessor.from_pretrained(SEG_MODEL.id, { progress_callback: cb });
  const model = await AutoModelForAudioFrameClassification.from_pretrained(SEG_MODEL.id, {
    device: CPU, dtype: SEG_MODEL.dtype, progress_callback: cb,
  });
  const v = { processor, model };
  cache.set("seg", v);
  return v;
}

async function getEmb() {
  if (cache.has("emb")) return cache.get("emb");
  const cb = progressCb("Sprechererkennung (Stimmabdruck)");
  const processor = await AutoProcessor.from_pretrained(EMB_MODEL.id, { progress_callback: cb });
  const model = await AutoModel.from_pretrained(EMB_MODEL.id, {
    device: CPU, dtype: EMB_MODEL.dtype, progress_callback: cb,
  });
  const v = { processor, model };
  cache.set("emb", v);
  return v;
}

async function getAsr(key) {
  await detectDevice();
  if (!ASR_MODELS[key] || ASR_MODELS[key].auto) key = device === "webgpu" ? "turbo" : "small";
  const spec = ASR_MODELS[key];
  const ck = "asr:" + spec.id;
  if (cache.has(ck)) return cache.get(ck);
  // free other ASR models (memory on phones is tight)
  for (const [k, v] of cache) if (k.startsWith("asr:")) { await v.dispose?.(); cache.delete(k); }
  await detectDevice();
  const dev = device === "webgpu" ? "webgpu" : CPU;
  const asr = await pipeline("automatic-speech-recognition", spec.id, {
    device: dev, dtype: pickDtype(spec.dtype), progress_callback: progressCb(spec.label),
  });
  cache.set(ck, asr);
  return asr;
}

async function getLlm(key) {
  const spec = LLM_MODELS[key];
  if (!spec || !spec.id) return null;
  const ck = "llm:" + spec.id;
  if (cache.has(ck)) return { gen: cache.get(ck), spec };
  for (const [k, v] of cache) if (k.startsWith("llm:")) { await v.dispose?.(); cache.delete(k); }
  await detectDevice();
  const gen = await pipeline("text-generation", spec.id, {
    device: device === "webgpu" ? "webgpu" : CPU, dtype: pickDtype(spec.dtype), progress_callback: progressCb(spec.label),
  });
  cache.set(ck, gen);
  return { gen, spec };
}

async function embed(audio, start, end) {
  const { processor, model } = await getEmb();
  // use at most 8 s from the middle of the segment
  let s = start, e = end;
  if (e - s > 8) { const mid = (s + e) / 2; s = mid - 4; e = mid + 4; }
  const slice = audio.subarray(Math.floor(s * SR), Math.floor(e * SR));
  const inputs = await processor(slice);
  const out = await model(inputs);
  const t = out.embeddings ?? out.last_hidden_state ?? Object.values(out)[0];
  return normalize(t.data);
}

// ---------- Diarization ----------
async function diarize(audio, opts) {
  const { processor, model } = await getSeg();
  const win = 10 * SR;
  const nWin = Math.ceil(audio.length / win);
  let segments = [];
  for (let w = 0; w < nWin; w++) {
    if (cancelled) throw new Error("Abgebrochen");
    const chunk = audio.subarray(w * win, Math.min(audio.length, (w + 1) * win));
    if (chunk.length < SR * 0.5) continue;
    const inputs = await processor(chunk);
    const { logits } = await model(inputs);
    const raw = processor.post_process_speaker_diarization(logits, chunk.length)[0];
    for (const s of cleanWindowSegments(raw, w * 10)) segments.push({ ...s, window: w });
    post({ type: "progress", stage: "segment", value: (w + 1) / nWin, text: "Sprachabschnitte finden" });
  }
  segments = joinAcrossWindows(segments, 10);
  // Voice fingerprints
  for (let i = 0; i < segments.length; i++) {
    if (cancelled) throw new Error("Abgebrochen");
    const s = segments[i];
    if (s.end - s.start >= 0.8 && !s.overlap) s.emb = await embed(audio, s.start, s.end);
    else if (s.end - s.start >= 1.5) s.emb = await embed(audio, s.start, s.end);
    post({ type: "progress", stage: "embed", value: (i + 1) / segments.length, text: "Stimmen unterscheiden" });
  }
  const profiles = (opts.profiles || []).map((p) => ({ name: p.name, emb: new Float32Array(p.emb) }));
  return assignSpeakers(segments, {
    threshold: opts.sensitivity ?? 0.5,
    numClusters: opts.numSpeakers || 0,
    profiles: opts.useProfiles ? profiles : [],
  });
}

// ---------- Transcription ----------
async function transcribe(audio, turns, opts) {
  const asr = await getAsr(opts.asr);
  const out = [];
  for (let i = 0; i < turns.length; i++) {
    if (cancelled) throw new Error("Abgebrochen");
    const t = turns[i];
    const dur = t.end - t.start;
    let text = "";
    if (dur >= 0.35) {
      const s = Math.max(0, Math.floor((t.start - 0.2) * SR));
      const e = Math.min(audio.length, Math.ceil((t.end + 0.25) * SR));
      const slice = audio.slice(s, e);
      const res = await asr(slice, {
        language: opts.language === "auto" ? null : opts.language,
        task: "transcribe",
        chunk_length_s: dur > 28 ? 30 : 0,
        stride_length_s: dur > 28 ? 5 : undefined,
        no_repeat_ngram_size: 0,
      });
      text = cleanTranscript(res.text, { isShort: dur < 1.5 });
    }
    const turn = { ...t, text, raw: text };
    out.push(turn);
    post({ type: "partial", index: i, turn });
    post({ type: "progress", stage: "asr", value: (i + 1) / turns.length, text: "Sprache in Text umwandeln" });
  }
  return out.filter((t) => t.text);
}

// ---------- LLM ----------
function stripThink(s) {
  return s.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^<think>[\s\S]*$/g, "").trim();
}

async function chat(llm, system, user, maxTokens = 512) {
  const { gen, spec } = llm;
  const messages = [
    { role: "system", content: system },
    { role: "user", content: spec.thinking ? user + " /no_think" : user },
  ];
  const out = await gen(messages, {
    max_new_tokens: maxTokens, do_sample: false, repetition_penalty: 1.05,
    tokenizer_encode_kwargs: spec.thinking ? { enable_thinking: false } : undefined,
  });
  const content = out[0].generated_text.at(-1).content;
  return stripThink(content);
}

const POLISH_SYSTEM =
  "Du korrigierst automatisch erkannte Sprachtranskripte. Korrigiere nur offensichtliche Erkennungsfehler, " +
  "Rechtschreibung, Groß-/Kleinschreibung und Zeichensetzung. Ändere weder Inhalt, Wortwahl noch Stil, " +
  "fasse nichts zusammen, lasse kein Wort weg und füge nichts hinzu. Namen und Vorstellungen wie 'ich bin Anna' bleiben unverändert. " +
  "Gib immer den vollständigen Text zurück. Füllwörter wie 'äh' darfst du entfernen. " +
  "Antworte ausschließlich mit dem korrigierten Text, ohne Erklärung, ohne Anführungszeichen.";

async function polishTurns(turns, opts) {
  const llm = await getLlm(opts.llm);
  if (!llm) return turns;
  for (let i = 0; i < turns.length; i++) {
    if (cancelled) throw new Error("Abgebrochen");
    const t = turns[i];
    const src = t.raw || t.text;
    if (src.split(/\s+/).length >= 3) {
      try {
        const res = await chat(llm, POLISH_SYSTEM, `Text:\n${src}`, Math.min(1024, Math.ceil(src.length / 2) + 64));
        const cleaned = res.replace(/^(korrigierter text|text)\s*:\s*/i, "").replace(/^["„]|["“]$/g, "").trim();
        if (cleaned && acceptCorrection(src, cleaned)) t.text = cleaned;
      } catch (e) { /* keep raw */ }
    }
    post({ type: "polished", index: i, text: t.text });
    post({ type: "progress", stage: "llm", value: (i + 1) / turns.length, text: "Text mit lokalem LLM glätten" });
  }
  return turns;
}

async function llmNames(turns, speakers, opts) {
  const llm = await getLlm(opts.llm);
  if (!llm) return;
  for (const sp of speakers) {
    if (sp.name) continue;
    const first = turns.filter((t) => t.speaker === sp.id).slice(0, 3).map((t) => t.text).join(" ").slice(0, 600);
    if (!first) continue;
    try {
      const res = await chat(
        llm,
        "Du findest heraus, ob sich eine Person in einem Gesprächsausschnitt selbst mit ihrem Namen vorstellt. " +
          "Antworte nur mit dem Vornamen (oder Vor- und Nachnamen), den die Person für sich selbst nennt. " +
          "Wenn sie sich nicht selbst vorstellt, antworte genau mit: KEIN",
        first, 16);
      const name = res.split("\n")[0].replace(/[^A-Za-zÄÖÜäöüß \-]/g, "").trim();
      if (name && !/^kein/i.test(name) && name.length < 40 && first.toLowerCase().includes(name.split(" ")[0].toLowerCase())) {
        if (!speakers.some((o) => o.name && o.name.toLowerCase() === name.toLowerCase())) {
          sp.name = name; sp.nameSource = "llm";
        }
      }
    } catch (e) { /* ignore */ }
  }
}

async function summarize(text, opts) {
  const llm = await getLlm(opts.llm);
  if (!llm) throw new Error("Kein LLM ausgewählt");
  const parts = [];
  const chunkLen = 3500;
  for (let i = 0; i < text.length; i += chunkLen) parts.push(text.slice(i, i + chunkLen));
  const notes = [];
  for (let i = 0; i < parts.length; i++) {
    post({ type: "progress", stage: "summary", value: i / parts.length, text: "Zusammenfassung erstellen" });
    notes.push(await chat(llm,
      "Fasse das folgende Gesprächstranskript sachlich auf Deutsch zusammen. Nenne wichtige Aussagen mit dem Namen der Person, " +
        "Entscheidungen und offene Aufgaben als kurze Stichpunkte.",
      parts[i], 400));
  }
  let summary = notes.join("\n");
  if (notes.length > 1) {
    summary = await chat(llm,
      "Fasse diese Teil-Zusammenfassungen eines Gesprächs zu einer übersichtlichen Gesamtzusammenfassung mit Stichpunkten zusammen: " +
        "Kernpunkte, Entscheidungen, Aufgaben (wer macht was).",
      summary.slice(0, 6000), 500);
  }
  post({ type: "progress", stage: "summary", value: 1, text: "Zusammenfassung erstellen" });
  return summary;
}

// ---------- Main entry ----------
async function processRecording(audio, opts) {
  await detectDevice();
  post({ type: "device", device, hasF16 });
  const clean = preprocess(audio);
  post({ type: "progress", stage: "prep", value: 1, text: "Audio aufbereiten" });

  const { segments, speakers } = await diarize(clean, opts);
  const turns = buildTurns(segments);
  post({ type: "speakers", speakers: speakers.map(stripCentroid) });

  const texts = await transcribe(clean, turns, opts);

  if (opts.autoNameFromIntro) nameSpeakersFromIntros(texts, speakers);
  if (opts.llm && opts.llm !== "off") {
    if (opts.autoNameFromIntro && speakers.some((s) => !s.name)) await llmNames(texts, speakers, opts);
    if (opts.polish) await polishTurns(texts, opts);
  }
  return {
    turns: texts.map(({ speaker, start, end, text, raw }) => ({ speaker, start, end, text, raw })),
    speakers: speakers.map((s) => ({ ...s, centroid: s.centroid ? Array.from(s.centroid) : null })),
    device,
  };
}

function stripCentroid(s) { const { centroid, ...rest } = s; return rest; }

self.onmessage = async (e) => {
  const msg = e.data;
  cancelled = false;
  if (msg.options?.modelHost) env.remoteHost = msg.options.modelHost;
  try {
    if (msg.type === "process") {
      const result = await processRecording(msg.audio, msg.options);
      post({ type: "result", result });
    } else if (msg.type === "polish") {
      const turns = await polishTurns(msg.turns, msg.options);
      post({ type: "polishDone", turns });
    } else if (msg.type === "summary") {
      const summary = await summarize(msg.text, msg.options);
      post({ type: "summaryDone", summary });
    } else if (msg.type === "preload") {
      await detectDevice();
      post({ type: "device", device, hasF16 });
      await getSeg(); await getEmb(); await getAsr(msg.options.asr);
      if (msg.options.llm && msg.options.llm !== "off") await getLlm(msg.options.llm);
      post({ type: "preloadDone" });
    } else if (msg.type === "device") {
      await detectDevice();
      post({ type: "device", device, hasF16 });
    } else if (msg.type === "cancel") {
      cancelled = true;
    }
  } catch (err) {
    console.error(err);
    let message = String(err?.message || err);
    if (/fetch|network|load failed/i.test(message)) message = "Modelle konnten nicht geladen werden. Beim ersten Mal braucht die App Internet (am besten WLAN).";
    if (/memory|allocation|OOM/i.test(message)) message = "Zu wenig Arbeitsspeicher. Bitte in den Einstellungen ein kleineres Modell wählen.";
    post({ type: "error", message });
  }
};
