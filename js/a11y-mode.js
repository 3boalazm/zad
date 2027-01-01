/* ══════════════════════════════════════════════════════════════════════════
   زاد — وضع الوصول (B8): واجهة أكبر + قراءة ميسّرة
   ──────────────────────────────────────────────────────────────────────────
   • يُحفظ في localStorage تحت zad_a11y_v1 ويُطبَّق قبل الرسم (لا وميض).
   • «واجهة أكبر»: تكبير الواجهة والخطوط وأهداف اللمس.
   • «قراءة ميسّرة»: تباعد أسطر وحروف أوسع، وأرقام/حروف أوضح — مساعدة
     لذوي عسر القراءة (ديسلكسيا) ولمن يقرأ على شاشة صغيرة في الشمس.
   • لا يدّعي استعمال خط OpenDyslexic؛ يشرح ما يفعله بالضبط.
   ══════════════════════════════════════════════════════════════════════════ */
(function (g) {
  'use strict';
  if (g.ZadA11y) return;

  var KEY = 'zad_a11y_v1';
  var CSS_ID = 'zad-a11y-css';

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function write(o) {
    try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {}
    apply(o);
    try { g.dispatchEvent(new CustomEvent('zad:a11y', { detail: o })); } catch (e) {}
  }

  function css() {
    if (document.getElementById(CSS_ID)) return;
    var st = document.createElement('style');
    st.id = CSS_ID;
    st.textContent = [
      /* واجهة أكبر */
      'html.ui-large .main{zoom:1.09}',
      'html.ui-large .sidebar{zoom:1.04}',
      'html.ui-large .nav a{min-height:46px}',
      'html.ui-large button,html.ui-large .btn,html.ui-large .zk-btn{min-height:44px}',
      '@supports not (zoom: 1){html.ui-large body{font-size:117%}}',
      /* قراءة ميسّرة */
      'html.font-easy body{letter-spacing:.015em;word-spacing:.07em;line-height:1.95}',
      'html.font-easy .main p,html.font-easy .main li,html.font-easy .main td,html.font-easy .main th{line-height:2.05}',
      'html.font-easy .main p{max-width:72ch}',
      'html.font-easy .main{--fq-line:2.05}',
      'html.font-easy .quran-text,html.font-easy .fq-ar,html.font-easy [class*="arabic"]{letter-spacing:0}',
      /* احترام تفضيل تقليل الحركة */
      '@media (prefers-reduced-motion: reduce){html.ui-large *{scroll-behavior:auto}}',
      /* لا نضخّم المصحف نفسه */
      'html.ui-large .mq-page,html.ui-large .mushaf-canvas{zoom:1}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function apply(o) {
    o = o || read();
    css();
    var h = document.documentElement;
    h.classList.toggle('ui-large', !!o.large);
    h.classList.toggle('font-easy', !!o.easy);
  }

  function row(id, on, title, sub, icon) {
    return '<label class="zad-a11y-row" for="' + id + '" style="display:flex;align-items:center;gap:12px;padding:13px 2px;cursor:pointer">' +
      '<span style="font-size:20px;width:26px;text-align:center">' + icon + '</span>' +
      '<span style="flex:1;min-width:0">' +
        '<span style="display:block;font-size:13.5px;font-weight:800;color:var(--ink)">' + title + '</span>' +
        '<span style="display:block;font-size:11.5px;color:var(--muted);margin-top:2px;line-height:1.7">' + sub + '</span>' +
      '</span>' +
      '<input type="checkbox" id="' + id + '" ' + (on ? 'checked' : '') + ' style="width:22px;height:22px;accent-color:var(--green-deep,#0e3b2e);flex:none">' +
      '</label>';
  }

  /* الترجمة: نقرأ من UI_MAP إن حُمّل محرّك اللغة، وإلا نبقى عربًا */
  function tr(ar) {
    var L = 'ar';
    try { L = (g.I18N && g.I18N.current) || localStorage.getItem('zad_lang') || 'ar'; } catch (e) {}
    if (L === 'ar') return ar;
    var map = g.ZAD_UI_MAP;
    var e = map && map[ar];
    return (e && (e[L] || e.en)) || ar;
  }

  /* نصوص لوحة الوصول حين لا توجد في القاموس (احتياط مباشر) */
  var A11Y_FALLBACK = {
    saved: {
      en: 'This preference is saved on this device and applies to every page; you can turn it off at any time.',
      fr: 'Cette préférence est enregistrée sur cet appareil et s’applique à toutes les pages ; vous pouvez la désactiver à tout moment.',
      id: 'Preferensi ini disimpan di perangkat ini dan berlaku di semua halaman; bisa dimatikan kapan saja.',
      ur: 'یہ ترجیح اسی ڈیوائس پر محفوظ ہوتی ہے اور ہر صفحے پر لاگو ہوتی ہے؛ آپ اسے کسی بھی وقت بند کر سکتے ہیں۔',
      bn: 'এই পছন্দটি এই ডিভাইসে সংরক্ষিত থাকে এবং সব পৃষ্ঠায় কাজ করে; যেকোনো সময় বন্ধ করা যায়।',
      tr: 'Bu tercih bu cihazda saklanır ve tüm sayfalarda geçerlidir; istediğin zaman kapatabilirsin.'
    },
    mushaf: {
      en: 'Mushaf text does not grow in “Larger interface”, so the page stays intact.',
      fr: 'Le texte du moushaf ne grossit pas en « interface agrandie », pour ne pas casser la page.',
      id: 'Teks mushaf tidak membesar di “Antarmuka lebih besar”, agar halaman tetap rapi.',
      ur: '«بڑا انٹرفیس» میں مصحف کا متن نہیں بڑھتا تاکہ صفحہ بگڑے نہیں۔',
      bn: '“বড় ইন্টারফেস”-এ মুসহাফের লেখা বড় হয় না, যাতে পৃষ্ঠা ঠিক থাকে।',
      tr: '“Daha büyük arayüz”de mushaf metni büyümez, böylece sayfa bozulmaz.'
    }
  };
  function trF(key, ar) {
    var L = 'ar';
    try { L = (g.I18N && g.I18N.current) || localStorage.getItem('zad_lang') || 'ar'; } catch (e) {}
    var v = A11Y_FALLBACK[key];
    return (v && L !== 'ar' && (v[L] || v.en)) || tr(ar);
  }

  function mount(el) {
    if (!el) return;
    var o = read();
    el.innerHTML =
      row('zad-a11y-large', o.large, tr('🔎 واجهة أكبر'),
          tr('تكبير النصوص والأزرار والمسافات — مفيد على الشاشات الصغيرة وفي الشمس'), '🔎') +
      row('zad-a11y-easy', o.easy, tr('📖 قراءة ميسّرة'),
          tr('تباعد أوسع بين الأسطر والحروف، وأسطر أقصر — مساعدة لعسر القراءة'), '📖') +
      '<div style="font-size:11px;color:var(--muted);line-height:1.8;border-top:1px solid var(--border);padding-top:10px;margin-top:4px">' +
      trF('saved', 'التفضيل يُحفظ في هذا الجهاز ويعمل في كل الصفحات، ويمكن إطفاؤه في أي وقت.') + '<br>' +
      trF('mushaf', 'نصّ المصحف لا يتغيّر حجمه في «واجهة أكبر» حتى لا تختلّ الصفحة.') +
      '</div>';
    var L = el.querySelector('#zad-a11y-large');
    var E = el.querySelector('#zad-a11y-easy');
    if (L) L.onchange = function () { var s = read(); s.large = L.checked; write(s); };
    if (E) E.onchange = function () { var s = read(); s.easy = E.checked; write(s); };
  }

  /* التطبيق فورًا — السكربت في نهاية الصفحة لكن قبل الرسم الكامل */
  apply(read());

  /* أعد بناء اللوحة عند تبديل اللغة */
  g.addEventListener('zad:lang', function () {
    var el = document.getElementById('zad-a11y-mount') || document.getElementById('zad-a11y-panel');
    if (el) mount(el);
  });

  g.ZadA11y = {
    read: read,
    set: function (k, v) { var o = read(); o[k] = !!v; write(o); return o; },
    mount: mount,
    reset: function () { try { localStorage.removeItem(KEY); } catch (e) {} apply({}); }
  };
})(typeof window !== 'undefined' ? window : this);

/* ══════════════════════════════════════════════════════════════════════════
   وصول لوحة المفاتيح وقارئ الشاشة للبطاقات التي تعمل بالضغط
   ──────────────────────────────────────────────────────────────────────────
   كل عنصر غير تفاعلي عليه onclick يصير زرًّا: يستقبل Tab، ويعمل بـ Enter والمسافة،
   وتُعلن حالته (مفتوح/مغلق، تم/لم يتم). يشمل ما يُرسم لاحقًا بالجافاسكربت.
   ══════════════════════════════════════════════════════════════════════════ */
(function (g) {
  'use strict';
  if (typeof document === 'undefined' || g.__zadClickA11y) return;
  g.__zadClickA11y = true;

  var SEL = ':is(div,li,span,section,article,p,img,tr)[onclick],.story-dot,.bonus-check';
  var SKIP = /overlay|backdrop|modal/i;
  var INNER = 'a[href],button,input,select,textarea,summary,[tabindex]';
  var TOGGLES = '.af-tl-task,.bonus-check,.day-card,.hajj-step,.act-card,.ramadan-wird-item,.cl-item,.charity-card,'
    + '.hifz-surah,.phrase-tab,.plan-card,.story-dot,.khatma-plan-card,.ihram-card,.pf-av-opt';
  var ON = /(^|\s)(done|active|memorized|selected|sel)(\s|$)/;
  /* رأس القسم ← العنصر الذي يحمل الكلاس open */
  var CARDS = { 'du-card-head': '.du-card', 'nw-card-head': '.nw-card', 'accord-header': '.accord-item', 'hasn-ch-header': '.hasn-chapter' };
  var PANELS = '.af-tl-header,.adhkar-menu-card,.fiqh-item';

  function panelOpen(el) {
    for (var c in CARDS) if (el.classList.contains(c)) { var card = el.closest(CARDS[c]); return !!card && card.classList.contains('open'); }
    if (!el.matches(PANELS)) return null;
    var id = (el.getAttribute('onclick') || '').match(/\(['"]?([^'")]+)/);
    var p = id && (document.getElementById('body-' + id[1]) || document.getElementById('fa-' + id[1]));
    if (!p) return null;
    return p.classList.contains('open') || p.style.display === 'block';
  }
  function state(el) {
    var open = panelOpen(el);
    if (open !== null) el.setAttribute('aria-expanded', String(open));
    else if (el.matches(TOGGLES)) el.setAttribute('aria-pressed', String(ON.test(el.className)));
  }
  /* بطاقة بداخلها أزرار: رأسها هو الزر، والضغطة تصعد إليها */
  var HEADS = { 'duaa-cat': '.dc-title', 'hasn-chapter': '.hasn-ch-header', 'asma-card': '.asma-card-ar', 'asma-hero': '.asma-hero-name' };
  function upgrade(el) {
    for (var k in HEADS) if (el.classList.contains(k)) { el = el.querySelector(HEADS[k]); break; }
    if (!el) return;
    if (el.hasAttribute('data-zad-kbd') || el.hasAttribute('tabindex') || el.matches('.check[data-key]')) return;
    var code = el.getAttribute('onclick') || '';
    if (SKIP.test(el.id + ' ' + el.className) || /^\s*event\.stopPropagation\(\);?\s*$/.test(code)) return;
    if (el.querySelector(INNER)) return;
    el.setAttribute('data-zad-kbd', '');
    el.tabIndex = 0;
    if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
    state(el);
  }
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches(SEL)) upgrade(root);
    root.querySelectorAll(SEL).forEach(upgrade);
  }
  function syncAll() { document.querySelectorAll('[data-zad-kbd]').forEach(state); }

  document.addEventListener('keydown', function (e) {
    var el = e.target;
    if ((e.key !== 'Enter' && e.key !== ' ') || e.defaultPrevented || !el.hasAttribute || !el.hasAttribute('data-zad-kbd')) return;
    e.preventDefault();
    if (e.repeat) return;
    var code = el.getAttribute('onclick');
    el.click();
    /* بعض الصفحات تعيد رسم القائمة كلها بعد الضغط — أعد التركيز للعنصر نفسه */
    if (code) setTimeout(function () {
      if (el.isConnected || document.activeElement !== document.body) return;
      var again = document.querySelector('[onclick="' + CSS.escape(code) + '"]');
      if (again) { upgrade(again); again.focus({ preventScroll: true }); }
    }, 30);
  });
  document.addEventListener('click', function () { setTimeout(syncAll, 30); setTimeout(syncAll, 500); });

  var st = document.createElement('style');
  st.textContent = '[data-zad-kbd]:focus-visible{outline:3px solid var(--gold,#c9a14a);outline-offset:2px}'
    + ':is(input,select,textarea):focus-visible{outline:2px solid var(--gold-dark,#8a6822)!important;outline-offset:1px}';
  document.head.appendChild(st);

  function start() {
    scan(document.body);
    var pending = [];
    new MutationObserver(function (list) {
      list.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) pending.push(n); }); });
      if (!pending.length) return;
      var nodes = pending; pending = [];
      setTimeout(function () { nodes.forEach(function (n) { if (n.isConnected) scan(n); }); }, 0);
    }).observe(document.body, { childList: true, subtree: true });

    /* رابط تخطّي القائمة للصفحات التي لا تحمّل design-system */
    var main = document.querySelector('main,.main');
    if (main && document.querySelector('.sidebar,nav') && !document.getElementById('skip-to-main')) {
      if (!main.id) main.id = 'main-content';
      var a = document.createElement('a');
      a.id = 'skip-to-main';
      a.href = location.pathname + location.search + '#' + main.id;
      a.textContent = 'انتقل للمحتوى الرئيسي';
      a.style.cssText = 'position:absolute;top:-60px;right:16px;z-index:10000;background:#0e3b2e;color:#fff;padding:8px 16px;border-radius:0 0 8px 8px;font-size:14px;font-weight:700;text-decoration:none';
      a.onfocus = function () { a.style.top = '0'; };
      a.onblur = function () { a.style.top = '-60px'; };
      document.body.insertBefore(a, document.body.firstChild);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})(typeof window !== 'undefined' ? window : this);
