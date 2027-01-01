/* ═══════════════════════════════════════════════════════════════════════
   زاد · مصحف الصفحات
   صفحات مطابقة للمطبوع (المدينة 1405هـ / الشمرلي)، ومع كل آية: التلاوة،
   التفسير، القراءات، المتشابهات، الموضوع، العلامة، والتسميع.
   البيانات ملفات ثابتة يولّدها backend-scripts/build_mushaf.mjs.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var DATA = 'js/data/mushaf/';
  var KEY = 'zad_mushaf_pages'; /* {edition, page:{tajweed,1405,shamarly}, marks:[], colors, theme, hifz} */
  var PAGES = { tajweed: 604, '1405': 604, shamarly: 521 };
  var FOLDER = { tajweed: 't/', '1405': 'p/', shamarly: 's/' };
  var AR = function (n) { return String(n).replace(/\d/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'[d]; }); };
  var pad = function (n) { return ('00' + n).slice(-3); };
  var $ = function (id) { return document.getElementById(id); };

  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}
  var state = {
    edition: PAGES[saved.edition] ? saved.edition : 'tajweed',
    page: Object.assign({ tajweed: 1, '1405': 1, shamarly: 1 }, saved.page),
    hifz: saved.hifz || {},
    marks: Array.isArray(saved.marks) ? saved.marks : [],
    colors: !!saved.colors,
    theme: saved.theme || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  };
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }

  /* ── تحميل البيانات ────────────────────────────────────────────────── */
  var cache = new Map();
  function load(path) {
    if (!cache.has(path)) {
      cache.set(path, fetch(DATA + path).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).catch(function (e) { cache.delete(path); throw e; }));
    }
    return cache.get(path);
  }
  var index; /* index.json */
  var topics; /* topics.json */

  var fonts = new Map();
  function pageFont(n) {
    if (!fonts.has(n)) {
      var face = new FontFace('qpc-p' + n, 'url(fonts/qpc1/p' + pad(n) + '.woff2)');
      fonts.set(n, face.load().then(function (f) { document.fonts.add(f); })
        .catch(function (e) { fonts.delete(n); throw e; }));
    }
    return fonts.get(n);
  }

  /* خطوط التجويد الملوّنة (QCF V4) تُجلب من Quran Foundation وتُحفظ للعمل بلا إنترنت. */
  var TAJWEED_CACHE = 'zad-mushaf-tajweed';
  function tajweedUrl(n) { return 'https://verses.quran.foundation/fonts/quran/hafs/v4/colrv1/woff2/p' + n + '.woff2'; }
  function tajweedFile(n) {
    var url = tajweedUrl(n);
    var store = window.caches ? caches.open(TAJWEED_CACHE) : Promise.resolve(null);
    return store.catch(function () { return null; }).then(function (c) {
      return (c ? c.match(url) : Promise.resolve(null)).then(function (hit) {
        if (hit) return hit;
        return fetch(url).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          if (c) c.put(url, r.clone()).catch(function () {});
          return r;
        });
      });
    });
  }
  function tajweedFont(n) {
    var key = 'tj' + n;
    if (!fonts.has(key)) {
      fonts.set(key, tajweedFile(n)
        .then(function (r) { return r.arrayBuffer(); })
        .then(function (buf) { return new FontFace('tj-p' + n, buf).load(); })
        .then(function (f) { document.fonts.add(f); })
        .catch(function (e) { fonts.delete(key); throw e; }));
    }
    return fonts.get(key);
  }
  function editionFont(ed, n) {
    if (ed === 'tajweed') return Promise.all([tajweedFont(n), tajweedFont(1)]); /* البسملة بخط الصفحة ١ */
    if (ed === '1405') return pageFont(n);
    return document.fonts.load('24px "Amiri Quran"');
  }

  /* ── أدوات المواضع ─────────────────────────────────────────────────── */
  function surahName(s) { return index.surahs[s - 1][0]; }
  function pageMap() {
    return state.edition === '1405' ? index.pages : state.edition === 'tajweed' ? index.tajweedPages : index.shamarlyPages;
  }
  function pageOf(s, a) { return pageMap()[s][a - 1]; }
  function juzOf(s, a) {
    var j = 1;
    for (var i = 0; i < 30; i++) {
      var start = index.juzStart[i];
      if (s > start[0] || (s === start[0] && a >= start[1])) j = i + 1;
    }
    return j;
  }
  function topicRows(s, a) {
    return (topics[s] || []).filter(function (r) {
      return r[5] ? r[5].indexOf(a) >= 0 : a >= r[0] && a <= r[1];
    });
  }

  /* ── رسم الصفحة ────────────────────────────────────────────────────── */
  var view = { words: [], ayat: [] }; /* عناصر الصفحة المعروضة */
  var drawn = 0; /* رقم آخر طلب رسم، لتجاهل الأقدم */

  function wordSpan(w) {
    var s = w[0], a = w[1], pos = w[2], glyph = w[3], text = w[4];
    var span = document.createElement('span');
    span.className = 'w';
    span.dataset.s = s;
    span.dataset.a = a;
    var isEnd = !text || pos <= 0;
    if (state.edition !== 'shamarly') span.textContent = glyph;
    else span.textContent = pos === 0 ? '۝' + AR(a) : text;
    if (!isEnd) span._text = text;
    if (!isEnd) { span.dataset.w = pos; }
    if (state.colors) {
      var row = topicRows(s, a)[0];
      if (row) { span.classList.add('tint'); span.style.setProperty('--tint', row[3]); }
    }
    return span;
  }

  function render() {
    var ed = state.edition;
    var n = state.page[ed];
    var ticket = ++drawn;
    var box = $('page');
    box.classList.add('loading');
    return Promise.all([load(FOLDER[ed] + pad(n) + '.json'), editionFont(ed, n)])
      .then(function (res) {
        if (ticket !== drawn) return;
        var lines = res[0];
        var frag = document.createDocumentFragment();
        view = { words: [], ayat: [] };
        var seen = {};
        lines.forEach(function (line) {
          var el = document.createElement('div');
          el.className = 'line';
          if (line[0] === 'h') {
            el.classList.add('surah-head');
            el.textContent = 'سُورَةُ ' + surahName(line[1]);
          } else if (line[0] === 'b') {
            if (ed === '1405') { el.classList.add('basmala1405'); el.textContent = '#"!'; }
            else if (ed === 'tajweed') { el.classList.add('basmala-v4'); el.style.fontFamily = '"tj-p1"'; el.textContent = index.tajweedBasmala.join(''); }
            else { el.classList.add('basmala-text'); el.textContent = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَـٰنِ ٱلرَّحِيمِ'; }
          } else {
            if (ed === '1405') el.style.fontFamily = '"qpc-p' + n + '"';
            else if (ed === 'tajweed') el.style.fontFamily = '"tj-p' + n + '"';
            if (line[0] === 'c' || (ed !== 'shamarly' && n <= 2)) el.classList.add('center');
            var items = [];
            line[1].forEach(function (w) {
              /* علامة آخر الآية الملتصقة بالكلمة تصير عنصرًا مستقلًا فلا تُخفى معها. */
              var glyphs = ed === '1405' ? w[3].split(' ') : [w[3]];
              items.push([w[0], w[1], w[2], glyphs[0], w[4]]);
              glyphs.slice(1).forEach(function (g) { items.push([w[0], w[1], 0, g, '']); });
            });
            items.forEach(function (w) {
              var span = wordSpan(w);
              view.words.push(span);
              var key = w[0] + ':' + w[1];
              if (!seen[key]) { seen[key] = 1; view.ayat.push([w[0], w[1]]); }
              el.appendChild(span);
            });
          }
          frag.appendChild(el);
        });
        box.className = 'page ed-' + ed;
        box.replaceChildren(frag);
        fit();
        header();
        markPlaying();
        hifz.paint();
        readList();
        persist();
        /* نجهّز الصفحة التالية في الخلفية. */
        if (n < PAGES[ed]) {
          load(FOLDER[ed] + pad(n + 1) + '.json').catch(function () {});
          if (ed !== 'shamarly') editionFont(ed, n + 1).catch(function () {});
        }
      })
      .catch(function () {
        if (ticket !== drawn) return;
        box.className = 'page';
        box.textContent = 'تعذّر تحميل الصفحة. تأكّد من الاتصال ثم أعد المحاولة.';
        $('ayat').replaceChildren();
        $('sr-status').textContent = box.textContent;
      });
  }

  /* أكبر حجم خط يسع أطول سطر عرضًا، وكل الأسطر طولًا. */
  function fit() {
    var box = $('page');
    var lines = box.querySelectorAll('.line');
    if (!lines.length) return;
    box.style.fontSize = '40px';
    var widest = 0;
    lines.forEach(function (l) {
      if (l.classList.contains('surah-head')) return;
      var sum = 0;
      if (l.children.length) for (var i = 0; i < l.children.length; i++) sum += l.children[i].getBoundingClientRect().width;
      else {
        var range = document.createRange();
        range.selectNodeContents(l);
        sum = range.getBoundingClientRect().width;
      }
      widest = Math.max(widest, sum);
    });
    var byWidth = widest ? 40 * (box.clientWidth - 6) / (widest * 1.015) : 40;
    var byHeight = ($('stage').clientHeight - 14) / (Math.max(lines.length, 15) * 1.74);
    /* على الشاشات العريضة القصيرة نمرّر الصفحة بدل تصغير الخط لما لا يُقرأ. */
    box.style.fontSize = Math.max(Math.min(byWidth, byHeight), Math.min(byWidth, 20)).toFixed(1) + 'px';
  }

  function header() {
    var first = view.ayat[0];
    if (!first) return;
    var names = [];
    view.ayat.forEach(function (x) { if (names.indexOf(surahName(x[0])) < 0) names.push(surahName(x[0])); });
    $('t-surah').textContent = 'سورة ' + names.join('، ');
    $('t-info').textContent = 'الجزء ' + AR(juzOf(first[0], first[1])) + ' · صفحة ' + AR(state.page[state.edition]);
    $('page-no').value = state.page[state.edition];
    $('page-no').max = PAGES[state.edition];
    $('sr-status').textContent = 'صفحة ' + AR(state.page[state.edition]) + '، ' + $('t-surah').textContent;
  }

  /* نص الصفحة لقارئ الشاشة ولوحة المفاتيح: زر لكل آية يفتح قائمتها.
     كلمات الصفحة المرسومة رموز داخل الخط، فلا تُقرأ. */
  function ayahSpans(s, a) {
    return view.words.filter(function (el) { return +el.dataset.s === s && +el.dataset.a === a; });
  }
  function ayahText(s, a) {
    var hidden = false;
    var text = ayahSpans(s, a).filter(function (el) {
      if (!el._text) return false;
      if (!el.classList.contains('hidden-word')) return true;
      hidden = true;
      return false;
    }).map(function (el) { return el._text; }).join(' ');
    return (text + (hidden ? ' … (نص مخفي)' : '') + ' ﴿' + AR(a) + '﴾').trim();
  }
  function readList() {
    var nodes = [], last = 0;
    view.ayat.forEach(function (x) {
      if (x[0] !== last) { last = x[0]; nodes.push(h('h2', '', 'سورة ' + surahName(last))); }
      var b = h('button', '', ayahText(x[0], x[1]));
      b.type = 'button';
      b.lang = 'ar';
      b.dataset.s = x[0];
      b.dataset.a = x[1];
      nodes.push(b);
    });
    $('ayat').replaceChildren.apply($('ayat'), nodes);
  }
  function openAyah(s, a) {
    if (tm || hifz.peek(s, a)) return;
    ayahSheet(s, a);
  }

  function go(n, keepModes) {
    n = Math.max(1, Math.min(PAGES[state.edition], parseInt(n, 10) || 1));
    if (!keepModes) stopTasmee();
    state.page[state.edition] = n;
    return render();
  }
  function goAyah(s, a) {
    return go(pageOf(s, a)).then(function () { select(s, a); });
  }
  function select(s, a) {
    view.words.forEach(function (el) {
      el.classList.toggle('sel', +el.dataset.s === s && +el.dataset.a === a);
    });
  }

  /* ── النافذة السفلية ───────────────────────────────────────────────── */
  var sheet = $('sheet');
  var body = $('sheet-body');
  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(text, onClick, cls) {
    var b = h('button', 'btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function openSheet(title, tabs, first) {
    $('sheet-title').textContent = title;
    var bar = $('sheet-tabs');
    bar.replaceChildren();
    var ticket = 0;
    function show(i) {
      var mine = ++ticket;
      Array.prototype.forEach.call(bar.children, function (b, j) { b.setAttribute('aria-selected', String(i === j)); });
      body.replaceChildren(h('p', 'muted', 'جارٍ التحميل…'));
      Promise.resolve(tabs[i][1]()).then(function (nodes) {
        if (mine === ticket) body.replaceChildren.apply(body, [].concat(nodes));
      }).catch(function () {
        if (mine === ticket) body.replaceChildren(h('p', 'muted', 'تعذّر التحميل. تأكّد من الاتصال.'));
      });
    }
    tabs.forEach(function (t, i) {
      var b = button(t[0], function () { show(i); });
      b.setAttribute('role', 'tab');
      bar.appendChild(b);
    });
    if (!sheet.open) sheet.showModal();
    show(first || 0);
  }
  $('sheet-close').addEventListener('click', function () { sheet.close(); });
  sheet.addEventListener('click', function (e) { if (e.target === sheet) sheet.close(); });

  function ayahWords(s, a) {
    return load('words/' + pad(s) + '.json').then(function (d) { return d[a - 1]; });
  }
  function norm(t) {
    return t.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08FF\u0640]/g, '')
      .replace(/[\u0671\u0623\u0625\u0622]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .replace(/^[\u0648\u0641](?=.{3})/, '');
  }
  /* يعلّم الكلمات غير المشتركة بين الآيتين (أطول تتابع مشترك). */
  function diffed(words, against) {
    var a = words.map(norm), b = against.map(norm);
    var t = [];
    for (var i = a.length; i >= 0; i--) {
      t[i] = new Array(b.length + 1).fill(0);
      if (i === a.length) continue;
      for (var j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    }
    var p = h('p', 'ayah-text');
    var x = 0, y = 0;
    while (x < a.length) {
      var same = y < b.length && a[x] === b[y];
      if (!same && y < b.length && t[x][y + 1] >= t[x + 1][y]) { y++; continue; }
      p.appendChild(h('span', same ? '' : 'diff', words[x]));
      p.appendChild(document.createTextNode(' '));
      if (same) y++;
      x++;
    }
    return p;
  }

  function ayahSheet(s, a, tab) {
    select(s, a);
    var ref = s + ':' + a;
    openSheet('سورة ' + surahName(s) + ' · آية ' + AR(a), [
      ['الآية', function () {
        return ayahWords(s, a).then(function (words) {
          var marked = state.marks.indexOf(ref) >= 0;
          var row = h('div', 'row');
          row.appendChild(button('▶ استماع من هنا', function () { sheet.close(); playFrom(s, a); }));
          row.appendChild(button('🔁 احفظ من هنا', function () { hifzSheet(s, a); }));
          row.appendChild(button('🎙 سمّع من هنا', function () { sheet.close(); startTasmee(s, a); }));
          var mark = button(marked ? '🔖 إزالة العلامة' : '🔖 ضع علامة', function () {
            var i = state.marks.indexOf(ref);
            if (i >= 0) state.marks.splice(i, 1); else state.marks.unshift(ref);
            persist();
            mark.textContent = i >= 0 ? '🔖 ضع علامة' : '🔖 إزالة العلامة';
          });
          row.appendChild(mark);
          var copy = button('📋 نسخ', function () {
            var text = words.join(' ') + ' [' + surahName(s) + ': ' + a + ']';
            (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
              .then(function () { copy.textContent = '✓ نُسخت'; })
              .catch(function () { copy.textContent = 'تعذّر النسخ'; });
          });
          row.appendChild(copy);
          return [h('p', 'ayah-text', words.join(' ')), row];
        });
      }],
      ['التفسير', function () {
        return window.QuranStore.tafsir(s).then(function (d) {
          var text = d && d.a && d.a[a];
          return [h('p', '', text || 'لا يوجد تفسير محفوظ لهذه الآية.'), h('p', 'muted', 'التفسير الميسّر')];
        });
      }],
      ['القراءات', function () {
        return load('qiraat/' + pad(s) + '.json').then(function (d) {
          var list = d[a];
          if (!list) return h('p', '', 'لا خلاف مذكور بين القراء العشرة في هذه الآية.');
          return list.map(function (item) {
            var card = h('div', 'card');
            card.appendChild(h('h3', '', item[0]));
            item[1].split(/\n?---\{عند الوصل\}---\n?/).forEach(function (part, i) {
              if (i) card.appendChild(h('p', 'muted', 'عند الوصل:'));
              part.split('@').forEach(function (entry) {
                var text = entry.trim();
                if (!text) return;
                var cut = text.indexOf('/');
                var p = h('p');
                if (cut > 0) {
                  p.appendChild(h('strong', '', text.slice(0, cut) + ': '));
                  p.appendChild(document.createTextNode(text.slice(cut + 1)));
                } else p.textContent = text;
                card.appendChild(p);
              });
            });
            return card;
          });
        });
      }],
      ['المتشابهات', function () {
        return Promise.all([load('mutashabihat.json'), ayahWords(s, a)]).then(function (res) {
          var list = res[0][ref];
          if (!list) return h('p', '', 'لم يُعثر على آيات متشابهة لفظًا مع هذه الآية.');
          return Promise.all(list.map(function (other) {
            var p = other.split(':').map(Number);
            return ayahWords(p[0], p[1]).then(function (words) {
              var card = h('div', 'card');
              card.appendChild(h('h3', '', surahName(p[0]) + ' · ' + AR(p[1])));
              card.appendChild(diffed(words, res[1]));
              card.appendChild(button('انتقال', function () { sheet.close(); goAyah(p[0], p[1]); }));
              return card;
            });
          })).then(function (cards) {
            return [h('p', 'muted', 'الملوَّن بالأحمر هو موضع الاختلاف عن الآية المختارة. القائمة مستخرجة آليًا من تشابه اللفظ.')].concat(cards);
          });
        });
      }],
      ['الموضوع', function () {
        var rows = topicRows(s, a);
        if (!rows.length) return h('p', '', 'لا يوجد موضوع مسجَّل.');
        return rows.map(function (r) {
          var card = h('div', 'card');
          card.style.borderInlineStart = '6px solid ' + r[3];
          card.appendChild(h('h3', '', r[4]));
          card.appendChild(h('p', '', r[2]));
          card.appendChild(h('p', 'muted', 'الآيات ' + AR(r[0]) + '–' + AR(r[1])));
          return card;
        });
      }]
    ], tab);
  }

  /* ── الفهرس والصوت الكامل ──────────────────────────────────────────── */
  function indexSheet() {
    openSheet('الفهرس', [
      ['السور', function () {
        var grid = h('div', 'grid');
        index.surahs.forEach(function (x, i) {
          grid.appendChild(button(AR(i + 1) + '. ' + x[0], function () { sheet.close(); go(pageOf(i + 1, 1)); }));
        });
        return grid;
      }],
      ['الأجزاء', function () {
        var grid = h('div', 'grid');
        index.juzStart.forEach(function (start, i) {
          grid.appendChild(button('الجزء ' + AR(i + 1), function () { sheet.close(); go(pageOf(start[0], start[1])); }));
        });
        return grid;
      }],
      ['العلامات', function () {
        if (!state.marks.length) return h('p', '', 'لا توجد علامات بعد. اضغط على آية ثم «ضع علامة».');
        var grid = h('div', 'grid');
        state.marks.forEach(function (ref) {
          var p = ref.split(':').map(Number);
          grid.appendChild(button(surahName(p[0]) + ' · ' + AR(p[1]), function () { sheet.close(); goAyah(p[0], p[1]); }));
        });
        return grid;
      }],
      ['سور كاملة', fullSurahAudio],
      ['الحفظ', function () { var first = view.ayat[0]; return hifz.form(first[0], first[1], sheet); }],
      ['بلا إنترنت', offlineTab],
      ['المصادر', function () {
        return [
          'المصحف الملوّن وبيانات صفحاته: Tajweed Mushaf Reader لمعتز محمدي (GPL-2.0-or-later). خطوط التجويد لمجمع الملك فهد من Quran Foundation.',
          'طبعة 1405هـ: خطوط مجمع الملك فهد لطباعة المصحف الشريف، وتخطيط الصفحات من مشروع mushaf-layout.',
          'الشمرلي (تجريبي): Shamarly page layout by Tasmee (tasmee.net)، CC BY 4.0. لم يُراجعه بشر بعد.',
          'القراءات: قاعدة بيانات مكتبة الحكمة (alheekmahlib). الموضوعات: «التفسير الموضوعي» — دار غار حراء.',
          'التلاوة: EveryAyah وMP3Quran. التسميع: Tilawa.'
        ].map(function (t) { return h('p', '', t); });
      }],
      ['القارئ', function () {
        var current = window.QuranAudio.state().reciter;
        var grid = h('div', 'grid');
        window.QuranAudio.RECITERS.forEach(function (r) {
          var b = button(r.name, function () {
            window.QuranAudio.setReciter(r.id);
            Array.prototype.forEach.call(grid.children, function (c) { c.setAttribute('aria-pressed', String(c === b)); });
          });
          b.setAttribute('aria-pressed', String(r.id === current));
          grid.appendChild(b);
        });
        return [h('p', 'muted', 'قارئ التلاوة آيةً آية (EveryAyah).'), grid];
      }]
    ]);
  }

  var mp3quran;
  function fullSurahAudio() {
    if (!mp3quran) {
      mp3quran = fetch('https://www.mp3quran.net/api/v3/reciters?language=ar').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        var list = [];
        d.reciters.forEach(function (r) {
          r.moshaf.forEach(function (m) {
            list.push({ name: r.name + ' — ' + m.name, server: m.server, surahs: m.surah_list.split(',').map(Number) });
          });
        });
        return list;
      }).catch(function (e) { mp3quran = null; throw e; });
    }
    return mp3quran.then(function (list) {
      var reciter = h('select', 'wide');
      reciter.setAttribute('aria-label', 'القارئ');
      list.forEach(function (r, i) {
        var o = h('option', '', r.name);
        o.value = i;
        reciter.appendChild(o);
      });
      var surah = h('select', 'wide');
      surah.setAttribute('aria-label', 'السورة');
      var audio = h('audio');
      audio.controls = true;
      audio.preload = 'none';
      var wanted = view.ayat[0] ? view.ayat[0][0] : 1;
      function fill() {
        var r = list[reciter.value];
        surah.replaceChildren();
        r.surahs.forEach(function (n) {
          var o = h('option', '', 'سورة ' + surahName(n));
          o.value = n;
          surah.appendChild(o);
        });
        if (r.surahs.indexOf(wanted) >= 0) surah.value = wanted;
      }
      reciter.addEventListener('change', function () { fill(); audio.removeAttribute('src'); });
      surah.addEventListener('change', function () { wanted = +surah.value; audio.removeAttribute('src'); });
      fill();
      var play = button('▶ تشغيل السورة', function () {
        window.QuranAudio.stop();
        audio.src = list[reciter.value].server + pad(+surah.value) + '.mp3';
        audio.play().catch(function () {});
      });
      return [h('p', 'muted', 'سور كاملة من MP3Quran.net (تحتاج اتصالًا).'), reciter, surah, play, audio];
    });
  }
  sheet.addEventListener('close', function () {
    var audio = body.querySelector('audio');
    if (audio) audio.pause();
  });

  function hifzSheet(s, a) {
    openSheet('الحفظ والتكرار · سورة ' + surahName(s), [['الإعداد', function () { return hifz.form(s, a, sheet); }]]);
  }
  function offlineTab() {
    var status = h('p', 'muted', 'خطوط المصحف الملوّن تُنزَّل صفحةً صفحة أثناء القراءة. يمكنك تنزيلها كلها الآن (حوالي ٥٠ ميجابايت).');
    var bar = h('progress', 'wide');
    bar.max = 604;
    bar.value = 0;
    var start = button('⬇ تنزيل المصحف الملوّن كاملًا', function () {
      start.disabled = true;
      var n = 0, failed = 0;
      (function step() {
        if (!sheet.open) return;
        if (n >= 604) { status.textContent = failed ? 'انتهى، وتعذّر تنزيل ' + AR(failed) + ' صفحة.' : 'اكتمل التنزيل.'; start.disabled = false; return; }
        var batch = [];
        for (var i = 0; i < 6 && n < 604; i++) batch.push(tajweedFile(++n).catch(function () { failed++; }));
        Promise.all(batch).then(function () { bar.value = n; status.textContent = AR(n) + ' من ٦٠٤'; step(); });
      })();
    });
    return [status, bar, start];
  }

  /* ── التلاوة آيةً آية ──────────────────────────────────────────────── */
  var playing = null; /* [s, a] */
  function markPlaying() {
    view.words.forEach(function (el) {
      el.classList.toggle('playing', !!playing && +el.dataset.s === playing[0] && +el.dataset.a === playing[1]);
    });
  }
  function playFrom(s, a) {
    stopTasmee();
    hifz.stop();
    var list = view.ayat.slice();
    var at = list.findIndex(function (x) { return x[0] === s && x[1] === a; });
    window.QuranAudio.play(s, a, at >= 0 ? list : [[s, a]]);
  }
  window.QuranAudio.init({
    ayah: function (e) {
      playing = [e.s, e.a];
      if (index && !view.ayat.some(function (x) { return x[0] === e.s && x[1] === e.a; })) go(pageOf(e.s, e.a));
      else markPlaying();
    },
    state: function (st) {
      $('player').hidden = !st.active;
      $('p-toggle').textContent = st.playing || st.loading ? '⏸' : '▶';
      if (st.active && st.s && index) $('p-info').textContent = surahName(st.s) + ' ' + AR(st.a) + ' · ' + st.reciterName;
      if (!st.active) { playing = null; markPlaying(); }
    },
    end: function () {
      /* انتهت آيات الصفحة: نكمل في التالية. */
      var ed = state.edition;
      if (state.page[ed] >= PAGES[ed]) return;
      var last = playing;
      go(state.page[ed] + 1).then(function () {
        var next = view.ayat.filter(function (x) { return !last || x[0] > last[0] || (x[0] === last[0] && x[1] > last[1]); });
        if (next.length) window.QuranAudio.play(next[0][0], next[0][1], next);
      });
    },
    error: function () { $('p-info').textContent = 'تعذّر تشغيل التلاوة. تأكّد من الاتصال.'; }
  });

  /* ── التسميع (Tilawa — التعرّف على الصوت يتم على الجهاز) ─────────────── */
  var tm = null; /* {mic, session, off, from:[s,a], to:[s,a], mistakes:Map, reached} */
  var engine; /* وعد createTilawa */
  var tmTicket = 0;

  function order(s, a, w) { return s * 1e6 + a * 1e3 + (w || 0); }
  function inPassage(el) {
    if (!tm) return false;
    var o = order(+el.dataset.s, +el.dataset.a);
    return o >= order(tm.from[0], tm.from[1]) && o <= order(tm.to[0], tm.to[1]);
  }
  function paintTasmee() {
    view.words.forEach(function (el) {
      if (!el.dataset.w || !inPassage(el)) return;
      var at = order(+el.dataset.s, +el.dataset.a, +el.dataset.w);
      var wrong = tm.wrong.has(at);
      el.classList.toggle('mistake', wrong);
      el.classList.toggle('hidden-word', !wrong && !tm.peek && at > tm.reached);
    });
  }
  function clearTasmeePaint() {
    view.words.forEach(function (el) { el.classList.remove('hidden-word', 'mistake'); });
  }
  function onEvent(e) {
    if (!tm) return;
    if (e.type === 'position') {
      var seen = e.observed && e.observed[0] && e.observed[0].word;
      if (seen && e.state === 'locked') {
        var at = order(seen.surah, seen.ayah, seen.word);
        if (at > tm.reached && at <= order(tm.to[0], tm.to[1], 999)) {
          tm.reached = at;
          paintTasmee();
        }
      }
    } else if (e.type === 'checker' && e.location) {
      var key = order(e.location.surah, e.location.ayah, e.location.word);
      if (e.state === 'confirmed') tm.wrong.set(key, e.errorClass);
      else if (e.state === 'resolved') tm.wrong.delete(key);
      paintTasmee();
    }
  }

  function tmStatus(text) { $('tm-status').textContent = text; }

  function loadEngine() {
    if (!engine) {
      var bar = $('tm-progress');
      bar.hidden = false;
      engine = import('./vendor/tilawa/tilawa.mjs').then(function (lib) {
        return lib.createTilawa({
          telemetry: false, /* لا ترسل المكتبة أي قياسات */
          onProgress: function (p) {
            if (typeof p.fraction === 'number') bar.value = p.fraction;
          }
        });
      }).catch(function (e) { engine = null; throw e; });
    }
    return engine;
  }

  function startTasmee(s, a) {
    window.QuranAudio.stop();
    hifz.stop();
    stopTasmee();
    var ayat = view.ayat;
    if (!ayat.length) return;
    var from = s ? [s, a] : ayat[0];
    var to = ayat[ayat.length - 1];
    var ready = false;
    try { ready = localStorage.getItem(KEY + '_tilawa') === '1'; } catch (e) {}
    if (!ready && !window.confirm('التسميع يحتاج تنزيل محرّك التعرّف مرة واحدة (حوالي ٧٠ ميجابايت من tilawa.dev). صوتك لا يغادر جهازك. نبدأ التنزيل؟')) return;
    var ticket = ++tmTicket;
    tm = { from: from, to: to, wrong: new Map(), reached: 0, peek: false };
    $('tasmee').hidden = false;
    $('btn-tasmee').setAttribute('aria-pressed', 'true');
    tmStatus(ready ? 'جارٍ تجهيز المحرّك…' : 'جارٍ تنزيل المحرّك…');
    paintTasmee();
    loadEngine().then(function (tilawa) {
      if (ticket !== tmTicket) return;
      try { localStorage.setItem(KEY + '_tilawa', '1'); } catch (e) {}
      $('tm-progress').hidden = true;
      var session = tilawa.startMemorization({
        from: { surah: from[0], ayah: from[1] },
        to: { surah: to[0], ayah: to[1] }
      });
      session.subscribe(onEvent);
      return tilawa.listen(session).then(function (mic) {
        if (ticket !== tmTicket) { mic.stop(); return; }
        tm.mic = mic;
        tmStatus('🎙 اقرأ الآن…');
      });
    }).catch(function (e) {
      if (ticket !== tmTicket) return;
      console.warn('[tasmee]', e);
      $('tm-progress').hidden = true;
      tm.peek = true; /* لا نترك الصفحة مخفية والمحرّك متوقف */
      paintTasmee();
      tmStatus(e && e.name === 'MicrophoneError'
        ? 'لم يُسمح باستخدام الميكروفون.'
        : 'تعذّر تشغيل التسميع. تأكّد من الاتصال في أول مرة.');
    });
  }

  function stopTasmee() {
    if (!tm) return;
    tmTicket++;
    var old = tm;
    tm = null;
    if (old.mic) old.mic.stop().catch(function () {});
    clearTasmeePaint();
    $('tasmee').hidden = true;
    $('tm-progress').hidden = true;
    $('btn-tasmee').setAttribute('aria-pressed', 'false');
  }

  var CLASSES = { vowel: 'تشكيل', consonant: 'حرف', shadda: 'شدّة', madd: 'مدّ', tajweed: 'تجويد', skip: 'كلمة متروكة', omission: 'كلمة متروكة', substitution: 'كلمة مبدَّلة', insertion: 'كلمة زائدة' };
  function finishTasmee() {
    if (!tm) return;
    var wrong = Array.from(tm.wrong.entries());
    var recited = tm.reached > 0;
    stopTasmee();
    openSheet('نتيجة التسميع', [['الملاحظات', function () {
      if (!recited) return h('p', '', 'لم يُلتقط أي تلاوة.');
      if (!wrong.length) return h('p', '', 'لم يرصد المحرّك أخطاءً فيما قرأت. (الرصد آلي وليس بديلًا عن العرض على معلّم.)');
      return Promise.all(wrong.map(function (x) {
        var at = x[0];
        var s = Math.floor(at / 1e6), a = Math.floor(at / 1e3) % 1000, w = at % 1000;
        return ayahWords(s, a).then(function (words) {
          var card = h('div', 'card');
          card.appendChild(h('h3', '', surahName(s) + ' · ' + AR(a)));
          card.appendChild(h('p', 'ayah-text', words[w - 1] || ''));
          card.appendChild(h('p', 'muted', CLASSES[x[1]] || x[1] || ''));
          return card;
        });
      }));
    }]]);
  }

  /* ── الأحداث ──────────────────────────────────────────────────────── */
  $('page').addEventListener('click', function (e) {
    var el = e.target.closest('.w');
    if (el) openAyah(+el.dataset.s, +el.dataset.a);
  });
  $('ayat').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (b) openAyah(+b.dataset.s, +b.dataset.a);
  });
  function markFocus() {
    var b = $('ayat').contains(document.activeElement) && document.activeElement;
    var on = b && b.dataset.a ? ayahSpans(+b.dataset.s, +b.dataset.a) : [];
    view.words.forEach(function (el) { el.classList.toggle('kbd', on.indexOf(el) >= 0); });
    if (on.length) on[0].scrollIntoView({ block: 'nearest' });
  }
  $('ayat').addEventListener('focusin', markFocus);
  $('ayat').addEventListener('focusout', function () { setTimeout(markFocus, 0); });
  /* التسميع والحفظ يخفيان الكلمات ويكشفانها بالكلاس: حدّث النص المقروء معهما. */
  var readTimer = 0;
  new MutationObserver(function () {
    clearTimeout(readTimer);
    readTimer = setTimeout(function () {
      Array.prototype.forEach.call($('ayat').querySelectorAll('button'), function (b) {
        var t = ayahText(+b.dataset.s, +b.dataset.a);
        if (b.textContent !== t) b.textContent = t;
      });
    }, 150);
  }).observe($('page'), { subtree: true, attributes: true, attributeFilter: ['class'] });
  $('btn-index').addEventListener('click', function () { if (index) indexSheet(); });
  $('btn-prev').addEventListener('click', function () { go(state.page[state.edition] - 1); });
  $('btn-next').addEventListener('click', function () { go(state.page[state.edition] + 1); });
  $('page-no').addEventListener('change', function () { go(this.value); });
  $('btn-play').addEventListener('click', function () { if (view.ayat.length) playFrom(view.ayat[0][0], view.ayat[0][1]); });
  $('btn-tasmee').addEventListener('click', function () { if (tm) finishTasmee(); else startTasmee(); });
  $('tm-stop').addEventListener('click', finishTasmee);
  $('tm-peek').addEventListener('click', function () {
    if (!tm) return;
    tm.peek = !tm.peek;
    this.textContent = tm.peek ? 'إخفاء' : 'إظهار';
    paintTasmee();
  });
  $('p-toggle').addEventListener('click', function () { if (hifz.active()) hifz.toggle(); else window.QuranAudio.toggle(); });
  $('p-next').addEventListener('click', function () { if (hifz.active()) hifz.skip(1); else window.QuranAudio.next(); });
  $('p-prev').addEventListener('click', function () { if (hifz.active()) hifz.skip(-1); else window.QuranAudio.prev(); });
  $('p-stop').addEventListener('click', function () { if (hifz.active()) hifz.stop(); else window.QuranAudio.stop(); });

  $('edition').addEventListener('change', function () {
    var here = view.ayat[0];
    stopTasmee();
    state.edition = PAGES[this.value] ? this.value : 'tajweed';
    if (here) state.page[state.edition] = pageOf(here[0], here[1]);
    render();
  });
  $('btn-colors').addEventListener('click', function () {
    state.colors = !state.colors;
    this.setAttribute('aria-pressed', String(state.colors));
    render();
  });
  function theme() { document.documentElement.dataset.theme = state.theme; }
  $('btn-theme').addEventListener('click', function () {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    theme();
    persist();
  });

  document.addEventListener('keydown', function (e) {
    if (sheet.open || /INPUT|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') go(state.page[state.edition] + 1);
    else if (e.key === 'ArrowRight') go(state.page[state.edition] - 1);
  });
  /* السحب: في المصحف العربي السحب لليمين يقلب للصفحة التالية. */
  var touch = null;
  $('stage').addEventListener('touchstart', function (e) {
    touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null;
  }, { passive: true });
  $('stage').addEventListener('touchend', function (e) {
    if (!touch) return;
    var dx = e.changedTouches[0].clientX - touch[0];
    var dy = e.changedTouches[0].clientY - touch[1];
    touch = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.6) go(state.page[state.edition] + (dx > 0 ? 1 : -1));
  }, { passive: true });

  var resize;
  window.addEventListener('resize', function () { clearTimeout(resize); resize = setTimeout(fit, 120); });

  var hifz = window.ZadHifz({
    el: h,
    button: button,
    load: load,
    pad: pad,
    ar: AR,
    prefs: function () { return state.hifz; },
    save: function (p) { state.hifz = p; persist(); },
    surahName: surahName,
    ayahCount: function (s) { return index.surahs[s - 1][1]; },
    words: function () { return view.words; },
    before: function () { window.QuranAudio.stop(); stopTasmee(); },
    show: function (s, a) {
      playing = [s, a];
      if (!view.ayat.some(function (x) { return x[0] === s && x[1] === a; })) go(pageOf(s, a), true);
      else { markPlaying(); hifz.paint(); }
    },
    idle: function () { playing = null; markPlaying(); }
  });

  /* ── البداية ──────────────────────────────────────────────────────── */
  theme();
  $('edition').value = state.edition;
  $('btn-colors').setAttribute('aria-pressed', String(state.colors));
  Promise.all([load('index.json'), load('topics.json')]).then(function (res) {
    index = res[0];
    topics = res[1];
    window.QuranAudio.setMeta({ surahs: index.surahs.map(function (x) { return { ayahs: x[1] }; }) });
    var q = new URLSearchParams(location.search);
    var ref = (q.get('ayah') || '').split(':').map(Number);
    if (index.pages[ref[0]] && index.pages[ref[0]][ref[1] - 1]) return goAyah(ref[0], ref[1]);
    /* رابط مقطع (واجب): ?surah=67&from=1&to=5&repeat=3&memorize=1 */
    var num = function (k) { var v = q.get(k) || ''; return /^\d{1,3}$/.test(v) ? +v : 0; };
    var s = num('surah');
    if (index.pages[s]) {
      var count = index.surahs[s - 1][1];
      var from = Math.min(num('from') || 1, count);
      var to = Math.max(from, Math.min(num('to') || count, count));
      return goAyah(s, from).then(function () {
        if (q.get('memorize') === '1' || q.get('from')) {
          state.hifz = Object.assign({}, state.hifz, { to: to, rounds: Math.min(num('repeat') || 1, 20) });
          hifzSheet(s, from);
        }
      });
    }
    if (q.get('page')) state.page[state.edition] = Math.max(1, Math.min(PAGES[state.edition], parseInt(q.get('page'), 10) || 1));
    return render();
  }).catch(function () {
    $('page').textContent = 'تعذّر تحميل المصحف. تأكّد من الاتصال ثم أعد المحاولة.';
  });
})();
