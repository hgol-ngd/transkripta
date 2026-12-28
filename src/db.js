// Tiny IndexedDB wrapper. Stores: recordings (meta+result), chunks (audio PCM), profiles (voices).
const DB_NAME = "transkripta", VERSION = 1;
let dbp;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore("recordings", { keyPath: "id" });
      const c = db.createObjectStore("chunks", { keyPath: ["rec", "seq"] });
      c.createIndex("rec", "rec");
      db.createObjectStore("profiles", { keyPath: "name" });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function store(name, mode = "readonly") { return (await open()).transaction(name, mode).objectStore(name); }

export const db = {
  async putRec(rec) { return req((await store("recordings", "readwrite")).put(rec)); },
  async getRec(id) { return req((await store("recordings")).get(id)); },
  async listRecs() { const a = await req((await store("recordings")).getAll()); return a.sort((x, y) => y.created - x.created); },
  async delRec(id) {
    await req((await store("recordings", "readwrite")).delete(id));
    const s = await store("chunks", "readwrite");
    const keys = await req(s.index("rec").getAllKeys(IDBKeyRange.only(id)));
    for (const k of keys) s.delete(k);
  },
  async putChunk(rec, seq, pcm) { return req((await store("chunks", "readwrite")).put({ rec, seq, pcm })); },
  async getAudio(rec) {
    const chunks = await req((await store("chunks")).index("rec").getAll(IDBKeyRange.only(rec)));
    chunks.sort((a, b) => a.seq - b.seq);
    const len = chunks.reduce((n, c) => n + c.pcm.length, 0);
    const out = new Int16Array(len);
    let o = 0;
    for (const c of chunks) { out.set(c.pcm, o); o += c.pcm.length; }
    return out;
  },
  async putProfile(p) { return req((await store("profiles", "readwrite")).put(p)); },
  async listProfiles() { return req((await store("profiles")).getAll()); },
  async delProfile(name) { return req((await store("profiles", "readwrite")).delete(name)); },
};

export async function persistStorage() {
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch {}
}
