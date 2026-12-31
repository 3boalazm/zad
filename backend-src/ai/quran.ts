/**
 * Guards around Quran text in assistant answers.
 *
 * The lookup tools return a surah NUMBER and the verse text; a language model
 * then names the surah from memory and retypes the verse, and gets both wrong
 * now and then. Both are fixed here rather than asked for in the prompt.
 */

export const SURAH_NAMES: readonly string[] = (
  'الفاتحة البقرة آل_عمران النساء المائدة الأنعام الأعراف الأنفال التوبة يونس ' +
  'هود يوسف الرعد إبراهيم الحجر النحل الإسراء الكهف مريم طه ' +
  'الأنبياء الحج المؤمنون النور الفرقان الشعراء النمل القصص العنكبوت الروم ' +
  'لقمان السجدة الأحزاب سبأ فاطر يس الصافات ص الزمر غافر ' +
  'فصلت الشورى الزخرف الدخان الجاثية الأحقاف محمد الفتح الحجرات ق ' +
  'الذاريات الطور النجم القمر الرحمن الواقعة الحديد المجادلة الحشر الممتحنة ' +
  'الصف الجمعة المنافقون التغابن الطلاق التحريم الملك القلم الحاقة المعارج ' +
  'نوح الجن المزمل المدثر القيامة الإنسان المرسلات النبأ النازعات عبس ' +
  'التكوير الانفطار المطففين الانشقاق البروج الطارق الأعلى الغاشية الفجر البلد ' +
  'الشمس الليل الضحى الشرح التين العلق القدر البينة الزلزلة العاديات ' +
  'القارعة التكاثر العصر الهمزة الفيل قريش الماعون الكوثر الكافرون النصر ' +
  'المسد الإخلاص الفلق الناس'
)
  .split(' ')
  .map((name) => name.replace('_', ' '));

export const VERIFY_NOTE = 'راجع نصوص الآيات ومواضعها في المصحف قبل نقلها.';

/** Adds `surah_name` next to every `surah` number of a tool result. */
export function nameSurahs(result: string): string {
  return result.replace(/"surah":\s*(\d+)/g, (match, n: string) => {
    const name = SURAH_NAMES[Number(n) - 1];
    return name === undefined ? match : `${match}, "surah_name": "${name}"`;
  });
}

/** Verse texts found in a tool result. */
export function versesIn(result: string): string[] {
  const out: string[] = [];
  const pattern = /"ayah":\s*\d+,\s*"text":\s*"((?:[^"\\]|\\.)*)"/g;
  for (const match of result.matchAll(pattern)) {
    try {
      out.push((JSON.parse(`"${match[1]}"`) as string).replace(/\//g, ' '));
    } catch {
      // A result cut in the middle of an escape: skip that verse
    }
  }
  return out;
}

/** Letters only: no diacritics, one spelling of alef / yaa / taa marbuta. */
function words(text: string): string[] {
  return text
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .split(/[^\u0621-\u064A]+/)
    .filter((w) => w !== '');
}

/**
 * A quotation that is clearly meant to be one of the looked-up verses but does
 * not match it is replaced by the source text. Exact parts of a verse, with or
 * without an ellipsis, are left as they are.
 */
export function correctQuotes(answer: string, verses: readonly string[]): string {
  if (verses.length === 0) return answer;
  const known = verses.map((text) => ({ text, words: words(text) }));
  const joined = known.map((v) => ` ${v.words.join(' ')} `);

  return answer.replace(/([«﴿])([^«»﴿﴾]+)([»﴾])/g, (whole, open: string, quote: string, close: string) => {
    const all = words(quote);
    if (all.length < 3) return whole;

    const parts = quote.split(/…|\.{3}/).map((p) => words(p).join(' ')).filter((p) => p !== '');
    if (joined.some((verse) => parts.every((part) => verse.includes(` ${part} `)))) return whole;

    let best: { text: string; score: number } | null = null;
    for (const verse of known) {
      const vocabulary = new Set(verse.words);
      const score = all.filter((w) => vocabulary.has(w)).length / all.length;
      if (best === null || score > best.score) best = { text: verse.text, score };
    }
    return best !== null && best.score >= 0.7 ? `${open}${best.text}${close}` : whole;
  });
}
