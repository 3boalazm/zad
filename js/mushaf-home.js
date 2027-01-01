/* ═══════════════════════════════════════════════════════════════════════
   زاد · واجهة المصحف
   متابعة القراءة، البحث، الفهرس، المرجعيات، الختمات، الملاحظات، الإعدادات.
   القارئ نفسه في js/mushaf-pages.js، وكل البيانات على الجهاز.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  window.ZadMushafHome = function (ui) {
    var h = ui.el, AR = ui.ar, state = ui.state;
    var $ = function (id) { return document.getElementById(id); };
    var home = $('home'), reader = $('reader'), panel = $('panel'), query = $('q');
    var TABS = { index: 'الفهرس', marks: 'المرجعيات', khatmas: 'الختمات', notes: 'الملاحظات', settings: 'الإعدادات' };
    var tab = 'index';
    var part = 'surahs';      /* قسم الفهرس المفتوح */
    var inside = false;       /* دخلنا القارئ من الواجهة، فالرجوع يعود إليها */
    var pending = null;       /* وجهة القارئ التي ينتظرها تغيير العنوان */
    var ready = false;

    /* ── أدوات ─────────────────────────────────────────────────────────── */
    function icon(name) {
      var NS = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'ic');
      svg.setAttribute('aria-hidden', 'true');
      var use = document.createElementNS(NS, 'use');
      use.setAttribute('href', '#i-' + name);
      svg.appendChild(use);
      return svg;
    }
    function add(parent) {
      for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
      return parent;
    }
    /* صف قابل للضغط: علامة يمين، عنوان وسطر ثانٍ، ورقم صفحة يسارًا */
    function row(mark, title, sub, page, onClick) {
      var b = h('button', 'item');
      b.type = 'button';
      add(b, mark, add(h('span', 'item-text'), h('strong', '', title), sub ? h('span', 'muted', sub) : null), page ? h('span', 'item-page', AR(page)) : null);
      b.addEventListener('click', onClick);
      return b;
    }
    function star(n) { return h('span', 'star', AR(n)); }
    function remove(label, onClick) {
      var b = h('button', 'ico quiet');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.appendChild(icon('trash'));
      b.addEventListener('click', onClick);
      return b;
    }
    function empty(name, title, text) {
      return add(h('div', 'empty'), icon(name), h('strong', '', title), h('p', 'muted', text));
    }
    function when(t) {
      var d = new Date(t), key = ui.dayKey(d), y = new Date();
      if (key === ui.dayKey()) return 'اليوم';
      y.setDate(y.getDate() - 1);
      if (key === ui.dayKey(y)) return 'أمس';
      return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
    }
    function ayat(n) { return AR(n) + (n >= 3 && n <= 10 ? ' آيات' : ' آية'); }
    function fold(name, title, count, open, nodes) {
      var d = h('details', 'fold');
      d.open = open;
      return add(d, add(h('summary'), icon(name), h('strong', '', title), h('span', 'muted', AR(count)), icon('down')), add.apply(null, [h('div', 'list')].concat(nodes)));
    }

    /* ── الانتقال بين الواجهة والقارئ ──────────────────────────────────── */
    function open(target) {
      pending = target || {};
      inside = true;
      if (location.hash === '#read') route(); else location.hash = 'read';
    }
    function leave(to) {
      if (to) tab = to;
      if (inside) { inside = false; history.back(); }
      else { history.replaceState(null, '', '#' + tab); route(); }
    }
    function route() {
      if (!ready) return Promise.resolve();
      var reading = location.hash === '#read';
      var was = !reader.hidden;
      home.hidden = reading;
      reader.hidden = !reading;
      if (reading) {
        var target = pending;
        pending = null;
        return Promise.resolve(ui.show(target));
      }
      inside = false;
      if (was) ui.hide();
      var name = location.hash.slice(1);
      if (TABS[name] && !was) tab = name;
      paint();
      return Promise.resolve();
    }
    window.addEventListener('hashchange', route);

    /* ── الرأس: متابعة القراءة ─────────────────────────────────────────── */
    function resume() {
      var last = state.history[0];
      var ed = last ? last.ed : state.edition;
      var page = last ? last.p : state.page[state.edition];
      var at = last ? [last.s, last.a] : ui.firstOf(page);
      var fresh = !last && page === 1;
      $('resume-label').textContent = fresh ? 'ابدأ رحلتك مع القرآن' : 'آخر ما قرأت';
      $('resume-surah').textContent = 'سورة ' + ui.surahName(at[0]);
      $('resume-page').textContent = 'صفحة ' + AR(page) + ' · الجزء ' + AR(ui.juzOf(at[0], at[1]));
      $('resume-text').textContent = fresh ? 'ابدأ القراءة' : 'متابعة القراءة';
      $('resume-go').onclick = function () { ui.useEdition(ed); open({ page: page }); };
    }

    /* ── الفهرس ────────────────────────────────────────────────────────── */
    function segmented(options, current, pick) {
      var box = h('div', 'seg');
      box.setAttribute('role', 'group');
      options.forEach(function (o) {
        var b = h('button', '', o[1]);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(o[0] === current));
        b.addEventListener('click', function () { pick(o[0]); });
        box.appendChild(b);
      });
      return box;
    }
    function surahRow(i) {
      var x = ui.index().surahs[i];
      var page = ui.pageOf(i + 1, 1);
      return row(star(i + 1), 'سورة ' + x[0], x[2] + ' · ' + ayat(x[1]), page, function () { open({ s: i + 1, a: 1 }); });
    }
    function juzRow(i) {
      var at = ui.index().juzStart[i];
      return row(star(i + 1), 'الجزء ' + AR(i + 1), 'يبدأ من سورة ' + ui.surahName(at[0]) + '، آية ' + AR(at[1]), ui.pageOf(at[0], at[1]), function () { open({ s: at[0], a: at[1] }); });
    }
    function indexTab() {
      var box = h('div', 'list');
      if (part === 'surahs') ui.index().surahs.forEach(function (x, i) { box.appendChild(surahRow(i)); });
      else ui.index().juzStart.forEach(function (x, i) { box.appendChild(juzRow(i)); });
      return [segmented([['surahs', 'السور'], ['juz', 'الأجزاء']], part, function (v) { part = v; paint(); }), box];
    }

    /* ── البحث ─────────────────────────────────────────────────────────── */
    function plain(t) {
      return String(t)
        .replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); })
        .replace(/\u0648\u0670/g, 'ا') /* الصلوٰة ← الصلاة */
        .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08FF\u0640]/g, '')
        .replace(/[\u0671\u0623\u0625\u0622]/g, 'ا').replace(/ءا/g, 'ا') /* ءامنوا ← آمنوا */.replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
        .replace(/\s+/g, ' ').trim();
    }
    /* المصحف يحذف ألفات يكتبها الناس (العٰلمين/العالمين): نقارن بلا ألفات وسط الكلمة. */
    function loose(t) { return plain(t).replace(/(^| )يا (?=\S)/g, '$1يا').replace(/ا+/g, 'ا').replace(/(\S)ا(?=\S)/g, '$1').replace(/ء/g, ''); }
    var corpus = null;
    function verses() {
      if (!corpus) {
        corpus = window.QuranStore.searchIndex().then(function (rows) {
          return rows.map(function (r) { return [r[0], r[1], r[3], loose(r[3])]; });
        }).catch(function (e) { corpus = null; throw e; });
      }
      return corpus;
    }
    var asked = 0;
    function search() {
      var mine = ++asked;
      var q = plain(query.value);
      if (!q) { paint(); return; }
      var found = h('div', 'list');
      var ref = q.match(/^(\d{1,3})\s*[:\/-]\s*(\d{1,3})$/);
      var juz = q.match(/^(?:ال)?جزء\s*(\d{1,2})$/);
      var num = q.match(/^(?:صفحه\s*)?(\d{1,3})$/);
      var max = ui.pages[state.edition];
      if (ref && ui.index().surahs[ref[1] - 1] && +ref[2] >= 1 && +ref[2] <= ui.index().surahs[ref[1] - 1][1]) {
        found.appendChild(row(star(+ref[1]), 'سورة ' + ui.surahName(+ref[1]), 'آية ' + AR(+ref[2]), ui.pageOf(+ref[1], +ref[2]), function () { open({ s: +ref[1], a: +ref[2] }); }));
      }
      if (juz && +juz[1] >= 1 && +juz[1] <= 30) found.appendChild(juzRow(juz[1] - 1));
      if (num && +num[1] >= 1 && +num[1] <= max) {
        found.appendChild(row(icon('book'), 'صفحة ' + AR(+num[1]), 'سورة ' + ui.surahName(ui.firstOf(+num[1])[0]), 0, function () { open({ page: +num[1] }); }));
      }
      if (num && +num[1] >= 1 && +num[1] <= 114 && !/صفحه/.test(q)) found.appendChild(surahRow(num[1] - 1));
      var name = q.replace(/^سوره\s*/, '');
      if (!num && name) ui.index().surahs.forEach(function (x, i) { if (plain(x[0]).indexOf(name) >= 0) found.appendChild(surahRow(i)); });
      var status = h('p', 'muted');
      status.setAttribute('role', 'status');
      panel.replaceChildren(h('h2', 'sec', 'نتائج البحث'), found, status);
      if (num || ref || juz || q.length < 3) { status.textContent = found.children.length ? '' : 'اكتب ثلاثة أحرف على الأقل للبحث في الآيات.'; return; }
      status.textContent = 'جارٍ البحث في الآيات…';
      verses().then(function (rows) {
        if (mine !== asked) return;
        var needle = loose(q);
        var hits = rows.filter(function (r) { return r[3].indexOf(needle) >= 0; });
        hits.slice(0, 50).forEach(function (r) {
          var b = row(null, r[2], 'سورة ' + ui.surahName(r[0]) + ' · آية ' + AR(r[1]), ui.pageOf(r[0], r[1]), function () { open({ s: r[0], a: r[1] }); });
          b.classList.add('verse');
          found.appendChild(b);
        });
        status.textContent = hits.length ? (hits.length > 50 ? 'أول ٥٠ من ' + AR(hits.length) + ' آية' : AR(hits.length) + ' في الآيات') : found.children.length ? '' : 'لا نتائج. جرّب كلمة أقصر.';
      }).catch(function () {
        if (mine === asked) status.textContent = 'البحث في الآيات يحتاج اتصالًا أول مرة.';
      });
    }

    /* ── المرجعيات ─────────────────────────────────────────────────────── */
    function removable(el, label, onClick) { return add(h('div', 'pair'), el, remove(label, onClick)); }
    function place(x) { return 'صفحة ' + AR(x.p) + ' · الجزء ' + AR(ui.juzOf(x.s, x.a)) + ' · ' + when(x.t); }
    function marksTab() {
      var seen = state.history.map(function (x) {
        return row(icon('clock'), 'سورة ' + ui.surahName(x.s), place(x), 0, function () { ui.useEdition(x.ed); open({ page: x.p }); });
      });
      var pins = state.pins.map(function (x) {
        return removable(row(icon('mark'), 'سورة ' + ui.surahName(x.s), place(x), 0, function () { ui.useEdition(x.ed); open({ page: x.p }); }),
          'إزالة علامة صفحة ' + AR(x.p), function () { state.pins.splice(state.pins.indexOf(x), 1); ui.persist(); paint(); });
      });
      var verse = state.marks.map(function (ref) {
        var p = ref.split(':').map(Number);
        return removable(row(star(p[1]), 'سورة ' + ui.surahName(p[0]), 'آية ' + AR(p[1]) + ' · صفحة ' + AR(ui.pageOf(p[0], p[1])), 0, function () { open({ s: p[0], a: p[1] }); }),
          'إزالة علامة ' + ui.surahName(p[0]) + ' ' + AR(p[1]), function () { state.marks.splice(state.marks.indexOf(ref), 1); ui.persist(); paint(); });
      });
      if (!seen.length && !pins.length && !verse.length) return [empty('mark', 'لا مرجعيات بعد', 'تظهر هنا الصفحات التي قرأتها، وما تضع عليه علامة من صفحات وآيات.')];
      var none = function (t) { return [h('p', 'muted pad', t)]; };
      return [
        fold('clock', 'آخر المتصفحات', seen.length, true, seen.length ? seen : none('تُسجَّل الصفحة بعد أن تقرأ فيها لحظات.')),
        fold('mark', 'علامات الصفحات', pins.length, !!pins.length, pins.length ? pins : none('اضغط رمز العلامة أعلى القارئ.')),
        fold('star', 'علامات الآيات', verse.length, !!verse.length, verse.length ? verse : none('اضغط مطوّلًا على آية ثم «ضع علامة».'))
      ];
    }

    /* ── الختمات ───────────────────────────────────────────────────────── */
    function days(from) {
      var p = from.split('-').map(Number), n = new Date();
      return Math.round((Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - Date.UTC(p[0], p[1] - 1, p[2])) / 864e5);
    }
    /* ورد اليوم ثابت من أول اليوم، والتأخير أو السبق يُوزَّع على الأيام الباقية. */
    function plan(k) {
      var today = ui.dayKey(), total = ui.pages[k.ed];
      if (k.day !== today) { k.day = today; k.from = k.done; ui.persist(); }
      var left = Math.max(1, k.days - days(k.start));
      var to = Math.min(total, k.from + Math.ceil((total - k.from) / left));
      return { from: Math.min(k.from + 1, total), to: to, left: left, total: total, over: k.done >= total, met: k.done >= to };
    }
    function khatmaCard(k) {
      var p = plan(k), pct = Math.floor(k.done / p.total * 100);
      var card = h('section', 'khatma');
      var ring = h('div', 'ring', AR(pct) + '٪');
      ring.style.setProperty('--p', pct);
      var text = add(h('div', 'item-text'), h('h3', '', k.name),
        h('span', 'muted', p.over ? 'اكتملت الختمة 🎉' : AR(k.done) + ' من ' + AR(p.total) + ' صفحة · باقٍ ' + AR(p.left) + ' يوم'));
      add(card, add(h('div', 'khatma-head'), ring, text, remove('حذف الختمة ' + k.name, function () {
        if (!window.confirm('حذف الختمة «' + k.name + '» وتقدّمها؟')) return;
        state.khatmas.splice(state.khatmas.indexOf(k), 1); ui.persist(); paint();
      })));
      if (p.over) return card;
      var read = Math.max(0, k.done - p.from + 1), goal = p.to - p.from + 1;
      var bar = h('progress', 'wide');
      bar.max = goal; bar.value = Math.min(read, goal);
      bar.setAttribute('aria-label', 'ورد اليوم');
      add(card, h('p', 'today', p.met ? '✓ أتممت ورد اليوم' : 'ورد اليوم: من صفحة ' + AR(p.from) + ' إلى ' + AR(p.to)), bar);
      var actions = h('div', 'row');
      actions.appendChild(ui.button(p.met ? 'اقرأ زيادة' : read ? 'تابع الورد' : 'ابدأ الورد', function () { ui.useEdition(k.ed); open({ page: Math.min(k.done + 1, p.total) }); }, 'primary'));
      if (!p.met) actions.appendChild(ui.button('سجّل الورد مقروءًا', function () { k.done = p.to; ui.persist(); paint(); }));
      add(card, actions, h('p', 'muted small', 'يتقدّم وحده كلما قلبت صفحة قرأتها.'));
      return card;
    }
    function newKhatma() {
      var length = 30, start = 1;
      ui.openSheet('ختمة جديدة', [['الختمة', function () {
        var name = h('input', 'wide field');
        name.type = 'text'; name.maxLength = 40; name.value = 'ختمتي';
        name.setAttribute('aria-label', 'اسم الختمة');
        var total = ui.pages[state.edition], here = state.page[state.edition];
        var hint = h('p', 'muted');
        function say() { hint.textContent = 'حوالي ' + AR(Math.ceil((total - start + 1) / length)) + ' صفحة كل يوم.'; }
        function group(label, options, current, pick) {
          return add(h('div'), h('h3', 'sec', label), segmentedLive(options, current, function (v) { pick(v); say(); }));
        }
        say();
        return [h('h3', 'sec', 'الاسم'), name,
          group('المدة', [[7, '٧ أيام'], [10, '١٠'], [15, '١٥'], [30, '٣٠ يومًا'], [60, '٦٠']], length, function (v) { length = v; }),
          here > 1 ? group('البداية', [[1, 'من أول المصحف'], [here, 'من صفحة ' + AR(here)]], start, function (v) { start = v; }) : h('span'),
          hint,
          ui.button('ابدأ الختمة', function () {
            state.khatmas.unshift({ id: Date.now(), name: name.value.trim() || 'ختمتي', ed: state.edition, days: length, start: ui.dayKey(), done: start - 1, day: ui.dayKey(), from: start - 1 });
            ui.persist(); ui.sheet.close(); paint();
          }, 'primary wide')];
      }]]);
    }
    function segmentedLive(options, current, pick) {
      var box = segmented(options, current, function (v) {
        options.forEach(function (o, i) { box.children[i].setAttribute('aria-pressed', String(o[0] === v)); });
        pick(v);
      });
      return box;
    }
    function khatmasTab() {
      var add1 = ui.button('＋ ختمة جديدة', newKhatma, 'primary wide');
      if (!state.khatmas.length) return [empty('khatma', 'اختم القرآن على مهلك', 'حدّد المدة، ونقسم لك ورد كل يوم ونتابع تقدّمك.'), add1];
      return state.khatmas.map(khatmaCard).concat(add1);
    }

    /* ── الملاحظات ─────────────────────────────────────────────────────── */
    function notesTab() {
      var refs = Object.keys(state.notes).sort(function (a, b) { return state.notes[b].d - state.notes[a].d; });
      if (!refs.length) return [empty('note', 'لا ملاحظات بعد', 'اضغط مطوّلًا على آية أثناء القراءة ثم «ملاحظتي» لتدوّن تدبّرك.')];
      return refs.map(function (ref) {
        var p = ref.split(':').map(Number), n = state.notes[ref];
        var card = h('article', 'card');
        var actions = h('div', 'row');
        actions.appendChild(ui.button('افتح الآية', function () { open({ s: p[0], a: p[1] }); }));
        actions.appendChild(ui.button('تعديل', function () { ui.ayahSheet(p[0], p[1], 1); }));
        actions.appendChild(remove('حذف الملاحظة', function () {
          if (!window.confirm('حذف هذه الملاحظة؟')) return;
          delete state.notes[ref]; ui.persist(); paint();
        }));
        return add(card, h('h3', '', 'سورة ' + ui.surahName(p[0]) + ' · آية ' + AR(p[1])), h('p', 'note-text', n.t), h('p', 'muted small', when(n.d)), actions);
      });
    }

    /* ── الإعدادات ─────────────────────────────────────────────────────── */
    function settingsTab() {
      function link(name, title, sub, view) { return row(icon(name), title, sub, 0, function () { ui.openSheet(title, [[title, view]]); }); }
      return ui.display().concat([
        h('h3', 'sec', 'الصوت والتنزيل'),
        add(h('div', 'list'),
          link('play', 'القارئ', 'قارئ التلاوة آيةً آية', ui.reciters),
          link('play', 'سور كاملة', 'استماع من MP3Quran', ui.fullSurah),
          link('down2', 'القراءة بلا إنترنت', 'تنزيل صفحات المصحف الملوّن', ui.offline),
          link('book', 'المصادر والرخص', '', ui.sources))
      ]);
    }

    var views = { index: indexTab, marks: marksTab, khatmas: khatmasTab, notes: notesTab, settings: settingsTab };
    function paint() {
      asked++;
      home.dataset.tab = tab;
      resume();
      Array.prototype.forEach.call(document.querySelectorAll('.tabbar button'), function (b) {
        if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      });
      panel.replaceChildren.apply(panel, [h('h2', tab === 'index' ? 'sr-only' : 'panel-title', TABS[tab])].concat(views[tab]()));
    }
    document.querySelector('.tabbar').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b || !ready) return;
      tab = b.dataset.tab;
      query.value = '';
      history.replaceState(null, '', '#' + tab);
      paint();
      home.scrollTo(0, 0);
    });
    var typing = 0;
    query.addEventListener('input', function () { clearTimeout(typing); typing = setTimeout(function () { if (ready) search(); }, 220); });
    $('search').addEventListener('submit', function (e) { e.preventDefault(); if (ready) search(); query.blur(); });
    /* ما يُحفظ من النافذة السفلية يظهر خلفها فور إغلاقها. */
    ui.sheet.addEventListener('close', function () { if (ready && !home.hidden && !query.value) paint(); });

    return {
      plan: plan,
      leave: leave,
      start: function (target) {
        ready = true;
        $('boot').hidden = true;
        if (target) {
          pending = target;
          history.replaceState(null, '', location.pathname + location.search + '#read');
        }
        return route();
      },
      fail: function () {
        $('boot').textContent = 'تعذّر تحميل المصحف. تأكّد من الاتصال ثم أعد فتح الصفحة.';
      }
    };
  };
})();
