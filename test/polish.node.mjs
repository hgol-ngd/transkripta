import fs from "node:fs";
const llm = process.argv[2] || "qwen3_17";
const r = JSON.parse(fs.readFileSync("/tmp/testgen/result.json"));
globalThis.self = { postMessage: (m) => {
  if (m.type === "error") { console.error(m.message); process.exit(1); }
  if (m.type === "polishDone") { m.turns.forEach((t) => console.log((t.text !== t.raw ? "* " : "  ") + t.text + (t.text !== t.raw ? "\n    (raw: " + t.raw + ")" : ""))); process.exit(0); }
} };
const t0 = Date.now(); process.on("exit", () => console.error("time", (Date.now() - t0) / 1000));
await import("../src/worker.js");
self.onmessage({ data: { type: "polish", turns: r.turns.map((t) => ({ ...t, text: t.raw })), options: { llm } } });
