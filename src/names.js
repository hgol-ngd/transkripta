// Detect self-introductions in German (and some English) transcript text.
const NAME_RE = /^([A-ZÄÖÜ][a-zäöüß]+(?:[- ][A-ZÄÖÜ][a-zäöüß]+)?)/;
const TRIGGERS = [
  /\b(?:ich bin|ich heiße|ich heisse|mein name ist|mein name lautet|man nennt mich|hier ist|hier spricht)\s+(?:(?:der|die|also|ähm|äh|halt)\s+)*/gi,
  /\b(?:my name is|i am|i'm|this is)\s+/gi,
];
const SUFFIX_RE = /\b([A-ZÄÖÜ][a-zäöüß]+)\s+(?:ist mein name|heiße ich|mein name)\b/i;
// words that are capitalised after "ich bin" but are not names
const STOP = new Set(`Ich Du Er Sie Es Wir Ihr Hier Da Dabei Heute Jetzt Auch Nicht Noch Schon Gerade Eigentlich Ja Nein Also Und Aber Der Die Das Ein Eine Einer Froh Neu Seit Schon Mal Gespannt Hauptsächlich Zuständig Verantwortlich Bei Im In Am Aus Von Für Mit Leiter Leiterin Projektleiter Projektleiterin Geschäftsführer Geschäftsführerin Chef Chefin Kollege Kollegin Teil Student Studentin Entwickler Entwicklerin Herr Frau Doktor Dr Mitarbeiter Mitarbeiterin Interessiert Fertig Okay Ok Gut Sehr Total Ganz Wieder Dran Dafür Der Die Hallo Guten Morgen Tag Abend Moderator Moderatorin Gast The A An Not So Just Here Happy Glad Sorry Going Really Very`.split(/\s+/));

export function detectName(text) {
  if (!text) return null;
  const t = text.replace(/[„“"»«]/g, " ");
  for (const re of TRIGGERS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(t))) {
      const rest = t.slice(m.index + m[0].length);
      const nm = rest.match(NAME_RE);
      if (!nm) continue;
      let parts = nm[1].split(/ /);
      // drop trailing word if it is a stop word ("Anna Und" never happens, but "Peter Und" from bad casing might)
      parts = parts.filter((p, i) => i === 0 || !STOP.has(p));
      if (STOP.has(parts[0].split("-")[0])) continue;
      if (parts[0].length < 2) continue;
      return parts.join(" ");
    }
  }
  const sm = t.match(SUFFIX_RE);
  if (sm && !STOP.has(sm[1])) return sm[1];
  return null;
}

/**
 * Given turns [{speaker, text, start}], name speakers from their intros.
 * Earlier intros win. Names never assigned twice. Existing names are kept.
 */
export function nameSpeakersFromIntros(turns, speakers, { maxIntroSec = Infinity } = {}) {
  const used = new Set(speakers.filter((s) => s.name).map((s) => s.name.toLowerCase()));
  const found = [];
  for (const t of turns) {
    if (t.start > maxIntroSec) break;
    const sp = speakers.find((s) => s.id === t.speaker);
    if (!sp || sp.name) continue;
    const name = detectName(t.text);
    if (name && !used.has(name.toLowerCase())) {
      sp.name = name; sp.nameSource = "intro"; sp.introAt = t.start;
      used.add(name.toLowerCase());
      found.push({ speaker: sp.id, name, at: t.start });
    }
  }
  return found;
}
