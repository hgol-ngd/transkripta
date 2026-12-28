// Pure-JS helpers for speaker diarization: segment cleanup, clustering, turns.
// No model code here, so it can be unit-tested in Node.

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) + 1e-9);
}

export function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) + 1e-9;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

export function weightedMean(vectors, weights) {
  const dim = vectors[0].length;
  const out = new Float32Array(dim);
  let wsum = 0;
  vectors.forEach((v, k) => {
    const w = weights ? weights[k] : 1;
    wsum += w;
    for (let i = 0; i < dim; i++) out[i] += v[i] * w;
  });
  for (let i = 0; i < dim; i++) out[i] /= wsum || 1;
  return normalize(out);
}

// pyannote/segmentation-3.0 powerset classes (3 local speakers, max 2 at once)
// 0: none, 1: A, 2: B, 3: C, 4: A+B, 5: A+C, 6: B+C
const POWERSET = [[], [1], [2], [3], [1, 2], [1, 3], [2, 3]];

/**
 * Turns per-window raw pyannote segments into clean local speech segments.
 * rawSegments: [{id, start, end}] in window-relative seconds.
 * Returns [{local, start, end, overlap}] in absolute seconds.
 */
export function cleanWindowSegments(rawSegments, offset, opts = {}) {
  const minDur = opts.minDur ?? 0.2;
  const maxGap = opts.maxGap ?? 0.35;
  const out = [];
  let prevSingle = null;
  for (const s of rawSegments) {
    const spk = POWERSET[s.id] || [];
    if (spk.length === 0) { continue; }
    let local, overlap = false;
    if (spk.length === 1) { local = spk[0]; prevSingle = local; }
    else {
      overlap = true;
      // attribute overlap to the speaker who was talking before, else first one
      local = spk.includes(prevSingle) ? prevSingle : spk[0];
    }
    const seg = { local, start: s.start + offset, end: s.end + offset, overlap };
    const last = out.at(-1);
    if (last && last.local === local && seg.start - last.end <= maxGap) {
      last.end = seg.end;
      last.overlap = last.overlap || overlap;
    } else out.push(seg);
  }
  return out.filter((s) => s.end - s.start >= minDur);
}

/**
 * Window boundaries cut speech in two. Join segments that touch across a boundary
 * (gap < maxGap) so they get one reliable voice fingerprint.
 */
export function joinAcrossWindows(segments, windowSec = 10, maxGap = 0.15) {
  const out = [];
  for (const s of [...segments].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    const boundary = last ? Math.round(last.end / windowSec) * windowSec : -1;
    if (last && last.window !== s.window && Math.abs(last.end - boundary) < 0.1 && Math.abs(s.start - boundary) < maxGap) {
      // keep the identity (window/local) of the longer part
      if (s.end - s.start > last.end - last.start) { last.window = s.window; last.local = s.local; }
      last.end = s.end;
      last.overlap = last.overlap || s.overlap;
      last.joined = true;
    } else out.push({ ...s });
  }
  return out;
}

/**
 * Average-linkage agglomerative clustering on cosine similarity.
 * items: [{emb: Float32Array (normalized), weight}]
 * Stops when best similarity < threshold, or when numClusters reached (if given).
 * Returns array of cluster labels (0..k-1).
 */
export function agglomerative(items, { threshold = 0.5, numClusters = 0 } = {}) {
  const n = items.length;
  if (n === 0) return [];
  let clusters = items.map((it, i) => ({ members: [i], weight: it.weight, centroid: it.emb }));
  // similarity matrix between clusters (average linkage approximated by weighted centroid similarity)
  const sim = (a, b) => cosine(a.centroid, b.centroid);
  while (clusters.length > 1) {
    let best = -Infinity, bi = -1, bj = -1;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const s = sim(clusters[i], clusters[j]);
        if (s > best) { best = s; bi = i; bj = j; }
      }
    }
    const mustMerge = numClusters > 0 && clusters.length > numClusters;
    const mayMerge = numClusters > 0 ? clusters.length > numClusters : best >= threshold;
    if (!mustMerge && !mayMerge) break;
    const a = clusters[bi], b = clusters[bj];
    const members = a.members.concat(b.members);
    const centroid = weightedMean(members.map((m) => items[m].emb), members.map((m) => items[m].weight));
    const merged = { members, weight: a.weight + b.weight, centroid };
    clusters = clusters.filter((_, k) => k !== bi && k !== bj);
    clusters.push(merged);
  }
  // order clusters by first appearance (members are in time order of items)
  clusters.sort((a, b) => Math.min(...a.members) - Math.min(...b.members));
  const labels = new Array(n).fill(0);
  clusters.forEach((c, k) => c.members.forEach((m) => { labels[m] = k; }));
  return labels;
}

/**
 * Full assignment of speakers to segments.
 * segments: [{start, end, window, local, emb?: Float32Array}] sorted by start.
 * profiles: [{name, emb}] known voices (optional).
 * Returns { segments (with .speaker), speakers: [{id, name, centroid, duration}] }
 */
export function assignSpeakers(segments, opts = {}) {
  const { threshold = 0.5, numClusters = 0, profiles = [], profileThreshold = 0.55, minClusterSec = 1.5 } = opts;
  const withEmb = segments.map((s, i) => ({ s, i })).filter((x) => x.s.emb);
  if (withEmb.length === 0) {
    segments.forEach((s) => { s.speaker = 0; });
    return { segments, speakers: [{ id: 0, name: null, centroid: null, duration: total(segments) }] };
  }
  const items = withEmb.map((x) => ({ emb: x.s.emb, weight: Math.min(x.s.end - x.s.start, 10) }));
  let labels = agglomerative(items, { threshold, numClusters });
  withEmb.forEach((x, k) => { x.s.speaker = labels[k]; });

  // centroids + refinement (one k-means style reassignment pass, twice)
  let centroids = computeCentroids(segments);
  for (let iter = 0; iter < 2; iter++) {
    for (const x of withEmb) {
      let best = x.s.speaker, bestSim = -Infinity;
      for (const [id, c] of centroids) {
        const sv = cosine(x.s.emb, c);
        if (sv > bestSim) { bestSim = sv; best = id; }
      }
      x.s.speaker = best;
    }
    centroids = computeCentroids(segments);
  }

  // merge tiny clusters (likely noise) into the most similar larger one
  if (!numClusters) {
    const dur = durations(segments);
    for (const [id, c] of [...centroids]) {
      if ((dur.get(id) || 0) < minClusterSec && centroids.size > 1) {
        let best = null, bestSim = -Infinity;
        for (const [id2, c2] of centroids) {
          if (id2 === id || (dur.get(id2) || 0) < minClusterSec) continue;
          const sv = cosine(c, c2);
          if (sv > bestSim) { bestSim = sv; best = id2; }
        }
        if (best !== null) {
          segments.forEach((s) => { if (s.speaker === id) s.speaker = best; });
          centroids.delete(id);
        }
      }
    }
    centroids = computeCentroids(segments);
  }

  // segments without embedding: same window + same local speaker -> inherit; else nearest neighbour in time
  for (const s of segments) {
    if (s.emb) continue;
    // directly adjacent speech (no pause) is most likely the same person
    const touching = segments.filter((o) => o.emb && (Math.abs(o.start - s.end) < 0.05 || Math.abs(s.start - o.end) < 0.05));
    const mate = segments.find((o) => o.emb && o.window === s.window && o.local === s.local);
    if (mate) { s.speaker = mate.speaker; continue; }
    if (touching.length === 1) { s.speaker = touching[0].speaker; continue; }
    let best = null, bestDist = Infinity;
    for (const o of segments) {
      if (!o.emb) continue;
      const d = Math.max(0, o.start - s.end, s.start - o.end);
      if (d < bestDist) { bestDist = d; best = o; }
    }
    s.speaker = best ? best.speaker : 0;
  }

  // relabel to 0..k-1 by first appearance
  const order = [];
  for (const s of [...segments].sort((a, b) => a.start - b.start)) if (!order.includes(s.speaker)) order.push(s.speaker);
  const remap = new Map(order.map((id, k) => [id, k]));
  segments.forEach((s) => { s.speaker = remap.get(s.speaker); });
  centroids = computeCentroids(segments);
  const dur = durations(segments);

  const speakers = order.map((_, k) => ({ id: k, name: null, centroid: centroids.get(k) || null, duration: dur.get(k) || 0, matchedProfile: null }));

  // match against known voice profiles (greedy, best pairs first)
  if (profiles.length) {
    const pairs = [];
    for (const sp of speakers) {
      if (!sp.centroid) continue;
      profiles.forEach((p, pi) => pairs.push({ sp, pi, sim: cosine(sp.centroid, p.emb) }));
    }
    pairs.sort((a, b) => b.sim - a.sim);
    const usedP = new Set(), usedS = new Set();
    for (const pr of pairs) {
      if (pr.sim < profileThreshold) break;
      if (usedP.has(pr.pi) || usedS.has(pr.sp.id)) continue;
      usedP.add(pr.pi); usedS.add(pr.sp.id);
      pr.sp.name = profiles[pr.pi].name;
      pr.sp.matchedProfile = { name: profiles[pr.pi].name, similarity: pr.sim };
    }
  }
  return { segments, speakers };
}

function computeCentroids(segments) {
  const groups = new Map();
  for (const s of segments) {
    if (!s.emb || s.speaker == null) continue;
    if (!groups.has(s.speaker)) groups.set(s.speaker, { v: [], w: [] });
    const g = groups.get(s.speaker);
    g.v.push(s.emb); g.w.push(Math.min(s.end - s.start, 10));
  }
  const out = new Map();
  for (const [id, g] of groups) out.set(id, weightedMean(g.v, g.w));
  return out;
}

function durations(segments) {
  const m = new Map();
  for (const s of segments) m.set(s.speaker, (m.get(s.speaker) || 0) + (s.end - s.start));
  return m;
}

function total(segments) { return segments.reduce((a, s) => a + s.end - s.start, 0); }

/**
 * Merge consecutive segments of the same speaker into speaking turns.
 */
export function buildTurns(segments, { maxGap = 1.2, maxLen = 28 } = {}) {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const turns = [];
  for (const s of sorted) {
    const last = turns.at(-1);
    if (last && last.speaker === s.speaker && s.start - last.end <= maxGap && s.end - last.start <= maxLen) {
      last.end = Math.max(last.end, s.end);
    } else if (last && s.start < last.end && s.end <= last.end) {
      // fully contained in previous turn of another speaker (overlap) -> skip, audio is already transcribed
      continue;
    } else {
      turns.push({ speaker: s.speaker, start: s.start, end: s.end });
    }
  }
  return turns;
}
