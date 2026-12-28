// Runs the real worker pipeline in Node on a WAV file.
import fs from "node:fs";
const [, , wavPath, asr = "small", llm = "off"] = process.argv;
const buf = fs.readFileSync(wavPath);
const i16 = new Int16Array(buf.buffer.slice(buf.byteOffset + 44, buf.byteOffset + buf.length));
const audio = Float32Array.from(i16, (v) => v / 32768);
let last = "";
globalThis.self = {
  postMessage: (m) => {
    if (m.type === "progress") { const s = `${m.stage} ${Math.round(m.value * 100)}%`; if (m.value === 1 && s !== last) { console.error(s); last = s; } }
    else if (m.type === "error") { console.error("ERROR", m.message); process.exit(1); }
    else if (m.type === "result") {
      const r = m.result;
      console.log("SPEAKERS", r.speakers.map((s) => `${s.id}:${s.name}(${s.duration.toFixed(1)}s,${s.nameSource || ""})`).join(" "));
      for (const t of r.turns) console.log(`[${t.start.toFixed(1)}-${t.end.toFixed(1)}] ${r.speakers.find((s) => s.id === t.speaker).name || "P" + t.speaker}: ${t.text}${t.raw !== t.text ? "\n      (raw: " + t.raw + ")" : ""}`);
      fs.writeFileSync("/tmp/testgen/result.json", JSON.stringify(r, null, 1));
      process.exit(0);
    }
  },
};
const t0 = Date.now();
process.on("exit", () => console.error("time", ((Date.now() - t0) / 1000).toFixed(1), "s"));
await import("../src/worker.js");
self.onmessage({ data: { type: "process", audio, options: { asr, llm, polish: llm !== "off", language: "german", numSpeakers: 0, sensitivity: 0.5, autoNameFromIntro: true, useProfiles: false, profiles: [] } } });
