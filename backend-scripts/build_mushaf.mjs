/**
 * Builds the static mushaf data used by mushaf-pages.html.
 *
 *   node backend-scripts/build_mushaf.mjs <sources-dir>
 *
 * <sources-dir> holds: mushaf-layout/ (branch v2, mushaf/QPC1 + fonts/QPC1),
 * islamic-db/ (quran_database/Quran Font/word_qeraat), shamarly/shamarly-layout.json,
 * topics/topics.json. Provenance and licences: js/data/mushaf/SOURCES.md.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.resolve(process.argv[2] ?? path.join(root, '..', 'mushaf-sources'));
const out = path.join(root, 'js', 'data', 'mushaf');
const fontsOut = path.join(root, 'fonts', 'qpc1');

const read = (...p) => JSON.parse(readFileSync(path.join(src, ...p), 'utf8'));
const write = (rel, data) => writeFileSync(path.join(out, rel), JSON.stringify(data));
const pad = (n) => String(n).padStart(3, '0');
const isNumber = (w) => /^[\u0660-\u06690-9\u06DD\s]+$/.test(w);
/** Unicode text of a word without the ayah number glued to it. */
const bare = (w) => w.replace(/[\s\u00A0]*\u06DD?[\u0660-\u0669]+$/, '').trim();

for (const dir of ['p', 's', 'words', 'qiraat']) mkdirSync(path.join(out, dir), { recursive: true });
mkdirSync(fontsOut, { recursive: true });

/* ── 1405H pages (QPC V1 glyphs, one font per page) ─────────────────────── */
const words = []; // words[surah][ayah] = [text]
const byLocation = new Map(); // "s:a:w" -> text
const pageOf = {}; // "s:a" -> first page
const shamarlyOf = {}; // "s:a" -> first Shamarly page
const surahPage = {};

for (let p = 1; p <= 604; p += 1) {
  const page = read('mushaf-layout', 'mushaf', 'QPC1', `page-${pad(p)}.json`);
  const lines = page.lines.map((line) => {
    if (line.type === 'surah-header') {
      const s = Number(line.surah);
      surahPage[s] ??= p;
      return ['h', s];
    }
    if (line.type === 'basmala') return ['b'];
    return ['t', line.words.map((word) => {
      const [s, a, w] = word.location.split(':').map(Number);
      pageOf[`${s}:${a}`] ??= p;
      const text = bare(word.word);
      if (text && !isNumber(word.word)) {
        byLocation.set(word.location, text);
        ((words[s] ??= [])[a] ??= [])[w - 1] = text;
      }
      return [s, a, w, word.qpcV1, isNumber(word.word) ? '' : text];
    })];
  });
  write(`p/${pad(p)}.json`, lines);
  copyFileSync(path.join(src, 'mushaf-layout', 'fonts', 'QPC1', `p${pad(p)}.woff2`), path.join(fontsOut, `p${pad(p)}.woff2`));
}
copyFileSync(path.join(src, 'mushaf-layout', 'fonts', 'QPC1', 'QPC1BSML.ttf'), path.join(fontsOut, 'QPC1BSML.ttf'));

for (let s = 1; s <= 114; s += 1) {
  write(`words/${pad(s)}.json`, words[s].slice(1).map((ayah) => ayah.filter(Boolean)));
}

/* ── Shamarly: same words, the Shamarly line breaks (521 pages) ─────────── */
const shamarly = read('shamarly', 'shamarly-layout.json');
const unresolved = [];
// QPC writes a few pairs as one word ("بَعْدَ مَا", "إِلْ يَاسِينَ") where Shamarly
// counts two. Renumber those ayat so every Shamarly location finds its word.
const shamarlyCount = {};
for (const page of shamarly.pages) {
  for (const item of page.lines.flatMap((l) => l.items ?? [])) {
    const [s, a, w] = item.split(':');
    if (Number(w)) shamarlyCount[`${s}:${a}`] = Math.max(shamarlyCount[`${s}:${a}`] ?? 0, Number(w));
  }
}
const shamarlyText = new Map(byLocation);
for (const [key, count] of Object.entries(shamarlyCount)) {
  const [s, a] = key.split(':').map(Number);
  const own = words[s][a].filter(Boolean);
  if (own.length === count) continue;
  const split = [];
  for (const token of own.join(' ').split(/\s+/)) {
    // A lone waqf mark belongs to the word before it.
    if (/[\u0621-\u064A\u0671]/.test(token)) split.push(token);
    else split[split.length - 1] += ` ${token}`;
  }
  if (split.length !== count) throw new Error(`Shamarly word count differs in ${key}: ${count} vs ${split.length}`);
  split.forEach((text, i) => shamarlyText.set(`${key}:${i + 1}`, text));
}
for (const page of shamarly.pages) {
  const lines = page.lines.map((line) => {
    if (line.kind === 'surah_header') return ['h', line.surah];
    if (line.kind === 'basmala') return ['b'];
    const items = line.items.map((item) => {
      const [s, a, w] = item.split(':');
      shamarlyOf[`${s}:${a}`] ??= page.page;
      if (w === 'E') return [Number(s), Number(a), 0, '', ''];
      if (w === 'R') return [Number(s), Number(a), -1, '', '۞'];
      const text = shamarlyText.get(item);
      if (!text) unresolved.push(item);
      return [Number(s), Number(a), Number(w), '', text ?? ''];
    });
    return [line.kind === 'centred_text' ? 'c' : 't', items];
  });
  write(`s/${pad(page.page)}.json`, lines);
}
if (unresolved.length) throw new Error(`Shamarly words without text: ${unresolved.slice(0, 10)} (${unresolved.length})`);

/* ── Tajweed (colour) edition: QCF V4 page layouts, fonts load at runtime ── */
mkdirSync(path.join(out, 't'), { recursive: true });
const tajPages = [];
for (let p = 1; p <= 604; p += 1) tajPages.push(read('tajweed', 'pages', `${pad(p)}.json`).l);
// The layouts name only the ayah of each glyph: count them to number the words.
const glyphs = {};
for (const line of tajPages.flat()) {
  if (Array.isArray(line)) for (const [key] of line) glyphs[key] = (glyphs[key] ?? 0) + 1;
}
const tajPageOf = {};
const seenOf = {};
const oddAyat = [];
tajPages.forEach((lines, i) => {
  write(`t/${pad(i + 1)}.json`, lines.map((line) => {
    if (line.h) return ['h', line.h];
    if (line.b) return ['b'];
    return ['t', line.flatMap(([key, glyph]) => {
      const [s, a] = key.split(':').map(Number);
      tajPageOf[key] ??= i + 1;
      const n = (seenOf[key] = (seenOf[key] ?? 0) + 1);
      const text = words[s][a].filter(Boolean);
      const chars = [...glyph];
      const last = n === glyphs[key];
      // The ayah number is either its own glyph or glued to the last word.
      if (last && glyphs[key] === text.length + 1) return [[s, a, 0, glyph, '']];
      if (last && chars.length > 1) {
        return [[s, a, n, chars.slice(0, -1).join(''), text[n - 1] ?? ''], [s, a, 0, chars.at(-1), '']];
      }
      if (last && glyphs[key] !== text.length) oddAyat.push(key);
      return [[s, a, n, glyph, text[n - 1] ?? '']];
    })];
  }));
});
const tajIndex = read('tajweed', 'index.json');
const recitations = read('tajweed', 'mushaf.json').reciters;
write('recitations.json', recitations.map((r) => ({
  k: r.k, n: r.ar, m: r.t, u: r.url, s: r.s, r: r.r,
})));

/* ── Index: where every surah, juz and ayah starts ──────────────────────── */
const surahs = JSON.parse(readFileSync(path.join(root, 'js/data/quran/surahs.json'), 'utf8'));
const pages = {};
const sPages = {};
const tPages = {};
for (let s = 1; s <= 114; s += 1) {
  pages[s] = words[s].slice(1).map((_, i) => pageOf[`${s}:${i + 1}`]);
  sPages[s] = words[s].slice(1).map((_, i) => shamarlyOf[`${s}:${i + 1}`]);
  tPages[s] = words[s].slice(1).map((_, i) => tajPageOf[`${s}:${i + 1}`]);
}
write('index.json', {
  surahs: surahs.surahs.map((x) => [x.name, x.ayahs, x.type]),
  pageJuz: surahs.pageJuz,
  pages,
  shamarlyPages: sPages,
  tajweedPages: tPages,
  tajweedBasmala: tajIndex.basmala,
  // First ayah of each of the 30 ajza.
  juzStart: Array.from({ length: 30 }, (_, i) => JSON.parse(readFileSync(path.join(root, 'js/data/quran/juz', `${String(i + 1).padStart(2, '0')}.json`), 'utf8')).ayahs[0].slice(0, 2)),
});

/* ── Qira'at: only the words where the readers differ ───────────────────── */
const qDir = ['islamic-db', 'quran_database', 'Quran Font', 'word_qeraat'];
for (let s = 1; s <= 114; s += 1) {
  const byAyah = {};
  for (const ayah of read(...qDir, `sura_${pad(s)}.json`)) {
    for (const w of ayah.words) {
      if (!w.has_khilaf) continue;
      const content = w.content
        .replace(/\n?---\{عند الوصل\}---\n?لا خلاف بين القراء في هذا الموضع\s*$/, '')
        .trim();
      (byAyah[w.aya_number] ??= []).push([w.word, content]);
    }
  }
  write(`qiraat/${pad(s)}.json`, byAyah);
}

/* ── Topics ─────────────────────────────────────────────────────────────── */
const topics = read('topics', 'topics.json');
write('topics.json', Object.fromEntries(topics.surahs.map((s) => [
  s.number,
  s.topics.map((t) => [t.from, t.to, t.topic, t.family_color, t.category, t.ayahs ?? null]),
])));

/* ── Mutashabihat: ayat that share a run of words ───────────────────────── */
const normalise = (t) => t
  .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08FF\u0640]/g, '')
  .replace(/[\u0671\u0623\u0625\u0622]/g, '\u0627')
  .replace(/ى/g, 'ي')
  .replace(/ة/g, 'ه')
  .replace(/^[وف](?=.{3})/, '');

const verses = [];
for (let s = 1; s <= 114; s += 1) {
  for (let a = 1; a < words[s].length; a += 1) {
    verses.push({ key: `${s}:${a}`, t: words[s][a].filter(Boolean).map(normalise).filter(Boolean) });
  }
}
const grams = new Map();
verses.forEach((v, i) => {
  for (let k = 0; k + 3 <= v.t.length; k += 1) {
    const g = `${v.t[k]} ${v.t[k + 1]} ${v.t[k + 2]}`;
    if (!grams.has(g)) grams.set(g, new Set());
    grams.get(g).add(i);
  }
  // Ayat of two words or fewer can only be matched as a whole.
  if (v.t.length === 2) {
    const g = `=${v.t.join(' ')}`;
    if (!grams.has(g)) grams.set(g, new Set());
    grams.get(g).add(i);
  }
});
const pairs = new Set();
for (const set of grams.values()) {
  if (set.size > 80) continue; // stock phrases ("إن الله كان") are not a confusion
  const list = [...set];
  for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) pairs.add(list[i] * 10000 + list[j]);
}
/** Longest common run of words, and longest common subsequence. */
function shared(a, b) {
  let run = 0;
  let prevRun = new Array(b.length + 1).fill(0);
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const r = new Array(b.length + 1).fill(0);
    const l = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] === b[j - 1]) {
        r[j] = prevRun[j - 1] + 1;
        l[j] = prev[j - 1] + 1;
        run = Math.max(run, r[j]);
      } else l[j] = Math.max(prev[j], l[j - 1]);
    }
    prevRun = r;
    prev = l;
  }
  return [run, prev[b.length]];
}
const found = {};
for (const pair of pairs) {
  const a = verses[Math.floor(pair / 10000)];
  const b = verses[pair % 10000];
  const [run, lcs] = shared(a.t, b.t);
  const min = Math.min(a.t.length, b.t.length);
  const alike = (run === min && run >= 2 && a.t.length === b.t.length)
    || run >= 5
    || (run >= 3 && lcs >= 6 && lcs / min >= 0.45)
    || (run >= 3 && run / min >= 0.6);
  if (!alike) continue;
  const score = lcs / Math.max(a.t.length, b.t.length) + run / 100;
  (found[a.key] ??= []).push([b.key, score]);
  (found[b.key] ??= []).push([a.key, score]);
}
const similar = Object.fromEntries(Object.entries(found).map(([key, list]) => [
  key,
  list.sort((x, y) => y[1] - x[1]).slice(0, 12).map(([other]) => other),
]));
write('mutashabihat.json', similar);

console.log(`tajweed ayat with an unexpected glyph count: ${oddAyat.length} ${oddAyat.slice(0, 12).join(' ')}`);
console.log(`pages 604 + shamarly ${shamarly.pages.length}; words ${byLocation.size}; ayat with similar ayat ${Object.keys(similar).length}`);
