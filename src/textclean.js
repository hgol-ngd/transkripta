// Remove well-known Whisper hallucinations (on silence / noise) and repetition loops.
const HALLU = [
  /untertitel (?:im auftrag des|von|der|erstellt)[^.]*\.?/gi,
  /untertitelung[^.]*\.?/gi,
  /copyright[^.]*\.?/gi,
  /vielen dank (?:fürs|für's|für das) zuschauen[.!]?/gi,
  /(?:bis zum nächsten mal|tschüss)\s*[.!]*$/gi,
  /swr \d+|zdf(?: für funk)?|ard text|amara\.org[^.]*\.?/gi,
  /thank you for watching[.!]?/gi,
  /\[(?:musik|music|applaus|lachen|stille|blank_audio)\]/gi,
  /\*(?:musik|music)\*/gi,
];

export function cleanTranscript(text, { isShort = false } = {}) {
  if (!text) return "";
  let t = text.trim();
  for (const re of HALLU) t = t.replace(re, " ");
  t = collapseRepeats(t);
  t = t.replace(/\s+/g, " ").replace(/\s+([,.!?;:])/g, "$1").trim();
  if (/^[.,!?…\s-]*$/.test(t)) return "";
  // a lone "Danke." on a very short chunk is usually a hallucination
  if (isShort && /^(danke|vielen dank|tschüss|okay)[.!]?$/i.test(t)) return "";
  return t;
}

// "das ist das ist das ist das ist" -> "das ist"
function collapseRepeats(t) {
  const words = t.split(/\s+/);
  for (let n = 1; n <= 8; n++) {
    let i = 0;
    const out = [];
    while (i < words.length) {
      const gram = words.slice(i, i + n).join(" ").toLowerCase();
      let reps = 1;
      while (gram && words.slice(i + reps * n, i + (reps + 1) * n).join(" ").toLowerCase() === gram) reps++;
      if (reps >= 3) { out.push(...words.slice(i, i + n)); i += reps * n; }
      else { out.push(words[i]); i++; }
    }
    words.length = 0; words.push(...out);
  }
  return words.join(" ");
}

const FILLERS = new Set(["äh", "ähm", "öh", "hm", "hmm", "mhm", "äh,", "also", "halt", "quasi", "sozusagen", "eben", "ja", "naja", "genau"]);
const words = (s) => s.toLowerCase().replace(/[.,!?;:„“"()«»…–-]/g, " ").split(/\s+/).filter(Boolean);

/**
 * Guard against an LLM that "corrects" by deleting or rewriting content.
 * Accepts the correction only if it is mostly word substitutions / punctuation,
 * and at most a few (filler) words were dropped.
 */
export function acceptCorrection(src, out) {
  const a = words(src), b = words(out);
  if (!b.length) return false;
  // LCS on words
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const removed = [], added = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) removed.push(a[i++]);
    else added.push(b[j++]);
  }
  while (i < n) removed.push(a[i++]);
  while (j < m) added.push(b[j++]);
  const removedContent = removed.filter((w) => !FILLERS.has(w));
  const maxChanges = Math.max(2, Math.round(n * 0.3));
  if (removedContent.length > maxChanges || added.length > maxChanges + 1) return false;
  // content words may only be replaced (substitution), not dropped
  if (removedContent.length > added.length) return false;
  return true;
}
