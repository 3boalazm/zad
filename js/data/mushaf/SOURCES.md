# مصادر بيانات مصحف الصفحات

تولّدها `backend-scripts/build_mushaf.mjs`. التشابه اللفظي (`mutashabihat.json`) محسوب آليًا منها.

| البيانات | المصدر | الرخصة |
|---|---|---|
| المصحف الملوّن (`t/`, `recitations.json`) وإصلاح التوقيت في `js/mushaf-hifz.js` | Tajweed Mushaf Reader 1.2.1 لمعتز محمدي (moatazmohammady.com/tajweed-mushaf) | GPL-2.0-or-later |
| خطوط التجويد (تُجلب أثناء القراءة) | verses.quran.foundation — خطوط مجمع الملك فهد QCF V4 | شروط المجمع |
| صفحات وخطوط طبعة 1405هـ (`p/`, `words/`, `fonts/qpc1/`) | github.com/zonetecde/mushaf-layout (فرع v2) — الخطوط لمجمع الملك فهد | المستودع **بلا رخصة**؛ للخطوط شروط المجمع (لا إعلانات، مع ذكر المصدر) |
| القراءات (`qiraat/`) | github.com/alheekmahlib/Islamic_database | **بلا رخصة** |
| أسطر الشمرلي (`s/`) | github.com/HamzaFouad/shamarly-layout — Shamarly page layout by Tasmee (tasmee.net) | CC BY 4.0 — إصدار تجريبي لم يراجعه بشر بعد |
| الموضوعات (`topics.json`) | github.com/meibassam/Quran-Data-JSON (عن كتاب «التفسير الموضوعي»، دار غار حراء) | MIT للمستودع |
| محرّك التسميع (`js/vendor/tilawa/`) | github.com/yazinsai/tilawa — `@tilawa/core` 3.1.0 | MIT |
