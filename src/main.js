import "./style.css";
import { db, persistStorage } from "./db.js";
import { Recorder } from "./recorder.js";
import { SR, int16ToFloat32, float32ToInt16, encodeWav, decodeFileTo16k, fmtTime } from "./audio.js";
import { ASR_MODELS, LLM_MODELS, DEFAULT_SETTINGS } from "./models.js";
import { weightedMean } from "./diarize.js";

const $app = document.getElementById("app");
const COLORS = ["#ff8a5c", "#6fc3ff", "#b48cff", "#7bd389", "#f2c14e", "#ff6fa8", "#4fd1c5", "#c9a27e", "#9aa7ff", "#e57373"];
const color = (i) => COLORS[i % COLORS.length];

// ---------- settings ----------
function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("settings") || "{}") }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
let settings = loadSettings();
const saveSettings = () => localStorage.setItem("settings", JSON.stringify(settings));

// ---------- worker ----------
let worker = null;
let deviceInfo = null;
const jobs = { current: null }; // { recId, stage, ... }
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => onWorkerMsg(e.data);
  worker.onerror = (e) => { toast("Fehler im Verarbeitungs-Thread: " + (e.message || "unbekannt")); };
  return worker;
}
const listeners = new Set();
function onWorkerMsg(m) {
  if (m.type === "device") deviceInfo = m;
  for (const l of listeners) l(m);
}

// ---------- utils ----------
const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function toast(msg, ms = 2600) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), ms);
}
const ICON = {
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  pauseStroke: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 16V4M6 10l6-6 6 6M4 20h16"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
  dots: '<svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  flag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#7bd389" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
};
function speakerName(rec, id) {
  const sp = rec.speakers?.find((s) => s.id === id);
  return sp?.name || `Person ${id + 1}`;
}
function fmtDate(ts) {
  return new Date(ts).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
function sheet(title, html, bind) {
  const bg = document.createElement("div");
  bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet"><h4>${h(title)}</h4>${html}</div>`;
  bg.addEventListener("click", (e) => { if (e.target === bg) bg.remove(); });
  document.body.appendChild(bg);
  bind?.(bg.querySelector(".sheet"), () => bg.remove());
  return bg;
}

// ---------- router ----------
let cleanup = null;
async function route() {
  cleanup?.(); cleanup = null;
  const [, view, id] = location.hash.match(/^#\/?([^/]*)\/?(.*)$/) || [];
  if (view === "rec") return viewRecord();
  if (view === "t" && id) return viewDetail(id);
  if (view === "settings") return viewSettings();
  return viewHome();
}
window.addEventListener("hashchange", route);
const go = (hash) => { location.hash = hash; };

// ---------- HOME ----------
async function viewHome() {
  const recs = await db.listRecs();
  $app.innerHTML = `
  <div class="view">
    <header class="top">
      <h1>Transkripta<span>.</span></h1>
      <button class="icon-btn" id="settings" aria-label="Einstellungen">${ICON.gear}</button>
    </header>
    <div class="privacy">${ICON.lock}<div><b>Alles bleibt auf dem Handy.</b> Aufnahme, Transkript, Sprechererkennung und LLM laufen lokal. Nur die Modelle werden einmalig geladen.</div></div>
    ${recs.length === 0 ? `
      <div class="empty"><div class="big">Noch keine Aufnahmen</div>
      Tippe auf den roten Knopf, um aufzunehmen.<br/>Tipp: Lasst jede Person am Anfang kurz sagen <i>„Ich bin …“</i>, dann erscheinen die Namen automatisch im Transkript.</div>` : `
      <div class="rec-list">${recs.map(recItem).join("")}</div>`}
  </div>
  <div class="bottom-bar">
    <label class="pill" for="file">${ICON.upload} Datei</label>
    <input type="file" id="file" accept="audio/*,video/*" hidden />
    <button class="rec-fab" id="rec" aria-label="Aufnahme starten"></button>
    <span class="pill" style="visibility:hidden">${ICON.upload} Datei</span>
  </div>`;
  $app.querySelector("#settings").onclick = () => go("#/settings");
  $app.querySelector("#rec").onclick = () => go("#/rec");
  $app.querySelectorAll(".rec-item").forEach((el) => (el.onclick = () => go("#/t/" + el.dataset.id)));
  $app.querySelector("#file").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    toast("Datei wird eingelesen …", 6000);
    try {
      const audio = await decodeFileTo16k(f);
      const id = await saveNewRecording(float32ToInt16(audio), f.name.replace(/\.[^.]+$/, ""));
      go("#/t/" + id);
    } catch (err) { toast("Datei konnte nicht gelesen werden: " + err.message, 5000); }
  };
}
function recItem(r) {
  const chips = (r.speakers || []).slice(0, 6).map((s) => `<span class="chip"><i class="dot" style="background:${color(s.id)}"></i>${h(s.name || "Person " + (s.id + 1))}</span>`).join("");
  const status = r.status === "done" ? '<span class="badge ok">Transkript</span>'
    : r.status === "processing" ? '<span class="badge run">in Arbeit</span>' : '<span class="badge">nur Audio</span>';
  return `<button class="rec-item" data-id="${r.id}">
    <span class="t">${h(r.title)}</span>
    <span class="m">${fmtDate(r.created)} · ${fmtTime(r.duration)} ${status}</span>
    ${chips ? `<span class="chips">${chips}</span>` : ""}
  </button>`;
}
async function saveNewRecording(pcm, title) {
  const id = crypto.randomUUID();
  const chunk = SR * 30;
  for (let i = 0, seq = 0; i < pcm.length; i += chunk, seq++) await db.putChunk(id, seq, pcm.slice(i, i + chunk));
  await db.putRec({ id, title: title || "Aufnahme " + fmtDate(Date.now()), created: Date.now(), duration: pcm.length / SR, status: "audio", marks: [] });
  return id;
}

// ---------- RECORD ----------
async function viewRecord() {
  const id = crypto.randomUUID();
  let seq = 0, startTs = Date.now(), dur = 0, paused = false, stopped = false;
  const marks = [];
  const levels = [];
  $app.innerHTML = `
  <div class="recording">
    <div class="rec-state" id="state"><i class="live"></i><span id="stateText">Mikrofon wird gestartet …</span></div>
    <div class="timer" id="timer">0:00</div>
    <canvas class="wave" id="wave"></canvas>
    <div class="level-hint" id="hint"></div>
    <div class="tip"><b>Vorstellungsrunde:</b> Lasst jede Person zu Beginn einen Satz sagen, z.&nbsp;B. <i>„Ich bin Anna, ich leite das Projekt.“</i> Daraus lernt die App die Stimmen und setzt die Namen ins Transkript.<br/><br/>Legt das Handy mittig auf den Tisch, Mikrofon nach oben.</div>
    <div class="rec-controls">
      <button class="ctrl" id="pause" aria-label="Pause">${ICON.pauseStroke}</button>
      <button class="stop-btn" id="stop" aria-label="Stopp"></button>
      <button class="ctrl mark-btn" id="mark" aria-label="Markierung setzen">${ICON.flag}</button>
    </div>
  </div>`;
  const canvas = $app.querySelector("#wave");
  const ctx2d = canvas.getContext("2d");
  const resize = () => { canvas.width = canvas.clientWidth * devicePixelRatio; canvas.height = canvas.clientHeight * devicePixelRatio; };
  resize();
  let lastLoud = Date.now(), clipCount = 0;
  const rec = new Recorder({
    settings,
    onChunk: (pcm) => db.putChunk(id, seq++, pcm),
    onLevel: (peak, rms, t) => {
      dur = t;
      levels.push(rms);
      if (levels.length > 400) levels.shift();
      if (peak > 0.98) clipCount++;
      if (rms > 0.01) lastLoud = Date.now();
    },
  });
  let raf;
  const draw = () => {
    const w = canvas.width, hh = canvas.height;
    ctx2d.clearRect(0, 0, w, hh);
    const n = 120, bw = w / n;
    const data = levels.slice(-n);
    for (let i = 0; i < data.length; i++) {
      const v = Math.min(1, Math.sqrt(data[i]) * 2.2);
      const bh = Math.max(3 * devicePixelRatio, v * hh * 0.9);
      ctx2d.fillStyle = i > data.length - 4 ? "#ff6b3d" : "rgba(255,179,138,0.55)";
      ctx2d.beginPath();
      ctx2d.roundRect(i * bw + bw * 0.2, (hh - bh) / 2, bw * 0.6, bh, bw * 0.3);
      ctx2d.fill();
    }
    $app.querySelector("#timer").textContent = fmtTime(dur);
    const hint = $app.querySelector("#hint");
    if (clipCount > 5) { hint.textContent = "Sehr laut, Handy etwas weiter weg legen"; hint.className = "level-hint warn"; clipCount = 0; }
    else if (!paused && Date.now() - lastLoud > 8000) { hint.textContent = "Sehr leise, ist das Mikrofon frei?"; hint.className = "level-hint warn"; }
    else if (!paused) { hint.textContent = ""; hint.className = "level-hint"; }
    raf = requestAnimationFrame(draw);
  };
  try {
    await persistStorage();
    await rec.start();
    startTs = Date.now();
    await db.putRec({ id, title: "Aufnahme " + fmtDate(startTs), created: startTs, duration: 0, status: "recording", marks });
    $app.querySelector("#stateText").textContent = "Aufnahme läuft";
    draw();
  } catch (err) {
    $app.querySelector("#stateText").textContent = "Kein Mikrofonzugriff: " + err.message;
    toast("Bitte Mikrofonzugriff erlauben.", 4000);
    return;
  }
  const saveMeta = async (status) => db.putRec({ ...(await db.getRec(id)), duration: dur, status, marks });
  const autosave = setInterval(() => saveMeta("recording"), 10000);
  $app.querySelector("#pause").onclick = () => {
    paused = !paused;
    paused ? rec.pause() : rec.resume();
    $app.querySelector("#state").classList.toggle("paused", paused);
    $app.querySelector("#stateText").textContent = paused ? "Pausiert" : "Aufnahme läuft";
    $app.querySelector("#pause").innerHTML = paused ? ICON.mic : ICON.pauseStroke;
  };
  $app.querySelector("#mark").onclick = () => { marks.push(dur); toast("Markierung bei " + fmtTime(dur)); };
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf); clearInterval(autosave);
    dur = await rec.stop();
    await saveMeta(dur > 0.5 ? "audio" : "audio");
    if (dur < 0.5) { await db.delRec(id); go("#/"); return; }
    go("#/t/" + id);
  };
  $app.querySelector("#stop").onclick = stop;
  cleanup = () => { if (!stopped) stop(); };
}

// ---------- DETAIL ----------
async function viewDetail(id) {
  let rec = await db.getRec(id);
  if (!rec) return go("#/");
  if (rec.status === "recording") { rec.status = "audio"; await db.putRec(rec); } // crashed recording recovered
  const pcm = await db.getAudio(id);
  if (rec.duration < pcm.length / SR - 1 || !rec.duration) { rec.duration = pcm.length / SR; await db.putRec(rec); }
  const wavUrl = URL.createObjectURL(encodeWav(pcm));
  const audio = new Audio(wavUrl);
  let showRaw = false, editing = false;

  $app.innerHTML = `
  <div class="view">
    <header class="top">
      <button class="icon-btn" id="back" aria-label="Zurück">${ICON.back}</button>
      <h2 id="title">${h(rec.title)}</h2>
      <button class="icon-btn" id="menu" aria-label="Menü">${ICON.dots}</button>
    </header>
    <div class="player">
      <button class="play" id="play" aria-label="Abspielen">${ICON.play}</button>
      <input type="range" id="seek" min="0" max="${rec.duration}" step="0.1" value="0" />
      <button class="speed" id="speed">1×</button>
      <span class="time" id="time">0:00 / ${fmtTime(rec.duration)}</span>
    </div>
    <div id="body"></div>
  </div>`;
  const $ = (s) => $app.querySelector(s);
  $("#back").onclick = () => go("#/");
  const playBtn = $("#play"), seek = $("#seek"), time = $("#time");
  playBtn.onclick = () => (audio.paused ? audio.play() : audio.pause());
  audio.onplay = () => (playBtn.innerHTML = ICON.pause);
  audio.onpause = () => (playBtn.innerHTML = ICON.play);
  const speeds = [1, 1.25, 1.5, 2, 0.75];
  $("#speed").onclick = (e) => { const i = (speeds.indexOf(audio.playbackRate) + 1) % speeds.length; audio.playbackRate = speeds[i]; e.target.textContent = speeds[i] + "×"; };
  seek.oninput = () => (audio.currentTime = +seek.value);
  let lastPlaying = -1;
  audio.ontimeupdate = () => {
    seek.value = audio.currentTime;
    time.textContent = `${fmtTime(audio.currentTime)} / ${fmtTime(rec.duration)}`;
    if (!rec.turns) return;
    const idx = rec.turns.findIndex((t) => audio.currentTime >= t.start && audio.currentTime < t.end + 0.3);
    if (idx !== lastPlaying) {
      $app.querySelector(".turn.playing")?.classList.remove("playing");
      if (idx >= 0) $app.querySelector(`.turn[data-i="${idx}"]`)?.classList.add("playing");
      lastPlaying = idx;
    }
  };

  const body = $("#body");
  const listener = (m) => onMsg(m);
  listeners.add(listener);
  cleanup = () => { listeners.delete(listener); audio.pause(); URL.revokeObjectURL(wavUrl); };

  const save = async () => { await db.putRec(rec); };

  // ---- processing UI ----
  const STAGES = [
    ["prep", "Audio aufbereiten"],
    ["segment", "Sprachabschnitte finden"],
    ["embed", "Stimmen unterscheiden"],
    ["asr", "Sprache in Text umwandeln"],
    ["llm", "Text mit lokalem LLM glätten"],
  ];
  let stageState = {}, dlText = "", liveTurns = [];
  function renderProcessing() {
    const stages = STAGES.filter(([k]) => k !== "llm" || (settings.llm !== "off" && settings.polish));
    body.innerHTML = `
    <div class="section"><div class="card">
      <div class="stages">${stages.map(([k, label]) => {
        const st = stageState[k];
        const cls = st == null ? "" : st >= 1 ? "done" : "active";
        return `<div class="stage ${cls}"><i class="ic"></i><span>${label}</span><span>${st != null && st < 1 ? Math.round(st * 100) + "%" : ""}</span>
          ${cls === "active" ? `<div class="bar"><i style="width:${(st * 100).toFixed(1)}%"></i></div>` : ""}</div>`;
      }).join("")}</div>
      <div class="dl" id="dl">${h(dlText)}</div>
      <p class="dl">Die Verarbeitung läuft komplett auf dem Handy. Bitte die App geöffnet lassen. Beim ersten Mal werden die Modelle geladen, danach geht es offline.</p>
      <button class="btn secondary small" id="cancel">Abbrechen</button>
    </div></div>
    <div class="section transcript" id="live">${liveTurns.map((t, i) => turnHtml(t, i, true)).join("")}</div>`;
    body.querySelector("#cancel").onclick = () => { getWorker().postMessage({ type: "cancel" }); };
  }
  let renderPending = false;
  const scheduleRender = () => { if (renderPending) return; renderPending = true; requestAnimationFrame(() => { renderPending = false; if (jobs.current?.recId === id) renderProcessing(); }); };

  async function onMsg(m) {
    if (!jobs.current || jobs.current.recId !== id) return;
    if (m.type === "progress") {
      stageState[m.stage] = m.value;
      const order = STAGES.map(([k]) => k);
      order.slice(0, order.indexOf(m.stage)).forEach((k) => { if (stageState[k] != null || k !== "llm") stageState[k] = 1; });
      scheduleRender();
    } else if (m.type === "download") {
      dlText = m.done ? "" : `Lade ${m.label}: ${(m.loaded / 1e6).toFixed(0)} / ${(m.total / 1e6).toFixed(0)} MB`;
      const el = body.querySelector("#dl"); if (el) el.textContent = dlText;
    } else if (m.type === "speakers") {
      rec.speakers = m.speakers;
    } else if (m.type === "partial") {
      if (m.turn.text) { liveTurns.push(m.turn); scheduleRender(); }
    } else if (m.type === "result") {
      jobs.current = null;
      rec.turns = m.result.turns;
      rec.speakers = m.result.speakers;
      rec.status = "done";
      rec.device = m.result.device;
      rec.processedWith = { asr: settings.asr, llm: settings.polish ? settings.llm : "off" };
      await save();
      const named = rec.speakers.filter((s) => s.name).length;
      toast(`Fertig: ${rec.speakers.length} Person(en) erkannt${named ? `, ${named} mit Namen` : ""}.`, 4000);
      renderResult();
    } else if (m.type === "polished") {
      // during re-polish of an existing transcript
      if (rec.turns && jobs.current.kind === "polish") { rec.turns[m.index].text = m.text; scheduleRender(); }
    } else if (m.type === "polishDone") {
      jobs.current = null;
      rec.turns = m.turns; await save(); renderResult(); toast("Text geglättet.");
    } else if (m.type === "summaryDone") {
      jobs.current = null;
      rec.summary = m.summary; await save(); renderResult();
    } else if (m.type === "error") {
      jobs.current = null;
      if (rec.status === "processing") { rec.status = rec.turns ? "done" : "audio"; await save(); }
      toast(m.message === "Abgebrochen" ? "Abgebrochen." : "Fehler: " + m.message, 6000);
      rec.turns ? renderResult() : renderStart();
    }
  }

  async function startProcessing() {
    const profiles = settings.useProfiles ? await db.listProfiles() : [];
    stageState = {}; liveTurns = []; dlText = "";
    jobs.current = { recId: id, kind: "process" };
    rec.status = "processing"; await save();
    renderProcessing();
    const audioF = int16ToFloat32(pcm);
    getWorker().postMessage({
      type: "process",
      audio: audioF,
      options: {
        asr: settings.asr, llm: settings.llm, polish: settings.polish, language: settings.language,
        numSpeakers: +rec.numSpeakers || +settings.numSpeakers || 0,
        sensitivity: +settings.sensitivity, autoNameFromIntro: settings.autoNameFromIntro,
        modelHost: settings.modelHost, useProfiles: settings.useProfiles, profiles: profiles.map((p) => ({ name: p.name, emb: p.emb })),
      },
    }, [audioF.buffer]);
  }

  function renderStart() {
    const gpuWarn = deviceInfo && deviceInfo.device !== "webgpu"
      ? `<div class="warnbox">Dieser Browser bietet kein WebGPU. Es läuft trotzdem, aber langsamer. Am schnellsten ist Chrome auf Android.</div>` : "";
    body.innerHTML = `
    <div class="section"><div class="card">
      ${gpuWarn}
      <div class="field" style="padding-top:0">
        <label for="nsp">Wie viele Personen sprechen?</label>
        <select id="nsp">
          <option value="0">Automatisch erkennen</option>
          ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `<option value="${n}" ${+rec.numSpeakers === n ? "selected" : ""}>${n}</option>`).join("")}
        </select>
        <small>Wenn du die Zahl kennst, wird die Zuordnung genauer.</small>
      </div>
      <div class="field">
        <small>Modell: ${h(ASR_MODELS[settings.asr].label)} · LLM: ${h(LLM_MODELS[settings.llm].label)}${settings.polish ? "" : " (Glätten aus)"} · <a href="#/settings">ändern</a></small>
      </div>
      <button class="btn" id="go">Transkript erstellen</button>
    </div></div>
    ${rec.marks?.length ? `<div class="section"><h3>Markierungen</h3><div class="chips">${rec.marks.map((t) => `<button class="chip mk" data-t="${t}">${ICON.flag.replace("<svg", '<svg width="12" height="12"')} ${fmtTime(t)}</button>`).join("")}</div></div>` : ""}`;
    body.querySelector("#nsp").onchange = async (e) => { rec.numSpeakers = +e.target.value; await save(); };
    body.querySelector("#go").onclick = startProcessing;
    body.querySelectorAll(".mk").forEach((b) => (b.onclick = () => { audio.currentTime = +b.dataset.t; audio.play(); }));
  }

  function turnHtml(t, i, live = false) {
    const c = color(t.speaker);
    const text = showRaw && t.raw ? t.raw : t.text;
    return `<div class="turn" data-i="${i}" style="--c:${c}">
      <div class="who"><b>${h(speakerName(rec, t.speaker))}</b><button class="ts" data-t="${t.start}">${fmtTime(t.start)}</button>
      ${live ? "" : `<button class="more" data-i="${i}" aria-label="Optionen">${ICON.dots}</button>`}</div>
      <p ${editing && !live ? 'contenteditable="true"' : ""} data-i="${i}">${h(text)}</p>
    </div>`;
  }

  function renderResult() {
    const sp = rec.speakers || [];
    const totalDur = sp.reduce((a, s) => a + (s.duration || 0), 0) || 1;
    body.innerHTML = `
    <div class="section">
      <h3>Personen <button class="btn secondary small" id="redo">Neu erkennen</button></h3>
      <div class="speakers">${sp.map((s) => `
        <div class="speaker">
          <i class="dot" style="background:${color(s.id)}"></i>
          <div class="nm"><b>${h(s.name || "Person " + (s.id + 1))}</b>
            <small>${Math.round(((s.duration || 0) / totalDur) * 100)}% Redeanteil${s.nameSource === "intro" ? " · aus Vorstellung erkannt" : s.nameSource === "llm" ? " · Name vom LLM erkannt" : s.matchedProfile ? ` · Stimmprofil erkannt (${Math.round(s.matchedProfile.similarity * 100)}%)` : ""}</small></div>
          <button class="btn secondary small sp-edit" data-id="${s.id}">Bearbeiten</button>
        </div>`).join("")}
      </div>
    </div>
    ${rec.summary ? `<div class="section"><h3>Zusammenfassung</h3><div class="card summary">${h(rec.summary)}</div></div>` : ""}
    <div class="section">
      <h3>Transkript</h3>
      <div class="row" style="margin-bottom:10px">
        ${rec.turns.some((t) => t.raw && t.raw !== t.text) ? `<div class="seg"><button id="vPol" class="${showRaw ? "" : "on"}">Geglättet</button><button id="vRaw" class="${showRaw ? "on" : ""}">Original</button></div>` : ""}
        <button class="btn secondary small" id="edit" style="flex:none">${editing ? "Fertig" : "Text bearbeiten"}</button>
      </div>
      <div class="transcript">${rec.turns.map((t, i) => turnHtml(t, i)).join("")}</div>
    </div>
    <div class="section"><div class="row">
      <button class="btn secondary" id="export">${ICON.share.replace("<svg", '<svg width="18" height="18" style="vertical-align:-3px"')} Teilen / Export</button>
      ${settings.llm !== "off" ? `<button class="btn secondary" id="sum">Zusammenfassen</button>` : ""}
    </div></div>`;

    body.querySelectorAll(".ts").forEach((b) => (b.onclick = () => { audio.currentTime = +b.dataset.t; audio.play(); }));
    body.querySelectorAll(".sp-edit").forEach((b) => (b.onclick = () => editSpeaker(+b.dataset.id)));
    body.querySelectorAll(".more").forEach((b) => (b.onclick = () => turnMenu(+b.dataset.i)));
    body.querySelector("#redo").onclick = () => { if (confirm("Transkript neu erstellen? Manuelle Änderungen gehen verloren.")) renderStart(); };
    body.querySelector("#export").onclick = exportMenu;
    body.querySelector("#sum")?.addEventListener("click", () => {
      jobs.current = { recId: id, kind: "summary" };
      stageState = {}; liveTurns = [];
      body.innerHTML = `<div class="section"><div class="card"><div class="stages"><div class="stage active"><i class="ic"></i><span>Zusammenfassung mit lokalem LLM</span><span></span></div></div><div class="dl" id="dl"></div></div></div>`;
      getWorker().postMessage({ type: "summary", text: plainText(rec), options: { llm: settings.llm, modelHost: settings.modelHost } });
    });
    body.querySelector("#vPol")?.addEventListener("click", () => { showRaw = false; renderResult(); });
    body.querySelector("#vRaw")?.addEventListener("click", () => { showRaw = true; renderResult(); });
    body.querySelector("#edit").onclick = async () => {
      if (editing) {
        body.querySelectorAll(".turn p[contenteditable]").forEach((p) => {
          const t = rec.turns[+p.dataset.i]; const v = p.innerText.trim();
          if (showRaw) t.raw = v; else t.text = v;
        });
        await save();
      }
      editing = !editing; renderResult();
    };
  }

  function editSpeaker(spId) {
    const s = rec.speakers.find((x) => x.id === spId);
    const others = rec.speakers.filter((x) => x.id !== spId);
    sheet(`${s.name || "Person " + (s.id + 1)}`, `
      <input type="text" id="nm" placeholder="Name" value="${h(s.name || "")}" />
      <button class="btn" id="ok">Name speichern</button>
      ${s.centroid ? `<button class="opt" id="prof">💾&nbsp; Als Stimmprofil merken <small style="color:var(--muted)">(wird in künftigen Aufnahmen automatisch erkannt)</small></button>` : ""}
      <button class="opt" id="play1">▶&nbsp; Hörprobe abspielen</button>
      ${others.length ? `<div style="margin-top:8px;color:var(--muted);font-size:13px">Ist dieselbe Person wie …</div>` + others.map((o) => `<button class="opt merge" data-id="${o.id}"><i class="dot" style="background:${color(o.id)}"></i> ${h(o.name || "Person " + (o.id + 1))} <small style="color:var(--muted)">(zusammenführen)</small></button>`).join("") : ""}
    `, (el, close) => {
      el.querySelector("#ok").onclick = async () => { s.name = el.querySelector("#nm").value.trim() || null; s.nameSource = "manual"; await save(); close(); renderResult(); };
      el.querySelector("#prof")?.addEventListener("click", async () => {
        const name = el.querySelector("#nm").value.trim() || s.name;
        if (!name) { toast("Bitte zuerst einen Namen eingeben."); return; }
        s.name = name; await save();
        const existing = (await db.listProfiles()).find((p) => p.name === name);
        let emb = s.centroid;
        if (existing) emb = Array.from(weightedMean([new Float32Array(existing.emb), new Float32Array(s.centroid)], [existing.n || 1, 1]));
        await db.putProfile({ name, emb, n: (existing?.n || 0) + 1, updated: Date.now() });
        toast(`Stimmprofil „${name}“ gespeichert.`); close(); renderResult();
      });
      el.querySelector("#play1").onclick = () => {
        const t = rec.turns.filter((x) => x.speaker === spId).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
        if (t) { audio.currentTime = t.start; audio.play(); setTimeout(() => audio.pause(), Math.min(6000, (t.end - t.start) * 1000)); }
      };
      el.querySelectorAll(".merge").forEach((b) => (b.onclick = async () => {
        const target = +b.dataset.id;
        rec.turns.forEach((t) => { if (t.speaker === spId) t.speaker = target; });
        const tgt = rec.speakers.find((x) => x.id === target);
        tgt.duration = (tgt.duration || 0) + (s.duration || 0);
        if (!tgt.name && s.name) tgt.name = s.name;
        rec.speakers = rec.speakers.filter((x) => x.id !== spId);
        mergeAdjacent(rec); await save(); close(); renderResult();
      }));
    });
  }

  function turnMenu(i) {
    const t = rec.turns[i];
    sheet(`${speakerName(rec, t.speaker)} · ${fmtTime(t.start)}`, `
      <div style="color:var(--muted);font-size:13px;margin-bottom:4px">Gesagt von …</div>
      ${rec.speakers.map((s) => `<button class="opt as" data-id="${s.id}"><i class="dot" style="background:${color(s.id)}"></i> ${h(s.name || "Person " + (s.id + 1))} ${s.id === t.speaker ? "✓" : ""}</button>`).join("")}
      <button class="opt" id="new">＋ Neue Person</button>
      <button class="opt" id="del" style="color:var(--danger)">Abschnitt löschen</button>`, (el, close) => {
      el.querySelectorAll(".as").forEach((b) => (b.onclick = async () => { t.speaker = +b.dataset.id; mergeAdjacent(rec); await save(); close(); renderResult(); }));
      el.querySelector("#new").onclick = async () => {
        const nid = Math.max(...rec.speakers.map((s) => s.id)) + 1;
        rec.speakers.push({ id: nid, name: null, duration: t.end - t.start, centroid: null });
        t.speaker = nid; await save(); close(); renderResult();
      };
      el.querySelector("#del").onclick = async () => { rec.turns.splice(i, 1); await save(); close(); renderResult(); };
    });
  }

  function exportMenu() {
    sheet("Teilen / Export", `
      <button class="opt" data-f="share">Text teilen …</button>
      <button class="opt" data-f="txt">Text-Datei (.txt)</button>
      <button class="opt" data-f="md">Markdown (.md)</button>
      <button class="opt" data-f="srt">Untertitel (.srt)</button>
      <button class="opt" data-f="json">Daten (.json)</button>
      <button class="opt" data-f="wav">Audio (.wav)</button>
      <button class="opt" data-f="copy">In Zwischenablage kopieren</button>`, (el, close) => {
      el.querySelectorAll(".opt").forEach((b) => (b.onclick = async () => {
        const f = b.dataset.f, base = rec.title.replace(/[^\wäöüÄÖÜß\- ]+/g, "").trim() || "transkript";
        if (f === "share") {
          const text = plainText(rec);
          if (navigator.share) { try { await navigator.share({ title: rec.title, text }); } catch {} }
          else { await navigator.clipboard.writeText(text); toast("Kopiert."); }
        } else if (f === "copy") { await navigator.clipboard.writeText(plainText(rec)); toast("Kopiert."); }
        else if (f === "txt") download(new Blob([plainText(rec)], { type: "text/plain" }), base + ".txt");
        else if (f === "md") download(new Blob([markdown(rec)], { type: "text/markdown" }), base + ".md");
        else if (f === "srt") download(new Blob([srt(rec)], { type: "text/plain" }), base + ".srt");
        else if (f === "json") download(new Blob([JSON.stringify({ title: rec.title, created: rec.created, speakers: rec.speakers.map(({ centroid, ...s }) => s), turns: rec.turns, summary: rec.summary }, null, 2)], { type: "application/json" }), base + ".json");
        else if (f === "wav") download(encodeWav(pcm), base + ".wav");
        close();
      }));
    });
  }

  $("#menu").onclick = () => sheet("Aufnahme", `
      <button class="opt" id="ren">Umbenennen</button>
      ${rec.turns && settings.llm !== "off" ? `<button class="opt" id="pol">Text erneut mit LLM glätten</button>` : ""}
      <button class="opt" id="wav">Audio herunterladen (.wav)</button>
      <button class="opt" id="del" style="color:var(--danger)">Aufnahme löschen</button>`, (el, close) => {
    el.querySelector("#ren").onclick = async () => {
      const t = prompt("Titel", rec.title);
      if (t) { rec.title = t; await save(); $("#title").textContent = t; }
      close();
    };
    el.querySelector("#pol")?.addEventListener("click", () => {
      close();
      jobs.current = { recId: id, kind: "polish" };
      stageState = {}; liveTurns = [];
      renderProcessing();
      getWorker().postMessage({ type: "polish", turns: rec.turns.map((t) => ({ ...t, text: t.raw || t.text })), options: { llm: settings.llm, modelHost: settings.modelHost } });
    });
    el.querySelector("#wav").onclick = () => { download(encodeWav(pcm), rec.title + ".wav"); close(); };
    el.querySelector("#del").onclick = async () => { if (confirm("Aufnahme und Transkript endgültig löschen?")) { await db.delRec(id); close(); go("#/"); } };
  });

  if (jobs.current?.recId === id) renderProcessing();
  else if (rec.turns) renderResult();
  else { if (rec.status === "processing") { rec.status = "audio"; await save(); } renderStart(); getWorker().postMessage({ type: "device" }); }
}

function mergeAdjacent(rec) {
  const out = [];
  for (const t of rec.turns) {
    const last = out.at(-1);
    if (last && last.speaker === t.speaker && t.start - last.end < 2) {
      last.end = t.end; last.text = (last.text + " " + t.text).trim();
      last.raw = ((last.raw || "") + " " + (t.raw || "")).trim();
    } else out.push({ ...t });
  }
  rec.turns = out;
}

function plainText(rec) {
  return rec.turns.map((t) => `[${fmtTime(t.start)}] ${speakerName(rec, t.speaker)}: ${t.text}`).join("\n\n");
}
function markdown(rec) {
  let md = `# ${rec.title}\n\n_${fmtDate(rec.created)} · ${fmtTime(rec.duration)}_\n\n**Teilnehmende:** ${rec.speakers.map((s) => s.name || "Person " + (s.id + 1)).join(", ")}\n\n`;
  if (rec.summary) md += `## Zusammenfassung\n\n${rec.summary}\n\n`;
  md += `## Transkript\n\n` + rec.turns.map((t) => `**${speakerName(rec, t.speaker)}** (${fmtTime(t.start)}): ${t.text}`).join("\n\n");
  return md + "\n";
}
function srt(rec) {
  const ts = (s) => { const d = new Date(s * 1000).toISOString(); return d.substr(11, 8) + "," + d.substr(20, 3); };
  return rec.turns.map((t, i) => `${i + 1}\n${ts(t.start)} --> ${ts(t.end)}\n${speakerName(rec, t.speaker)}: ${t.text}\n`).join("\n");
}
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- SETTINGS ----------
async function viewSettings() {
  const profiles = await db.listProfiles();
  let est = null;
  try { est = await navigator.storage?.estimate(); } catch {}
  const opt = (obj, cur) => Object.entries(obj).map(([k, v]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${h(v.label)}</option>`).join("");
  $app.innerHTML = `
  <div class="view">
    <header class="top">
      <button class="icon-btn" id="back" aria-label="Zurück">${ICON.back}</button>
      <h2>Einstellungen</h2>
    </header>
    <div class="card">
      <div class="field"><label for="asr">Spracherkennung</label>
        <select id="asr">${opt(ASR_MODELS, settings.asr)}</select><small id="asrNote">${h(ASR_MODELS[settings.asr].note)}</small></div>
      <div class="field"><label for="llm">Lokales LLM (Korrektur, Namen, Zusammenfassung)</label>
        <select id="llm">${opt(LLM_MODELS, settings.llm)}</select><small id="llmNote">${h(LLM_MODELS[settings.llm].note || "Kein LLM, nur Spracherkennung")}</small></div>
      <div class="field switch"><label for="polish">Transkript mit LLM glätten (experimentell) <small style="display:block;font-weight:400">Kleine Handy-LLMs verbessern den Text nur selten. Änderungen, die Inhalt weglassen, werden automatisch verworfen.</small></label><input type="checkbox" id="polish" ${settings.polish ? "checked" : ""}/></div>
      <div class="field"><label for="lang">Sprache</label>
        <select id="lang">
          ${[["german", "Deutsch"], ["english", "Englisch"], ["auto", "Automatisch erkennen"], ["french", "Französisch"], ["spanish", "Spanisch"], ["italian", "Italienisch"], ["dutch", "Niederländisch"], ["polish", "Polnisch"], ["turkish", "Türkisch"]].map(([k, l]) => `<option value="${k}" ${k === settings.language ? "selected" : ""}>${l}</option>`).join("")}
        </select></div>
    </div>
    <div class="section"><h3>Sprechererkennung</h3><div class="card">
      <div class="field"><label for="sens">Trennschärfe: <span id="sensV">${settings.sensitivity}</span></label>
        <input type="range" id="sens" min="0.3" max="0.75" step="0.05" value="${settings.sensitivity}" />
        <small>Höher = Stimmen werden eher als verschiedene Personen gewertet. Bei zu vielen erkannten Personen senken, bei zu wenigen erhöhen.</small></div>
      <div class="field switch"><label for="intro">Namen aus Vorstellung übernehmen</label><input type="checkbox" id="intro" ${settings.autoNameFromIntro ? "checked" : ""}/></div>
      <div class="field switch"><label for="prof">Gespeicherte Stimmprofile nutzen</label><input type="checkbox" id="prof" ${settings.useProfiles ? "checked" : ""}/></div>
      <div class="field"><label>Stimmprofile</label>
        ${profiles.length ? profiles.map((p) => `<div class="switch" style="padding:6px 0"><span>${h(p.name)} <small style="color:var(--muted)">(${p.n || 1}× gelernt)</small></span><button class="btn secondary small delp" data-n="${h(p.name)}">Löschen</button></div>`).join("") : `<small>Noch keine. Im Transkript bei einer Person auf „Bearbeiten“ und „Als Stimmprofil merken“ tippen.</small>`}
      </div>
    </div></div>
    <div class="section"><h3>Aufnahme</h3><div class="card">
      <div class="field switch"><label for="ns">Rauschunterdrückung</label><input type="checkbox" id="ns" ${settings.noiseSuppression ? "checked" : ""}/></div>
      <div class="field switch"><label for="agc">Automatische Lautstärke</label><input type="checkbox" id="agc" ${settings.autoGain ? "checked" : ""}/></div>
      <div class="field switch"><label for="ec">Echounterdrückung <small style="display:block;font-weight:400">nur bei Lautsprecher-Wiedergabe nötig</small></label><input type="checkbox" id="ec" ${settings.echoCancellation ? "checked" : ""}/></div>
      <div class="field switch"><label for="ks">Bildschirm anlassen</label><input type="checkbox" id="ks" ${settings.keepScreenOn ? "checked" : ""}/></div>
    </div></div>
    <div class="section"><h3>Offline</h3><div class="card">
      <div class="field"><small>Lädt alle gewählten Modelle jetzt herunter (WLAN empfohlen). Danach funktioniert die App ohne Internet.</small>
      <button class="btn secondary" id="pre">Modelle jetzt laden</button><small id="preS"></small></div>
      <div class="field"><small>Gerät: <span id="dev">${deviceInfo ? (deviceInfo.device === "webgpu" ? "WebGPU (schnell)" + (deviceInfo.hasF16 ? ", fp16" : "") : "WASM (CPU, langsamer)") : "wird geprüft …"}</span>${est ? ` · Speicher belegt: ${(est.usage / 1e9).toFixed(2)} GB von ${(est.quota / 1e9).toFixed(0)} GB` : ""}</small></div>
    </div></div>
  </div>`;
  const $ = (s) => $app.querySelector(s);
  $("#back").onclick = () => history.length > 1 ? history.back() : go("#/");
  const bind = (sel, key, conv = (x) => x, prop = "value") => ($(sel).onchange = (e) => { settings[key] = conv(e.target[prop]); saveSettings(); });
  bind("#asr", "asr"); bind("#llm", "llm"); bind("#lang", "language");
  $("#asr").addEventListener("change", () => ($("#asrNote").textContent = ASR_MODELS[settings.asr].note));
  $("#llm").addEventListener("change", () => ($("#llmNote").textContent = LLM_MODELS[settings.llm].note || "Kein LLM, nur Spracherkennung"));
  bind("#polish", "polish", Boolean, "checked"); bind("#intro", "autoNameFromIntro", Boolean, "checked"); bind("#prof", "useProfiles", Boolean, "checked");
  bind("#ns", "noiseSuppression", Boolean, "checked"); bind("#agc", "autoGain", Boolean, "checked"); bind("#ec", "echoCancellation", Boolean, "checked"); bind("#ks", "keepScreenOn", Boolean, "checked");
  $("#sens").oninput = (e) => { settings.sensitivity = +e.target.value; $("#sensV").textContent = settings.sensitivity; saveSettings(); };
  $app.querySelectorAll(".delp").forEach((b) => (b.onclick = async () => { await db.delProfile(b.dataset.n); viewSettings(); }));
  const l = (m) => {
    if (m.type === "device") { const d = $("#dev"); if (d) d.textContent = m.device === "webgpu" ? "WebGPU (schnell)" + (m.hasF16 ? ", fp16" : "") : "WASM (CPU, langsamer)"; }
    if (m.type === "download") { const s = $("#preS"); if (s && !m.done) s.textContent = `${m.label}: ${(m.loaded / 1e6).toFixed(0)} / ${(m.total / 1e6).toFixed(0)} MB`; }
    if (m.type === "preloadDone") { const s = $("#preS"); if (s) s.textContent = "Alle Modelle sind geladen. Die App funktioniert jetzt offline."; $("#pre").disabled = false; }
    if (m.type === "error") { const s = $("#preS"); if (s) s.textContent = "Fehler: " + m.message; $("#pre").disabled = false; }
  };
  listeners.add(l);
  cleanup = () => listeners.delete(l);
  $("#pre").onclick = () => { $("#pre").disabled = true; $("#preS").textContent = "Starte …"; getWorker().postMessage({ type: "preload", options: { asr: settings.asr, llm: settings.llm, modelHost: settings.modelHost } }); };
  getWorker().postMessage({ type: "device" });
}

// ---------- boot ----------
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(new URL("sw.js", document.baseURI).href).catch(() => {});
}
route();
