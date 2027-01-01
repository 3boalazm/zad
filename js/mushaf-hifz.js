/* ═══════════════════════════════════════════════════════════════════════
   زاد · الحفظ والتكرار
   تلاوة مقطع من ملف السورة بتوقيت الآيات (mp3quran): تكرار كل آية، وتكرار
   المقطع، ووقفة ليردّد القارئ، وإخفاء النص للاختبار.
   إصلاح أرقام التوقيت مأخوذ من Tajweed Mushaf Reader لمعتز محمدي
   (https://moatazmohammady.com/tajweed-mushaf/) — GPL-2.0-or-later.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var TIMING = 'https://www.mp3quran.net/api/v3/ayat_timing';

  window.ZadHifz = function (ui) {
    var h = ui.el;
    var $ = function (id) { return document.getElementById(id); };
    var run = null; /* الجلسة الجارية */
    var audio = new Audio();
    audio.preload = 'auto';
    var ticker = null;
    var waiting = null;

    /* توقيت آيات السورة بالثواني: { رقم: [بداية، نهاية] } */
    function timings(read, surah) {
      return fetch(TIMING + '?surah=' + surah + '&read=' + read).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (list) {
        var by = {}, intro = null;
        list.forEach(function (x) {
          var t = [x.start_time / 1000, x.end_time / 1000];
          if (+x.ayah === 0) intro = t; else by[+x.ayah] = t;
        });
        var total = ui.ayahCount(surah);
        /* بعض التسجيلات تدمج الآية الأولى في الافتتاح فتنزاح الأرقام واحدًا. */
        if (total > 1 && intro && !by[total] && Object.keys(by).length === total - 1) {
          var shifted = { 1: intro };
          for (var n = 2; n <= total; n++) shifted[n] = by[n - 1];
          by = shifted;
        }
        return by;
      });
    }

    function info(text) { $('p-info').textContent = text; }
    function label() {
      var r = run;
      return ui.surahName(r.surah) + ' ' + ui.ar(r.ayah)
        + (r.ayahRep > 1 ? ' · تكرار ' + ui.ar(r.rep) + '/' + ui.ar(r.ayahRep) : '')
        + ' · جولة ' + ui.ar(r.round) + '/' + (r.rounds ? ui.ar(r.rounds) : '∞');
    }

    function clearWait() { clearTimeout(waiting); waiting = null; }
    function play() {
      $('p-toggle').textContent = '⏸';
      audio.play().catch(function () { $('p-toggle').textContent = '▶'; info('اضغط ▶ لبدء التلاوة'); });
    }
    function start(ayah, seek) {
      run.ayah = ayah;
      var t = run.times[ayah];
      if (seek !== false) audio.currentTime = t[0];
      info(label());
      ui.show(run.surah, ayah);
      if (audio.paused) play();
    }

    /* انتهت الآية: كرّرها، أو انتقل، أو أعد المقطع. */
    function ended() {
      var r = run;
      var length = (r.times[r.ayah][1] - r.times[r.ayah][0]) * 1000;
      var next = r.ayah, again = false;
      if (r.rep < r.ayahRep) { r.rep++; again = true; }
      else {
        r.rep = 1;
        next = r.ayah + 1;
        if (next > r.to) {
          if (r.rounds && r.round >= r.rounds) { info('اكتمل الحفظ ✓'); audio.pause(); $('p-toggle').textContent = '▶'; r.done = true; return; }
          r.round++;
          next = r.from;
        }
      }
      var pause = r.gap === 'turn' ? Math.max(length, 1500) : r.gap === 'short' ? 1000 : 0;
      if (!pause) {
        /* الآية التالية متصلة بالملف: لا حاجة للقفز. */
        start(next, again || next !== r.ayah + 1);
        return;
      }
      audio.pause();
      r.resting = next;
      info(r.gap === 'turn' ? 'دورك: ردّد الآية…' : 'وقفة قصيرة…');
      waiting = setTimeout(function () {
        waiting = null;
        if (run !== r) return;
        r.resting = 0;
        start(next);
      }, pause);
    }

    function tick() {
      if (!run || audio.paused || run.resting) return;
      if (audio.currentTime >= run.times[run.ayah][1] - 0.06) ended();
    }
    audio.addEventListener('ended', function () { if (run && !run.resting && !run.done) ended(); });
    audio.addEventListener('error', function () { if (run && audio.getAttribute('src')) info('تعذّر تشغيل التلاوة. تأكّد من الاتصال.'); });

    function paint() {
      ui.words().forEach(function (el) {
        if (!run) return;
        var a = +el.dataset.a;
        var inside = +el.dataset.s === run.surah && a >= run.from && a <= run.to;
        var hide = inside && !!el.dataset.w && run.text !== 'show' && !run.peeked[a]
          && !(run.text === 'first' && +el.dataset.w === 1);
        el.classList.toggle('hidden-word', hide);
      });
    }

    function stop() {
      if (!run) return;
      run = null;
      clearWait();
      clearInterval(ticker);
      audio.pause();
      audio.removeAttribute('src');
      ui.words().forEach(function (el) { el.classList.remove('hidden-word'); });
      $('player').hidden = true;
      ui.idle();
    }

    function begin(opts) {
      ui.before();
      stop();
      var mine = run = Object.assign({ ayah: opts.from, rep: 1, round: 1, peeked: {}, resting: 0, times: null }, opts);
      $('player').hidden = false;
      info('جارٍ تحميل التلاوة…');
      timings(opts.reciter.r, opts.surah).then(function (by) {
        if (run !== mine) return;
        for (var n = mine.from; n <= mine.to; n++) if (!by[n]) throw new Error('missing timing');
        mine.times = by;
        audio.src = opts.reciter.u + ui.pad(mine.surah) + '.mp3';
        audio.addEventListener('loadedmetadata', function () {
          if (run !== mine) return;
          clearInterval(ticker);
          ticker = setInterval(tick, 60);
          start(mine.from);
        }, { once: true });
        audio.load();
      }).catch(function () {
        if (run === mine) info('هذه التلاوة لا تدعم تتبّع هذا المقطع. اختر قارئًا آخر.');
      });
    }

    /* نموذج الإعداد داخل النافذة السفلية. */
    function form(surah, ayah, sheet) {
      return ui.load('recitations.json').then(function (all) {
        var prefs = ui.prefs();
        var count = ui.ayahCount(surah);
        var list = all.filter(function (r) { return r.r > 0 && (!r.s || r.s.split(',').indexOf(String(surah)) >= 0); });
        function select(labelText, options, value) {
          var wrap = h('label', 'card');
          wrap.appendChild(h('h3', '', labelText));
          var sel = h('select', 'wide');
          options.forEach(function (o) {
            var el = h('option', '', o[1]);
            el.value = o[0];
            sel.appendChild(el);
          });
          if (options.some(function (o) { return String(o[0]) === String(value); })) sel.value = value;
          wrap.appendChild(sel);
          return { wrap: wrap, sel: sel };
        }
        function number(labelText, value) {
          var wrap = h('label', '', labelText + ' ');
          var input = h('input');
          input.type = 'number';
          input.min = 1;
          input.max = count;
          input.value = value;
          wrap.appendChild(input);
          return { wrap: wrap, input: input };
        }
        var reciter = select('القارئ', list.map(function (r, i) {
          return [r.k, r.n + (r.m === 'mujawwad' ? ' — مجوّد' : r.m === 'muallim' ? ' — معلّم' : '')];
        }), prefs.reciter);
        var from = number('من آية', ayah);
        var to = number('إلى آية', Math.min(Math.max(prefs.to || ayah + 4, ayah), count));
        var range = h('div', 'row');
        range.appendChild(from.wrap);
        range.appendChild(to.wrap);
        var times = [[1, 'مرة'], [2, 'مرتان'], [3, '٣ مرات'], [5, '٥ مرات'], [10, '١٠ مرات'], [20, '٢٠ مرة']];
        var ayahRep = select('تكرار كل آية', times, prefs.ayahRep || 3);
        var rounds = select('تكرار المقطع', times.concat([[0, 'حتى أوقفه']]), prefs.rounds == null ? 1 : prefs.rounds);
        var gap = select('بعد كل آية', [['turn', 'وقفة لأردّد'], ['short', 'وقفة قصيرة'], ['none', 'متابعة مباشرة']], prefs.gap || 'turn');
        var text = select('النص', [['show', 'إظهار الكل'], ['first', 'أول كلمة فقط'], ['hide', 'مخفي (اختبار)']], prefs.text || 'show');
        var go = ui.button('▶ ابدأ', function () {
          var a = Math.max(1, Math.min(count, parseInt(from.input.value, 10) || 1));
          var b = Math.max(a, Math.min(count, parseInt(to.input.value, 10) || a));
          var chosen = list.filter(function (r) { return r.k === reciter.sel.value; })[0];
          var opts = {
            surah: surah, from: a, to: b, reciter: chosen,
            ayahRep: +ayahRep.sel.value, rounds: +rounds.sel.value, gap: gap.sel.value, text: text.sel.value
          };
          ui.save({ reciter: chosen.k, ayahRep: opts.ayahRep, rounds: opts.rounds, gap: opts.gap, text: opts.text });
          sheet.close();
          begin(opts);
        }, 'wide');
        return [h('p', 'muted', 'سورة ' + ui.surahName(surah)), range, reciter.wrap, ayahRep.wrap, rounds.wrap, gap.wrap, text.wrap, go];
      });
    }

    return {
      form: form,
      begin: begin,
      stop: stop,
      paint: paint,
      active: function () { return !!run; },
      toggle: function () {
        if (!run || !run.times) return;
        if (run.done) { run.done = false; run.round = 1; run.rep = 1; start(run.from); return; }
        if (waiting) { clearWait(); var n = run.resting || run.ayah; run.resting = 0; start(n); return; }
        if (audio.paused) play();
        else { audio.pause(); $('p-toggle').textContent = '▶'; }
      },
      skip: function (step) {
        if (!run || !run.times) return;
        clearWait();
        run.resting = 0;
        run.done = false;
        run.rep = 1;
        start(Math.max(run.from, Math.min(run.to, run.ayah + step)));
      },
      /* لمس آية مخفية يُظهرها. */
      peek: function (s, a) {
        if (!run || run.text === 'show' || s !== run.surah || a < run.from || a > run.to || run.peeked[a]) return false;
        run.peeked[a] = true;
        paint();
        return true;
      }
    };
  };
})();
