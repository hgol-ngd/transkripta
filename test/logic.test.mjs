import assert from "node:assert";
import { agglomerative, assignSpeakers, buildTurns, cleanWindowSegments, normalize } from "../src/diarize.js";
import { detectName, nameSpeakersFromIntros } from "../src/names.js";
import { cleanTranscript } from "../src/textclean.js";

// synthetic voices: 3 speakers with noisy embeddings
function rnd(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5; }
const r = rnd(42);
const base = [0, 1, 2].map(() => Float32Array.from({ length: 256 }, r));
const noisy = (k) => normalize(base[k].map((v) => v + r() * 0.5));
const pattern = [0, 1, 0, 2, 1, 2, 0, 0, 1, 2, 2, 1];
const segs = pattern.map((k, i) => ({ start: i * 3, end: i * 3 + 2.5, window: Math.floor(i * 3 / 10), local: k + 1, emb: noisy(k), truth: k }));
segs.push({ start: 36.5, end: 36.8, window: 3, local: 3, truth: 2 }); // short, no emb
const { segments, speakers } = assignSpeakers(segs, { threshold: 0.5 });
assert.equal(speakers.length, 3, "should find 3 speakers, got " + speakers.length);
const map = new Map();
for (const s of segments) { if (!map.has(s.truth)) map.set(s.truth, s.speaker); assert.equal(map.get(s.truth), s.speaker); }
console.log("✓ clustering finds 3 speakers, all segments correct");

// forced number of speakers
const forced = assignSpeakers(segs.map((s) => ({ ...s })), { numClusters: 2 });
assert.equal(forced.speakers.length, 2);
console.log("✓ forced 2 speakers");

// profiles
const prof = assignSpeakers(segs.map((s) => ({ ...s })), { threshold: 0.5, profiles: [{ name: "Anna", emb: normalize(base[1]) }] });
assert.equal(prof.speakers.find((s) => s.name === "Anna").id, prof.segments.find((s) => s.truth === 1).speaker);
console.log("✓ voice profile matched");

// powerset cleanup
const cw = cleanWindowSegments([{ id: 0, start: 0, end: 1 }, { id: 1, start: 1, end: 2 }, { id: 4, start: 2, end: 2.2 }, { id: 1, start: 2.2, end: 3 }, { id: 2, start: 3.1, end: 4 }], 10);
assert.deepEqual(cw.map((s) => [s.local, s.start, s.end]), [[1, 11, 13], [2, 13.1, 14]]);
console.log("✓ window cleanup / overlap handling");

const turns = buildTurns(segments);
assert.ok(turns.length <= segments.length);
console.log("✓ turns:", turns.length);

// names
const cases = [
  ["Hallo zusammen, ich bin Anna und leite das Projekt.", "Anna"],
  ["Mein Name ist Peter Müller.", "Peter Müller"],
  ["Ja, also ich heiße Jörg.", "Jörg"],
  ["Ich bin froh, dass wir hier sind.", null],
  ["Ich bin der Thomas, Entwickler.", "Thomas"],
  ["Hi, I'm Sarah from marketing", "Sarah"],
  ["ich bin Projektleiter bei uns", null],
];
for (const [t, exp] of cases) assert.equal(detectName(t), exp, t);
console.log("✓ name detection");
const sps = [{ id: 0 }, { id: 1 }];
nameSpeakersFromIntros([{ speaker: 0, text: "Ich bin Anna.", start: 0 }, { speaker: 1, text: "Und ich bin Ben.", start: 3 }, { speaker: 0, text: "Ich bin gespannt.", start: 6 }], sps);
assert.deepEqual(sps.map((s) => s.name), ["Anna", "Ben"]);
console.log("✓ intro naming");

assert.equal(cleanTranscript("Untertitel im Auftrag des ZDF, 2021"), "");
assert.equal(cleanTranscript("ja ja ja ja ja genau"), "ja genau");
assert.equal(cleanTranscript("Das ist gut. Untertitelung des ZDF, 2020"), "Das ist gut.");
console.log("✓ hallucination cleanup");
import { acceptCorrection } from "../src/textclean.js";
assert.equal(acceptCorrection("Hallo, ich bin Anna. Ich kommere mich um die Finanzen und das Bookit.", "Hallo, ich kommere mich um die Finanzen und das Bookit."), false);
assert.equal(acceptCorrection("Hallo, ich bin Anna. Ich kommere mich um die Finanzen und das Bookit.", "Hallo, ich bin Anna. Ich kümmere mich um die Finanzen und das Budget."), true);
assert.equal(acceptCorrection("Guten Morgen zusammen, ich bin Thomas und moderiere heute unser Projekttreffen.", "Guten Morgen, Thomas. Ich moderiere heute unser Projekttreffen."), false);
assert.equal(acceptCorrection("Dann passte ich die Burggeplanung entsprechend an.", "Dann passe ich die Budgetplanung entsprechend an."), true);
assert.equal(acceptCorrection("äh ja also wir liegen im plan", "Wir liegen im Plan."), true);
console.log("✓ correction guard");
