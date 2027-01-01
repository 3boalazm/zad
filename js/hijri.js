/* ═══════════════════════════════════════════════════════════════════════
   زاد · التاريخ الهجري — المصدر الوحيد لكل الصفحات
   تقويم أم القرى + الإزاحة اليدوية التي يختارها المستخدم (zad_hijri_offset).
   يُحمَّل في <head> قبل أي سكربت آخر، فلا تحسب أي صفحة التاريخ بنفسها.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var MONTHS = ['محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة'];
  var ERA = { ar: 'هـ', ur: 'ہجری', bn: 'হিজরি', en: 'AH', fr: 'H', id: 'H', tr: 'H' };
  var REF = { y: 1447, m: 12, d: 1, at: [2026, 4, 18] }; /* 1 ذو الحجة 1447 = 18 مايو 2026 */

  var fmt = null;
  try {
    fmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { day: 'numeric', month: 'numeric', year: 'numeric' });
    if (fmt.resolvedOptions().calendar !== 'islamic-umalqura') fmt = null;
  } catch (e) { fmt = null; }

  function offset() {
    var n = 0;
    try { n = parseInt(localStorage.getItem('zad_hijri_offset') || '0', 10); } catch (e) {}
    return isNaN(n) || n < -3 || n > 3 ? 0 : n;
  }
  /* منتصف النهار: يوم التقويم نفسه مهما كان التوقيت الصيفي */
  function noon(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + (days || 0), 12);
  }
  /* بديل حسابي للمتصفحات التي لا تعرف أم القرى: أشهر 30 و29 بالتناوب */
  function approximate(date) {
    var diff = Math.round((date - new Date(REF.at[0], REF.at[1], REF.at[2], 12)) / 864e5);
    var y = REF.y, m = REF.m, d = diff;
    function length(x) { return x % 2 ? 30 : 29; }
    while (d >= length(m)) { d -= length(m); if (++m > 12) { m = 1; y++; } }
    while (d < 0) { if (--m < 1) { m = 12; y--; } d += length(m); }
    return [y, m, d + 1];
  }
  function parts(date) {
    if (!fmt) return approximate(date);
    var out = {};
    fmt.formatToParts(date).forEach(function (p) { out[p.type] = parseInt(p.value, 10); });
    return [out.year, out.month, out.day];
  }

  /* اليوم الهجري لتاريخ ميلادي (بتوقيت الجهاز) */
  function of(date) {
    var p = parts(noon(date || new Date(), offset()));
    return { year: p[0], month: p[1], day: p[2], y: p[0], m: p[1], d: p[2] };
  }
  /* التاريخ الميلادي ليوم هجري، أو null إن لم يوجد (30 في شهر من 29) */
  function toGreg(y, m, d) {
    var guess = Math.round((y - REF.y) * 354.367 + (m - REF.m) * 29.53 + (d - REF.d));
    var base = new Date(REF.at[0], REF.at[1], REF.at[2] + guess, 12);
    for (var i = 0; i <= 12; i++) {
      for (var s = i ? -1 : 1; s <= 1; s += 2) {
        var at = noon(base, i * s), p = parts(at);
        if (p[0] === y && p[1] === m && p[2] === d) {
          at = noon(at, -offset());
          return new Date(at.getFullYear(), at.getMonth(), at.getDate());
        }
      }
    }
    return null;
  }
  /* أقرب مجيء ليوم هجري ابتداءً من اليوم */
  function next(m, d, from) {
    var now = from || new Date(), h = of(now);
    var year = m < h.m || (m === h.m && d < h.d) ? h.y + 1 : h.y;
    return toGreg(year, m, d) || toGreg(year + 1, m, d);
  }
  function monthDays(y, m) {
    return Math.round((toGreg(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1) - toGreg(y, m, 1)) / 864e5);
  }

  function lang() {
    try { return (window.I18N && window.I18N.current) || localStorage.getItem('zad_lang') || 'ar'; } catch (e) { return 'ar'; }
  }
  function monthName(m, l) {
    l = l || lang();
    if (l === 'ar') return MONTHS[m - 1];
    try {
      /* وسط الشهر بلا إزاحة، فلا ينزلق الاسم إلى الشهر المجاور */
      var at = noon(toGreg(1448, m, 15), offset());
      var p = new Intl.DateTimeFormat(l + '-u-ca-islamic-umalqura', { month: 'long', day: 'numeric' }).formatToParts(at);
      return p.filter(function (x) { return x.type === 'month'; })[0].value;
    } catch (e) { return MONTHS[m - 1]; }
  }
  function era(l) { return ERA[l || lang()] || 'AH'; }
  function label(date) {
    var h = of(date);
    return h.d + ' ' + monthName(h.m) + ' ' + h.y + ' ' + era();
  }

  window.ZadHijri = { of: of, toGreg: toGreg, next: next, monthDays: monthDays, monthName: monthName, era: era, label: label, offset: offset };
})();
