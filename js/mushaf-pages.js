/* ═══════════════════════════════════════════════════════════════════════
   زاد · مصحف الصفحات
   القارئ: صفحات مطابقة للمطبوع تُقلَّب بالسحب، ومع كل آية: التلاوة، التفسير،
   القراءات، المتشابهات، الموضوع، العلامة، الملاحظة، والتسميع.
   الواجهة (الفهرس والمرجعيات والختمات…) في js/mushaf-home.js.
   البيانات ملفات ثابتة يولّدها backend-scripts/build_mushaf.mjs.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var DATA = 'js/data/mushaf/';
  var KEY = 'zad_mushaf_pages'; /* كل ما يخص المستخدم — الحقول في state أدناه */
  var PAGES = { tajweed: 604, '1405': 604, shamarly: 521 };
  var FOLDER = { tajweed: 't/', '1405': 'p/', shamarly: 's/' };
  var AR = function (n) { return String(n).replace(/\d/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'[d]; }); };
  var pad = function (n) { return ('00' + n).slice(-3); };
  var $ = function (id) { return document.getElementById(id); };

  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}
  function appTheme() {
    try { return /dark|oled/.test((JSON.parse(localStorage.getItem('zad_v2')) || {}).theme) ? 'dark' : 'light'; } catch (e) { return 'light'; }
  }
  function list(v) { return Array.isArray(v) ? v : []; }
  var state = {
    edition: PAGES[saved.edition] ? saved.edition : 'tajweed',
    page: Object.assign({ tajweed: 1, '1405': 1, shamarly: 1 }, saved.page),
    hifz: saved.hifz || {},
    marks: list(saved.marks),       /* آيات: "2:255" */
    pins: list(saved.pins),         /* صفحات: {ed, p, s, a, t} */
    history: list(saved.history),   /* آخر المتصفحات: {ed, p, s, a, t} */
    khatmas: list(saved.khatmas),   /* {id, name, ed, days, start, done, day, from} */
    notes: saved.notes && typeof saved.notes === 'object' ? saved.notes : {}, /* {"2:255": {t, d}} */
    colors: !!saved.colors,
    awake: saved.awake !== false,
    hinted: !!saved.hinted,
    theme: saved.theme || appTheme()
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

  var paletteSheet = document.head.appendChild(document.createElement('style')).sheet;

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
        .then(function (f) {
          document.fonts.add(f);
          /* الخط يحمل لوحة ألوان ثانية للمظهر الداكن */
          try { paletteSheet.insertRule('@font-palette-values --tj-dark { font-family: "tj-p' + n + '"; base-palette: 1; }', paletteSheet.cssRules.length); } catch (e) {}
        })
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

  /* أول آية تبدأ في كل صفحة من الطبعة الحالية: [س، آ] */
  var firsts = {};
  function firstOf(n) {
    var ed = state.edition;
    if (!firsts[ed]) {
      var map = pageMap(), out = [];
      index.surahs.forEach(function (x, i) {
        map[i + 1].forEach(function (p, a) { if (!out[p]) out[p] = [i + 1, a + 1]; });
      });
      for (var p = 1; p <= PAGES[ed]; p++) if (!out[p]) out[p] = out[p - 1];
      firsts[ed] = out;
    }
    return firsts[ed][n];
  }

  /* ── رسم الصفحة ────────────────────────────────────────────────────── */
  var EMPTY = { words: [], ayat: [], el: null, page: null };
  var view = EMPTY; /* الورقة المعروضة */
  var leaves = new Map(); /* "الطبعة:الصفحة" ← ورقة جاهزة (الحالية وجارتاها) */
  var drawn = 0; /* رقم آخر طلب رسم، لتجاهل الأقدم */
  var track = $('track');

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

  function buildLeaf(ed, n) {
    var key = ed + ':' + n;
    if (leaves.has(key)) return leaves.get(key);
    var made = Promise.all([load(FOLDER[ed] + pad(n) + '.json'), editionFont(ed, n)]).then(function (res) {
      var leaf = { ed: ed, n: n, words: [], ayat: [], names: [] };
      var box = h('div', 'page ed-' + ed + (n <= 2 ? ' opening' : ''));
      var seen = {};
      res[0].forEach(function (line) {
        var el = h('div', 'line');
        if (line[0] === 'h') {
          el.classList.add('surah-head');
          el.appendChild(h('span', '', 'سُورَةُ ' + surahName(line[1])));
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
            leaf.words.push(span);
            var ref = w[0] + ':' + w[1];
            if (!seen[ref]) { seen[ref] = 1; leaf.ayat.push([w[0], w[1]]); }
            el.appendChild(span);
          });
        }
        box.appendChild(el);
      });
      leaf.ayat.forEach(function (x) { if (leaf.names.indexOf(surahName(x[0])) < 0) leaf.names.push(surahName(x[0])); });
      var head = h('div', 'run');
      head.appendChild(h('span', '', 'سورة ' + leaf.names[0]));
      head.appendChild(h('span', '', 'الجزء ' + AR(juzOf(leaf.ayat[0][0], leaf.ayat[0][1]))));
      leaf.page = box;
      leaf.el = h('div', 'leaf');
      leaf.el.appendChild(head);
      leaf.el.appendChild(box);
      leaf.el.appendChild(h('div', 'folio', AR(n)));
      return leaf;
    });
    made.catch(function () { leaves.delete(key); });
    leaves.set(key, made);
    return made;
  }
  function dropLeaves() {
    leaves.clear();
    track.replaceChildren();
    view = EMPTY;
  }
  /* الصفحة التالية على يسار الحالية كما في المصحف المطبوع. */
  function place(leaf, side) {
    leaf.side = side;
    leaf.el.style.transform = side ? 'translateX(' + side * 100 + '%)' : '';
    leaf.el.classList.toggle('current', !side);
    if (leaf.el.parentNode !== track) { track.appendChild(leaf.el); fit(leaf); }
  }
  function slide(px, animate) {
    track.style.transition = animate ? 'transform .24s cubic-bezier(.22,.8,.3,1)' : 'none';
    track.style.transform = px ? 'translateX(' + px + 'px)' : '';
  }
  function neighbours(ed, n, ticket) {
    [[n + 1, -1], [n - 1, 1]].forEach(function (x) {
      if (x[0] < 1 || x[0] > PAGES[ed]) return;
      buildLeaf(ed, x[0]).then(function (leaf) { if (ticket === drawn) place(leaf, x[1]); }).catch(function () {});
    });
    Array.from(leaves.keys()).forEach(function (k) {
      var p = k.split(':');
      if (p[0] === ed && Math.abs(p[1] - n) <= 1) return;
      leaves.get(k).then(function (leaf) { leaf.el.remove(); }).catch(function () {});
      leaves.delete(k);
    });
  }

  function render() {
    var ed = state.edition;
    var n = state.page[ed];
    var ticket = ++drawn;
    $('stage').classList.add('loading');
    return buildLeaf(ed, n).then(function (leaf) {
      if (ticket !== drawn) return;
      $('stage').classList.remove('loading');
      $('fail').hidden = true;
      if (view.page) view.page.removeAttribute('id');
      view = leaf;
      view.page.id = 'page';
      slide(0);
      place(leaf, 0);
      neighbours(ed, n, ticket);
      header();
      markPlaying();
      hifz.paint();
      if (tm) paintTasmee();
      readList();
      watchPage();
      persist();
      reading();
    }).catch(function (e) {
      if (ticket !== drawn) return;
      console.warn('[mushaf]', e);
      dropLeaves();
      slide(0);
      $('stage').classList.remove('loading');
      $('fail').hidden = false;
      $('fail-alt').hidden = ed === '1405';
      $('ayat').replaceChildren();
      $('sr-status').textContent = $('fail-text').textContent;
    });
  }

  /* أكبر حجم خط يسع أطول سطر عرضًا، وكل الأسطر طولًا. */
  function fit(leaf) {
    var box = leaf.page;
    var lines = Array.from(box.querySelectorAll('.line'));
    if (!lines.length || !box.clientWidth) return;
    box.style.fontSize = '40px';
    var widest = 0;
    lines.forEach(function (l) {
      if (l.classList.contains('surah-head')) return;
      var sum = 0;
      if (l.children.length) {
        for (var i = 0; i < l.children.length; i++) sum += l.children[i].getBoundingClientRect().width;
        /* الأسطر الموسّطة بينها فراغات ثابتة: كانت خارج الحساب فتفيض الفاتحة وأول البقرة عن الورقة. */
        sum += (parseFloat(getComputedStyle(l).columnGap) || 0) * (l.children.length - 1);
      } else {
        var range = document.createRange();
        range.selectNodeContents(l);
        sum = range.getBoundingClientRect().width;
      }
      widest = Math.max(widest, sum);
    });
    var css = getComputedStyle(box);
    var w = box.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    var hgt = leaf.el.clientHeight;
    [getComputedStyle(leaf.el), css].forEach(function (c) { hgt -= parseFloat(c.paddingTop) + parseFloat(c.paddingBottom); });
    hgt -= parseFloat(css.marginTop) + parseFloat(css.marginBottom);
    Array.prototype.forEach.call(leaf.el.children, function (c) { if (c !== box) hgt -= c.offsetHeight; });
    var byWidth = widest ? 40 * w / (widest * 1.02) : 40;
    var byHeight = hgt / (Math.max(lines.length, leaf.n <= 2 ? 9 : 15) * 1.73);
    /* الهاتف بالعرض: نملأ العرض ونمرّر الصفحة بدل تصغير الخط لما لا يُقرأ. */
    var least = Math.min(byWidth, hgt < 420 ? 28 : 15);
    box.style.fontSize = (Math.floor(Math.max(Math.min(byWidth, byHeight), least) * 10) / 10) + 'px';
  }
  function refit() { leaves.forEach(function (p) { p.then(function (leaf) { if (leaf.el.isConnected) fit(leaf); }).catch(function () {}); }); }

  function header() {
    var first = view.ayat[0];
    if (!first) return;
    var n = state.page[state.edition];
    $('t-surah').textContent = 'سورة ' + view.names.join('، ');
    $('t-info').textContent = 'الجزء ' + AR(juzOf(first[0], first[1])) + ' · صفحة ' + AR(n);
    $('seek').max = PAGES[state.edition];
    $('seek').value = n;
    seekLabel(n);
    paintPin();
    $('sr-status').textContent = 'صفحة ' + AR(n) + '، ' + $('t-surah').textContent;
  }
  function seekLabel(n) {
    var f = firstOf(n);
    var text = 'صفحة ' + AR(n) + ' · سورة ' + surahName(f[0]);
    $('seek-label').textContent = text;
    $('seek').setAttribute('aria-valuetext', text);
  }
  function pinAt() {
    var ed = state.edition, n = state.page[ed];
    return state.pins.findIndex(function (x) { return x.ed === ed && x.p === n; });
  }
  function paintPin() {
    var on = pinAt() >= 0;
    $('btn-pin').setAttribute('aria-pressed', String(on));
    if (view.el) view.el.classList.toggle('pinned', on);
  }
  function togglePin() {
    var i = pinAt();
    if (i >= 0) state.pins.splice(i, 1);
    else state.pins.unshift({ ed: state.edition, p: state.page[state.edition], s: view.ayat[0][0], a: view.ayat[0][1], t: Date.now() });
    persist();
    paintPin();
    toast(i >= 0 ? 'أُزيلت علامة الصفحة' : 'وُضعت علامة على الصفحة');
  }

  /* ── سجلّ القراءة والختمة ──────────────────────────────────────────── */
  var dwell = 0, since = 0;
  function dayKey(d) { d = d || new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  /* نسجّل الصفحة بعد بقاء القارئ عليها، لا عند المرور السريع. */
  function reading() {
    clearTimeout(dwell);
    since = Date.now();
    if (!isReading()) return;
    dwell = setTimeout(function () {
      if (!view.ayat.length || !isReading()) return;
      var e = { ed: state.edition, p: state.page[state.edition], s: view.ayat[0][0], a: view.ayat[0][1], t: Date.now() };
      var top = state.history[0];
      if (top && top.s === e.s && dayKey(new Date(top.t)) === dayKey()) state.history.shift();
      state.history.unshift(e);
      state.history.length = Math.min(state.history.length, 30);
      /* لا صفحة بعد الأخيرة نقلبها، فالبقاء عليها يُتم الختمة. */
      if (e.p === PAGES[e.ed]) turned(e.ed, e.p);
      persist();
    }, 2500);
  }
  /* قلب صفحة قُرئت فعلًا يقدّم كل ختمة تقف عندها. */
  function turned(ed, p) {
    if (Date.now() - since < 2000) return;
    state.khatmas.forEach(function (k) {
      if (k.ed !== ed || p !== k.done + 1) return;
      var day = home.plan(k);
      k.done = p;
      if (p === PAGES[ed]) toast('🎉 أتممت الختمة «' + k.name + '» — تقبّل الله');
      else if (p === day.to) toast('✓ أتممت ورد اليوم من «' + k.name + '»');
    });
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
    var ed = state.edition, was = state.page[ed];
    n = Math.max(1, Math.min(PAGES[ed], parseInt(n, 10) || 1));
    if (!keepModes) stopTasmee();
    if (n === was + 1 && isReading()) turned(ed, was);
    state.page[ed] = n;
    return render();
  }
  /* قلب صفحة بحركة، إن كانت الجارة جاهزة. step: ‎+1 التالية، ‎-1 السابقة */
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)');
  var turning = false;
  function turn(step) {
    var n = state.page[state.edition] + step;
    if (turning) return;
    if (n < 1 || n > PAGES[state.edition]) { slide(0, true); return; }
    bars(false);
    var ready = Array.from(track.children).some(function (el) { return el.style.transform === 'translateX(' + -step * 100 + '%)'; });
    if (!ready || (still && still.matches)) { go(n); return; }
    turning = true;
    slide(step * track.clientWidth, true);
    setTimeout(function () { turning = false; go(n); }, 245);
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
      ['ملاحظتي', function () {
        var box = h('textarea', 'wide');
        box.rows = 5;
        box.maxLength = 2000;
        box.placeholder = 'اكتب ما فتح الله به عليك في هذه الآية…';
        box.setAttribute('aria-label', 'ملاحظتي على الآية');
        box.value = state.notes[ref] ? state.notes[ref].t : '';
        var done = h('p', 'muted');
        done.setAttribute('role', 'status');
        return [box, button('حفظ الملاحظة', function () {
          var text = box.value.trim();
          if (text) state.notes[ref] = { t: text, d: Date.now() }; else delete state.notes[ref];
          persist();
          done.textContent = text ? '✓ حُفظت على جهازك.' : 'أُزيلت الملاحظة.';
        }, 'primary'), done];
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
  function sources() {
    return [
      'المصحف الملوّن وبيانات صفحاته: Tajweed Mushaf Reader لمعتز محمدي (GPL-2.0-or-later). خطوط التجويد لمجمع الملك فهد من Quran Foundation.',
      'طبعة 1405هـ: خطوط مجمع الملك فهد لطباعة المصحف الشريف، وتخطيط الصفحات من مشروع mushaf-layout.',
      'الشمرلي (تجريبي): Shamarly page layout by Tasmee (tasmee.net)، CC BY 4.0. لم يُراجعه بشر بعد.',
      'القراءات: قاعدة بيانات مكتبة الحكمة (alheekmahlib). الموضوعات: «التفسير الموضوعي» — دار غار حراء.',
      'التلاوة: EveryAyah وMP3Quran. التسميع: Tilawa.'
    ].map(function (t) { return h('p', '', t); });
  }
  function reciters() {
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
    return grid;
  }
  function setEdition(ed) {
    var here = view.ayat[0] || firstOf(state.page[state.edition]);
    stopTasmee();
    hifz.stop();
    state.edition = PAGES[ed] ? ed : 'tajweed';
    state.page[state.edition] = pageOf(here[0], here[1]);
    dropLeaves();
    return render();
  }
  function setColors(on) { state.colors = on; dropLeaves(); return render(); }
  function setTheme(t) { state.theme = t; theme(); persist(); }

  var EDITIONS = [['tajweed', 'المصحف الملوّن', 'أحكام التجويد بالألوان'], ['1405', 'مصحف المدينة', 'طبعة ١٤٠٥هـ، يعمل بلا إنترنت'], ['shamarly', 'الشمرلي', 'تجريبي، لم يُراجَع بعد']];
  function choices(label, options, current, pick) {
    var box = h('div', 'choices');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    options.forEach(function (o) {
      var b = h('button', 'choice');
      b.type = 'button';
      b.appendChild(h('strong', '', o[1]));
      if (o[2]) b.appendChild(h('span', '', o[2]));
      b.setAttribute('aria-pressed', String(o[0] === current));
      b.addEventListener('click', function () {
        Array.prototype.forEach.call(box.children, function (c) { c.setAttribute('aria-pressed', String(c === b)); });
        pick(o[0]);
      });
      box.appendChild(b);
    });
    return box;
  }
  function toggle(label, note, on, pick) {
    var wrap = h('label', 'switch');
    var text = h('span');
    text.appendChild(h('strong', '', label));
    if (note) text.appendChild(h('span', 'muted', note));
    var input = h('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = on;
    input.addEventListener('change', function () { pick(input.checked); });
    wrap.appendChild(text);
    wrap.appendChild(input);
    return wrap;
  }
  function display() {
    var nodes = [
      h('h3', 'sec', 'الطبعة'),
      choices('الطبعة', EDITIONS, state.edition, setEdition),
      h('h3', 'sec', 'المظهر'),
      choices('المظهر', [['light', '☀️ فاتح'], ['dark', '🌙 داكن']], state.theme, setTheme),
      toggle('تلوين الموضوعات', 'خلفية بلون موضوع كل مجموعة آيات', state.colors, setColors)
    ];
    if (navigator.wakeLock) nodes.push(toggle('إبقاء الشاشة مضيئة', 'أثناء القراءة', state.awake, function (on) { state.awake = on; persist(); awake(); }));
    return nodes;
  }
  function moreSheet() { openSheet('العرض والصوت', [['العرض', display], ['القارئ', reciters], ['سور كاملة', fullSurahAudio]]); }
  function tafsirSheet() { if (view.ayat.length) ayahSheet(view.ayat[0][0], view.ayat[0][1], 2); }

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
      if (index && view.ayat.length && !view.ayat.some(function (x) { return x[0] === e.s && x[1] === e.a; })) go(pageOf(e.s, e.a));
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
  var pageWatch = new MutationObserver(function () {
    clearTimeout(readTimer);
    readTimer = setTimeout(function () {
      Array.prototype.forEach.call($('ayat').querySelectorAll('button'), function (b) {
        var t = ayahText(+b.dataset.s, +b.dataset.a);
        if (b.textContent !== t) b.textContent = t;
      });
    }, 150);
  });
  function watchPage() {
    pageWatch.disconnect();
    pageWatch.observe(view.page, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  $('btn-back').addEventListener('click', function () { home.leave(); });
  $('btn-title').addEventListener('click', function () { home.leave('index'); });
  $('btn-pin').addEventListener('click', function () { if (view.ayat.length) togglePin(); });
  $('btn-more').addEventListener('click', function () { if (index) moreSheet(); });
  $('btn-tafsir').addEventListener('click', tafsirSheet);
  $('btn-hifz').addEventListener('click', function () { if (view.ayat.length) hifzSheet(view.ayat[0][0], view.ayat[0][1]); });
  $('btn-prev').addEventListener('click', function () { go(state.page[state.edition] - 1); });
  $('btn-next').addEventListener('click', function () { go(state.page[state.edition] + 1); });
  $('seek').addEventListener('input', function () { seekLabel(+this.value); });
  $('seek').addEventListener('change', function () { go(this.value); });
  $('fail-retry').addEventListener('click', render);
  $('fail-alt').addEventListener('click', function () { setEdition('1405'); });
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

  function theme() {
    document.documentElement.dataset.theme = state.theme;
    document.querySelector('meta[name="theme-color"]').content = state.theme === 'dark' ? '#0a1f19' : '#0e3b2e';
  }

  /* ── أدوات القراءة: تظهر باللمس وتختفي مع القراءة ───────────────────── */
  var reader = $('reader'), barsTimer = 0;
  function isReading() { return !reader.hidden; }
  function bars(on) {
    clearTimeout(barsTimer);
    reader.classList.toggle('bars', on);
  }
  function barsOn() { return reader.classList.contains('bars'); }
  reader.addEventListener('focusin', function (e) { if (e.target.closest('.bar') && e.target.matches(':focus-visible')) bars(true); });

  var toastTimer = 0;
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, 3200);
  }

  var lock = null;
  function awake() {
    if (!navigator.wakeLock) return;
    var want = isReading() && state.awake && document.visibilityState === 'visible';
    if (want && !lock) navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); }).catch(function () {});
    else if (!want && lock) lock.release().catch(function () {});
  }
  document.addEventListener('visibilitychange', awake);

  document.addEventListener('keydown', function (e) {
    if (!isReading() || sheet.open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') turn(1);
    else if (e.key === 'ArrowRight') turn(-1);
    else if (e.key === 'Escape') home.leave();
  });

  /* اللمس: سحب يقلب الورقة مع الإصبع (لليمين = التالية)، وضغطة مطوّلة تفتح
     قائمة الآية، ولمسة تُظهر الأدوات. الماوس: الضغط على الآية يفتح قائمتها. */
  var stage = $('stage'), touch = null, handled = false;
  function endTouch() { if (touch) clearTimeout(touch.timer); touch = null; }
  stage.addEventListener('pointerdown', function (e) {
    handled = false;
    endTouch();
    if (e.pointerType === 'mouse' || !e.isPrimary || turning || !view.ayat.length || e.target.closest('#fail')) return;
    var w = e.target.closest('.w');
    touch = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, drag: false };
    if (w) touch.timer = setTimeout(function () {
      endTouch();
      handled = true;
      if (navigator.vibrate) navigator.vibrate(12);
      openAyah(+w.dataset.s, +w.dataset.a);
    }, 420);
  });
  stage.addEventListener('pointermove', function (e) {
    if (!touch || e.pointerId !== touch.id) return;
    var dx = e.clientX - touch.x, dy = e.clientY - touch.y;
    if (!touch.drag) {
      if (Math.abs(dx) < 9 && Math.abs(dy) < 9) return;
      clearTimeout(touch.timer);
      if (Math.abs(dx) < Math.abs(dy) * 1.2) { endTouch(); handled = true; return; }
      touch.drag = true;
      try { stage.setPointerCapture(e.pointerId); } catch (x) {}
    }
    var n = state.page[state.edition] + (dx > 0 ? 1 : -1);
    slide(n < 1 || n > PAGES[state.edition] ? dx / 4 : dx);
  });
  stage.addEventListener('pointerup', function (e) {
    if (!touch || e.pointerId !== touch.id) return;
    var t = touch, dx = e.clientX - t.x;
    endTouch();
    handled = true;
    /* لا ننتظر click: المتصفح يبتلع أول لمسة بعد السحب */
    if (!t.drag) { if (!e.target.closest('#ayat')) tap(e); return; }
    var fast = Math.abs(dx) / Math.max(1, e.timeStamp - t.t) > 0.35 && Math.abs(dx) > 24;
    if (fast || Math.abs(dx) > track.clientWidth * 0.24) turn(dx > 0 ? 1 : -1);
    else slide(0, true);
  });
  stage.addEventListener('pointercancel', function () { if (touch && touch.drag) slide(0, true); endTouch(); });
  function tap(e) {
    var w = e.target.closest('.w');
    if (w && hifz.peek(+w.dataset.s, +w.dataset.a)) return;
    if (w && e.pointerType === 'mouse') { openAyah(+w.dataset.s, +w.dataset.a); return; }
    bars(!barsOn());
  }
  stage.addEventListener('click', function (e) {
    if (handled || e.target.closest('#fail') || e.target.closest('#ayat')) { handled = false; return; }
    tap(e);
  });
  stage.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    var w = e.target.closest('.w');
    if (w && e.pointerType === 'mouse') openAyah(+w.dataset.s, +w.dataset.a);
  });

  var resize;
  new ResizeObserver(function () { clearTimeout(resize); resize = setTimeout(refit, 80); }).observe(stage);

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
      if (view.ayat.length && !view.ayat.some(function (x) { return x[0] === s && x[1] === a; })) go(pageOf(s, a), true);
      else { markPlaying(); hifz.paint(); }
    },
    idle: function () { playing = null; markPlaying(); }
  });

  /* ── البداية ──────────────────────────────────────────────────────── */
  var home = window.ZadMushafHome({
    el: h, button: button, ar: AR, state: state, persist: persist, toast: toast, dayKey: dayKey, pages: PAGES,
    editions: EDITIONS, index: function () { return index; },
    surahName: surahName, juzOf: juzOf, pageOf: pageOf, firstOf: firstOf,
    openSheet: openSheet, sheet: sheet, ayahSheet: ayahSheet,
    display: display, reciters: reciters, offline: offlineTab, sources: sources, fullSurah: fullSurahAudio,
    useEdition: function (ed) { if (ed && ed !== state.edition && PAGES[ed]) { state.edition = ed; dropLeaves(); } },
    /* target: {page} أو {s, a} */
    show: function (target) {
      bars(true);
      barsTimer = setTimeout(function () { if (!sheet.open && !reader.querySelector('.bar :focus-visible')) bars(false); }, 3200);
      awake();
      if (!state.hinted) {
        state.hinted = true;
        toast('المس الصفحة لإظهار الأدوات، واضغط مطوّلًا على الآية للتفسير والاستماع');
      }
      if (target && target.s) return goAyah(target.s, target.a || 1);
      return target && target.page ? go(target.page) : render();
    },
    hide: function () {
      clearTimeout(dwell);
      stopTasmee();
      hifz.stop();
      window.QuranAudio.stop();
      if (sheet.open) sheet.close();
      awake();
    }
  });
  theme();
  Promise.all([load('index.json'), load('topics.json')]).then(function (res) {
    index = res[0];
    topics = res[1];
    window.QuranAudio.setMeta({ surahs: index.surahs.map(function (x) { return { ayahs: x[1] }; }) });
    var q = new URLSearchParams(location.search);
    var ref = (q.get('ayah') || '').split(':').map(Number);
    if (index.pages[ref[0]] && index.pages[ref[0]][ref[1] - 1]) return home.start({ s: ref[0], a: ref[1] });
    /* رابط مقطع (واجب): ?surah=67&from=1&to=5&repeat=3&memorize=1 */
    var num = function (k) { var v = q.get(k) || ''; return /^\d{1,3}$/.test(v) ? +v : 0; };
    var s = num('surah');
    if (index.pages[s]) {
      var count = index.surahs[s - 1][1];
      var from = Math.min(num('from') || 1, count);
      var to = Math.max(from, Math.min(num('to') || count, count));
      return home.start({ s: s, a: from }).then(function () {
        if (q.get('memorize') === '1' || q.get('from')) {
          state.hifz = Object.assign({}, state.hifz, { to: to, rounds: Math.min(num('repeat') || 1, 20) });
          hifzSheet(s, from);
        }
      });
    }
    if (q.get('page')) return home.start({ page: Math.max(1, Math.min(PAGES[state.edition], parseInt(q.get('page'), 10) || 1)) });
    return home.start();
  }).catch(function (e) {
    console.warn('[mushaf]', e);
    home.fail();
  });
})();
