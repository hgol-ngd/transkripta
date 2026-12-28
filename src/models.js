// Model catalogue. All models run locally in the browser (WebGPU or WASM).
export const ASR_MODELS = {
  auto: {
    auto: true,
    label: "Automatisch (empfohlen)",
    note: "Mit WebGPU: Präzise (Turbo), sonst Ausgewogen (Small)",
  },
  base: {
    id: "onnx-community/whisper-base",
    label: "Schnell (Whisper Base)",
    note: "ca. 150 MB · schnell, mehr Fehler",
    dtype: { webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, wasm: "q8" },
  },
  small: {
    id: "onnx-community/whisper-small",
    label: "Ausgewogen (Whisper Small)",
    note: "ca. 250–400 MB · guter Kompromiss",
    dtype: { webgpu: { encoder_model: "fp16", decoder_model_merged: "q4" }, wasm: "q8" },
  },
  turbo: {
    id: "onnx-community/whisper-large-v3-turbo",
    label: "Präzise (Whisper Large v3 Turbo)",
    note: "ca. 1,6 GB · beste Genauigkeit, mit WebGPU empfohlen",
    dtype: { webgpu: { encoder_model: "fp16", decoder_model_merged: "q4" }, wasm: "q8" },
    needsGpu: true,
  },
};

export const SEG_MODEL = { id: "onnx-community/pyannote-segmentation-3.0", dtype: "fp32" };
export const EMB_MODEL = { id: "onnx-community/wespeaker-voxceleb-resnet34-LM", dtype: "fp32" };

export const LLM_MODELS = {
  off: { id: null, label: "Aus" },
  qwen3_06: {
    id: "onnx-community/Qwen3-0.6B-ONNX",
    label: "Klein (Qwen3 0.6B)",
    note: "ca. 570 MB · für Namen und Zusammenfassung",
    dtype: { webgpu: "q4f16", wasm: "q4" },
    thinking: true,
  },
  qwen3_17: {
    id: "onnx-community/Qwen3-1.7B-ONNX",
    label: "Gut (Qwen3 1.7B)",
    note: "ca. 1,4 GB · bessere Zusammenfassungen, braucht WebGPU",
    dtype: { webgpu: "q4f16", wasm: "q4" },
    thinking: true,
    needsGpu: true,
  },
};

export const DEFAULT_SETTINGS = {
  asr: "auto",
  llm: "qwen3_06",
  language: "german",
  numSpeakers: 0, // 0 = automatisch
  sensitivity: 0.5, // cosine similarity threshold for "same speaker"
  polish: false,
  autoNameFromIntro: true,
  useProfiles: true,
  noiseSuppression: true,
  echoCancellation: false,
  autoGain: true,
  keepScreenOn: true,
};
