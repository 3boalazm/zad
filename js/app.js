/* ════════════════════════════════════════════════════════════════════════
   تشخيص مؤقّت — وضع تسجيل لتوثيق مشكلة "فليكر" الشريط العلوي/القائمة عند
   الريفريش أو التنقّل. غير مفعّل إطلاقاً للزوّار العاديين — يُفعَّل فقط
   بزيارة أي صفحة بـ ?zaddiag=1 مرة واحدة (يُحفَظ الاختيار بعدها).
   لإلغاؤه: افتح الكونسول واكتب localStorage.removeItem('zad_diag')
   أو زُر صفحة بـ ?zaddiag=0
   ════════════════════════════════════════════════════════════════════════ */
(function () {
  try {
    var qs = new URLSearchParams(location.search);
    if (qs.get('zaddiag') === '1') localStorage.setItem('zad_diag', '1');
    if (qs.get('zaddiag') === '0') localStorage.removeItem('zad_diag');
    if (localStorage.getItem('zad_diag') !== '1') return;
  } catch (e) { return; }

  var T0 = performance.now();
  var LOG_KEY = 'zad_diag_log';
  function nowRel() { return (performance.now() - T0).toFixed(0); }
  function readLog() { try { return JSON.parse(sessionStorage.getItem(LOG_KEY) || '[]'); } catch (e) { return []; } }
  function log(msg) {
    var arr = readLog();
    arr.push({
      t: nowRel(),
      wall: new Date().toISOString().slice(11, 23),
      page: location.pathname.split('/').pop() || 'index.html',
      msg: msg
    });
    if (arr.length > 500) arr = arr.slice(-500);
    try { sessionStorage.setItem(LOG_KEY, JSON.stringify(arr)); } catch (e) {}
  }
  log('▶ load start (readyState=' + document.readyState + ')');

  window.addEventListener('error', function (e) {
    log('❌ JS ERROR: ' + (e.message || '') + ' @ ' + (e.filename || '').split('/').pop() + ':' + (e.lineno || ''));
  });
  document.addEventListener('DOMContentLoaded', function () { log('DOMContentLoaded'); });
  window.addEventListener('load', function () { log('window load'); });
  document.addEventListener('visibilitychange', function () { log('visibilitychange → ' + document.visibilityState); });
  window.addEventListener('pageshow', function (e) { log('pageshow persisted=' + e.persisted); });
  window.addEventListener('pagehide', function (e) { log('pagehide persisted=' + e.persisted); });
  window.addEventListener('focus', function () { log('window focus'); });
  window.addEventListener('blur', function () { log('window blur'); });

  if ('serviceWorker' in navigator) {
    log('SW controller at start: ' + !!navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      log('⚠ SW controllerchange — نسخة جديدة فعّالة');
    });
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) { log('لا يوجد SW registration'); return; }
      log('SW reg: active=' + !!reg.active + ' waiting=' + !!reg.waiting + ' installing=' + !!reg.installing);
      reg.addEventListener('updatefound', function () { log('SW updatefound'); });
    }).catch(function (e) { log('SW getRegistration error: ' + e.message); });
  }

  function watchEl(sel) {
    document.addEventListener('DOMContentLoaded', function () {
      var el = document.querySelector(sel);
      if (!el) { log('watch ' + sel + ': غير موجود عند DCL'); return; }
      var cs = getComputedStyle(el);
      log('watch ' + sel + ': موجود، opacity=' + cs.opacity + ' display=' + cs.display + ' style="' + (el.getAttribute('style') || '') + '"');
      var mo = new MutationObserver(function (muts) {
        muts.forEach(function (m) {
          if (m.type === 'attributes') {
            log('ATTR ' + sel + '.' + m.attributeName + ' = "' + (el.getAttribute(m.attributeName) || '').slice(0, 100) + '"');
          }
        });
      });
      mo.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
    });
  }
  ['.main', '.topbar', '.sidebar', '#hamburger', '.tb-left', '.tb-right'].forEach(watchEl);

  /* زر عائم أحمر — يظهر فقط في وضع التشخيص — لنسخ التقرير الكامل */
  document.addEventListener('DOMContentLoaded', function () {
    if (document.getElementById('zad-diag-btn')) return;
    var btn = document.createElement('button');
    btn.id = 'zad-diag-btn';
    btn.textContent = '🐞';
    btn.title = 'نسخ تقرير التشخيص';
    btn.style.cssText = 'position:fixed;bottom:14px;left:14px;z-index:2147483647;width:46px;height:46px;' +
      'border-radius:50%;background:#c0392b;color:#fff;border:2px solid #fff;font-size:20px;' +
      'box-shadow:0 4px 14px rgba(0,0,0,.45);cursor:pointer';
    btn.onclick = function () {
      var arr = readLog();
      var text = '=== تقرير تشخيص زاد — ' + new Date().toLocaleString('ar-EG') + ' ===\n' +
        arr.map(function (e) { return '[+' + e.t + 'ms | ' + e.page + '] ' + e.msg; }).join('\n');
      var box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:4vh 4vw;z-index:2147483647;background:#111;border-radius:14px;' +
        'padding:14px;box-shadow:0 10px 40px rgba(0,0,0,.6);display:flex;flex-direction:column;gap:8px';
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'flex:1;width:100%;background:#000;color:#7ce89a;font-family:monospace;' +
        'font-size:11px;direction:ltr;border:1px solid #333;border-radius:8px;padding:8px;box-sizing:border-box';
      var closeBtn = document.createElement('button');
      closeBtn.textContent = '✕ إغلاق';
      closeBtn.style.cssText = 'padding:12px;border-radius:10px;background:#0e3b2e;color:#fff;border:none;font-size:15px;font-weight:800';
      closeBtn.onclick = function () { box.remove(); };
      box.appendChild(ta);
      box.appendChild(closeBtn);
      document.body.appendChild(box);
      ta.focus(); ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(function () {});
    };
    document.body.appendChild(btn);
  });
})();

const KEY = 'zad_v2';
/* ── حارس الاسترجاع ─────────────────────────────────────────────────────────
   sync.html (ZadSync.restoreAll) تكتب علامة صغيرة غير متزامنة حين يغيّر الاسترجاع
   بيانات الجهاز. نلتقط قيمتها هنا عند التحميل؛ إن تغيّرت بعد ذلك فـSTATE التي في
   الذاكرة أقدم من المخزَّنة (صفحة أُعيدت من bfcache بزر الرجوع، أو استرجاع جرى في
   تبويب آخر) وأي حفظ منها يمحو البيانات المسترجَعة — فنوقف كل مسارات الحفظ
   (pagehide / visibilitychange / المؤقّت المؤجّل، هنا وفي ZadState) ثم نعيد تحميل
   الصفحة. بلا تغيّر في العلامة لا يتغيّر أي سلوك (لا إعادة تحميل عند الرجوع العادي). */
const _zadRestoreGuard = (function () {
  var MARKER_KEY = '__zad_restore_marker';
  function read() { try { return localStorage.getItem(MARKER_KEY); } catch (e) { return null; } }
  var atLoad = read();
  var suspended = false;
  /* العلامة كُتبت من جديد بعد تحميل هذه الصفحة؟ (حذفها — مسح البيانات — لا يُحسب) */
  function restoredSinceLoad() { var now = read(); return now !== null && now !== atLoad; }
  function suspend() {
    suspended = true;
    try { clearTimeout(_saveTimer); } catch (e) {}
    try { if (window.ZadState && typeof window.ZadState.suspendFlush === 'function') window.ZadState.suspendFlush(); } catch (e) {}
  }
  return {
    key: MARKER_KEY,
    /* true = STATE التي في الذاكرة قديمة ولا يجوز كتابتها */
    stale: function () { return suspended || restoredSinceLoad(); },
    suspend: suspend,
    reloadIfRestored: function () {
      if (suspended || !restoredSinceLoad()) return;
      suspend();
      try { window.location.reload(); } catch (e) {}
    }
  };
})();
function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : defaultState();
  } catch (e) { return defaultState(); }
}
let _saveTimer;
/* الحفظ كله في ZadState (js/core/state-manager.js): يدمج ما كتبته التبويبات والأجزاء
   الأخرى بدل الكتابة فوقه. هذا المسار احتياطي فقط إن غابت طبقة الحالة. */
function _zadPersistState() {
  try { localStorage.setItem(KEY, JSON.stringify(STATE)); } catch (e) {}
}
function saveState() {
  if (window.ZadState && typeof window.ZadState.save === 'function') { window.ZadState.save(); return; }
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    if (_zadRestoreGuard.stale()) return;
    _zadPersistState();
  }, 300);
}
function defaultState() {
  return {
    theme: 'light',
    day: todayStr(),
    worship: {},
    fasting: {},
    takbeer: { count: 0, total: 0, sessions: 0, phrase: 'اللَّهُ أَكْبَرُ', target: 33 },
    mushaf: { juz: 0, plan: 'daily-juz' },
    badges: [],
    streak: 0,
    lastActive: todayStr(),
    charityDone: [],
    quranFontSize: 24,
    arafah:  { milestones: {}, dhikrCount: 0, khushooMode: false, bonus: {} },
    adhkar:  {},
    takbeer7: {}  
  };
}
function todayStr() {
  const d = new Date();   /* اليوم المحلي للجهاز — لا جرينتش */
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function checkDayReset(s) {
  if (s.day !== todayStr()) {
    s.day = todayStr();
    s.worship = {};
    s.charityDone = [];
    s.lastActive = todayStr();
  }
  return s;
}
/* Phase 1: مصدر واحد للحقيقة — STATE هو نفس كائن ZadState._state (نفس المرجع) */
let STATE;
if (window.ZadState && typeof window.ZadState.getState === 'function' && window.ZadState.getState()) {
  STATE = window.ZadState.getState();          /* نفس المرجع — أي تعديل على STATE = تعديل على _state */
  const _appDefaults = defaultState();          /* اضمن وجود المفاتيح التي يتوقعها app.js دون مسح ما هو موجود */
  for (const _k in _appDefaults) if (STATE[_k] === undefined) STATE[_k] = _appDefaults[_k];
} else {
  STATE = checkDayReset(loadState());           /* fallback لو ZadState غير محمّل */
}
/* Phase 0/1: احفظ فوراً عند إغلاق/إخفاء الصفحة (طبقة أمان إضافية فوق flush الخاص بـ ZadState) */
function flushState() {
  clearTimeout(_saveTimer);
  if (window.ZadState && typeof window.ZadState.flush === 'function') { window.ZadState.flush(); return; }
  if (_zadRestoreGuard.stale()) return;   /* حالة أقدم من المخزَّنة (استرجاع بعد التحميل) — لا تُكتب */
  _zadPersistState();
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushState);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushState(); });
  /* صفحة أُعيدت من bfcache بعد استرجاع، أو استرجاع جرى في تبويب آخر: أوقف الحفظ ثم أعد التحميل */
  window.addEventListener('pageshow', function (e) { if (e.persisted) _zadRestoreGuard.reloadIfRestored(); });
  window.addEventListener('storage', function (e) { if (e.key === _zadRestoreGuard.key) _zadRestoreGuard.reloadIfRestored(); });
}
function applyTheme(theme) {
  if (!['light','dark','oled'].includes(theme)) theme = 'light';
  STATE.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelectorAll('.dark-switch').forEach(el => { el.checked = theme !== 'light'; });
  const icon = theme === 'light' ? '🌙' : theme === 'dark' ? '⚫' : '☀️';
  const lbl  = theme === 'light' ? 'الوضع الداكن' : theme === 'dark' ? 'وضع OLED' : 'الوضع الفاتح';
  document.querySelectorAll('.btn-theme').forEach(btn => { btn.textContent = icon; });
  document.querySelectorAll('.theme-row span').forEach(s => { if(s.textContent.includes('وضع')||s.textContent.includes('داكن')||s.textContent.includes('OLED')||s.textContent.includes('فاتح')) s.textContent = '🌓 ' + lbl; });
  document.querySelectorAll('.theme-card,.theme-opt').forEach(c => {
    c.classList.toggle('active', c.dataset.theme === theme);
  });
  saveState();
  /* احفظ في zad_v2 كمان — لأن الـ inline theme loader في كل صفحة يقرأ منه (مصدر الحقيقة عند تحميل أي صفحة) */
  try {
    const v2 = JSON.parse(localStorage.getItem('zad_v2') || '{}');
    v2.theme = theme;
    localStorage.setItem('zad_v2', JSON.stringify(v2));
  } catch (e) {}
}
window.applyTheme = applyTheme;
/* دورة الأوضاع الثلاثة: فاتح → داكن → OLED → فاتح */
function cycleTheme() {
  const order = ['light','dark','oled'];
  const cur = order.indexOf(STATE.theme || 'light');
  applyTheme(order[(cur + 1) % 3]);
}
window.cycleTheme = cycleTheme;
function toggleTheme() { cycleTheme(); }

/* بديلٌ آمن تستدعيه الصفحات بـsafeToggleTheme?.() — غيابه كان يُطلق ReferenceError
   على 7 صفحات (عرفة، دعاء عرفة، الأدعية، دليل الدعاء، الهجري، المواقيت، الملف). */
function safeToggleTheme() { if (typeof toggleTheme === 'function') toggleTheme(); }
window.safeToggleTheme = safeToggleTheme;
window.toggleTheme = toggleTheme;
/* ══ طبقة كتابة موحّدة لأقسام الأطفال ══════════════════════════════════
   صفحات الأطفال (المدرسه/الإبداع/الأبطال/المرح) كانت تكتب zad_v2 مباشرة
   بعد JSON.parse. والكتابة المباشرة غير مرئية لـSTATE المقيم في الذاكرة،
   فأول saveState() من أي نقرة في التطبيق (تبديل سمة مثلًا) يمحو تقدّم
   الطفل كله: النور والأوسمة والميثاق والمفضّلة. هذه الدالة تُطبِّق الترقيع
   على STATE ثم تحفظه، فتبقى النسختان متطابقتين. */
function zadPatchState(partial) {
  if (!partial || typeof partial !== 'object') return;
  try {
    if (window.ZadState && window.ZadState.applyPartial) { window.ZadState.applyPartial(partial); return; }
    Object.assign(STATE, partial);
    saveState();
  } catch (e) {}
}
window.zadPatchState = zadPatchState;

function applyQuranFont(size) {
  /* P2-Q10: قيد واحد 16–36 في كل المسارات (كان mushaf-quran.html يقصّ عند 18
     وmushaf.html عند 16 ⇒ تفضيل 16px يتحول إلى 18 عند الانتقال بين الصفحتين). */
  size = Math.max(16, Math.min(36, parseInt(size, 10) || STATE.quranFontSize || 24));
  document.documentElement.style.setProperty('--qf-size', size + 'px');
  STATE.quranFontSize = size;
  /* كانت الكتابة إلى zad_v2 وحدها، وmushaf-quran.html يقرأ zad_mfont وحده
     ⇒ تغيير الحجم من هنا لا يظهر هناك أبدًا. الآن المفتاحان معًا. */
  try { localStorage.setItem('zad_mfont', size); } catch (e) {}
  saveState();
  document.querySelectorAll('#font-slider, #m-font').forEach(sl => {
    sl.value = size;
  });
  try { window.dispatchEvent(new CustomEvent('zad:quranfont', { detail: { size: size } })); } catch (e) {}
}
window.applyQuranFont = applyQuranFont;
function startCountdown() {
  /* عدّاد مرتبط بالتقويم الهجري — يُقاد من window.getHijriDate (js/calendar.js)
     وتُحسب مراسيه عند الحاجة، فلا يحمل أي تاريخ ميلادي مثبّت.
     (كان مثبّتًا على 1447: 1 ذي الحجة = 18 مايو، عرفة = 26، العيد = 27 —
     فصار بعد انقضائها يعرض تهنئة العيد باستمرار.) */
  /* FIX: Prevent multiple intervals if called twice */
  if (window._mainCountdownInterval) clearInterval(window._mainCountdownInterval);
  const daysEl  = document.getElementById('cd-days');
  const hrsEl   = document.getElementById('cd-hrs');
  const minsEl  = document.getElementById('cd-mins');
  const secsEl  = document.getElementById('cd-secs');
  if (!daysEl) return;

  /* P0-7: المراسي كانت مثبّتة على ذي الحجة 1447 (18/26/27 مايو 2026).
     اليوم 9 جمادى الأولى 1448، فـ`dhDay` المحسوب من `todayMid - dh1Mid` صار
     156 → يسقط دائمًا في فرع «العيد» ويعرض «عيد الأضحى المبارك · تقبّل الله
     منا ومنكم» في arafah.html باستمرار، بعد خمسة أشهر من انتهاء العيد.
     صار اليوم يُقرأ من التقويم الهجري الفعلي (window.getHijriDate) والمراسي
     تُحسب عند الحاجة بـfindHijriDateInGreg، فتتجدد تلقائيًا كل سنة هجرية
     وتحترم إزاحة المستخدم اليدوية. */
  const DNAMES    = ['','الأول','الثاني','الثالث','الرابع','الخامس','السادس','السابع','الثامن التروية','التاسع عرفة','العاشر'];
  const anchor = function(hm, hd) {
    const d = findHijriDateInGreg(hm, hd);
    if (!d) return null;
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    return x;
  };

  const tick = function() {
    const now      = new Date();
    const h        = (typeof window.getHijriDate === 'function') ? window.getHijriDate(now) : null;
    /* اليوم داخل ذي الحجة (1..30)، أو 0 إن كنا خارجه */
    const dhDay    = (h && h.month === 12) ? h.day : 0;

    let target, eyebrow, heading;
    if (dhDay >= 1 && dhDay <= 8) {
      target = anchor(12, 9);
      eyebrow = 'اليوم ' + (DNAMES[dhDay] || dhDay) + ' من ذي الحجة';
      heading = dhDay === 8 ? 'يوم التروية 💧' : 'أيام العشر المباركة';
    } else if (dhDay === 9) {
      target = anchor(12, 10); eyebrow = 'اليوم التاسع — يوم عرفة'; heading = 'يوم عرفة المبارك ⭐';
    } else if (dhDay >= 10 && dhDay <= 13) {
      /* العيد وأيام التشريق — تهنئة بلا عدّاد */
      ['cd-days','cd-hrs','cd-mins','cd-secs'].forEach(id => { const e=document.getElementById(id);if(e)e.textContent='🎉'; });
      const ey=document.getElementById('hero-eyebrow'), hd=document.getElementById('hero-heading');
      if (ey) ey.textContent = 'عيد الأضحى المبارك 🎉';
      if (hd) hd.textContent = 'تقبّل الله منا ومنكم';
      return;
    } else {
      /* خارج ذي الحجة، أو النصف الثاني منه → العدّ إلى العشر القادمة */
      target = anchor(12, 1); eyebrow = 'العد التنازلي'; heading = 'إلى عشر ذي الحجة 🌙';
    }

    /* إن غاب js/calendar.js فلا مرسى — نخرج بهدوء بدل عرض أرقام خاطئة */
    if (!target) return;

    const diff = Math.max(0, target - now);
    const pad  = n => String(Math.max(0,n)).padStart(2,'0');
    const dd   = Math.floor(diff / 86400000);
    const hh   = Math.floor((diff % 86400000) / 3600000);
    const mm   = Math.floor((diff % 3600000)  / 60000);
    const ss   = Math.floor((diff % 60000)    / 1000);

    if (daysEl && daysEl.textContent !== pad(dd)) daysEl.textContent = pad(dd);
    if (hrsEl  && hrsEl.textContent  !== pad(hh)) hrsEl.textContent  = pad(hh);
    if (minsEl && minsEl.textContent !== pad(mm)) minsEl.textContent = pad(mm);
    if (secsEl && secsEl.textContent !== pad(ss)) secsEl.textContent = pad(ss);

    const eyEl = document.getElementById('hero-eyebrow');
    const hdEl = document.getElementById('hero-heading');
    if (eyEl && eyEl.textContent !== eyebrow) eyEl.textContent = eyebrow;
    if (hdEl && hdEl.textContent !== heading)  hdEl.textContent = heading;
  }

  tick();
  window._mainCountdownInterval = setInterval(tick, 1000);
}
function markExcused(el) {
  el.classList.add('is-excused');
  el.setAttribute('aria-disabled', 'true');
  el.title = 'معذورة اليوم — مستثناة من العدّاد';
  if (!el.querySelector('.excused-chip')) {
    const ch = document.createElement('span');
    ch.className = 'excused-chip';
    ch.textContent = '🌸 معذورة';
    el.appendChild(ch);
  }
}
/* علامة أذكار الصباح/المساء الظاهرة تتبع وقتها؛ سجلّ اليوم (STATE.worship) يبقى */
function isTicked(k) {
  return (window.ZadState && window.ZadState.isTicked) ? window.ZadState.isTicked(k) : !!STATE.worship[k];
}
function paintChecklist() {
  document.querySelectorAll('.check[data-key]').forEach(el => {
    const on = isTicked(el.dataset.key);
    el.classList.toggle('done', on);
    if (el.hasAttribute('aria-checked')) el.setAttribute('aria-checked', String(on));
  });
}
window.paintChecklist = paintChecklist;
function onChecklistChanged() {
  paintChecklist();
  updateProgress();
  updateDashStats();
  checkBadges();
  checkDailyComplete();
  recordDailyProgress();
  try { window.dispatchEvent(new CustomEvent('zad:checklist')); } catch (e) {}
}
window.onChecklistChanged = onChecklistChanged;
function initChecklist() {
  document.querySelectorAll('.check[data-key]').forEach(el => {
    const k = el.dataset.key;
    /* الوضع الخاص: خانة معذورة — تُعلَّم ولا تُحسب، والضغط عليها لا يغيّر السجل */
    if (window.ZadSpecial && window.ZadSpecial.isExcused(k)) markExcused(el);
    if (el._zadBound) return;        /* مستمع واحد مهما أُعيد النداء: الثاني كان يلغي الأول */
    el._zadBound = true;
    el.addEventListener('click', () => {
      if (window.ZadSpecial && window.ZadSpecial.isExcused(k)) {
        if (navigator.vibrate) navigator.vibrate(8);
        showToast('🌸 معذورة اليوم — لا تُكتب عليكِ ولا تُحسب لكِ');
        return;
      }
      if (window.ZadState && window.ZadState.check) window.ZadState.check();   /* يوم/وقت جديد دخل للتو؟ */
      const on = !isTicked(k);
      if (window.ZadState && window.ZadState.setTick) window.ZadState.setTick(k, on);
      else STATE.worship[k] = on;
      if (navigator.vibrate) navigator.vibrate(30);
      if (on) showToast(typeof getSuccessMsg==='function' ? getSuccessMsg(k) : '✅ تم التسجيل — بارك الله فيك');
      saveState();
      onChecklistChanged();
    });
  });
  paintChecklist();
  updateProgress();
}
function updateProgress() {
  const bar = document.getElementById('prog-bar');
  const txt = document.getElementById('prog-txt');
  const worshipKeys = (window.ZadSpecial ? window.ZadSpecial.required(['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam', 'morning_dhikr','evening_dhikr','takbeer_100','tawbah']) : ['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam', 'morning_dhikr','evening_dhikr','takbeer_100','tawbah']);
  const done = worshipKeys.filter(k => STATE.worship[k]).length;
  const pct  = Math.round((done / (worshipKeys.length || 1)) * 100);
  if (bar) bar.style.width = pct + '%';
  if (txt) {
    const n = worshipKeys.length;
    txt.textContent = (typeof window.ZadWorshipProgress === 'function')
      ? window.ZadWorshipProgress(done, n)
      : done + ' من ' + n + ' عبادة';
  }
  const pctEl = document.getElementById('prog-pct');
  if (pctEl) pctEl.textContent = pct + '%';
  if (typeof updateCircularRing === 'function') updateCircularRing(pct);
}
function initFasting() {
  document.querySelectorAll('.fast-day').forEach(el => {
    const day = +el.dataset.day;
    if (STATE.fasting[day]) el.classList.add('done');
    el.addEventListener('click', () => {
      el.classList.toggle('done');
      STATE.fasting[day] = el.classList.contains('done');
      if (navigator.vibrate) navigator.vibrate(40);
      if (STATE.fasting[day]) {
        showToast(day === 9 ? '⭐ صيام يوم عرفة — يكفّر سنتين!' : `🌙 يوم ${day} مُسجَّل!`);
      }
      saveState();
      checkBadges();
      updateDashStats();
    });
  });
}
function updateDashStats() {
  const statTkbr  = document.getElementById('stat-takbeer');
  const statJuz   = document.getElementById('stat-juz');
  const statPray  = document.getElementById('stat-pray');
  const statProg  = document.getElementById('stat-prog');
  if (statTkbr)  statTkbr.textContent  = STATE.takbeer.total.toLocaleString('ar-EG');
  if (statJuz)   statJuz.textContent   = STATE.mushaf.juz;
  if (statProg)  {
    const worshipKeys = (window.ZadSpecial ? window.ZadSpecial.required(['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam', 'morning_dhikr','evening_dhikr','takbeer_100','tawbah']) : ['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam', 'morning_dhikr','evening_dhikr','takbeer_100','tawbah']);
    const done = worshipKeys.filter(k => STATE.worship[k]).length;
    const pct  = Math.round((done / (worshipKeys.length || 1)) * 100);
    statProg.textContent = pct + '%';
  }
  const allPrayers = ['fajr','zuhr','asr','maghrib','isha'];
  const prayers = (window.ZadSpecial ? window.ZadSpecial.required(allPrayers) : allPrayers);
  const prayDone = prayers.filter(k => STATE.worship[k]).length;
  if (statPray) statPray.textContent = prayers.length ? prayDone + '/' + prayers.length : '—';
}
/* كل تكبيرة من أي مكان تمر من هنا: عدّاد اليوم يُعلِّم «١٠٠ تكبيرة» وحده */
function addTakbeerCount() {
  if (window.ZadState && window.ZadState.addTakbeer) { window.ZadState.addTakbeer(1); return; }
  STATE.takbeer.total = (STATE.takbeer.total || 0) + 1;
}
const phrases = [
  { label:'التكبير الثنائي',  text:'اللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ، لَا إِلَهَ إِلَّا اللَّهُ، وَاللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ وَلِلَّهِ الْحَمْدُ', target:100, source:'مأثور عن ابن مسعود' },
  { label:'التكبير الثلاثي',  text:'اللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ، لَا إِلَهَ إِلَّا اللَّهُ، وَاللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ وَلِلَّهِ الْحَمْدُ', target:100, source:'مأثور عن عمر بن الخطاب' },
  { label:'صيغة سلمان',      text:'اللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ، اللَّهُ أَكْبَرُ كَبِيرًا', target:33, source:'مأثور عن سلمان الفارسي رضي الله عنه' },
  { label:'الصيغة الجامعة',  text:'اللَّهُ أَكْبَرُ كَبِيرًا، وَالْحَمْدُ لِلَّهِ كَثِيرًا، وَسُبْحَانَ اللَّهِ بُكْرَةً وَأَصِيلًا', target:33, source:'من الأذكار المأثورة' },
  { label:'ذكر عرفة ⭐',    text:'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ', target:100, source:'رواه الترمذي — خير الدعاء' },
  { label:'التلبية 🕋',     text:'لَبَّيْكَ اللَّهُمَّ لَبَّيْكَ، لَبَّيْكَ لَا شَرِيكَ لَكَ لَبَّيْكَ، إِنَّ الْحَمْدَ وَالنِّعْمَةَ لَكَ وَالْمُلْكَ، لَا شَرِيكَ لَكَ', target:33, source:'متفق عليه — تلبية الحاج' },
  { label:'الاستغفار',       text:'أَسْتَغْفِرُ اللَّهَ الْعَظِيمَ وَأَتُوبُ إِلَيْهِ', target:100, source:'حديث شريف' },
];
function initTakbeer() {
  const ring    = document.getElementById('tkb-ring');
  const countEl = document.getElementById('tkb-count');
  const progEl  = document.getElementById('tkb-prog');
  const wordEl  = document.getElementById('tkb-word');
  const resetBtn= document.getElementById('tkb-reset');
  const saveBtn = document.getElementById('tkb-save');
  const pillWrap= document.getElementById('tkb-pills');
  if (!ring) return;
  if (pillWrap) {
    phrases.forEach((p, i) => {
      const btn = document.createElement('button');
      btn.className = 'phrase-pill' + (i === 0 ? ' active' : '');
      btn.textContent = p.label;
      btn.onclick = () => {
        document.querySelectorAll('.phrase-pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        STATE.takbeer.phrase  = p.text;
        STATE.takbeer.target  = p.target;
        STATE.takbeer.count   = 0;
        if (wordEl)   wordEl.textContent   = p.text;
        if (countEl)  countEl.textContent  = '0';
        if (progEl)   progEl.querySelector('span').style.width = '0%';
        saveState();
      };
      pillWrap.appendChild(btn);
    });
    if (wordEl) wordEl.textContent = STATE.takbeer.phrase || phrases[0].text;
  }
  function doCount() {
    STATE.takbeer.count++;
    addTakbeerCount();
    const c = STATE.takbeer.count;
    const t = STATE.takbeer.target;
    if (countEl) {
      countEl.textContent = c;
      countEl.classList.add('bump');
      setTimeout(() => countEl.classList.remove('bump'), 150);
    }
    if (progEl) {
      const pct = Math.min((c / t) * 100, 100);
      progEl.querySelector('span').style.width = pct + '%';
    }
    if (navigator.vibrate) navigator.vibrate(25);
    if (c === t) {
      STATE.takbeer.sessions++;
      STATE.worship.takbeer_100 = true;
      saveState();
      checkBadges();
      showToast(`🎉 ما شاء الله! أتممت ${t} ${STATE.takbeer.phrase.split(' ')[0]}`);
    } else {
      saveState();
    }
    updateDashStats();
  }
  ring.addEventListener('click', doCount);
  ring.addEventListener('keydown', e => { if(e.key===' '||e.key==='Enter') doCount(); });
  ring.setAttribute('tabindex','0');
  if (resetBtn) resetBtn.onclick = () => {
    STATE.takbeer.count = 0;
    if (countEl) countEl.textContent = '0';
    if (progEl) progEl.querySelector('span').style.width = '0%';
    saveState();
    showToast('🔄 تمت إعادة العداد');
  };
  if (saveBtn) saveBtn.onclick = () => {
    showToast(`💾 تم حفظ ${STATE.takbeer.count} تسبيحة`);
  };
  if (countEl) countEl.textContent = STATE.takbeer.count;
  if (progEl) {
    const pct = Math.min((STATE.takbeer.count / (STATE.takbeer.target||33)) * 100, 100);
    progEl.querySelector('span').style.width = pct + '%';
  }
  const totalEl = document.getElementById('tkb-total');
  const sessEl  = document.getElementById('tkb-sess');
  if (totalEl) totalEl.textContent = STATE.takbeer.total.toLocaleString('ar-EG');
  if (sessEl)  sessEl.textContent  = STATE.takbeer.sessions;
  document.addEventListener('keydown', e => {
    if (e.code === 'Space' && document.getElementById('tkb-ring')) {
      e.preventDefault(); doCount();
    }
  });
}
function initMushaf() {
  const progBar    = document.getElementById('m-prog-bar');
  const progTxt    = document.getElementById('m-prog-txt');
  const addBtn     = document.getElementById('m-add-juz');
  const resetBtn   = document.getElementById('m-reset');
  const fontSlider = document.getElementById('m-font');
  const fontPreview= document.getElementById('m-font-preview');
  const planCards  = document.querySelectorAll('.plan-card');
  function updateMushafUI() {
    const j = STATE.mushaf.juz;
    const pct = Math.round((j / 30) * 100);
    if (progBar) progBar.style.width = pct + '%';
    if (progTxt) progTxt.textContent = j + ' جزء / 30 جزء · المتبقي ' + (30 - j) + ' جزء';
    if (addBtn) addBtn.disabled = j >= 30;
  }
  if (addBtn) addBtn.onclick = () => {
    if (STATE.mushaf.juz < 30) {
      STATE.mushaf.juz++;
      updateMushafUI();
      /* P1-Q3: mushaf.html أُعيد تصميمه فصار التقدّم ph-ring/ph-bar/ph-sub،
         بينما updateMushafUI() هنا تكتب m-prog-bar/m-prog-txt المحذوفين — فكانت
         الحلقة الكبيرة تتجمّد على 0% حتى إعادة تحميل الصفحة. نُنبِّه الصفحة
         لتُحدِّث واجهتها بنفسها بدل تكرار منطقها هنا. */
      if (typeof window.updateProgress === 'function') window.updateProgress();
      if (typeof window.renderWird === 'function') window.renderWird();
      saveState();
      checkBadges();
      if (STATE.mushaf.juz === 30) showToast('🏆 ما شاء الله! أتممت الختمة كاملة!');
      else showToast(`📖 جزء ${STATE.mushaf.juz} مكتمل — بارك الله فيك`);
    }
  };
  if (resetBtn) resetBtn.onclick = () => {
    if (confirm('إعادة تعيين تقدم الختمة؟')) {
      STATE.mushaf.juz = 0;
      updateMushafUI();
      saveState();
      showToast('🔄 تمت إعادة التعيين');
    }
  };
  planCards.forEach(c => {
    if (c.dataset.plan === STATE.mushaf.plan) c.classList.add('active');
    c.addEventListener('click', () => {
      planCards.forEach(x => x.classList.remove('active'));
      c.classList.add('active');
      STATE.mushaf.plan = c.dataset.plan;
      saveState();
      showToast('✅ تم اختيار الخطة');
    });
  });
  if (fontSlider) {
    fontSlider.value = STATE.quranFontSize || 24;
    fontSlider.oninput = () => {
      applyQuranFont(+fontSlider.value);
    };
  }
  updateMushafUI();
}
const BADGE_DEFS = [
  { id:'mubakker',  label:'المبكّر',        cond: s => s.worship?.fajr },
  { id:'dhaker',    label:'الذاكرون',       cond: s => (s.takbeer?.total||0) >= 100 },
  { id:'saem',      label:'الصائمون',       cond: s => Object.values(s.fasting||{}).filter(Boolean).length >= 3 },
  { id:'khatim',    label:'الخاتمون',       cond: s => (s.mushaf?.juz||0) >= 30 },
  { id:'musare',    label:'المسارعون',      cond: s => ['fajr','zuhr','asr','maghrib','isha'].every(k => s.worship?.[k]) },
  { id:'mukabbir',  label:'المُكبِّرون',    cond: s => (s.takbeer?.total||0) >= 1000 },
  { id:'sadiq',     label:'المتصدقون',      cond: s => (s.charityDone?.length||0) >= 3 },
  { id:'kamil',     label:'جامع الخير',     cond: s => (s.streak||0) >= 5 },
];
function checkBadges() {
  BADGE_DEFS.forEach(def => {
    if (!STATE.badges.includes(def.id) && def.cond(STATE)) {
      STATE.badges.push(def.id);
      saveState();
      showToast('🏅 وسام جديد: ' + def.label);
      updateBadgeUI(def.id);
    }
  });
  updateBadgesPage();
}
function updateBadgeUI(id) {
  const el = document.querySelector(`[data-badge="${id}"]`);
  if (!el) return;
  el.classList.remove('locked');
  el.classList.add('earned', 'just-earned');
  setTimeout(() => el.classList.remove('just-earned'), 1000);
}
function updateBadgesPage() {
  BADGE_DEFS.forEach(def => {
    const el = document.querySelector(`[data-badge="${def.id}"]`);
    if (!el) return;
    const earned = STATE.badges.includes(def.id);
    el.classList.toggle('earned', earned);
    el.classList.toggle('locked', !earned);
  });
  const streakEl = document.getElementById('streak-count');
  if (streakEl) streakEl.textContent = STATE.streak || 0;
  for (let i = 1; i <= 10; i++) {
    const d = document.getElementById('sd-' + i);
    if (d) {
      d.classList.toggle('done',  i < (STATE.streak || 0));
      d.classList.toggle('today', i === (STATE.streak || 1));
    }
  }
  const earnedCount = document.getElementById('earned-count');
  if (earnedCount) earnedCount.textContent = STATE.badges.length + ' / ' + BADGE_DEFS.length;
}
function initSettings() {
  const darkSw = document.getElementById('dark-sw');
  if (darkSw) {
    darkSw.checked = STATE.theme === 'dark';
    darkSw.onchange = () => applyTheme(darkSw.checked ? 'dark' : 'light');
  }
  document.querySelectorAll('.notif-sw').forEach(sw => {
    sw.onchange = () => showToast(sw.checked ? '🔔 تم تفعيل الإشعارات' : '🔕 تم إيقاف الإشعارات');
  });
  const fs = document.getElementById('font-slider');
  if (fs) {
    fs.value = STATE.quranFontSize || 24;
    fs.oninput = () => applyQuranFont(+fs.value);
  }
  const resetBtn = document.getElementById('reset-all');
  if (resetBtn) resetBtn.onclick = () => {
    if (confirm('هل تريد مسح جميع البيانات؟ لا يمكن التراجع.')) {
      const th = STATE.theme;
      if (window.ZadState && window.ZadState.reset) { window.ZadState.reset({ theme: th }); STATE = window.ZadState.getState(); }
      else { localStorage.removeItem(KEY); STATE = defaultState(); STATE.theme = th; saveState(); }
      applyTheme(th);
      showToast('🔄 تمت إعادة التعيين');
      setTimeout(() => location.reload(), 800);
    }
  };
  document.querySelectorAll('.theme-card').forEach(c => {
    c.addEventListener('click', () => {
      const t = c.dataset.theme;
      if (t) applyTheme(t);
      document.querySelectorAll('.theme-card').forEach(x => x.classList.remove('active'));
      c.classList.add('active');
    });
    if (c.dataset.theme === STATE.theme) c.classList.add('active');
  });
}
const AI_SYSTEM = `أنت مساعد إسلامي متخصص في فضائل وأحكام عشر ذي الحجة، مصادرك القرآن الكريم والأحاديث الصحيحة وكتب التفاسير المعتمدة كابن كثير والطبري والقرطبي وكتب الفقه الإسلامي.
أجب باللغة العربية الفصحى الميسّرة، وابدأ دائماً بالدليل الشرعي مع ذكر المصدر (الكتاب والباب أو رقم الحديث).
اقتصر على أسئلة متعلقة بـ: عشر ذي الحجة، يوم عرفة، الأضحية، التكبير، الصيام في العشر، فضائل الأعمال في هذه الأيام. إذا سُئلت عن شيء خارج هذا الإطار، بيّن أنك متخصص في موضوع العشر فقط.
اجعل إجاباتك موجزة (3-6 جمل) ما لم يطلب المستخدم التفصيل.`;
let chatHistory = [];
let _aiRequestInFlight = false;
async function sendAIMessage(userMsg) {
  const chatWrap = document.getElementById('chat-wrap');
  const input    = document.getElementById('chat-input');
  const sendBtn  = document.getElementById('chat-send');
  if (!chatWrap || !userMsg.trim()) return;
  /* FIX: Prevent concurrent requests */
  if (_aiRequestInFlight) return;
  /* FIX: Check online status before attempting */
  if (!navigator.onLine) {
    appendMsg('bot', '📴 أنت غير متصل بالإنترنت — تحقق من الاتصال وحاول مجدداً');
    return;
  }
  appendMsg('user', userMsg);
  chatHistory.push({ role: 'user', content: userMsg });
  if (input) input.value = '';
  if (sendBtn) sendBtn.disabled = true;
  _aiRequestInFlight = true;
  const typingId = 'typing-' + Date.now();
  chatWrap.insertAdjacentHTML('beforeend', `
    <div class="msg bot" id="${typingId}">
      <div class="msg-av bot">🤖</div>
      <div class="msg-bubble bot typing"><span></span><span></span><span></span></div>
    </div>`);
  chatWrap.scrollTop = chatWrap.scrollHeight;
  try {
    /* Gemini via /api/gemini Edge Function — API key secure server-side */
    /* CHAOS: timeout 30 ثانية حتى لا يعلّق المستخدم لو علّق الـ API */
    const res = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: chatHistory.map(m => ({ role: m.role, content: m.content }))
      }),
      signal: AbortSignal.timeout(30000)
    });
    const data = await res.json();
    let reply = data.text || data.error || 'عذراً، حدث خطأ في الاتصال.';
    reply = normalizeBotText(reply);
    chatHistory.push({ role: 'assistant', content: reply });
    if (chatHistory.length > 20) chatHistory = chatHistory.slice(-20);
    const typing = document.getElementById(typingId);
    if (typing) typing.remove();
    appendMsg('bot', reply);
  } catch (err) {
    const typing = document.getElementById(typingId);
    if (typing) typing.remove();
    appendMsg('bot', 'عذراً، تعذّر الاتصال. تحقق من اتصالك بالإنترنت وحاول مجدداً.');
  }
  if (sendBtn) sendBtn.disabled = false;
  _aiRequestInFlight = false;
  chatWrap.scrollTop = chatWrap.scrollHeight;
}
function appendMsg(role, text) {
  const chatWrap = document.getElementById('chat-wrap');
  if (!chatWrap) return;
  const isBot = role === 'bot';
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  el.innerHTML = `
    <div class="msg-av ${role}">${isBot ? '🤖' : '👤'}</div>
    <div class="msg-bubble ${role}" style="white-space:pre-wrap">${escapeHtml(text)}</div>`;
  chatWrap.appendChild(el);
  chatWrap.scrollTop = chatWrap.scrollHeight;
}
function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
/* ينظّف نص الرد من رموز الهروب الحرفية القادمة من نصوص التفاسير
   (مثل \n و \) التي تظهر كنص خام بدل أسطر فعلية) */
function normalizeBotText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\\r\\n/g, '\n')                 /* \r\n حرفية → سطر جديد */
    .replace(/\\n/g, '\n')                    /* \n حرفية → سطر جديد */
    .replace(/\\t/g, ' ')                     /* \t حرفية → مسافة */
    .replace(/\\([(){}\[\].,:;!?«»"'\/-])/g, '$1') /* \) \( إلخ → إزالة الـ backslash */
    .replace(/\n{3,}/g, '\n\n')               /* تقليل الأسطر الفارغة الزائدة */
    .replace(/[ \t]{2,}/g, ' ')               /* تقليل المسافات المكررة */
    .trim();
}
function initAIChat() {
  if (!document.getElementById("chat-input")) return;
  const input   = document.getElementById('chat-input');
  const sendBtn = document.getElementById('chat-send');
  if (!input) return;
  sendBtn.onclick = () => sendAIMessage(input.value);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAIMessage(input.value); }
  });
  document.querySelectorAll('.sq').forEach(el => {
    el.addEventListener('click', () => {
      const q = el.querySelector('h3')?.textContent?.replace(/^❓\s*/,'');
      if (q && input) { input.value = q; sendAIMessage(q); }
    });
  });
}
const stories = [
  { ico:'🕌', title:'إبراهيم عليه السلام — النبي الخليل', body:'كان سيدنا إبراهيم أحب الناس إلى الله وأعظمهم توحيداً، سمّاه الله "خليل الله" أي صديقه المقرّب. كان الله يختبره كثيراً فيجتاز كل اختبار بتفوق لأن حبه لله كان أكبر من كل شيء.' },
  { ico:'🌟', title:'الابتلاء العظيم', body:'أمر الله سيدنا إبراهيم في المنام بذبح ابنه إسماعيل. فأخبره إبراهيم بذلك فقال إسماعيل: "يا أبتِ افعل ما تؤمر ستجدني إن شاء الله من الصابرين". وهنا ظهر إيمانهما العظيم!' },
  { ico:'🐏', title:'الفداء المبارك', body:'لما وضع إبراهيم ابنه للذبح، نادى المَلك: "يا إبراهيم قد صدّقت الرؤيا!" وفدى الله إسماعيل بكبش عظيم من الجنة. ومن ذلك اليوم أصبحت الأضحية شعيرة إسلامية نحتفل بها كل عيد أضحى.' },
  { ico:'🕋', title:'بناء بيت الله', body:'أمر الله إبراهيم وإسماعيل ببناء الكعبة المشرفة — بيت الله الحرام في مكة. فبنياها بأحجار جبل أبي قبيس وهما يدعوان: "ربنا تقبّل منا إنك أنت السميع العليم".' },
  { ico:'✨', title:'درسنا من القصة', body:'تعلّمنا أن حب الله أهم من كل شيء، وأن الطاعة لله حتى في الأشياء الصعبة هي طريق السعادة. في أيام العشر نتذكر هذه القصة ونضحي ونكبّر ونصلي شكراً لله.' }
];
let storyIdx = 0;
function initKids() {
  renderStory();
  const next = document.getElementById('story-next');
  const prev = document.getElementById('story-prev');
  if (next) next.onclick = () => { storyIdx = (storyIdx+1) % stories.length; renderStory(); };
  if (prev) prev.onclick = () => { storyIdx = (storyIdx-1+stories.length) % stories.length; renderStory(); };
  initQuiz();
  document.querySelectorAll('.activity-card[data-act]').forEach(el => {
    el.addEventListener('click', () => {
      const act = el.dataset.act;
      if (act === 'quiz') {
        const quizSec = document.getElementById('quiz-section');
        if (quizSec) quizSec.style.display = 'block';
      } else {
        showToast({ takbeer:'اللَّهُ أَكْبَرُ اللَّهُ أَكْبَرُ 🎵', story:'استمع للقصة أعلاه ⬆️', stars:'نجوم ثريّا ⭐ تجمع مع كل نشاط!' }[act] || '🌟 نشاط ممتع!');
      }
    });
  });
}
function renderStory() {
  const s = stories[storyIdx];
  const ico  = document.getElementById('story-ico');
  const ttl  = document.getElementById('story-title');
  const body = document.getElementById('story-body');
  const cnt  = document.getElementById('story-count');
  if (ico)  ico.textContent  = s.ico;
  if (ttl)  ttl.textContent  = s.title;
  if (body) body.textContent = s.body;
  if (cnt)  cnt.textContent  = (storyIdx+1) + ' / ' + stories.length;
}
const quiz = [
  { q:'كم عدد أيام العشر المباركة؟', opts:['5','7','10','15'], a:2 },
  { q:'ما هو اليوم الأفضل في عشر ذي الحجة؟', opts:['اليوم الأول','اليوم الثالث','يوم عرفة (التاسع)','يوم العيد'], a:2 },
  { q:'لماذا نضحّي في عيد الأضحى؟', opts:['لأن اللحم لذيذ','اقتداءً بسيدنا إبراهيم','يوم العطلة','عادة قديمة'], a:1 },
  { q:'ما الذي نقوله كثيراً في أيام العشر؟', opts:['أهلاً وسهلاً','الله أكبر','صباح الخير','شكراً'], a:1 },
  { q:'في أي شهر هجري تأتي أيام العشر؟', opts:['رمضان','محرم','ذو الحجة','شوال'], a:2 },
];
let qIdx = 0;
function initQuiz() {
  const qBox = document.getElementById('quiz-section');
  if (!qBox) return;
  renderQuestion();
}
function renderQuestion() {
  const qEl   = document.getElementById('quiz-q');
  const optsEl= document.getElementById('quiz-opts');
  const fbEl  = document.getElementById('quiz-fb');
  const nextBtn= document.getElementById('quiz-next');
  if (!qEl) return;
  if (qIdx >= quiz.length) {
    qEl.textContent = '🎉 أحسنت! أنهيت المسابقة بنجاح';
    if (optsEl) optsEl.innerHTML = '';
    if (fbEl)   fbEl.style.display = 'none';
    if (nextBtn) nextBtn.style.display = 'none';
    return;
  }
  const q = quiz[qIdx];
  qEl.textContent = `سؤال ${qIdx+1}: ${q.q}`;
  if (fbEl)   { fbEl.style.display = 'none'; fbEl.textContent = ''; }
  if (nextBtn) nextBtn.style.display = 'none';
  if (optsEl) {
    optsEl.innerHTML = '';
    q.opts.forEach((opt, i) => {
      const btn = document.createElement('button');
      btn.className = 'quiz-opt';
      btn.textContent = opt;
      btn.onclick = () => {
        optsEl.querySelectorAll('.quiz-opt').forEach(b => b.disabled = true);
        if (i === q.a) {
          btn.classList.add('correct');
          if (fbEl) { fbEl.textContent = '✅ إجابة صحيحة!'; fbEl.style.color='#2e7d32'; fbEl.style.display='block'; }
        } else {
          btn.classList.add('wrong');
          optsEl.querySelectorAll('.quiz-opt')[q.a].classList.add('correct');
          if (fbEl) { fbEl.textContent = '❌ الإجابة الصحيحة: ' + q.opts[q.a]; fbEl.style.color='#c62828'; fbEl.style.display='block'; }
        }
        if (nextBtn) nextBtn.style.display = 'block';
      };
      optsEl.appendChild(btn);
    });
  }
}
window.quizNext = function() {
  qIdx++;
  renderQuestion();
};
function initCharity() {
  document.querySelectorAll('.charity-act[data-act]').forEach(el => {
    const act = el.dataset.act;
    const done = (STATE.charityDone || []).includes(act);
    if (done) markCharityDone(el);
    el.addEventListener('click', () => {
      if ((STATE.charityDone||[]).includes(act)) {
        showToast('سجّلت هذا العمل بالفعل ✅');
        return;
      }
      STATE.charityDone = [...(STATE.charityDone||[]), act];
      markCharityDone(el);
      saveState();
      checkBadges();
      showToast('💝 بارك الله فيك — ' + el.querySelector('h3')?.textContent);
    });
  });
}
function markCharityDone(el) {
  const btn = el.querySelector('.btn');
  if (btn) { btn.textContent = '✅ تم'; btn.disabled = true; }
  el.style.borderColor = 'var(--green-soft)';
  el.style.background  = 'var(--green-pale)';
}
/* ── Fetch real Hijri date from Aladhan API ──────────────── */
async function fetchAndCacheHijriDate() {
  /* موحّد: نحسب من المرجع الثابت بدل الـ API الحي، ونكتب الكاش منه
     حتى تبقى كل الصفحات التي تقرأ zad_hijri_today متسقة مع العدّادات. */
  try {
    const today    = new Date();
    const key      = `zad_hijri_today`;
    const greg     = todayStr();
    const h = getHijriDate(today);
    localStorage.setItem(key, JSON.stringify({
      y: h.year, m: h.month, d: h.day,
      greg, ts: Date.now()
    }));
    /* تحديث عناصر الواجهة التي تعرض التاريخ الهجري */
    const MONTHS = ['محرم','صفر','ربيع الأول','ربيع الآخر','جمادى الأولى','جمادى الآخرة','رجب','شعبان','رمضان','شوال','ذو القعدة','ذو الحجة'];
    /* التنسيق حسب لغة الواجهة (ZadFmtHijri في lang.js) */
    const txt = (typeof window.ZadFmtHijri === 'function')
      ? window.ZadFmtHijri(h.day, h.month, h.year, today)
      : `${h.day} ${MONTHS[h.month-1]} ${h.year} هـ`;
    document.querySelectorAll('#hijri-full, .hd-hijri').forEach(el => { el.textContent = txt; });
  } catch(e) {}
}

window.toggleLang = () => { if(typeof I18N !== "undefined") I18N.toggle(); };
function initSidebar() {
  const hamburgers = document.querySelectorAll('.hamburger');
  const sidebar   = document.querySelector('.sidebar');
  const overlay   = document.querySelector('.sidebar-overlay');
  if (!hamburgers.length || !sidebar) return;

  if (!sidebar.id) sidebar.id = 'main-sidebar';
  sidebar.tabIndex = -1;
  let opener = null;
  const isOpen = () => sidebar.classList.contains('open');
  const visibleHamburger = () => [...hamburgers].find(b => b.getClientRects().length);
  /* القائمة المغلقة خارج الشاشة على الموبايل لا تستقبل التركيز ولا يقرؤها قارئ الشاشة */
  const sync = () => {
    sidebar.inert = !isOpen() && !!visibleHamburger();
    hamburgers.forEach(button => button.setAttribute('aria-expanded', String(isOpen())));
  };
  const setOpen = open => {
    const hadFocus = sidebar.contains(document.activeElement) || document.activeElement === document.body;
    sidebar.classList.toggle('open', open);
    overlay?.classList.toggle('active', open);
    sync();
    if (open) sidebar.focus({ preventScroll: true });
    else if (hadFocus) (opener || visibleHamburger())?.focus({ preventScroll: true });
  };

  hamburgers.forEach(hamburger => {
    hamburger.type = 'button';
    hamburger.setAttribute('aria-controls', sidebar.id);
    if (!hamburger.hasAttribute('aria-label')) hamburger.setAttribute('aria-label', 'القائمة');
    hamburger.onclick = () => { opener = hamburger; setOpen(!isOpen()); };
  });
  if (overlay) overlay.onclick = () => setOpen(false);
  document.addEventListener('keydown', e => {
    if (!isOpen() || !visibleHamburger()) return;
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key !== 'Tab') return;
    /* Tab يدور داخل القائمة وهي مفتوحة */
    const items = [...sidebar.querySelectorAll('a[href],button,input,select,textarea,[tabindex="0"]')]
      .filter(el => !el.disabled && el.getClientRects().length);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1], active = document.activeElement;
    if (e.shiftKey && (active === first || active === sidebar)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !sidebar.contains(active))) { e.preventDefault(); first.focus(); }
  });
  /* سكربتات أخرى قد تفتح القائمة أو تغلقها بتبديل الكلاس مباشرة */
  new MutationObserver(sync).observe(sidebar, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', sync);
  sync();
}
let toastTimer;
function showToast(msg) {
  let toast = document.getElementById('zad-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'zad-toast'; toast.className = 'toast';
    document.body.appendChild(toast);
  }
  /* الترجمة: الرسائل مكتوبة بالعربية في الكود؛ ZT يحوّلها للغة الواجهة */
  toast.textContent = (typeof window.ZT === 'function') ? window.ZT(msg) : msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}
window.showToast = showToast;

/* ════ Midnight auto-reset ════════════════════════════════ */
/* التصفير نفسه في ZadState.check (كل 30 ثانية وعند العودة للتطبيق)؛ هنا تحديث الواجهة */
function startMidnightWatcher() {
  const repaint = () => {
    if (window.ZadState && window.ZadState.getState) STATE = window.ZadState.getState();
    paintChecklist();
    updateProgress();
    updateDashStats();
    updateBadgesPage();
  };
  window.addEventListener('zad:state', repaint);
  window.addEventListener('zad:rollover', e => {
    repaint();
    if (e.detail && e.detail.day && typeof window.renderWird === 'function') window.renderWird();
    const wrap = document.getElementById('tasbih-cards');
    if (e.detail && e.detail.day && wrap && STATE.tasbih) { wrap.innerHTML = ''; initTasbih(); if (typeof window.updateAllStats === 'function') window.updateAllStats(); }
  });
}

/* ════ Font scale restore on load ════════════════════════════ */
(function restoreFontScale() {
  const fs = STATE.fontScale;
  if (fs) {
    document.documentElement.setAttribute('data-fs', fs);
    document.documentElement.setAttribute('data-font', fs);
  }
})();

document.addEventListener('DOMContentLoaded', () => {
  applyTheme(STATE.theme);
  applyQuranFont(STATE.quranFontSize || 24);
  document.querySelectorAll('.btn-theme').forEach(btn => {
    btn.onclick = toggleTheme;
    if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', 'تبديل المظهر');
  });
  document.querySelectorAll('.dark-switch').forEach(sw => {
    sw.checked = (STATE.theme === 'dark' || STATE.theme === 'oled');
    sw.onchange = () => applyTheme(sw.checked ? 'dark' : 'light');
  });
  initSidebar();
  fetchAndCacheHijriDate();
  initScrollTopBtn();
  _renderNotifBadge();
  initContentArchitecture();
  initProfileSystem();
  initContextualDashboard();  
  startCountdown();
  initChecklist();
  initFasting();
  updateDashStats();
  initTakbeer();
  initMushaf();
  initAIChat();
  initKids();
  initSettings();
  initCharity();
  checkBadges();
  updateBadgesPage();
  initAnimations();
  initPWA();
  initSearch();
  startMidnightWatcher();
  initVerseRotator();
  initSpeechRecognition();
  initNotifBanner();
  if (STATE.fontScale) applyFontSize(STATE.fontScale);
  /* FIX: Merged from removed standalone DOMContentLoaded blocks */
  initSoundHooks();
  initClockFormat();
  /* FIX: Online/Offline detection */
  initNetworkDetection();
});

/* ════ Online / Offline Detection ════════════════════════════
   FIX: Was completely missing — added here
   ════════════════════════════════════════════════════════════ */
function initNetworkDetection() {
  function onOnline() {
    showToast('✅ عاد الاتصال بالإنترنت');
    document.body.classList.remove('is-offline');
    /* Trigger a background sync attempt */
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready.then(reg => {
        if ('sync' in reg) reg.sync.register('zad-sync-worship').catch(() => {});
      });
    }
  }
  function onOffline() {
    showToast('📴 أنت غير متصل — يعمل وضع عدم الاتصال');
    document.body.classList.add('is-offline');
  }
  window.addEventListener('online',  onOnline);
  window.addEventListener('offline', onOffline);
  /* Check current state on load */
  if (!navigator.onLine) onOffline();
}
function initAnimations() {
  document.querySelectorAll('.grid:not(.no-stagger)').forEach(g => {
    g.classList.add('stagger');
  });
  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('visible');
        io.unobserve(e.target);
      }
    });
  }, { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.card, .tl-item, .info-step, .badge, .audio').forEach((el, i) => {
    el.classList.add('reveal');
    el.style.transitionDelay = (i % 6) * 0.06 + 's';
    io.observe(el);
  });
  document.querySelectorAll('.check').forEach(el => {
    const orig = el.onclick;
    const existingListener = el._zadAnimBound;
    if (existingListener) return;  
    el._zadAnimBound = true;
    el.addEventListener('click', () => {
      if (el.classList.contains('done')) {
        const ripple = document.createElement('div');
        ripple.className = 'check-ripple';
        el.appendChild(ripple);
        el.classList.add('just-done');
        setTimeout(() => {
          ripple.remove();
          el.classList.remove('just-done');
        }, 500);
      }
    });
  });
  document.querySelectorAll('.fast-day').forEach(el => {
    if (el._zadAnimBound) return;
    el._zadAnimBound = true;
    el.addEventListener('click', () => {
      if (el.classList.contains('done')) {
        const rip = document.createElement('div');
        rip.className = 'fast-ripple';
        el.appendChild(rip);
        setTimeout(() => rip.remove(), 500);
      }
    });
  });
  document.querySelectorAll('.badge.earned').forEach(b => {
    if (!b._zadAnimBound) {
      b._zadAnimBound = true;
    }
  });
  initCountdownFlip();
}
let _prevCd = {};
function initCountdownFlip() {
  const ids = ['cd-days','cd-hrs','cd-mins','cd-secs'];
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const mo = new MutationObserver(() => {
      const newVal = el.textContent;
      if (_prevCd[id] !== newVal) {
        el.classList.remove('flip');
        requestAnimationFrame(() => {
          el.classList.add('flip');
          setTimeout(() => el.classList.remove('flip'), 250);
        });
        _prevCd[id] = newVal;
      }
    });
    mo.observe(el, { childList: true, characterData: true, subtree: true });
  });
}
function animateBadgeUnlock(id) {
  const el = document.querySelector('[data-badge="' + id + '"]');
  if (!el) return;
  el.classList.remove('locked');
  el.classList.add('earned', 'just-earned');
  setTimeout(() => el.classList.remove('just-earned'), 1000);
}
function animateVerseTransition(callback) {
  const arEl  = document.getElementById('verse-ar');
  const srcEl = document.getElementById('verse-src');
  const trEl  = document.getElementById('verse-tr');
  const els = [arEl, srcEl, trEl].filter(Boolean);
  els.forEach(el => {
    el.style.transition = 'opacity .2s ease, transform .2s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
  });
  setTimeout(() => {
    callback();  
    els.forEach(el => {
      el.style.transform = 'translateY(8px)';
      el.style.opacity = '0';
    });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        els.forEach(el => {
          el.style.transition = 'opacity .3s ease, transform .3s ease';
          el.style.opacity = '1';
          el.style.transform = 'translateY(0)';
        });
      });
    });
  }, 220);
}
window.animateVerseTransition = animateVerseTransition;
/* Font scale: sm = 14px, md = 16px (default), lg = 19px */
function applyFontSize(size) {
  const map = { 'normal':'md', 'lg':'lg', 'xl':'lg', 'sm':'sm', 'md':'md' };
  size = map[size] || size;
  document.documentElement.setAttribute('data-font', size);
  document.documentElement.setAttribute('data-fs', size);
  STATE.fontScale = size;
  saveState();
  document.querySelectorAll('.font-size-opt, .fs-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.fs === size);
  });
}
/* Restore font scale on every page load */
(function restoreFontOnLoad(){
  try {
    const s = JSON.parse(localStorage.getItem('zad_v2') || '{}');
    const size = s.fontScale || 'md';
    if (size !== 'md') {
      document.documentElement.setAttribute('data-fs', size);
      document.documentElement.setAttribute('data-font', size);
    }
  } catch(e) {}
})();
window.applyFontSize = applyFontSize;
let deferredInstall = null;
/* ── Geolocation singleton — prevents double GPS call ── */
let _geoPromise = null;
function getGeoLocation(opts = { timeout: 8000 }) {
  if (_geoPromise) return _geoPromise;
  if (!navigator.geolocation) return Promise.reject(new Error('no-geo'));
  _geoPromise = new Promise((res, rej) =>
    navigator.geolocation.getCurrentPosition(res, rej, opts)
  ).finally(() => { _geoPromise = null; }); /* reset after settle */
  return _geoPromise;
}
window._getGeoLocation = getGeoLocation;

/* ── Offline / Online detection ── */
function initOfflineDetection() {
  const showOfflineBanner = () => {
    let b = document.getElementById('offline-banner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'offline-banner';
      b.style.cssText = [
        'position:fixed;top:0;left:0;right:0;z-index:9999',
        'background:#1a3a28;color:#c9e8b4;font-size:13px',
        'padding:8px 16px;text-align:center;direction:rtl',
        'border-bottom:1px solid #2d6b45;transition:transform .3s',
      ].join(';');
      b.innerHTML = '📴 وضع بدون إنترنت — البيانات محفوظة وستُرسَل عند عودة الاتصال';
      document.body.insertAdjacentElement('afterbegin', b);
    }
    b.style.transform = 'translateY(0)';
  };

  const hideOfflineBanner = () => {
    const b = document.getElementById('offline-banner');
    if (b) b.style.transform = 'translateY(-100%)';
    showToast('✅ عاد الاتصال بالإنترنت');
    /* Tell SW to cache current page for next offline visit */
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'CACHE_URLS',
        urls: [window.location.href],
      });
    }
  };

  if (!navigator.onLine) showOfflineBanner();
  window.addEventListener('offline', showOfflineBanner);
  window.addEventListener('online',  hideOfflineBanner);
}

function initPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => {
        /* افحص وجود تحديث فوراً عند كل تحميل */
        reg.update();
        /* Listen for SW updates */
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          newWorker?.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              /* نسخة جديدة جاهزة — فعّلها فوراً */
              newWorker.postMessage?.({ type: 'SKIP_WAITING' });
            }
          });
        });
      })
      .catch(() => {});
    /* لا نعيد التحميل قسرًا: كان يقطع القراءة ويمحو ما كُتب في الحقول.
       أول تثبيت لا يحتاج شيئًا، والتحديث يظهر مع فتح أي صفحة تالية. */
    let _hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (_hadController) showToast('✅ وصل تحديث جديد — يظهر عند فتح الصفحة التالية');
      _hadController = true;
    });
    /* Listen for SW messages */
    navigator.serviceWorker.addEventListener('message', e => {
      if (e.data?.type === 'SW_UPDATED') {
        console.log('[SW] Updated to:', e.data.ver);
      }
    });
  }
  initOfflineDetection();
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstall = e;
    showInstallBanner();
  });
}
function showInstallBanner() {
  const b = document.getElementById('pwa-banner');
  if (b) b.style.display = 'flex';
}
window.installPWA = function() {
  if (!deferredInstall) {
    showToast('📲 افتح القائمة ← "إضافة للشاشة الرئيسية"');
    return;
  }
  deferredInstall.prompt();
  deferredInstall.userChoice.then(r => {
    if (r.outcome === 'accepted') showToast('✅ تم تثبيت التطبيق!');
    deferredInstall = null;
    const b = document.getElementById('pwa-banner');
    if (b) b.style.display = 'none';
  });
};
/* ── مسار تسليم واحد لكل إشعارات التطبيق ─────────────────────────────────────
   P1-7: `new Notification()` لا تُعرض على Chrome/Android — مهجورة هناك منذ
   سنوات، وهذا هو السبب الأول لشكوى «الإشعارات لا تصل» في تقييمات المتاجر.
   المسار الصحيح هو ServiceWorkerRegistration.showNotification()، ونحتفظ
   بـ`new Notification()` كاحتياطي لسطح المكتب فقط.
   الأيقونة PNG لأن Android يتجاهل SVG في إشعارات النظام. */
async function zadNotify(title, body, opts) {
  const o = opts || {};
  if (!('Notification' in window) || Notification.permission !== 'granted') return 'denied';

  /* CalmUX: لا إشعارات «غير صلوية» بين 00:00 و05:00 — تُؤجَّل إلى الخامسة.
     إشعارات الصلاة مستثناة لأن الفجر يقع داخل هذه النافذة وهو المقصود أصلًا.
     (الحارس القديم في design-system.js كان يمنع **الجدولة** نفسها في هذه
     الساعات، فمن يفعّل الإشعارات ليلًا لا يحصل على أي تذكير إطلاقًا.) */
  const tag = String(o.tag || 'zad-reminder');
  const isPrayer = tag.indexOf('zad-prayer') === 0 || tag === 'zad-jumuah';
  if (!isPrayer && o._deferred !== true) {
    const h = new Date().getHours();
    if (h >= 0 && h < 5) {
      const wake = new Date();
      wake.setHours(5, 0, 0, 0);
      const delay = wake.getTime() - Date.now();
      if (delay > 0) {
        setTimeout(() => { zadNotify(title, body, Object.assign({}, o, { _deferred: true })); }, delay);
        return 'deferred';
      }
    }
  }

  const payload = {
    body: body || '',
    icon: './icons/icon.png',
    badge: './icons/icon.png',
    dir: 'rtl',
    lang: 'ar',
    tag: tag,
    data: o.data || { url: o.url || 'index.html' },
  };
  if (o.vibrate) payload.vibrate = [250, 120, 250];
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) { await reg.showNotification(title, payload); return 'sw'; }
    }
  } catch (e) { /* نسقط للمسار الاحتياطي */ }
  try { new Notification(title, payload); return 'legacy'; } catch (e) {}
  return 'none';
}
window.zadNotify = zadNotify;

/* يجد التاريخ الميلادي المقابل ليوم هجري (شهر/يوم) خلال 400 يوم قادمة.
   يُخزَّن 6 ساعات حتى لا يُعاد البحث في كل جدولة. يعتمد window.getHijriDate
   من js/calendar.js، فيحترم إزاحة المستخدم اليدوية تلقائيًا. */
function findHijriDateInGreg(hm, hd) {
  if (typeof window.getHijriDate !== 'function') return null;
  const cacheKey = 'zad_hijri_anchor_' + hm + '_' + hd;
  try {
    const c = JSON.parse(localStorage.getItem(cacheKey) || 'null');
    if (c && c.greg && c.ts && (Date.now() - c.ts) < 6 * 3600 * 1000) return new Date(c.greg);
  } catch (e) {}
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    let h = null;
    try { h = window.getHijriDate(d); } catch (e) { break; }
    if (h && h.month === hm && h.day === hd) {
      try { localStorage.setItem(cacheKey, JSON.stringify({ greg: d.getTime(), ts: Date.now() })); } catch (e) {}
      return d;
    }
  }
  return null;
}
window.findHijriDateInGreg = findHijriDateInGreg;

async function requestNotifPermission() {
  if (!('Notification' in window)) {
    showToast('⚠️ المتصفح لا يدعم الإشعارات');
    return false;
  }
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    showToast('🔔 تم تفعيل الإشعارات بنجاح!');
    scheduleReminders();
    return true;
  }
  showToast('🔕 تم رفض الإشعارات');
  return false;
}
window.requestNotifPermission = requestNotifPermission;
function scheduleReminders() {
  if (Notification.permission !== 'granted') return;

  function notify(title, body, delay) {
    /* كان `new Notification(...)` مباشرة — لا يظهر على Android. صار عبر
       المسار المشترك zadNotify الذي يسلّم من الـService Worker. */
    setTimeout(() => { zadNotify(title, body, { url: 'index.html' }); }, delay);
  }

  /* Immediate confirmation */
  notify('✅ زاد — التذكيرات مفعّلة', 'ستصلك تذكيرات بالورد والأذكار والمواعيد المهمة', 1000);

  /* أذكار الصباح بعد الفجر والمساء بعد العصر — بمواقيت المستخدم لا بساعة ثابتة */
  const now = new Date();
  const saved = (() => { try { return JSON.parse(localStorage.getItem('zad_reminders') || '{}') || {}; } catch (e) { return {}; } })();
  if (window._rTimers && window._rTimers.length) return;   /* صفحة الإعدادات جدولت كل شيء بالفعل */
  const nextOf = (name) => {
    if (!window.ZadDay) return null;
    const t = window.ZadDay.today();
    const at = [t, window.ZadDay.add(t, 1)].map(k => window.ZadDay.times(k)[name] + 20 * 60000).find(x => x > Date.now());
    return at - Date.now();
  };
  const mMs = nextOf('fajr'), eMs = nextOf('asr');
  if (mMs && saved.adhkar_morning !== false) notify('🌅 أذكار الصباح', 'لا تفوّتك أذكار الصباح — دقائق تحميك طوال اليوم', mMs);
  if (eMs && saved.adhkar_evening !== false) notify('🌇 أذكار المساء', 'حان وقت أذكار المساء — لا تُغفلها', eMs);

  /* Wird reminder — 9pm */
  const wirdMs = (() => {
    const t = new Date(now); t.setHours(21,0,0,0);
    return t > now ? t - now : t - now + 86400000;
  })();
  notify('📖 الورد القرآني', 'هل أتممت وردك اليوم؟ لا تنم قبل أن تُكمله', wirdMs);

  /* يوم عرفة — كان مثبّتًا على new Date(2026, 4, 26, 4, 0, 0)، أي أنه مات بعد
     26 مايو 2026 ولن يتكرر أبدًا (نفس فئة علة P0-2: سنة مثبّتة في الكود).
     صار يُحسب من التقويم الهجري فيعمل كل سنة، ويحترم إزاحة المستخدم. */
  const arafahDay = findHijriDateInGreg(12, 9);
  if (arafahDay) {
    const arafah = new Date(arafahDay);
    arafah.setHours(4, 0, 0, 0);
    const arafahMs = arafah - now;
    if (arafahMs > 0 && arafahMs < 86400000 * 20   /* حد مؤقّت المتصفح 24.8 يومًا */) {
      notify('⭐ يوم عرفة', 'اليوم يوم عرفة — أفضل أيام الدعاء، أكثر من لا إله إلا الله', arafahMs);
      notify('⭐ يوم عرفة — آخر الساعة الذهبية', 'اغتنم ما قبل المغرب في الدعاء والذكر', arafahMs + 43200000);
    }
  }
}
function initNotifBanner() {
  const btn = document.getElementById('enable-notif');
  if (btn) btn.onclick = requestNotifPermission;
  if (Notification.permission === 'granted') {
    const b = document.getElementById('notif-banner');
    if (b) b.style.display = 'none';
  }
}
const SEARCH_INDEX = [
  { ico:'🏠', title:'لوحة التحكم',         sub:'الصفحة الرئيسية والإحصائيات',    url:'index.html' },
  { ico:'✨', title:'فضائل العشر',         sub:'أدلة الفضل من القرآن والسنة',   url:'fadael.html' },
  { ico:'📿', title:'جدول العبادات',       sub:'ورد يومي — صلوات، صيام، ذكر',  url:'barnamaj.html' },
  { ico:'📖', title:'الورد القرآني',          sub:'خطة ختمة مرنة مع تتبع الجزء', url:'mushaf.html' },
  { ico:'🕋', title:'المُكبِّر',           sub:'عداد تكبير مع حفظ الإحصائيات', url:'takbeer.html' },
  { ico:'🐏', title:'دليل الأضحية',        sub:'شروط وعيوب وأحكام الأضحية',   url:'odhiya.html' },
  { ico:'🌄', title:'يوم عرفة',            sub:'برنامج متكامل ساعة بساعة',      url:'arafah.html' },
  { ico:'💚', title:'صدقة العشر',          sub:'أبواب البر وأعمال الخير',       url:'sadaqah.html' },
  { ico:'🏅', title:'أوسمتي',              sub:'إنجازاتك الروحانية والشارات',  url:'badges.html' },
  { ico:'🧒', title:'وضع الأطفال',         sub:'قصص وألعاب ومسابقات للصغار',  url:'kids.html' },
  { ico:'📿', title:'الأذكار الكاملة', sub:'6 أقسام: صباح، مساء، صلاة، نوم...', url:'adhkar-categories.html' },
  { ico:'🤖', title:'تدبّر بالذكاء',      sub:'اسأل عن آيات وأحكام العشر',    url:'ai.html' },
  { ico:'🚩', title:'بلاغ مشكلة',      sub:'أرسل بلاغاً عن خطأ أو اقتراح',   url:'report.html' },
  { ico:'🗓️', title:'التقويم السنوي', sub:'مواسم العبادة طوال العام', url:'taqweem.html' },
  { ico:'⚙️', title:'الإعدادات',          sub:'المظهر والتنبيهات والخصوصية',  url:'settings.html' },
  { ico:'🌙', title:'الوضع الداكن',        sub:'تفعيل / إيقاف الوضع الليلي',   url:'settings.html' },
  { ico:'📅', title:'صيام يوم عرفة',       sub:'يكفر ذنوب سنتين ماضية وقادمة', url:'barnamaj.html' },
  { ico:'📿', title:'التكبير المطلق',       sub:'من أول ذي الحجة حتى العيد',    url:'takbeer.html' },
  { ico:'🌅', title:'فجر يوم عرفة',       sub:'برنامج الفجر وما بعده',         url:'arafah.html' },
];
function initSearch() {
  const searchInputs = document.querySelectorAll('.search input');
  searchInputs.forEach(inp => {
    inp.addEventListener('focus', openSearchOverlay);
    inp.addEventListener('input', filterSearch);
  });
  if (!document.getElementById('search-overlay')) {
    const ov = document.createElement('div');
    ov.className = 'search-overlay'; ov.id = 'search-overlay';
    ov.innerHTML = `
      <div class="search-box-big">
        <input id="search-main" placeholder="ابحث في التطبيق..." aria-label="ابحث في التطبيق" autocomplete="off" dir="rtl">
        <div class="search-results" id="search-results"></div>
      </div>`;
    document.body.appendChild(ov);
    ov.addEventListener('click', e => { if (e.target === ov) closeSearchOverlay(); });
    document.getElementById('search-main').addEventListener('input', filterSearch);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSearchOverlay(); });
  }
}
function openSearchOverlay() {
  document.getElementById('search-overlay').classList.add('open');
  setTimeout(() => document.getElementById('search-main')?.focus(), 80);
  renderSearchResults('');
}
function closeSearchOverlay() {
  document.getElementById('search-overlay')?.classList.remove('open');
}
function filterSearch() {
  const q = (document.getElementById('search-main')?.value || '').trim();
  renderSearchResults(q);
}
function renderSearchResults(q) {
  const container = document.getElementById('search-results');
  if (!container) return;
  const filtered = q
    ? SEARCH_INDEX.filter(i => i.title.includes(q) || i.sub.includes(q))
    : SEARCH_INDEX;
  if (!filtered.length) {
    container.innerHTML = '<div class="search-empty">لم يُعثر على نتائج 🔍</div>';
    return;
  }
  container.innerHTML = filtered.slice(0, 8).map(i => `
    <div class="search-result" onclick="location.href='${i.url}';closeSearchOverlay()">
      <div class="sr-ico">${i.ico}</div>
      <div class="sr-txt"><b>${i.title}</b><small>${i.sub}</small></div>
    </div>`).join('');
}
window.closeSearchOverlay = closeSearchOverlay;
const DAILY_VERSES = [
  { src:'سورة الفجر 1-2', ar:'وَالْفَجْرِ ۝ وَلَيَالٍ عَشْرٍ', tr:'أقسم الله بهذه الليالي العشر تنويهاً بشأنها وعظيم فضلها.' },
  { src:'سورة الحج 28', ar:'وَيَذْكُرُوا اسْمَ اللَّهِ فِي أَيَّامٍ مَّعْلُومَاتٍ', tr:'قال المفسرون: هي عشر ذي الحجة، أيام العمل الصالح.' },
  { src:'سورة البقرة 197', ar:'فَمَن فَرَضَ فِيهِنَّ الْحَجَّ فَلَا رَفَثَ وَلَا فُسُوقَ وَلَا جِدَالَ فِي الْحَجِّ', tr:'في هذه الأيام يُتجنب الرفث والخصام.' },
  { src:'سورة الكوثر 1-2', ar:'إِنَّا أَعْطَيْنَاكَ الْكَوْثَرَ ۝ فَصَلِّ لِرَبِّكَ وَانْحَرْ', tr:'الصلاة والأضحية — ركيزتا عيد الأضحى.' },
  { src:'سورة الأنعام 162', ar:'قُلْ إِنَّ صَلَاتِي وَنُسُكِي وَمَحْيَايَ وَمَمَاتِي لِلَّهِ رَبِّ الْعَالَمِينَ', tr:'كل شيء لله — هذا معنى الأضحية.' },
  { src:'سورة البقرة 286', ar:'لَا يُكَلِّفُ اللَّهُ نَفْسًا إِلَّا وُسْعَهَا', tr:'اعمل بما تستطيع في هذه الأيام — الله رحيم.' },
  { src:'سورة آل عمران 133', ar:'وَسَارِعُوا إِلَىٰ مَغْفِرَةٍ مِّن رَّبِّكُمْ وَجَنَّةٍ عَرْضُهَا السَّمَاوَاتُ وَالْأَرْضُ', tr:'العشر فرصة المسارعة إلى الجنة.' },
  { src:'سورة الذاريات 56', ar:'وَمَا خَلَقْتُ الْجِنَّ وَالْإِنسَ إِلَّا لِيَعْبُدُونِ', tr:'العبادة الحقيقية — غاية الوجود الإنساني.' },
];
let verseIdx = 0;
function initVerseRotator() {
  const arEl  = document.getElementById('verse-ar');
  const srcEl = document.getElementById('verse-src');
  const trEl  = document.getElementById('verse-tr');
  const dotsEl= document.getElementById('verse-dots');
  if (!arEl) return;
  verseIdx = new Date().getDate() % DAILY_VERSES.length;
  renderVerse();
  if (dotsEl) {
    DAILY_VERSES.forEach((_, i) => {
      const d = document.createElement('div');
      d.className = 'verse-dot' + (i === verseIdx ? ' active' : '');
      d.onclick = () => { verseIdx = i; renderVerse(); };
      dotsEl.appendChild(d);
    });
  }
  function renderVerse() {
    const v = DAILY_VERSES[verseIdx];
    if (arEl)  arEl.textContent  = v.ar;
    if (srcEl) srcEl.textContent = v.src;
    if (trEl)  trEl.textContent  = v.tr;
    document.querySelectorAll('.verse-dot').forEach((d,i) =>
      d.classList.toggle('active', i === verseIdx));
  }
  function renderVerseAnimated() {
    if (typeof animateVerseTransition === 'function') {
      animateVerseTransition(renderVerse);
    } else {
      renderVerse();
    }
  }
  if (window._verseInterval) clearInterval(window._verseInterval);
  window._verseInterval = setInterval(() => {
    verseIdx = (verseIdx+1) % DAILY_VERSES.length;
    renderVerseAnimated();
  }, 8000);
}
function updateCircularRing(pct) {
  const ring = document.getElementById('ring-circle');
  if (!ring) return;
  const R = 44, C = 2 * Math.PI * R;
  ring.style.strokeDasharray = C;
  ring.style.strokeDashoffset = C - (C * pct / 100);
  const pctEl = document.getElementById('ring-pct');
  if (pctEl) pctEl.textContent = pct + '%';
}
let recognition = null;
let isListening = false;
function initSpeechRecognition() {
  const micBtn   = document.getElementById('mic-btn');
  const transEl  = document.getElementById('transcript');
  const feedEl   = document.getElementById('speech-feedback');
  if (!micBtn) return;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    micBtn.textContent = '⚠️';
    micBtn.title = 'المتصفح لا يدعم التعرف على الصوت';
    micBtn.style.opacity = '.5';
    if (feedEl) feedEl.textContent = 'استخدم Chrome أو Safari للتسميع الصوتي';
    return;
  }
  recognition = new SpeechRecognition();
  recognition.lang = 'ar-SA';
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.onresult = e => {
    const transcript = Array.from(e.results)
      .map(r => r[0].transcript).join('');
    if (transEl) transEl.textContent = transcript;
    if (e.results[0].isFinal) {
      analyzeRecitation(transcript);
    }
  };
  recognition.onend = () => {
    isListening = false;
    micBtn.classList.remove('listening');
    micBtn.textContent = '🎙️';
  };
  recognition.onerror = e => {
    isListening = false;
    micBtn.classList.remove('listening');
    micBtn.textContent = '🎙️';
    if (feedEl) feedEl.textContent = 'حدث خطأ في الميكروفون — حاول مجدداً';
  };
  micBtn.onclick = () => {
    if (isListening) {
      recognition.stop();
    } else {
      try {
        recognition.start();
        isListening = true;
        micBtn.classList.add('listening');
        micBtn.textContent = '⏹️';
        if (transEl) transEl.textContent = 'جارٍ الاستماع...';
        if (feedEl)  feedEl.textContent  = '';
        if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
      } catch(e) { console.warn(e); }
    }
  };
}
async function analyzeRecitation(text) {
  const targetEl = document.getElementById('tasmee-target');
  const feedEl   = document.getElementById('speech-feedback');
  const accEl    = document.getElementById('accuracy-pct');
  if (!feedEl) return;
  const target = targetEl ? targetEl.getAttribute('data-text') : '';
  if (!target) {
    if (feedEl) feedEl.textContent = 'اختر آية أولاً';
    return;
  }
  const cleanText = s => s.replace(/[ًٌٍَُِّْ]/g,'').trim();
  const targetWords = cleanText(target).split(/\s+/);
  const spokenWords = cleanText(text).split(/\s+/);
  let matched = 0;
  targetWords.forEach((w,i) => { if (spokenWords[i] === w) matched++; });
  const acc = Math.round((matched / targetWords.length) * 100);
  if (accEl) accEl.textContent = acc + '%';
  updateAccuracyRing(acc);
  if (feedEl) {
    if (acc >= 90) feedEl.innerHTML = '<span style="color:#2e7d32">✅ ممتاز! تلاوتك صحيحة</span>';
    else if (acc >= 70) feedEl.innerHTML = '<span style="color:#f57c00">⚠️ جيد — راجع بعض الكلمات</span>';
    else feedEl.innerHTML = '<span style="color:#c62828">❌ حاول مجدداً — استمع للتلاوة أولاً</span>';
  }
}
function updateAccuracyRing(pct) {
  const ring = document.getElementById('acc-ring');
  if (!ring) return;
  const R = 52, C = 2*Math.PI*R;
  const color = pct>=90?'#4caf50':pct>=70?'#ff9800':'#e53935';
  ring.style.stroke = color;
  ring.style.strokeDasharray = C;
  ring.style.strokeDashoffset = C - (C*pct/100);
}
const HIJRI_REF = {
  greg:  new Date(2026, 4, 18, 0, 0, 0), 
  year:  1447,
  month: 12,   
  day:   1
};
const HIJRI_MONTH_LEN = [30,29,30,29,30,29,30,29,30,29,30,29];
/* ════════════════════════════════════════════════════════════════════════
   مصدر التاريخ الموحّد — كل التطبيق يحسب الهجري من هذا المرجع الثابت فقط:
   1 ذو الحجة 1447 = 18 مايو 2026  ⇒  اليوم (22 مايو) = 5 ذو الحجة.
   ملاحظة: لا نعتمد على تاريخ الـ API الحي هنا حتى لا يحدث تعارض بين
   العدّادات (المثبّتة على هذا المرجع) وبقية الصفحات. مصدر واحد للحقيقة.
   ════════════════════════════════════════════════════════════════════════ */
function getHijriDate(date = new Date()) {
  /* نصفّر الوقت في التاريخين لتفادي خطأ يوم كامل بعد الظهر (Math.round) */
  const dMid   = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const refMid = new Date(2026, 4, 18);
  const diffDays = Math.round((dMid - refMid) / 86400000);
  let { year, month, day } = HIJRI_REF;
  let d = (day - 1) + diffDays;
  if (d >= 0) {
    while (d >= HIJRI_MONTH_LEN[month - 1]) {
      d -= HIJRI_MONTH_LEN[month - 1];
      month++;
      if (month > 12) { month = 1; year++; }
    }
  } else {
    while (d < 0) {
      month--;
      if (month < 1) { month = 12; year--; }
      d += HIJRI_MONTH_LEN[month - 1];
    }
  }
  return { year, month, day: d + 1 };
}
function getDhulHijjahDay() {
  const h = getHijriDate();
  return h.month === 12 ? h.day : null;
}
const isArafahDay   = () => getDhulHijjahDay() === 9;
const isEidDay      = () => getDhulHijjahDay() === 10;
const isTashriq     = () => { const d = getDhulHijjahDay(); return d >= 11 && d <= 13; };
const isInAshra     = () => { const d = getDhulHijjahDay(); return d !== null && d >= 1 && d <= 10; };
window.getHijriDate = getHijriDate;
window.getDhulHijjahDay = getDhulHijjahDay;
window.isArafahDay  = isArafahDay;
function getApproxMaghrib(lat = 24.7) { 
  const d = new Date();
  const J = Math.floor((d - new Date(d.getFullYear(),0,0)) / 86400000);
  const decl = 23.45 * Math.sin((360/365 * (J - 81)) * Math.PI / 180);
  const cosH  = (Math.sin(-0.83 * Math.PI/180) - Math.sin(lat*Math.PI/180)*Math.sin(decl*Math.PI/180))
              / (Math.cos(lat*Math.PI/180)*Math.cos(decl*Math.PI/180));
  const H = Math.acos(Math.max(-1, Math.min(1, cosH))) * 180 / Math.PI;
  const tz = -(d.getTimezoneOffset() / 60);
  const sunsetHr = 12 + H/15 + tz - (4 * 0) / 60; 
  const h = Math.floor(sunsetHr);
  const m = Math.floor((sunsetHr - h) * 60);
  const maghrib = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m + 3, 0); 
  return maghrib;
}
async function fetchPrayerTimesIfPossible() {
  try {
    const pos = await (window._getGeoLocation ? window._getGeoLocation({ timeout: 8000 }) : new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, {timeout:8000})));
    const { latitude: lat, longitude: lng } = pos.coords;
    const today = new Date().toLocaleDateString('en-CA'); 
    const url = `https://api.aladhan.com/v1/timings/${today}?latitude=${lat}&longitude=${lng}&method=4`;
    const r = await fetch(url);
    const data = await r.json();
    if (data?.data?.timings?.Maghrib) {
      const [hh, mm] = data.data.timings.Maghrib.split(':').map(Number);
      const d = new Date();
      return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0);
    }
  } catch (e) {}
  return null; 
}
function getTimePhase() {
  const h = new Date().getHours();
  if (h <  4) return { name:'layl',    emoji:'🌙', label:'الليل',          gradient:'#020408,#05080f' };
  if (h <  5) return { name:'sahar',   emoji:'🌠', label:'وقت السحر',      gradient:'#120822,#200a3a' };
  if (h <  7) return { name:'fajr',    emoji:'🌅', label:'وقت الفجر',      gradient:'#1a0e3a,#2d1e60' };
  if (h <  9) return { name:'ishraq',  emoji:'🌤️', label:'الإشراق',        gradient:'#0d3860,#0d6098' };
  if (h < 12) return { name:'duha',    emoji:'☀️',  label:'وقت الضحى',      gradient:'#0e3b2e,#1a5d47' };
  if (h < 15) return { name:'zuhr',    emoji:'🕛',  label:'نهار عرفة',      gradient:'#1a3a5c,#0e5080' };
  if (h < 17) return { name:'asr',     emoji:'🌤️', label:'وقت العصر',      gradient:'#3a2a0a,#6a4a10' };
  if (h < 18) return { name:'golden',  emoji:'✨',  label:'الساعة الذهبية ⭐', gradient:'#5a2a00,#9a5000' };
  if (h < 20) return { name:'maghrib', emoji:'🌇', label:'وقت المغرب',      gradient:'#3a0a10,#6a1010' };
  return               { name:'isha',   emoji:'🌙', label:'وقت العشاء',      gradient:'#050a08,#0a1210' };
}
function applyTimeBackground(el) {
  if (!el) return;
  const { gradient } = getTimePhase();
  const [c1, c2] = gradient.split(',');
  el.style.background = `linear-gradient(160deg, ${c1}, ${c2})`;
}
function initContextualDashboard() {
  const day = getDhulHijjahDay();
  if (!day || day > 13) return;
  const ARABIC_NUMS = ['','الأول','الثاني','الثالث','الرابع','الخامس','السادس','السابع','الثامن','التاسع','العاشر'];
  const heroEye  = document.querySelector('.hero-eyebrow');
  const heroH1   = document.querySelector('.hero h1');
  const heroP    = document.querySelector('.hero p');
  const heroEl   = document.querySelector('.hero');
  const notifEl  = document.getElementById('notif-banner');
  if (isArafahDay()) {
    document.title = '⭐ يوم عرفة — زاد';
    if (heroEye)  heroEye.textContent = '⭐ يوم عرفة — يوم الإجابة العظمى';
    if (heroH1)   heroH1.innerHTML    = 'ربيع القلوب وعتق الرقاب';
    if (heroP)    heroP.textContent   = 'أكثر من الدعاء والذكر — خير الدعاء دعاء يوم عرفة';
    if (heroEl)   heroEl.style.background = 'linear-gradient(135deg, #3a1a00, #7a3a00 60%, #b05a00)';
    startArafahMaghribCountdown();
    if (notifEl) {
      notifEl.style.background = 'linear-gradient(135deg, rgba(180,100,0,.15), rgba(180,100,0,.06))';
      notifEl.style.borderColor = 'rgba(200,120,0,.35)';
      const b = notifEl.querySelector('b'), s = notifEl.querySelector('small');
      if (b) b.textContent = '⭐ اليوم يوم عرفة — لا تغفل عن الدعاء';
      if (s) s.textContent = 'ساعة الإجابة قبيل المغرب — أعِدّ دعاءك';
    }
  } else if (isEidDay()) {
    if (heroEye) heroEye.textContent = '🎉 عيد الأضحى المبارك';
    if (heroH1)  heroH1.textContent  = 'تقبّل الله منكم ومنا';
    if (heroP)   heroP.textContent   = 'اللهم اجعله عيد عتق وقبول — كل عام وأنتم بخير';
    if (heroEl)  heroEl.style.background = 'linear-gradient(135deg, #0e3b2e, #1a6040)';
  } else {
    const label = day <= 10 ? (ARABIC_NUMS[day] || day) : day;
    if (heroEye) heroEye.textContent = `اليوم ${label} من عشر ذي الحجة`;
    if (notifEl) {
      const b = notifEl.querySelector('b'), s = notifEl.querySelector('small');
      if (b) b.textContent = `اليوم ${day < 10 ? day : ''} من العشر المباركة`;
      if (s) s.textContent = getDhulHijjahDay() < 9
        ? `${9 - day} أيام على يوم عرفة — اغتنم ما بقي`
        : 'استمر في ذكر الله وإحياء هذه الأيام';
    }
  }
}
function startArafahMaghribCountdown() {
  const daysBox = document.querySelector('.cd-box:first-child');
  if (daysBox) daysBox.style.display = 'none';
  const hrsEl  = document.getElementById('cd-hrs');
  const minsEl = document.getElementById('cd-mins');
  const secsEl = document.getElementById('cd-secs');
  if (!hrsEl) return;
  const labels = document.querySelectorAll('.cd-lbl');
  if (labels[1]) labels[1].textContent = 'ساعة';
  if (labels[2]) labels[2].textContent = 'دقيقة';
  if (labels[3]) labels[3].textContent = 'ثانية';
  let maghribTime = getApproxMaghrib();
  fetchPrayerTimesIfPossible().then(t => { if (t) maghribTime = t; });
  clearInterval(window._countdownInterval);
  window._countdownInterval = setInterval(() => {
    const diff = Math.max(0, maghribTime - new Date());
    const pad = n => String(n).padStart(2,'0');
    if (hrsEl)  hrsEl.textContent  = pad(Math.floor(diff / 3600000));
    if (minsEl) minsEl.textContent = pad(Math.floor((diff % 3600000) / 60000));
    if (secsEl) secsEl.textContent = pad(Math.floor((diff % 60000) / 1000));
  }, 1000);
}
const ARAFAH_MILESTONES = [
  { id:'sahar',    emoji:'🌠', time:'03:30',      label:'السحور والتهجد',      desc:'4 ركعات تهجد + دعاء السحر + استغفار', dua:'رَبِّ اغْفِرْ لِي وَتُبْ عَلَيَّ إِنَّكَ أَنتَ التَّوَّابُ الرَّحِيمُ' },
  { id:'fajr',     emoji:'🌅', time:'الفجر',      label:'الفجر والإشراق',      desc:'صلاة الفجر جماعةً + ذكر حتى الإشراق + صلاة ركعتين (أجر حجة وعمرة)', dua:'أجر الإشراق: "اللهم أنت السلام ومنك السلام تباركت يا ذا الجلال والإكرام"' },
  { id:'duha',     emoji:'☀️',  time:'09:00',      label:'القرآن والضحى',       desc:'قراءة وتدبر القرآن — سورة الكهف والبقرة + صلاة الضحى 4 ركعات', dua:'' },
  { id:'khutba',   emoji:'📻',  time:'12:00',      label:'خطبة عرفة والظهر',   desc:'الاستماع لخطبة عرفة من الحجيج + صلاة الظهر + قيلولة خفيفة', dua:'' },
  { id:'golden',   emoji:'⭐',  time:'العصر→المغرب', label:'الساعة الذهبية ⭐', desc:'وقت الضراعة الأكبر — أكثر من لا إله إلا الله والدعاء', dua:'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ' },
  { id:'iftar',    emoji:'🌇', time:'المغرب',     label:'الإفطار والشكر',      desc:'إفطار الصائم — اختم بالحمد والثناء', dua:'اللهم لك صمت وعلى رزقك أفطرت' },
];
function initArafahPage() {
  const timelineEl = document.getElementById('af-timeline');
  if (!timelineEl) return;
  if (!STATE.arafah) STATE.arafah = { milestones: {}, dhikrCount: 0, khushooMode: false };
  timelineEl.innerHTML = '';
  ARAFAH_MILESTONES.forEach((m, i) => {
    const done = !!STATE.arafah.milestones[m.id];
    const card = document.createElement('div');
    card.className = `af-milestone${done ? ' af-done' : ''}${m.id === 'golden' ? ' af-golden' : ''}`;
    card.id = 'af-ms-' + m.id;
    card.innerHTML = `
      <div class="af-ms-left">
        <div class="af-ms-time">${m.time}</div>
        <div class="af-ms-emoji">${m.emoji}</div>
        <div class="af-ms-line ${i < ARAFAH_MILESTONES.length - 1 ? 'has-line' : ''}"></div>
      </div>
      <div class="af-ms-body">
        <div class="af-ms-title">${m.label}</div>
        <div class="af-ms-desc">${m.desc}</div>
        ${m.dua ? `<div class="af-ms-dua">${m.dua}</div>` : ''}
        <button class="af-ms-btn${done ? ' done' : ''}" onclick="checkMilestone('${m.id}', this)">
          ${done ? '✅ تم' : '☐ تحديد كمنجز'}
        </button>
      </div>`;
    timelineEl.appendChild(card);
  });
  updateArafahProgress();
  const dhikrEl = document.getElementById('af-dhikr-count');
  if (dhikrEl) dhikrEl.textContent = STATE.arafah.dhikrCount || 0;
  const dhikrRing = document.getElementById('af-dhikr-ring');
  if (dhikrRing) dhikrRing.addEventListener('click', countArafahDhikr);
  if (STATE.arafah.khushooMode) document.body.classList.add('khushoo');
  initTimeBackground();
}
window.initArafahPage = initArafahPage;
function checkMilestone(id, btn) {
  if (!STATE.arafah) STATE.arafah = { milestones: {}, dhikrCount: 0, khushooMode: false };
  const done = !STATE.arafah.milestones[id];
  STATE.arafah.milestones[id] = done;
  saveState();
  const card = document.getElementById('af-ms-' + id);
  if (card) card.classList.toggle('af-done', done);
  if (btn) { btn.textContent = done ? '✅ تم' : '☐ تحديد كمنجز'; btn.classList.toggle('done', done); }
  if (done && card) {
    const rip = document.createElement('div');
    rip.className = 'check-ripple';
    card.appendChild(rip);
    setTimeout(() => rip.remove(), 500);
    if (navigator.vibrate) navigator.vibrate(40);
  }
  updateArafahProgress();
  checkBadges();
  showToast(done ? `✅ ${ARAFAH_MILESTONES.find(m=>m.id===id)?.label || ''} مكتملة` : '↩️ تم الإلغاء');
}
window.checkMilestone = checkMilestone;
function updateArafahProgress() {
  const done  = Object.values(STATE.arafah?.milestones || {}).filter(Boolean).length;
  const total = ARAFAH_MILESTONES.length;
  const pct   = Math.round((done / total) * 100);
  const bar   = document.getElementById('af-prog-bar');
  const txt   = document.getElementById('af-prog-txt');
  const ring  = document.getElementById('af-prog-ring');
  if (bar)  bar.style.width   = pct + '%';
  if (txt)  txt.textContent   = `${done} من ${total} محطات مكتملة`;
  if (ring) {
    ring.style.background = `conic-gradient(var(--gold) ${pct}%, var(--sand-2) ${pct}%)`;
    ring.textContent = pct + '%';
  }
}
function countArafahDhikr() {
  if (!STATE.arafah) STATE.arafah = { milestones: {}, dhikrCount: 0, khushooMode: false };
  STATE.arafah.dhikrCount = (STATE.arafah.dhikrCount || 0) + 1;
  saveState();
  if (navigator.vibrate) navigator.vibrate(20);
  const el = document.getElementById('af-dhikr-count');
  if (el) {
    el.textContent = STATE.arafah.dhikrCount;
    el.classList.remove('bump');
    requestAnimationFrame(() => {
      el.classList.add('bump');
      setTimeout(() => el.classList.remove('bump'), 180);
    });
  }
  const prog = document.querySelector('.af-dhikr-prog span');
  if (prog) prog.style.width = Math.min((STATE.arafah.dhikrCount % 100), 100) + '%';
}
window.countArafahDhikr = countArafahDhikr;
function toggleKhushoo() {
  if (!STATE.arafah) STATE.arafah = { milestones: {}, dhikrCount: 0, khushooMode: false };
  STATE.arafah.khushooMode = !STATE.arafah.khushooMode;
  document.body.classList.toggle('khushoo', STATE.arafah.khushooMode);
  saveState();
  const btn = document.getElementById('khushoo-toggle');
  if (btn) btn.textContent = STATE.arafah.khushooMode ? '💡 إيقاف الخشوع' : '🌙 وضع الخشوع';
  showToast(STATE.arafah.khushooMode ? '🌙 وضع الخشوع مفعّل — ركّز على ربك' : '💡 تم إيقاف وضع الخشوع');
}
window.toggleKhushoo = toggleKhushoo;
function initTimeBackground() {
  const bgEl = document.getElementById('time-bg');
  if (!bgEl) return;
  const phase = getTimePhase();
  const [c1, c2] = phase.gradient.split(',');
  bgEl.style.background = `linear-gradient(160deg, ${c1}, ${c2})`;
  bgEl.querySelector('.time-phase-lbl').textContent = `${phase.emoji} ${phase.label}`;
  if (window._timePhaseInterval) clearInterval(window._timePhaseInterval);
  window._timePhaseInterval = setInterval(() => {
    const p = getTimePhase();
    const [g1, g2] = p.gradient.split(',');
    bgEl.style.background = `linear-gradient(160deg, ${g1}, ${g2})`;
    bgEl.querySelector('.time-phase-lbl').textContent = `${p.emoji} ${p.label}`;
  }, 60000); 
}
const ADHKAR_SECTIONS = [
  {
    id: 'arafah_main',
    title: '⭐ أفضل دعاء يوم عرفة',
    color: 'gold',
    items: [
      { id:'tahlil', label:'التهليل الكامل', arabic:'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَى كُلِّ شَيْءٍ قَدِيرٌ', target:100, source:'رواه الترمذي' },
      { id:'istighfar_arafah', label:'الاستغفار', arabic:'أَسْتَغْفِرُ اللَّهَ وَأَتُوبُ إِلَيْهِ', target:100, source:'حديث شريف' },
      { id:'salawat', label:'الصلاة على النبي ﷺ', arabic:'اللَّهُمَّ صَلِّ وَسَلِّمْ عَلَى نَبِيِّنَا مُحَمَّدٍ', target:100, source:'مستحب' },
    ]
  },
  {
    id: 'morning',
    title: '🌅 أذكار الصباح',
    color: 'green',
    items: [
      { id:'ayat_kursi_m', label:'آية الكرسي', arabic:'اللَّهُ لَا إِلَٰهَ إِلَّا هُوَ الْحَيُّ الْقَيُّومُ ۚ لَا تَأْخُذُهُ سِنَةٌ وَلَا نَوْمٌ...', target:1, source:'مرة صباحاً — البقرة 255' },
      { id:'morning_tasbih', label:'تسبيح الصباح', arabic:'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ عَدَدَ خَلْقِهِ، وَرِضَا نَفْسِهِ، وَزِنَةَ عَرْشِهِ، وَمِدَادَ كَلِمَاتِهِ', target:3, source:'صحيح مسلم — 3 مرات' },
      { id:'sayyid_istig', label:'سيد الاستغفار', arabic:'اللَّهُمَّ أَنْتَ رَبِّي لَا إِلَٰهَ إِلَّا أَنْتَ خَلَقْتَنِي وَأَنَا عَبْدُكَ...', target:1, source:'صحيح البخاري' },
    ]
  },
  {
    id: 'evening',
    title: '🌙 أذكار المساء',
    color: 'purple',
    items: [
      { id:'asr_tasbih', label:'تسبيح المساء', arabic:'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ', target:100, source:'100 مرة مساءً' },
      { id:'three_quls', label:'المعوذتان والإخلاص', arabic:'قُلْ هُوَ اللَّهُ أَحَدٌ — قُلْ أَعُوذُ بِرَبِّ الْفَلَقِ — قُلْ أَعُوذُ بِرَبِّ النَّاسِ', target:3, source:'3 مرات — صحيح الترمذي' },
    ]
  }
];
function initAdhkarPage() {
  const container = document.getElementById('adhkar-container');
  if (!container) return;
  if (!STATE.adhkar) STATE.adhkar = {};
  ADHKAR_SECTIONS.forEach(section => {
    const secEl = document.createElement('div');
    secEl.className = 'adhkar-section';
    secEl.innerHTML = `<div class="section-title adhkar-sec-title adhkar-${section.color}">${section.title}</div>`;
    section.items.forEach(item => {
      if (!STATE.adhkar[item.id]) STATE.adhkar[item.id] = 0;
      const count = STATE.adhkar[item.id];
      const done  = count >= item.target;
      const pct   = Math.min(Math.round((count / item.target) * 100), 100);
      const card = document.createElement('div');
      card.className = `adhkar-card${done ? ' adhkar-card-done' : ''}`;
      card.id = 'adhk-' + item.id;
      card.innerHTML = `
        <div class="adhkar-arabic" lang="ar" dir="rtl">${item.arabic}</div>
        <div class="adhkar-meta">
          <span class="adhkar-label">${item.label}</span>
          <span class="adhkar-source tag">${item.source}</span>
        </div>
        <div class="adhkar-progress-row">
          <div class="progress" style="margin-top:8px"><span style="width:${pct}%"></span></div>
          <div class="adhkar-count-row">
            <span class="adhkar-count-num" id="adhk-cnt-${item.id}">${count} / ${item.target}</span>
            <button class="btn btn-primary adhkar-count-btn" onclick="countAdhkar('${item.id}', ${item.target})"
              ${done ? 'disabled style="opacity:.5"' : ''}>
              ${done ? '✅ مكتمل' : '+ عدّ'}
            </button>
            <button class="btn btn-ghost adhkar-reset-btn" onclick="resetAdhkar('${item.id}')" style="padding:8px 12px;font-size:12px">↺</button>
          </div>
        </div>`;
      secEl.appendChild(card);
    });
    container.appendChild(secEl);
  });
}
window.initAdhkarPage = initAdhkarPage;
function countAdhkar(id, target) {
  if (!STATE.adhkar) STATE.adhkar = {};
  STATE.adhkar[id] = Math.min((STATE.adhkar[id] || 0) + 1, target);
  saveState();
  if (navigator.vibrate) navigator.vibrate(15);
  const countEl = document.getElementById('adhk-cnt-' + id);
  const card    = document.getElementById('adhk-' + id);
  const btn     = card?.querySelector('.adhkar-count-btn');
  const progEl  = card?.querySelector('.progress span');
  const cnt     = STATE.adhkar[id];
  const pct     = Math.min(Math.round((cnt / target) * 100), 100);
  if (countEl) countEl.textContent = `${cnt} / ${target}`;
  if (progEl)  progEl.style.width  = pct + '%';
  if (cnt >= target) {
    card?.classList.add('adhkar-card-done');
    if (btn) { btn.textContent = '✅ مكتمل'; btn.disabled = true; btn.style.opacity = '.5'; }
    showToast('✅ مكتمل — بارك الله فيك');
    if (navigator.vibrate) navigator.vibrate([60, 30, 60]);
    checkBadges();
  }
}
window.countAdhkar = countAdhkar;
function resetAdhkar(id) {
  if (!STATE.adhkar) STATE.adhkar = {};
  STATE.adhkar[id] = 0;
  saveState();
  const container = document.getElementById('adhkar-container');
  if (container) { container.innerHTML = ''; initAdhkarPage(); }
}
window.resetAdhkar = resetAdhkar;
const ZAD_WEIGHTS = {
  fajr:30, zuhr:30, asr:30, maghrib:30, isha:30,  
  rawatib:20, duha:25, qiyam:80,                    
  morning_dhikr:15, evening_dhikr:15,               
  takbeer_100:30,                                   
  tawbah:10,                                        
  fasting_day:100,                                  
  fasting_arafah:500,                               
  juz:150,                                          
  arafah_milestone:50,                              
  charity_act:40,                                   
};
function calcZadPoints() {
  let base = 0;
  Object.entries(STATE.worship || {}).forEach(([k, v]) => {
    if (v && ZAD_WEIGHTS[k]) base += ZAD_WEIGHTS[k];
  });
  /* صيام عشر السنوات الماضية مؤرشف ويبقى محسوبًا */
  [STATE.fasting || {}, ...Object.values(STATE.fastingPast || {})].flatMap(f => Object.entries(f)).forEach(([day, done]) => {
    if (done) base += +day === 9 ? ZAD_WEIGHTS.fasting_arafah : ZAD_WEIGHTS.fasting_day;
  });
  base += Math.floor((STATE.takbeer?.total || 0) / 100) * ZAD_WEIGHTS.takbeer_100;
  base += ((STATE.mushaf?.juz || 0) + (STATE.mushaf?.khatmas || 0) * 30) * ZAD_WEIGHTS.juz;
  base += Object.values(STATE.arafah?.milestones || {}).filter(Boolean).length * ZAD_WEIGHTS.arafah_milestone;
  base += (STATE.charityDone?.length || 0) * ZAD_WEIGHTS.charity_act;
  const streak = STATE.streak || 0;
  const mult = streak >= 9 ? 2.0 : streak >= 5 ? 1.5 : streak >= 3 ? 1.2 : 1.0;
  return { points: Math.round(base * mult), multiplier: mult };
}
window.calcZadPoints = calcZadPoints;
const EXTRA_BADGES = [
  { id:'saher',   label:'فجر العشر',        cond: s => s.streak >= 5 },
  { id:'sabiq',   label:'السابق',            cond: s => Object.values(s.arafah?.milestones||{}).filter(Boolean).length >= 5 },
  { id:'lisan',   label:'لسان ذاكر',        cond: s => s.takbeer?.total >= 1000 },
  { id:'khatim2', label:'الراسخون',          cond: s => s.mushaf?.juz >= 15 },
  { id:'wasil',   label:'الواصلون',          cond: s => (s.charityDone?.length||0) >= 5 },
];
EXTRA_BADGES.forEach(b => {
  if (!BADGE_DEFS.find(x => x.id === b.id)) BADGE_DEFS.push(b);
});
function recordDailyProgress() {
  if (!STATE.history) STATE.history = {};
  const worshipKeys = (window.ZadSpecial ? window.ZadSpecial.required(['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam','morning_dhikr','evening_dhikr','takbeer_100','tawbah']) : ['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam','morning_dhikr','evening_dhikr','takbeer_100','tawbah']);
  const done = worshipKeys.filter(k => STATE.worship[k]).length;
  const pct  = Math.round((done / (worshipKeys.length || 1)) * 100);
  const { points } = calcZadPoints();
  STATE.history[todayStr()] = {
    pct, done, of: worshipKeys.length,
    fastToday: !!STATE.worship.fasting,
    zad:       points,
    fasting:   Object.values(STATE.fasting || {}).filter(Boolean).length,
    takbeer:   STATE.takbeer?.total || 0,
    juz:       STATE.mushaf?.juz || 0,
    badges:    STATE.badges.length,
    dhulHijja: getDhulHijjahDay() || 0,
    ts:        Date.now()
  };
  saveState();
}
window.recordDailyProgress = recordDailyProgress;
function generateInsights() {
  const strength = [], improve = [];
  const streak   = STATE.streak || 0;
  const total    = STATE.takbeer?.total || 0;
  const juz      = STATE.mushaf?.juz || 0;
  const fasting  = Object.values(STATE.fasting||{}).filter(Boolean).length;
  const worship  = STATE.worship || {};
  if (streak >= 5)      strength.push(`🔥 شريط ${streak} أيام متتالية — استمر`);
  if (total >= 500)     strength.push('📿 مداومتك على التكبير رائعة');
  if (worship.qiyam)    strength.push('🌙 قيام الليل في عشر ذي الحجة يعدل ليلة القدر');
  if (juz >= 5)         strength.push(`📖 قرأت ${juz} أجزاء — ما شاء الله`);
  if (fasting >= 3)     strength.push(`🌙 صمت ${fasting} أيام — "الصيام لي وأنا أجزي به"`);
  if (!worship.qiyam)                improve.push('🌙 قيام الليل لم يُسجل — استثمره الليلة');
  if (total < 100)                   improve.push('📿 التكبير قليل — أكثر منه في كل لحظة');
  if (juz < 3)                       improve.push('📖 تقدم القراءة بطيء — ابدأ بنصف جزء يومياً');
  if (fasting < 2)                   improve.push('🌙 الصيام فرصتك في العشر — لا تفوّتها');
  if (!worship.morning_dhikr)        improve.push('🌅 أذكار الصباح لم تُسجل اليوم');
  const { points, multiplier } = calcZadPoints();
  return { strength, improve, points, multiplier, streak };
}
window.generateInsights = generateInsights;
function triggerConfetti() {
  const colors = ['#c9a14a','#4dd866','#ffe54d','#ffffff','#5aabff','#ff6b85'];
  for (let i = 0; i < 60; i++) {
    const el = document.createElement('div');
    const color = colors[Math.floor(Math.random() * colors.length)];
    const size  = 5 + Math.random() * 9;
    const isPill = Math.random() > 0.6;
    el.style.cssText = `position:fixed;top:-12px;left:${Math.random()*100}%;
      width:${size}px;height:${isPill?size*2:size}px;
      background:${color};border-radius:${isPill?'3px':'50%'};
      animation:confettiFall ${1.8+Math.random()*2}s ease-out forwards;
      z-index:9998;transform:rotate(${Math.random()*360}deg);
      animation-delay:${Math.random()*0.5}s;`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }
}
window.triggerConfetti = triggerConfetti;
function checkDailyComplete() {
  const keys = (window.ZadSpecial ? window.ZadSpecial.required(['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam','morning_dhikr','evening_dhikr','takbeer_100','tawbah']) : ['fajr','zuhr','asr','maghrib','isha','rawatib','duha','qiyam','morning_dhikr','evening_dhikr','takbeer_100','tawbah']);
  if (keys.every(k => STATE.worship[k]) && STATE._confettiDay !== todayStr()) {
    STATE._confettiDay = todayStr();   /* مرة كل يوم — كان مرة في العمر */
    delete STATE._confettiFired;
    saveState();
    setTimeout(() => {
      triggerConfetti();
      showToast('🎉 ما شاء الله! أتممت الورد اليومي كاملاً');
    }, 400);
  }
}
window.checkDailyComplete = checkDailyComplete;
const DHIKR_LIST = [
  {
    id:'subhan',
    arabic:'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ',
    label:'سبحان الله', sub:'سبحان الله وبحمده',
    target:33, sessions:0,
    color:'#5aabff', bg:'rgba(90,171,255,.12)'
  },
  {
    id:'hamd',
    arabic:'الْحَمْدُ لِلَّهِ',
    label:'الحمد لله', sub:'الحمد لله رب العالمين',
    target:33, sessions:0,
    color:'#4dd866', bg:'rgba(77,216,102,.12)'
  },
  {
    id:'tahlil',
    arabic:'لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ',
    label:'لا إله إلا الله', sub:'كلمة التوحيد',
    target:33, sessions:0,
    color:'#e6c97a', bg:'rgba(230,201,122,.15)'
  },
  {
    id:'takbir_s',
    arabic:'اللَّهُ أَكْبَرُ',
    label:'الله أكبر', sub:'التكبير المطلق',
    target:33, sessions:0,
    color:'#ffba3b', bg:'rgba(255,186,59,.12)'
  },
  {
    id:'hawqala',
    arabic:'لَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللَّهِ الْعَلِيِّ الْعَظِيمِ',
    label:'الحوقلة', sub:'كنز من كنوز الجنة',
    target:100, sessions:0,
    color:'#7de5ff', bg:'rgba(125,229,255,.12)'
  },
  {
    id:'istigfar_s',
    arabic:'أَسْتَغْفِرُ اللَّهَ الْعَظِيمَ وَأَتُوبُ إِلَيْهِ',
    label:'أستغفر الله', sub:'الاستغفار',
    target:100, sessions:0,
    color:'#d47dff', bg:'rgba(212,125,255,.12)'
  },
  {
    id:'salawat',
    arabic:'اللَّهُمَّ صَلِّ وَسَلِّمْ عَلَى سَيِّدِنَا مُحَمَّدٍ',
    label:'الصلاة على النبي ﷺ', sub:'أفضل ما يقوله المسلم',
    target:100, sessions:0,
    color:'#ff6b85', bg:'rgba(255,107,133,.12)'
  },
];
function initTasbih() {
  const cardsWrap = document.getElementById('tasbih-cards');
  if (!cardsWrap) return;
  if (!STATE.tasbih) STATE.tasbih = { active:'subhan', subhan:0, hamd:0, tahlil:0, takbir_s:0, hawqala:0, istigfar_s:0, salawat:0, sessions:{} };
  DHIKR_LIST.forEach(d => {
    if (!STATE.tasbih[d.id]) STATE.tasbih[d.id] = 0;
    const card = document.createElement('div');
    card.className = 'dhikr-card' + (STATE.tasbih.active === d.id ? ' active' : '');
    card.id = 'dc-' + d.id;
    card.style.setProperty('--dc-color', d.color);
    card.style.setProperty('--dc-bg', d.bg);
    const cnt   = STATE.tasbih[d.id] || 0;
    const pct   = Math.min(Math.round((cnt / d.target) * 100), 100);
    const laps  = Math.floor(cnt / d.target);
    card.innerHTML = `
      <div class="dc-arabic">${d.arabic}</div>
      <div class="dc-sub-lbl">${d.sub || ''}</div>
      <div class="dc-meta">
        <span class="dc-count" id="dcnt-${d.id}">${cnt}</span>
        <span class="dc-sep"> / </span>
        <span class="dc-target">${d.target}</span>
        <span class="dc-unit">مرة</span>
      </div>
      <div class="dc-prog"><span style="width:${pct}%"></span></div>
      ${laps > 0 ? `<div class="dc-laps" id="dlaps-${d.id}">✅ ×${laps}</div>` : `<div class="dc-laps" id="dlaps-${d.id}" style="opacity:0">×0</div>`}`;
    card.addEventListener('click', () => selectDhikr(d.id));
    cardsWrap.appendChild(card);
  });
  renderActiveDhikr();
  const ring = document.getElementById('ts-ring');
  if (ring) {
    /* P0-Q1: كان addEventListener (تراكمي) على عنصر لا يُدمَّر عند «إعادة الكل»
       — فكل ضغطة تصفير كانت تُراكِم مستمعًا، وتصير النقرة الواحدة n+1 زيادة
       (مُثبَت: 6 زيادات بعد 5 إعادات) وتُحفَظ في zad_v2. الخصيصة استبدالية. */
    ring.onclick = () => window.countTasbih();
    ring.setAttribute('tabindex', '0');
    ring.onkeydown = e => { if(e.key===' '||e.key==='Enter'){e.preventDefault();window.countTasbih();} };
  }
  const resetBtn = document.getElementById('ts-reset');
  if (resetBtn) resetBtn.onclick = resetCurrentDhikr;
  const resetAll = document.getElementById('ts-reset-all');
  if (resetAll) resetAll.onclick = () => {
    if (confirm('إعادة تعيين جميع الأذكار؟')) {
      DHIKR_LIST.forEach(d => { STATE.tasbih[d.id] = 0; });
      STATE.tasbih.sessions = {};
      saveState();
      const wrap = document.getElementById('tasbih-cards');
      if (wrap) { wrap.innerHTML = ''; initTasbih(); }
      renderActiveDhikr();
      /* P2-Q12: كانت بلاطات الإحصاءات تُعاد رسمها فقط عند النقرة التالية
         (عبر رقعة countTasbih في takbeer.html) ⇒ تبقى تعرض أرقام ما قبل التصفير. */
      if (typeof window.updateAllStats === 'function') window.updateAllStats();
      showToast('🔄 تمت إعادة تعيين الأذكار');
    }
  };
}
window.initTasbih = initTasbih;
function selectDhikr(id) {
  STATE.tasbih.active = id;
  saveState();
  document.querySelectorAll('.dhikr-card').forEach(c => c.classList.remove('active'));
  const card = document.getElementById('dc-' + id);
  if (card) card.classList.add('active');
  renderActiveDhikr();
}
window.selectDhikr = selectDhikr;
function renderActiveDhikr() {
  const id   = STATE.tasbih.active || 'subhan';
  const def  = DHIKR_LIST.find(d => d.id === id) || DHIKR_LIST[0];
  const cnt  = STATE.tasbih[id] || 0;
  const pct  = Math.min(Math.round((cnt / def.target) * 100), 100);
  const circlePct = Math.min((cnt % def.target) / def.target, 1); 
  const textEl = document.getElementById('ts-text');
  const cntEl  = document.getElementById('ts-count');
  const subEl  = document.getElementById('ts-sub');
  const lapEl  = document.getElementById('ts-laps');
  if (textEl) { textEl.textContent = def.arabic; textEl.style.color = def.color; }
  if (cntEl)  { cntEl.textContent  = cnt % def.target || (cnt > 0 && cnt % def.target === 0 ? def.target : 0); }
  if (subEl)  subEl.textContent    = def.label + ' — كل ' + def.target;
  if (lapEl) {
    const laps = Math.floor(cnt / def.target);
    lapEl.textContent  = laps > 0 ? `× ${laps} دورة مكتملة` : '';
    lapEl.style.display = laps > 0 ? 'block' : 'none';
  }
  const svgRing = document.getElementById('ts-ring-progress');
  if (svgRing) {
    const R = 80, C = 2 * Math.PI * R;
    svgRing.style.stroke = def.color;
    svgRing.style.strokeDasharray = C;
    svgRing.style.strokeDashoffset = C - C * circlePct;
  }
  const ringBg = document.getElementById('ts-ring-bg');
  if (ringBg) ringBg.style.stroke = def.bg;
}
window.renderActiveDhikr = renderActiveDhikr;
function countTasbih() {
  const id  = STATE.tasbih.active || 'subhan';
  const def = DHIKR_LIST.find(d => d.id === id) || DHIKR_LIST[0];
  STATE.tasbih[id] = (STATE.tasbih[id] || 0) + 1;
  const cnt = STATE.tasbih[id];
  if (navigator.vibrate) navigator.vibrate(18);
  if (id === 'takbir_s') {
    addTakbeerCount();
  }
  saveState();
  const cntEl = document.getElementById('ts-count');
  if (cntEl) { cntEl.classList.remove('bump'); requestAnimationFrame(() => { cntEl.classList.add('bump'); setTimeout(()=>cntEl.classList.remove('bump'),180); }); }
  const cardCnt = document.getElementById('dcnt-' + id);
  if (cardCnt) cardCnt.textContent = cnt;
  const laps = Math.floor(cnt / def.target);
  const lapCard = document.getElementById('dlaps-' + id);
  if (lapCard) { lapCard.textContent = `×${laps}`; lapCard.style.opacity = laps > 0 ? '1' : '0'; }
  const card = document.getElementById('dc-' + id);
  const cardProg = card?.querySelector('.dc-prog span');
  if (cardProg) cardProg.style.width = Math.min(Math.round(((cnt % def.target || (cnt%def.target===0&&cnt>0?def.target:0)) / def.target) * 100), 100) + '%';
  if (cnt === def.target) {
    if (!STATE.tasbih.sessions) STATE.tasbih.sessions = {};
    STATE.tasbih.sessions[id] = (STATE.tasbih.sessions[id] || 0) + 1;
    saveState();
    if (navigator.vibrate) navigator.vibrate([50,30,50]);
    showToast(`✅ ${def.label} — دورة مكتملة! (×${STATE.tasbih.sessions[id]})`);
    checkBadges();
  } else if (cnt % def.target === 0 && cnt > 0) {
    if (!STATE.tasbih.sessions) STATE.tasbih.sessions = {};
    STATE.tasbih.sessions[id] = (STATE.tasbih.sessions[id] || 0) + 1;
    saveState();
    if (navigator.vibrate) navigator.vibrate([50,30,50]);
    showToast(`🔄 ${def.label} — دورة ${STATE.tasbih.sessions[id]} مكتملة!`);
  }
  renderActiveDhikr();
  updateDashStats();
}
window.countTasbih = countTasbih;
function resetCurrentDhikr() {
  const id = STATE.tasbih.active || 'subhan';
  STATE.tasbih[id] = 0;
  saveState();
  const card = document.getElementById('dc-' + id);
  const cardCnt  = document.getElementById('dcnt-' + id);
  const cardProg = card?.querySelector('.dc-prog span');
  if (cardCnt)  cardCnt.textContent = 0;
  if (cardProg) cardProg.style.width = '0%';
  renderActiveDhikr();
  showToast('🔄 تمت إعادة التعيين');
}
window.resetCurrentDhikr = resetCurrentDhikr;
/* ══════════════════════════════════════════════════════════
   9-DAY CONTENT PLAN — خطة المحتوى اليومي
   ══════════════════════════════════════════════════════════ */
const DAY_CONTENT = {
  1: {
    title: 'بداية الرحلة والنية الصادقة',
    message: 'بدأت أفضل أيام الدنيا.. استقبلها بقلب تائب ونية صادقة',
    hadith: 'ما من أيامٍ العمل الصالح فيهن أحب إلى الله من هذه الأيام العشر',
    source: 'رواه البخاري',
    task: 'ضبط جدول العبادات وتحديد خطة ختم القرآن',
    taskUrl: 'barnamaj.html',
    icon: '🌱', color: '#2a7a5f',
    notif: 'هل نويت صيام غد؟ الصيام عبادة اختص الله بها نفسه',
  },
  2: {
    title: 'إحياء سنة التكبير',
    message: 'زيّن يومك بذكر الله.. أحيِ سنة التكبير في بيتك وعملك',
    hadith: 'وَيَذْكُرُوا اسْمَ اللَّهِ فِي أَيَّامٍ مَعْلُومَاتٍ',
    source: 'سورة الحج — 28',
    task: 'الوصول إلى أول 100 تكبيرة اليوم',
    taskUrl: 'takbeer.html',
    icon: '📿', color: '#c9a14a',
    notif: 'الله أكبر، الله أكبر.. لا تنسَ التكبير المطلق طوال اليوم',
  },
  3: {
    title: 'جواهر القرآن والتدبر',
    message: 'نور قلبك بآيات الله.. عِش مع معاني سورة الحج',
    hadith: 'أَفَلَا يَتَدَبَّرُونَ الْقُرْآنَ أَمْ عَلَىٰ قُلُوبٍ أَقْفَالُهَا',
    source: 'سورة محمد — 24',
    task: 'قراءة وردك اليومي مع تدوين ملاحظة تأملية واحدة',
    taskUrl: 'mushaf.html',
    icon: '📖', color: '#1a5d47',
    notif: '10 دقائق من القرآن قد تغير مجرى يومك بالكامل',
  },
  4: {
    title: 'محطة الاستغفار والتوبة',
    message: 'طهّر صحيفتك.. التوبة مفتاح القبول في مواسم الفضل',
    hadith: 'وَتُوبُوا إِلَى اللَّهِ جَمِيعًا أَيُّهَا الْمُؤْمِنُونَ لَعَلَّكُمْ تُفْلِحُونَ',
    source: 'سورة النور — 31',
    task: 'تخصيص وقت السحر لـ 100 استغفار ودعاء',
    taskUrl: 'adhkar.html',
    icon: '🌠', color: '#5856d6',
    notif: 'وقت التنزل الإلهي.. استثمر دقائق السحر في طلب المغفرة',
  },
  5: {
    title: 'صدقة العشر وبر الأثر',
    message: 'مالك لا ينقص بالصدقة.. اجعل لك أثراً في حياة محتاج',
    hadith: 'كل امرئٍ في ظل صدقته حتى يُقضى بين الناس',
    source: 'رواه أحمد وصحَّحه الألباني',
    task: 'إخراج صدقة اليوم — ولو بإطعام طعام',
    taskUrl: 'sadaqah.html',
    icon: '💚', color: '#34c759',
    notif: 'صدقة بسيطة اليوم قد تكون حجابك من النار غداً',
  },
  6: {
    title: 'صلة الرحم والكلمة الطيبة',
    message: 'بادر بالوصل.. خير الناس من يبدأ بالسلام',
    hadith: 'مَن كان يؤمن بالله واليوم الآخر فليصل رحمه',
    source: 'متفق عليه',
    task: 'اتصال أو رسالة لأحد الأقارب الذين بعُد التواصل معهم',
    taskUrl: 'sadaqah.html',
    icon: '❤️', color: '#ff2d55',
    notif: 'رسالة تهنئة بالعيد لأهلك تدخل السرور على قلوبهم',
  },
  7: {
    title: 'نوافل العبادات والقربات',
    message: 'تقرب إلى الله بما يحب.. السجود يرفعك درجات',
    hadith: 'وما يزال عبدي يتقرب إليّ بالنوافل حتى أحبه',
    source: 'رواه البخاري',
    task: 'المحافظة على ركعتي الضحى والسنن الرواتب كاملة',
    taskUrl: 'barnamaj.html',
    icon: '🌤️', color: '#ff9500',
    notif: 'صلاة الضحى هي صلاة الأوابين.. لا تفرط في أجرها اليوم',
  },
  8: {
    title: 'يوم التروية — التحضير للقمة',
    message: 'ارتوِ بالطاعة.. غداً هو اليوم الموعود — يوم عرفة',
    hadith: 'صِيَامُ يَوْمِ عَرَفَةَ يُكَفِّرُ السَّنَةَ الَّتِي قَبْلَهُ وَالسَّنَةَ الَّتِي بَعْدَهُ',
    source: 'رواه مسلم',
    task: 'قراءة دليل يوم عرفة وتجهيز قائمة أدعيتك الشخصية',
    taskUrl: 'arafah.html',
    icon: '🌄', color: '#ff9500',
    notif: 'استعد لغد.. صيام يوم عرفة يكفر سنتين من الخطايا',
  },
  9: {
    title: 'يوم عرفة — يوم الجائزة الكبرى',
    message: 'اليوم هو ربيع القلوب.. لا تغيبنّ عن موكب الذاكرين',
    hadith: 'خَيْرُ الدُّعَاءِ دُعَاءُ يَوْمِ عَرَفَةَ',
    source: 'رواه الترمذي وحسَّنه',
    task: 'تفعيل المسار الزمني التفاعلي من الفجر حتى المغرب',
    taskUrl: 'arafah.html',
    icon: '⭐', color: '#c9a14a',
    notif: 'بدأت الساعات الذهبية.. ألحّ في الدعاء — اللهم اعتق رقابنا من النار',
  },
};
window.DAY_CONTENT = DAY_CONTENT;

/* ── Render Daily Content Card ─────────────────────────── */
function renderDailyContentCard() {
  const container = document.getElementById('daily-content-card');
  if (!container) return;
  const day = getDhulHijjahDay ? getDhulHijjahDay() : null;
  if (!day || day < 1 || day > 9) { container.style.display='none'; return; }
  const d = DAY_CONTENT[day];
  if (!d) return;
  container.innerHTML = `
    <div class="dc-day-badge" style="background:${d.color}20;border-color:${d.color}40;color:${d.color}">
      ${d.icon} اليوم ${['','الأول','الثاني','الثالث','الرابع','الخامس','السادس','السابع','الثامن','التاسع'][day]}
    </div>
    <div class="dc-day-title">${d.title}</div>
    <div class="dc-day-msg">${d.message}</div>
    <div class="dc-day-hadith">
      <div class="dc-hadith-text">«${d.hadith}»</div>
      <div class="dc-hadith-src">${d.source}</div>
    </div>
    <a href="${d.taskUrl}" class="dc-day-task-btn">
      <span>📌 مهمة اليوم</span>
      <span class="dc-task-text">${d.task}</span>
      <span>←</span>
    </a>`;
  container.style.display = 'block';
}
window.renderDailyContentCard = renderDailyContentCard;

/* ══════════════════════════════════════════════════════════
   VARIED SUCCESS MESSAGES — رسائل النجاح المتنوعة
   ══════════════════════════════════════════════════════════ */
const SUCCESS_MSGS = {
  fajr:          ['تقبل الله.. صلاتك نورٌ في الدنيا والآخرة 🌅','نوّرت يومك بالفجر — بارك الله فيك','صليت الفجر في وقته — وعدك الله بالنور التام 🌟','أحسنت — فجرك سيشهد لك يوم لا ينفع مال ولا بنون'],
  zuhr:          ['تقبل الله صلاتك.. والصلاة عماد الدين 🕌','أديت حق ربك — جزاك الله خيراً','الصلاة خير موضوع — تقبل الله منك ✅','لقد وقفت بين يدي الله — أعظم بهذا المقام'],
  asr:           ['تقبل الله صلاة العصر.. وهي الصلاة الوسطى ⭐','أحسنت — الملائكة تشهد صلاة العصر وتسجلها','حافظت على الصلاة الوسطى — بشرى لك 🌟','بارك الله فيك وفي طاعتك'],
  maghrib:       ['تقبل الله — المغرب وقت إجابة الدعاء 🌇','أحسنت يا صاحب الطاعة — بارك الله فيك','صليت وقت يُرفع فيه الدعاء — ادعُ الله بما شئت','تقبل الله منك — الصلاة نور ✨'],
  isha:          ['تقبل الله العشاء — من صلاها في جماعة فله نصف الليل','أنهيت نصف الليل في طاعة الله — هنيئاً لك 🌙','بارك الله فيك — إخلاص في العشاء نور في القلب','تقبل الله — ومن حافظ على الجماعة كُتب له ربع الدين'],
  qiyam:         ['ما شاء الله! قيام الليل في عشر ذي الحجة يعدل ليلة القدر 🌙','نهضت حين نام الناس — شرّفك الله بهذه القربة','زرعت الآن في جنتك.. دمت على هذه النعمة ⭐','هنيئاً لك — السُّهد في طاعة الله يُبدَّل بالأنس يوم القيامة'],
  takbeer:       ['زَرعتَ الآن نخلة في الجنة.. لسانك رطب بذكر الله 📿','الله أكبر — كلمة تملأ الميزان وتفرح الملائكة','هنيئاً لك — التكبير شعيرة هذه الأيام المباركة','بارك الله في لسانك الذاكر — ولا تنقطع عن التكبير ✨'],
  morning_dhikr: ['أذكار الصباح كالحصن المنيع — حصّنت يومك 🌅','بارك الله في صباحك — اللهم ما أصبح بي من نعمة فمنك','ما شاء الله — محمي من شر هذا اليوم بإذن الله','هنيئاً لك — أذكار الصباح تفتح أبواب البركة ✨'],
  evening_dhikr: ['حصّنت مساءك بذكر الله — لا تُوطأ 🌙','بارك الله في مسائك — اللهم ما أمسى بي من نعمة فمنك','ما شاء الله — أتممت حراسة يومك بالذكر','مساؤك محاط بالحفظ — استمر على هذه العادة ✨'],
  fasting:       ['بُورك لك في صيامك — الله يتولى مكافأتك 🌙','تقبل الله صيامك — الصيام لله وهو يجزي به','ما أعظم أجر الصائم — هنيئاً لك هذه القربة ⭐','الصيام جنة — نسأل الله أن يكتبك من الصائمين في المواسم'],
  default:       ['✅ تم التسجيل — بارك الله فيك','أحسنت — كل عمل صالح في العشر محبوب إلى الله','جزاك الله خيراً — ما يخفى على الناس لا يخفى على الله','تقبل الله منك — اللهم اجعل أعمالنا في ميزان حسناتنا ✨'],
};

function getSuccessMsg(key) {
  const msgs = SUCCESS_MSGS[key] || SUCCESS_MSGS.default;
  return msgs[Math.floor(Math.random() * msgs.length)];
}
window.getSuccessMsg = getSuccessMsg;




/* ══ Video Enhanced Functions ═══════════════════════════ */
function toggleFullSummary(btn) {
  btn.classList.toggle('open');
  const summary = btn.nextElementSibling;
  if (summary && summary.classList.contains('vid-full-summary')) {
    summary.classList.toggle('open');
    summary.style.maxHeight = summary.classList.contains('open') ? '2000px' : '0';
  }
}

function saveVidNote(vidId) {
  if (!STATE.vidNotes) STATE.vidNotes = {};
  const currentNote = STATE.vidNotes[vidId] || '';
  const newNote = prompt('✍️ اكتب ملاحظتك على هذا الفيديو:', currentNote);
  if (newNote !== null) {
    if (newNote.trim()) {
      STATE.vidNotes[vidId] = newNote.trim();
      showToast('💾 تم حفظ ملاحظتك');
    } else {
      delete STATE.vidNotes[vidId];
      showToast('🗑️ تم حذف الملاحظة');
    }
    saveState();
  }
}

async function copyVidSummary(vidId) {
  const vidCard = document.querySelector(`[onclick*="${vidId}"]`)?.closest('.vid-card');
  if (!vidCard) return;
  const title   = vidCard.querySelector('.vid-title')?.textContent || '';
  const speaker = vidCard.querySelector('.speaker-name')?.textContent || '';
  const desc    = vidCard.querySelector('.vid-desc')?.textContent || '';
  const text    = `🎬 ${title}\n👤 ${speaker}\n\n📝 ${desc}\n\n🔗 https://youtu.be/${vidId}`;
  try {
    await navigator.clipboard.writeText(text);
    showToast('📋 تم نسخ الملخص للحافظة');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
    showToast('📋 تم نسخ الملخص');
  }
}

function addToFavorites(vidId) {
  if (!STATE.vidFavorites) STATE.vidFavorites = [];
  const idx = STATE.vidFavorites.indexOf(vidId);
  const btn = event?.target?.closest('.vid-action-btn');
  if (idx === -1) {
    STATE.vidFavorites.push(vidId);
    if (btn) { btn.classList.add('favorited'); btn.innerHTML = '❤️ مضافة'; }
    showToast('❤️ تمت الإضافة للمفضلة');
  } else {
    STATE.vidFavorites.splice(idx, 1);
    if (btn) { btn.classList.remove('favorited'); btn.innerHTML = '❤️ مفضلة'; }
    showToast('🗑️ تمت الإزالة من المفضلة');
  }
  saveState();
}
window.toggleFullSummary = toggleFullSummary;
window.saveVidNote       = saveVidNote;
window.copyVidSummary    = copyVidSummary;
window.addToFavorites    = addToFavorites;

/* ══════════════════════════════════════════════════════════
   CLICK SOUND — صوت النقر
   ══════════════════════════════════════════════════════════ */
let _audioCtx = null;
function playClickSound() {
  if (STATE.theme && !localStorage.getItem('zad_sound_on')) return; /* default off */
  try {
    if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const o = _audioCtx.createOscillator();
    const g = _audioCtx.createGain();
    o.connect(g); g.connect(_audioCtx.destination);
    o.frequency.setValueAtTime(880, _audioCtx.currentTime);
    o.frequency.exponentialRampToValueAtTime(440, _audioCtx.currentTime + 0.08);
    g.gain.setValueAtTime(0.12, _audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, _audioCtx.currentTime + 0.12);
    o.start(); o.stop(_audioCtx.currentTime + 0.12);
  } catch(e) {}
}
window.playClickSound = playClickSound;

/* ── Hook sound to checklist — called from main DOMContentLoaded ── */
function initSoundHooks() {
  document.querySelectorAll('.check[data-key]').forEach(el => {
    el.addEventListener('click', () => { if (el.classList.contains('done')) playClickSound(); });
  });
  renderDailyContentCard();
}
/* ════ Scroll-to-top button ══════════════════════════════════ */
function initScrollTopBtn() {
  /* Create button */
  const btn = document.createElement('button');
  btn.className = 'scroll-top-btn';
  btn.innerHTML = '↑';
  btn.title = 'العودة لأعلى';
  btn.setAttribute('aria-label', 'العودة لأعلى الصفحة');
  document.body.appendChild(btn);

  btn.addEventListener('click', () => {
    /* Try .main scroll first, fallback to window */
    const main = document.querySelector('.main');
    if (main && main.scrollHeight > main.clientHeight) {
      main.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  /* Show after scrolling 200px */
  function onScroll() {
    const main = document.querySelector('.main');
    const scrolled = main ? main.scrollTop : window.scrollY;
    btn.classList.toggle('show', scrolled > 200);
  }

  const main = document.querySelector('.main');
  if (main) main.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });
}

/* ════ Notification Dropdown (global — all pages) ══════════ */
const _NOTIF_KEY = 'zad_notifications';

function _getNotifs() {
  try { return JSON.parse(localStorage.getItem(_NOTIF_KEY) || '[]'); } catch(e) { return []; }
}
function _saveNotifs(list) {
  localStorage.setItem(_NOTIF_KEY, JSON.stringify(list.slice(0, 30)));
}
function addNotif(ico, title, sub) {
  const list = _getNotifs();
  list.unshift({ id: Date.now(), ico, title, sub, read: false,
    time: new Date().toLocaleTimeString('ar', {hour:'2-digit', minute:'2-digit'}) });
  _saveNotifs(list);
  _renderNotifBadge();
}
window.addNotif = addNotif;

function _renderNotifBadge() {
  const dot = document.getElementById('notif-dot');
  const unread = _getNotifs().filter(n => !n.read).length;
  if (dot) dot.className = 'notif-dot' + (unread > 0 ? ' show' : '');
}

function toggleNotifDropdown() {
  let drop = document.getElementById('notif-dropdown');
  if (!drop) return;

  const isOpen = drop.classList.contains('open');
  if (isOpen) { closeNotifDropdown(); return; }

  /* Render content */
  const list = _getNotifs();
  _saveNotifs(list.map(n => ({...n, read: true})));
  _renderNotifBadge();

  if (!list.length) {
    drop.innerHTML = `
      <div class="nd-header"><span>🔔 الإشعارات</span></div>
      <div class="nd-empty">لا توجد إشعارات</div>
      <div class="nd-footer"><button class="primary" onclick="enablePushNotifications()">🔔 تفعيل التنبيهات</button></div>`;
  } else {
    drop.innerHTML = `
      <div class="nd-header">
        <span>🔔 الإشعارات</span>
        <button class="nd-clear" onclick="event.stopPropagation();_saveNotifs([]);toggleNotifDropdown();_renderNotifBadge()">مسح الكل</button>
      </div>
      ${list.map(n => `
        <div class="nd-item">
          <div class="nd-ico">${n.ico}</div>
          <div class="nd-body">
            <div class="nd-title">${n.title}</div>
            <div class="nd-sub">${n.sub || ''}</div>
            <div class="nd-time">${n.time}</div>
          </div>
        </div>`).join('')}
      <div class="nd-footer">
        <button onclick="closeNotifDropdown()">إغلاق</button>
        <button class="primary" onclick="enablePushNotifications()">🔔 تفعيل</button>
      </div>`;
  }

  drop.classList.add('open');
  drop.setAttribute('role', 'dialog');
  drop.setAttribute('aria-label', 'الإشعارات');
  drop.tabIndex = -1;
  const bell = document.querySelector('.notif-btn');
  bell?.setAttribute('aria-expanded', 'true');
  drop.focus({ preventScroll: true });
  /* الخروج بـ Tab يغلق اللوحة */
  drop.onfocusout = e => { if (e.relatedTarget && !drop.contains(e.relatedTarget) && e.relatedTarget !== bell) closeNotifDropdown(); };
  drop.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); closeNotifDropdown(); } };
  setTimeout(() => document.addEventListener('click', _closeNotifOutside), 10);
}
window.toggleNotifDropdown = toggleNotifDropdown;

function _closeNotifOutside(e) {
  const wrap = document.querySelector('.notif-wrap');
  if (wrap && !wrap.contains(e.target)) closeNotifDropdown();
}
function closeNotifDropdown() {
  document.removeEventListener('click', _closeNotifOutside);
  const drop = document.getElementById('notif-dropdown');
  if (!drop) return;
  const bell = document.querySelector('.notif-btn');
  bell?.setAttribute('aria-expanded', 'false');
  if (drop.contains(document.activeElement)) bell?.focus({ preventScroll: true });
  drop.classList.remove('open');
}
window.closeNotifDropdown = closeNotifDropdown;
window.showNotifPanel = toggleNotifDropdown;

async function enablePushNotifications() {
  closeNotifDropdown();
  if (!('Notification' in window)) { addNotif('⚠️','غير مدعوم','هذا المتصفح لا يدعم الإشعارات'); return; }
  if (Notification.permission === 'granted') {
    addNotif('✅','مفعّلة','الإشعارات مفعّلة بالفعل');
    if (typeof scheduleReminders === 'function') scheduleReminders();
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    addNotif('✅','تم تفعيل الإشعارات','ستصلك تذكيرات بالورد والأذكار والمواعيد');
    if (typeof scheduleReminders === 'function') scheduleReminders();
  } else {
    addNotif('❌','تم رفض الإشعارات','يمكنك تفعيلها من إعدادات المتصفح');
  }
}
window.enablePushNotifications = enablePushNotifications;

/* ════ Content Architecture Enhancement ═════════════════════
   Auto-applies: reading progress, skimmable headings styling,
   summary block detection
   ════════════════════════════════════════════════════════════ */
function initContentArchitecture() {
  /* 1. Reading progress bar — inject if not present */
  if (!document.getElementById('rpb')) {
    const bar = document.createElement('div');
    bar.className = 'reading-progress-bar';
    bar.innerHTML = '<div class="reading-progress-fill" id="rpb"></div>';
    document.body.prepend(bar);
    const fill = document.getElementById('rpb');
    function updateProgress() {
      const h = document.documentElement;
      const pct = h.scrollHeight <= h.clientHeight ? 100
        : (window.scrollY / (h.scrollHeight - h.clientHeight)) * 100;
      if (fill) fill.style.width = Math.min(100, pct) + '%';
    }
    window.addEventListener('scroll', updateProgress, {passive:true});
    updateProgress();
  }

  /* Drop Cap: disabled — causes layout flash */

  /* 3. Upgrade section-title to outcome-heading style if not already done */
  document.querySelectorAll('.section-title').forEach(el => {
    if (!el.querySelector('.outcome-heading') && !el.dataset.enhanced) {
      el.dataset.enhanced = '1';
      /* Subtle animation on scroll into view */
      if ('IntersectionObserver' in window) {
        const obs = new IntersectionObserver((entries) => {
          entries.forEach(e => {
            if (e.isIntersecting) {
              e.target.style.opacity = '1';
              e.target.style.transform = 'translateX(0)';
              obs.unobserve(e.target);
            }
          });
        }, {threshold: 0.2});
        el.style.cssText += ';opacity:0;transform:translateX(8px);transition:opacity .4s,transform .4s';
        obs.observe(el);
      }
    }
  });
}
window.initContentArchitecture = initContentArchitecture;

/* ════════════════════════════════════════════════════════════
   PROFILE SYSTEM — Optional saved-profile personalization
   Stores: { name, type: 'adult'|'child', since }
   ════════════════════════════════════════════════════════════ */

const PROFILE_KEY = 'zad_profile';

function getProfile() {
  try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); }
  catch(e) { return null; }
}

/* ── Apply profile to UI ─────────────────────────────────── */
function applyProfile(profile) {
  if (!profile) return;
  document.body.setAttribute('data-profile', profile.type);

  /* Greeting in topbar center if greeting el exists */
  const greet = document.getElementById('profile-greeting');
  if (greet) {
    const hour = new Date().getHours();
    const timeGreet = hour < 12 ? 'صباح النور' : hour < 17 ? 'طاب نهارك' : 'مساء الخير';
    greet.textContent = `${timeGreet}، ${profile.name} 👋`;
  }

  /* Child mode: highlight kids nav links */
  if (profile.type === 'child') {
    document.querySelectorAll('a[href="kids.html"], a[href="ghars.html"]').forEach(a => {
      a.style.background = 'rgba(201,161,74,.1)';
      a.style.borderRadius = '10px';
      a.style.fontWeight = '800';
      a.style.color = 'var(--gold-dark)';
    });
  }

  /* Show profile chip in sidebar if it exists */
  const chip = document.getElementById('profile-chip');
  if (chip) {
    const ico = profile.type === 'child' ? '🧒' : '👤';
    chip.innerHTML = `
      <span style="font-size:16px">${ico}</span>
      <span style="flex:1;font-size:13px;font-weight:800;color:var(--ink)">${profile.name}</span>
    `;
    chip.style.display = 'flex';
  }
}

/* ── Add profile chip to sidebar ─────────────────────────── */
function injectProfileChip() {
  const sidebar = document.querySelector('.sidebar .brand');
  if (!sidebar || document.getElementById('profile-chip')) return;

  const chip = document.createElement('div');
  chip.id = 'profile-chip';
  chip.style.cssText = `
    display:none;align-items:center;gap:8px;
    background:var(--sand);border:1px solid var(--border);
    border-radius:10px;padding:8px 12px;margin-top:-4px;margin-bottom:4px;
    font-size:12px;font-weight:700;color:var(--ink);cursor:pointer;
  `;
  sidebar.parentNode.insertBefore(chip, sidebar.nextSibling);
}

/* ── Index child mode: inject kids shortcut ──────────────── */
function injectKidsShortcut(profile) {
  if (profile.type !== 'child') return;
  const main = document.querySelector('.main');
  if (!main || document.getElementById('kids-shortcut-bar')) return;

  /* Find topbar end to insert after */
  const topbar = main.querySelector('.topbar');
  if (!topbar) return;

  const bar = document.createElement('div');
  bar.id = 'kids-shortcut-bar';
  bar.style.cssText = 'margin-bottom:16px';
  bar.innerHTML = `
    <div style="background:linear-gradient(135deg,#1a5d47,#0e6b3f,#c9a14a);border-radius:18px;padding:16px;color:#fff;position:relative;overflow:hidden">
      <div style="position:absolute;top:-10px;left:-10px;font-size:80px;opacity:.1">🌟</div>
      <div style="font-size:13px;font-weight:800;margin-bottom:12px;position:relative;z-index:1">
        أهلاً ${profile.name}! 👋 ماذا تريد اليوم؟
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;position:relative;z-index:1">
        <a href="kids.html" style="background:rgba(255,255,255,.15);border:1.5px solid rgba(255,255,255,.25);border-radius:14px;padding:14px 12px;text-decoration:none;color:#fff;text-align:center;transition:all .2s;display:block">
          <div style="font-size:28px;margin-bottom:6px">🌟</div>
          <div style="font-size:12px;font-weight:800">ثُريّا</div>
          <div style="font-size:10px;opacity:.8;margin-top:2px">قصص وأنشطة</div>
        </a>
        <a href="ghars.html" style="background:rgba(255,255,255,.15);border:1.5px solid rgba(255,255,255,.25);border-radius:14px;padding:14px 12px;text-decoration:none;color:#fff;text-align:center;transition:all .2s;display:block">
          <div style="font-size:28px;margin-bottom:6px">🌱</div>
          <div style="font-size:12px;font-weight:800">غرس</div>
          <div style="font-size:10px;opacity:.8;margin-top:2px">الحج والعشر</div>
        </a>
      </div>
    </div>`;

  topbar.parentNode.insertBefore(bar, topbar.nextSibling);
}

/* ── Saved-profile CSS injection ────────────────────────── */
function injectProfileCSS() {
  if (document.getElementById('profile-css')) return;
  const style = document.createElement('style');
  style.id = 'profile-css';
  style.textContent = `
    /* Child mode: highlight kids links in sidebar */
    body[data-profile="child"] .sidebar a[href="kids.html"],
    body[data-profile="child"] .sidebar a[href="ghars.html"] {
      background: linear-gradient(135deg,rgba(201,161,74,.1),rgba(14,107,63,.06)) !important;
      border: 1px solid rgba(201,161,74,.25) !important;
      border-radius: 10px !important;
      font-weight: 800 !important;
    }
    body[data-profile="child"] .sidebar a[href="kids.html"] .ico,
    body[data-profile="child"] .sidebar a[href="ghars.html"] .ico {
      font-size: 18px;
    }
  `;
  document.head.appendChild(style);
}

/* ── Init (called from DOMContentLoaded) ─────────────────── */
function initProfileSystem() {
  // Guests enter directly: no welcome modal, forced setup, or storage writes.
  const profile = getProfile();
  if (!profile) return;

  injectProfileCSS();
  injectProfileChip();
  if (profile) {
    applyProfile(profile);
    /* If on index, inject kids shortcut if child */
    if (window.location.pathname.includes('index') || window.location.pathname === '/') {
      injectKidsShortcut(profile);
    }
  }
}
window.initProfileSystem = initProfileSystem;

/* Global scheduleReminders (called from app.js) delegates to settings scheduler if available */
const _origScheduleReminders = window.scheduleReminders;
window.scheduleReminders = function() {
  if (typeof scheduleAllReminders === 'function') scheduleAllReminders();
  else if (_origScheduleReminders) _origScheduleReminders();
};

/* ════ Clock Format — 12h / 24h ════════════════════════════
   Usage: formatPrayerTime('16:35') → '4:35 PM' or '16:35'
   ════════════════════════════════════════════════════════ */
const TIME_FORMAT_KEY = 'zad_clock';

function getClockFormat() {
  return localStorage.getItem(TIME_FORMAT_KEY) || '24';
}

function formatPrayerTime(time24) {
  if (!time24 || time24 === '--:--') return time24;
  const fmt = getClockFormat();
  if (fmt === '24') return time24.substring(0, 5);

  /* Convert to 12h */
  const [h, m] = time24.split(':').map(Number);
  const ampm  = h >= 12 ? 'م' : 'ص'; /* Arabic AM/PM */
  const h12   = h % 12 || 12;
  return `${h12}:${String(m).padStart(2,'0')} ${ampm}`;
}
window.formatPrayerTime = formatPrayerTime;

/* Re-render all visible prayer time elements */
/* P1-5أ: كتابة النص **فقط عند اختلافه**. كان applyClockFormat يكتب
   textContent بلا شرط، وكتابة textContent تُنتج طفرة childList دائمًا (حتى لو
   كان النص نفسه) — والمراقب في initClockFormat يرصد childList على .main ⇒
   حلقة إعادة رسم ذاتية لا تنتهي كل 200ms على كل صفحة، تُعاد فيها كتابة كل
   عناصر الوقت إلى ما لا نهاية. الشرط يُنهي الحلقة ويُبقي الرصد لما يُضاف
   ديناميكيًا. */
function _setTimeText(el, txt) {
  if (txt == null) return;
  if (el.textContent !== txt) el.textContent = txt;
}

function applyClockFormat() {
  /* Collect raw 24h times stored in data-time24 */
  document.querySelectorAll('[data-time24]').forEach(el => {
    _setTimeText(el, formatPrayerTime(el.getAttribute('data-time24')));
  });

  /* Also update any .pp-time elements that have a time value */
  document.querySelectorAll('.pp-time, .pc-time').forEach(el => {
    const raw = el.getAttribute('data-time24') || el.textContent.trim();
    if (/^\d{1,2}:\d{2}/.test(raw)) {
      if (!el.getAttribute('data-time24')) el.setAttribute('data-time24', raw);
      _setTimeText(el, formatPrayerTime(raw));
    }
  });

  /* Update next-prayer bar time */
  const npTime = document.getElementById('np-time');
  if (npTime) {
    const raw = npTime.getAttribute('data-time24') || npTime.textContent;
    if (raw && /^\d{1,2}:\d{2}/.test(raw)) {
      if (!npTime.getAttribute('data-time24')) npTime.setAttribute('data-time24', raw);
      _setTimeText(npTime, formatPrayerTime(raw));
    }
  }

  /* Update countdown time display labels */
  document.querySelectorAll('.hijri-time, .prayer-time-display').forEach(el => {
    const raw = el.getAttribute('data-time24');
    if (raw) _setTimeText(el, formatPrayerTime(raw));
  });
}
window.applyClockFormat = applyClockFormat;

/* Apply on load — merged into main DOMContentLoaded via initClockFormat() */
function initClockFormat() {
  applyClockFormat();
  /* FIX: Less aggressive observer — only childList, no characterData subtree watch */
  const obs = new MutationObserver(() => {
    clearTimeout(window._clockFmtTimer);
    window._clockFmtTimer = setTimeout(applyClockFormat, 200);
  });
  const main = document.querySelector('.main');
  if (main) obs.observe(main, { childList: true, subtree: true });
}
/* ── PWA Install FAB — يُحمّل عبر وسم <script> في كل صفحة (لا حاجة للتحميل التلقائي) ── */
