/* ═══════════════════════════════════════════════════════════════════════════
   زاد — core/state-manager.js
   ─────────────────────────────────────────────────────────────────────────
   State Management مركزي:
   - Versioned state (migration آمن عند التحديث)
   - Pub/Sub لتحديث الـ UI
   - يعمل بجانب app.js الحالي (مش بديل — مكمّل)
   ═══════════════════════════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════════════════════════
   ZadDay — ساعة التطبيق الواحدة
   ─────────────────────────────────────────────────────────────────────────
   كان كل ملف يحسب «اليوم» بنفسه من toISOString() أي بتوقيت جرينتش: يومُ القاهرة
   يبدأ 2–3 صباحًا، وفجرُ جاكرتا يُمحى السابعة صباحًا. هنا تعريف واحد:
   - اليوم: التاريخ المحلي للجهاز (يبدأ منتصف الليل).
   - فترة الأذكار: «الصباح» من الفجر إلى العصر، و«المساء» من العصر إلى فجر الغد.
   المواقيت تُحسب هنا بلا شبكة وبلا مكتبة (متزامنة، فتصلح قبل أول رسم للصفحة) من
   موقع المستخدم وطريقته المحفوظين. بلا موقع: 4:00 للفجر و15:00 للعصر.
   ═══════════════════════════════════════════════════════════════════════════ */
const ZadDay = (() => {
  'use strict';
  const pad = n => String(n).padStart(2, '0');
  const key = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const today = () => key(new Date());
  const parse = k => { const p = String(k).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  const add = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return key(d); };

  /* زاوية الفجر / العشاء لكل طريقة (العشاء الموجب > 30 = دقائق بعد المغرب) */
  const ANGLES = {
    Egypt: [19.5, 17.5], UmmAlQura: [18.5, 90], MWL: [18, 17], ISNA: [15, 15], Karachi: [18, 18],
    Kuwait: [18, 17.5], Qatar: [18, 90], Dubai: [18.2, 18.2], Turkey: [18, 17], Singapore: [20, 18],
    Tehran: [17.7, 14], Moonsighting: [18, 18]
  };
  const BY_ID = { 1:'Karachi', 2:'ISNA', 3:'MWL', 4:'UmmAlQura', 5:'Egypt', 7:'Tehran', 9:'Kuwait', 10:'Qatar',
    11:'Singapore', 12:'MWL', 13:'Turkey', 15:'Moonsighting', 16:'Dubai' };
  const ls = k => { try { return localStorage.getItem(k); } catch { return null; } };

  const R = Math.PI / 180, sin = a => Math.sin(a * R), cos = a => Math.cos(a * R), tan = a => Math.tan(a * R);
  function sun(ms) {
    const D = ms / 864e5 + 2440587.5 - 2451545;
    const g = 357.529 + 0.98560028 * D, q = 280.459 + 0.98564736 * D;
    const L = q + 1.915 * sin(g) + 0.020 * sin(2 * g), e = 23.439 - 0.00000036 * D;
    const ra = Math.atan2(cos(e) * sin(L), cos(L)) / R;
    let eq = (q - ra) % 360; if (eq > 180) eq -= 360; if (eq < -180) eq += 360;
    return { dec: Math.asin(sin(e) * sin(L)) / R, eqH: eq / 15 };
  }
  /* لحظة بلوغ الشمس ارتفاعًا معيّنًا قبل الزوال (-1) أو بعده (+1)؛ NaN إن لم تبلغه */
  function at(noonUtc, lat, altOf, dir) {
    let t = noonUtc + dir * 6 * 36e5;
    for (let i = 0; i < 4; i++) {
      const s = sun(t);
      const H = Math.acos((sin(altOf(s.dec)) - sin(lat) * sin(s.dec)) / (cos(lat) * cos(s.dec))) / R;
      t = noonUtc - s.eqH * 36e5 + dir * H / 15 * 36e5;
    }
    return t;
  }

  let cacheKey = '', cache = null;
  function times(k) {
    const lat = parseFloat(ls('zad_lat')), lng = parseFloat(ls('zad_lng'));
    const method = BY_ID[parseInt(ls('zad_prayer_method_id') || '', 10)] || (ANGLES[ls('zad_prayer_method')] ? ls('zad_prayer_method') : 'Egypt');
    const hanafi = ls('zad_prayer_madhab') === 'hanafi';
    const ck = [k, lat, lng, method, hanafi, new Date().getTimezoneOffset()].join('|');
    if (ck === cacheKey) return cache;
    const d = parse(k), fixed = (h, m) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m || 0).getTime();
    let out = { fajr: fixed(4), dhuhr: fixed(12), asr: fixed(15), maghrib: fixed(18), isha: fixed(19, 30), estimated: true };
    if (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      const noon = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12) - lng / 15 * 36e5;
      const a = ANGLES[method];
      const rise = at(noon, lat, () => -0.833, -1), set = at(noon, lat, () => -0.833, 1);
      const asr = at(noon, lat, dec => Math.atan(1 / ((hanafi ? 2 : 1) + tan(Math.abs(lat - dec)))) / R, 1);
      if (isFinite(rise) && isFinite(set) && isFinite(asr)) {
        /* خطوط العرض العالية: لا يتجاوز الفجر/العشاء منتصف الليل */
        const half = (864e5 - (set - rise)) / 2;
        let fajr = at(noon, lat, () => -a[0], -1), isha = a[1] > 30 ? set + a[1] * 6e4 : at(noon, lat, () => -a[1], 1);
        if (!isFinite(fajr) || fajr < rise - half) fajr = rise - half;
        if (!isFinite(isha) || isha > set + half) isha = set + half;
        out = { fajr, dhuhr: noon - sun(noon).eqH * 36e5, asr, maghrib: set, isha, estimated: false };
      }
    }
    cacheKey = ck; cache = out;
    return out;
  }

  /* فترة الأذكار الحالية. day = اليوم الذي تُحسب له (مساءُ ما بعد منتصف الليل لليوم السابق) */
  function period(now) {
    const n = now || Date.now(), k = key(new Date(n)), t = times(k);
    if (n < t.fajr) { const y = add(k, -1); return { name: 'evening', day: y, id: y + ':evening' }; }
    return n < t.asr ? { name: 'morning', day: k, id: k + ':morning' } : { name: 'evening', day: k, id: k + ':evening' };
  }
  /* آخر صلاة دخل وقتها — لتجديد أذكار ما بعد الصلاة */
  function prayer(now) {
    const n = now || Date.now(), k = key(new Date(n)), t = times(k);
    const p = ['isha', 'maghrib', 'asr', 'dhuhr', 'fajr'].find(x => n >= t[x]);
    return p ? k + ':' + p : add(k, -1) + ':isha';
  }
  /* السنة الهجرية — تتجدد بها علامات المواسم (العشر، عرفة) */
  function hijriYear(d) {
    try {
      const p = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { year: 'numeric' }).formatToParts(d || new Date());
      return parseInt(p.find(x => x.type === 'year').value, 10) || 0;
    } catch { return 0; }
  }
  return { key, today, parse, add, times, period, prayer, hijriYear, yesterday: () => add(today(), -1) };
})();
window.ZadDay = ZadDay;

const ZadState = (() => {
  'use strict';

  const STATE_VERSION = 3;
  const STATE_KEY     = 'zad_v2';       /* نفس مفتاح app.js */
  const VERSION_KEY   = 'zad_state_v';

  /* ── Default State ──────────────────────────────────────────────────── */
  const DEFAULT = () => ({
    _v: STATE_VERSION,
    theme: 'light',
    day: todayStr(),
    streak: 0,
    lastActive: todayStr(),
    worship: {},
    fasting: {},
    charityDone: [],
    badges: [],
    quranFontSize: 24,
    mushaf: { juz: 0, plan: 'daily-juz' },
    takbeer: { count: 0, total: 0, sessions: 0, phrase: 'اللَّهُ أَكْبَرُ', target: 33 },
    adhkar: {},
    adhkarProgress: {},
    prayerMethod: 4,
    lastCity: '',
    lastLat: null,
    lastLng: null,
    arafah: { milestones: {}, dhikrCount: 0 },
    quranProgress: { page: 1, juz: 1, surah: 1, lastRead: null },
    goals: [],
    notifications: [],
    tasbih7: {},
  });

  function todayStr() { return ZadDay.today(); }

  /* ── Migration ───────────────────────────────────────────────────────── */
  const MIGRATIONS = {
    1: (s) => ({ ...DEFAULT(), ...s, _v: 2 }),
    2: (s) => ({
      ...s, _v: 3,
      quranProgress: s.quranProgress || { page: 1, juz: 1, surah: 1, lastRead: null },
      adhkarProgress: s.adhkarProgress || {},
    }),
  };

  function migrate(state) {
    let s = { ...state };
    let v = s._v || 1;
    while (v < STATE_VERSION) {
      const fn = MIGRATIONS[v];
      s = fn ? fn(s) : { ...DEFAULT(), ...s, _v: v + 1 };
      v = s._v;
    }
    return s;
  }

  /* ── Persistence ──────────────────────────────────────────────────────── */
  let _state = null;
  let _saveTimer = null;
  const _listeners = new Map(); /* key → Set<fn> */

  function load() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return DEFAULT();
      const parsed = JSON.parse(raw);
      return migrate(parsed);
    } catch {
      return DEFAULT();
    }
  }

  /* ── حارس الاسترجاع ───────────────────────────────────────────────────────
     sync.html (ZadSync.restoreAll) تكتب علامة صغيرة غير متزامنة حين يغيّر الاسترجاع
     بيانات الجهاز. نلتقط قيمتها عند التحميل؛ إن تغيّرت بعد ذلك فنسخة الحالة التي في
     الذاكرة أقدم من المخزَّنة (صفحة أُعيدت من bfcache بزر الرجوع، أو استرجاع جرى في
     تبويب آخر) وأي حفظ منها يمحو البيانات المسترجَعة — فنوقف كل مسارات الحفظ ثم نعيد
     تحميل الصفحة. بلا تغيّر في العلامة لا يتغيّر أي سلوك (لا إعادة تحميل عند الرجوع). */
  const RESTORE_MARKER_KEY = '__zad_restore_marker';
  function readRestoreMarker() {
    try { return localStorage.getItem(RESTORE_MARKER_KEY); } catch { return null; }
  }
  const _markerAtLoad = readRestoreMarker();
  let _suspended = false;

  /* العلامة كُتبت من جديد بعد تحميل هذه الصفحة؟ (حذفها — مسح البيانات — لا يُحسب) */
  function restoredSinceLoad() {
    const now = readRestoreMarker();
    return now !== null && now !== _markerAtLoad;
  }

  /* true = الحالة التي في الذاكرة قديمة ولا يجوز كتابتها */
  function isStale() { return _suspended || restoredSinceLoad(); }

  /* أوقف كل مسارات الحفظ (المؤجّل والفوري) — يستدعيها app.js أيضاً قبل إعادة التحميل */
  function suspendFlush() {
    _suspended = true;
    clearTimeout(_saveTimer);
  }

  /* ── الحفظ بالدمج ─────────────────────────────────────────────────────────
     كانت كل صفحة تكتب نسختها الكاملة من zad_v2 عند مغادرتها. فأيّ كتابة جرت بعد
     تحميلها — من تبويب آخر، أو من جزء في الصفحة نفسها يكتب التخزين مباشرة (المسبحة
     السريعة، الصدقة، تتبّع الحفظ، الإعدادات) — كانت تُمحى. الآن نتذكر آخر نسخة اتفقنا
     عليها مع التخزين (_baseJson)، وعند اختلاف المخزَّن ندمج ثلاثيًا: ما غيّرناه نحن
     يبقى، وما غيّره غيرنا يُؤخذ.
     سجلّ sync ملكٌ لـsync.html وحدها: يُؤخذ من المخزَّن دائمًا ولا يُعاد إحياؤه.
     الكلفة: لا يُحلَّل JSON إلا إذا تغيّر المخزَّن فعلًا عمّا رأيناه. */
  let _seenRaw;               /* آخر قيمة مخزَّنة وُفِّقنا معها (undefined = لم نقرأ بعد) */
  let _baseJson = '{}';       /* الحالة المتفق عليها عندئذ */

  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  function merge3(mine, base, theirs, preferTheirs, path) {
    const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
    keys.forEach(k => {
      if (k === 'sync' && !path) return;
      const m = mine[k], b = base[k], t = theirs[k];
      if (same(m, t)) return;
      if (isObj(m) && isObj(t)) { merge3(m, isObj(b) ? b : {}, t, preferTheirs, (path || '') + k + '.'); return; }
      if (same(t, b)) return;                                   /* غيرنا لم يلمسه ← نسختنا */
      if (same(m, b)) {                                         /* لم نلمسه نحن ← نسختهم */
        if (t === undefined) delete mine[k]; else mine[k] = t;
        return;
      }
      /* تغيّر من الجهتين */
      if ((path || '') + k === 'takbeer.total' && typeof m === 'number' && typeof t === 'number') {
        mine[k] = Math.max(m, t, m + t - (typeof b === 'number' ? b : 0)); return;
      }
      if (Array.isArray(m) && Array.isArray(t) && [...m, ...t].every(x => typeof x !== 'object')) {
        mine[k] = [...new Set([...t, ...m])]; return;
      }
      if (preferTheirs && t !== undefined) mine[k] = t;
    });
  }

  /* خذ ما كتبه غيرنا. يعيد true إن تغيّر المخزَّن منذ آخر مرة. لا يرمي أبدًا */
  function pull() {
    if (!_state) return false;
    let raw;
    try { raw = localStorage.getItem(STATE_KEY); } catch { return false; }
    if (raw === _seenRaw) return false;
    let theirs = null;
    try { const p = raw ? JSON.parse(raw) : null; if (isObj(p)) theirs = p; } catch {}
    try {
      if (theirs && isObj(theirs.sync)) _state.sync = theirs.sync;
      else if ('sync' in _state) delete _state.sync;
      if (theirs) {
        const base = JSON.parse(_baseJson), def = DEFAULT();
        /* مفتاح افتراضي غائب عن المخزَّن = لم يُكتب بعد، لا «حُذف» */
        Object.keys(def).forEach(k => {
          if (theirs[k] === undefined) { if (base[k] !== undefined) theirs[k] = base[k]; }
          else if (isObj(def[k]) && isObj(theirs[k]) && isObj(base[k])) {
            Object.keys(def[k]).forEach(j => { if (theirs[k][j] === undefined && base[k][j] !== undefined) theirs[k][j] = base[k][j]; });
          }
        });
        const agreed = JSON.stringify(theirs);
        merge3(_state, base, theirs, false, '');
        _baseJson = agreed;
      }
      _seenRaw = raw;
    } catch {}
    return true;
  }

  /* الكتابة الوحيدة للحالة إلى zad_v2 (المؤقّت المؤجّل والحفظ الفوري يمرّان من هنا) */
  function persist() {
    if (!_state) return;
    pull();
    touchStreak();
    try {
      const json = JSON.stringify(_state);
      if (json !== _seenRaw) localStorage.setItem(STATE_KEY, json);
      _seenRaw = json;
      _baseJson = json;
    } catch {}
  }

  /* ترقيع من صفحة قرأت التخزين وعدّلته (zadPatchState). يُحفظ فورًا لأن هذه الصفحات
     تعيد القراءة من التخزين مباشرة بعد الكتابة — والحفظ المؤجّل كان يُظهر علامتها ملغاة */
  function applyPartial(partial) {
    if (!isObj(partial)) return;
    if (!_state) init();
    pull();
    const base = JSON.parse(_baseJson), theirs = { ...base };
    Object.keys(partial).forEach(k => { if (partial[k] !== undefined) theirs[k] = partial[k]; });
    merge3(_state, base, theirs, true, '');
    flush();
  }

  /* مسح كل البيانات مع بقاء الكائن نفسه (STATE مرجع مشترك مع app.js) */
  function reset(keep) {
    if (!_state) init();
    Object.keys(_state).forEach(k => { delete _state[k]; });
    Object.assign(_state, DEFAULT(), keep || {});
    try { localStorage.removeItem(STATE_KEY); } catch {}
    _seenRaw = null; _baseJson = JSON.stringify(_state);
    flush();
  }

  function save() {
    clearTimeout(_saveTimer);
    if (_suspended) return;
    if (_state) touchStreak();   /* فورًا، فالبطاقات تقرأ السلسلة قبل الحفظ المؤجّل */
    _saveTimer = setTimeout(() => {
      if (isStale()) return;
      persist();
    }, 200);
  }

  /* حفظ فوري (يتخطّى الـ debounce) — للاستخدام عند إغلاق الصفحة */
  function flush() {
    clearTimeout(_saveTimer);
    if (isStale()) return;
    persist();
  }

  function reloadIfRestored() {
    if (_suspended || !restoredSinceLoad()) return;
    suspendFlush();
    try { window.location.reload(); } catch {}
  }

  /* ── سلسلة الأيام ─────────────────────────────────────────────────────────
     كانت تزيد بمجرد فتح التطبيق. اليوم يُحسب الآن إن سُجّلت فيه عبادة واحدة على الأقل،
     ويُتراجع عنه إن أُلغيت كلها في اليوم نفسه. */
  const didWorship = () => Object.values(_state.worship || {}).some(Boolean) || (_state.charityDone || []).length > 0;
  function touchStreak() {
    try {
      const t = ZadDay.today();
      if (_state.day !== t) return;
      if (didWorship()) {
        if (_state.streakDay === t) return;
        _state.streakPrev = { n: _state.streak || 0, day: _state.streakDay || '' };
        _state.streak = _state.streakDay === ZadDay.add(t, -1) ? (_state.streak || 0) + 1 : 1;
        _state.streakDay = t;
      } else if (_state.streakDay === t && _state.streakPrev) {
        _state.streak = _state.streakPrev.n; _state.streakDay = _state.streakPrev.day;
        delete _state.streakPrev;
      }
    } catch {}
  }

  /* ── الانتقال بين الأيام والفترات ─────────────────────────────────────────
     مكان واحد لكل تصفير. يعيد { day, period, prayer } = ما الذي تبدّل. */
  const DAILY_COUNTERS = ['subhan', 'hamd', 'tahlil', 'takbir_s', 'hawqala', 'istigfar_s', 'salawat'];
  function stampFor(sec) {
    if (sec === 'morning' || sec === 'evening') return ZadDay.period().id;
    if (sec === 'afterSalah') return ZadDay.prayer();
    return ZadDay.today();
  }
  function rollover() {
    const s = _state, out = { day: false, period: false, prayer: false };
    if (!s) return out;
    const t = ZadDay.today();
    if (s.day !== t) {
      /* يوم مخزَّن يسبق اليوم المحلي بيوم واحد: تسجيلات اليوم نفسه بالمفتاح القديم (غرب
         جرينتش) أو سفرٌ غربًا — لا تُمحى. ما عداه يوم جديد */
      const ahead = s.day === ZadDay.add(t, 1);
      if (s.streakDay === undefined) s.streakDay = s.lastActive || '';
      if (s.streakDay > t) s.streakDay = t;
      if (!ahead) { s.worship = {}; s.charityDone = []; delete s.sunnahDone; delete s.streakPrev; }
      if (s.streakDay !== t && s.streakDay !== ZadDay.add(t, -1)) s.streak = 0;
      s.day = t; s.lastActive = t;
      out.day = true;
    } else if (s.streakDay === undefined) {
      s.streakDay = (s.streak > 0 || didWorship()) ? t : '';
    }
    /* عدّادات السبحة يومية؛ الإجمالي في takbeer.total والدورات في tasbih.sessions */
    if (isObj(s.tasbih) && s.tasbih.day !== t) {
      DAILY_COUNTERS.forEach(k => { if (s.tasbih[k]) s.tasbih[k] = 0; });
      s.tasbih.day = t;
    }
    /* علامات المواسم (صيام العشر وختمتها) لكل سنة هجرية؛ الماضي يُؤرشف ولا يُحذف */
    const hy = ZadDay.hijriYear();
    if (hy && s.season !== hy) {
      const old = { ...(s.fastingDays || {}), ...(s.fasting || {}) };
      if (Object.values(old).some(Boolean)) {
        if (!isObj(s.fastingPast)) s.fastingPast = {};
        s.fastingPast[s.season || hy - 1] = old;
      }
      s.fasting = {}; delete s.fastingDays; delete s.khatma;
      s.season = hy;
    }
    /* الأذكار: كل قسم يحمل ختم فترته، فإذا تبدّلت الفترة فرغ */
    if (!isObj(s.adhkar)) s.adhkar = {};
    if (!isObj(s.adhkarStamp)) s.adhkarStamp = {};
    Object.keys(s.adhkar).forEach(sec => {
      if (!isObj(s.adhkar[sec])) return;
      const st = stampFor(sec);
      if (s.adhkarStamp[sec] === st) return;
      if (Object.keys(s.adhkar[sec]).length) { s.adhkar[sec] = {}; if (sec === 'afterSalah') out.prayer = true; }
      s.adhkarStamp[sec] = st;
    });
    const pid = ZadDay.period().id;
    if (s.period !== pid) { s.period = pid; s.dhikrTick = {}; out.period = true; }
    return out;
  }

  /* ── علامتا أذكار الصباح والمساء ──────────────────────────────────────────
     العلامة الظاهرة (dhikrTick) تُمحى بدخول وقت الأخرى، أما worship فسجلّ إنجاز اليوم:
     لا تنقص نسبته لأن العلامة اختفت. */
  const isDhikr = k => k === 'morning_dhikr' || k === 'evening_dhikr';
  function isTicked(k) {
    if (isDhikr(k)) return !!(_state.dhikrTick && _state.dhikrTick[k]);
    return !!(_state.worship && _state.worship[k]);
  }
  function setTick(k, on) {
    if (!_state) init();
    if (!isObj(_state.worship)) _state.worship = {};
    if (isDhikr(k)) {
      if (!isObj(_state.dhikrTick)) _state.dhikrTick = {};
      if (on) _state.dhikrTick[k] = true; else delete _state.dhikrTick[k];
      const p = ZadDay.period();
      /* بعد منتصف الليل وقبل الفجر: المساء لا يزال مساءَ أمس، فيُحسب له */
      if (k === 'evening_dhikr' && p.day !== _state.day) {
        const h = _state.history && _state.history[p.day];
        if (isObj(h) && h.of) {
          h.done = Math.max(0, Math.min(h.of, (h.done || 0) + (on ? 1 : -1)));
          h.pct = Math.round(h.done / h.of * 100);
        } else if (on) {
          if (!isObj(_state.history)) _state.history = {};
          if (!isObj(h)) _state.history[p.day] = { pct: 8, done: 1, of: 12, ts: Date.now() };
        }
        save();
        return;
      }
    }
    _state.worship[k] = !!on;
    save();
  }

  /* التكبير: عدّاد اليوم يُعلِّم «١٠٠ تكبيرة» وحده، والإجمالي تراكمي */
  function addTakbeer(n) {
    if (!_state) init();
    pull();
    const t = _state.takbeer = isObj(_state.takbeer) ? _state.takbeer : { count: 0, total: 0 };
    const d = ZadDay.today();
    if (t.day !== d) { t.day = d; t.today = 0; }
    t.today = (t.today || 0) + (n || 1);
    t.total = (t.total || 0) + (n || 1);
    if (t.today >= 100 && !(_state.worship && _state.worship.takbeer_100)) { setTick('takbeer_100', true); emit('zad:state'); }
    save();
    return t;
  }

  /* ── المراقبة: دخول يوم/وقت جديد، أو كتابة من تبويب آخر ───────────────── */
  function emit(name, detail) {
    try { window.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); } catch {}
  }
  function check() {
    if (!_state || isStale()) return;
    const changed = pull();
    const r = rollover();
    if (r.day || r.period || r.prayer) { flush(); emit('zad:rollover', r); }
    else if (changed) emit('zad:state');
  }

  /* CHAOS: لو المستخدم قفل الصفحة أثناء الحفظ المؤجّل — احفظ فوراً */
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    /* صفحة أُعيدت من bfcache بعد استرجاع، أو استرجاع جرى في تبويب آخر */
    window.addEventListener('pageshow', (e) => { if (e.persisted) { reloadIfRestored(); check(); } });
    window.addEventListener('storage', (e) => {
      if (e.key === RESTORE_MARKER_KEY) reloadIfRestored();
      else if (e.key === STATE_KEY && e.newValue) check();
    });
    /* العودة إلى التطبيق بعد ساعات: افحص فورًا، لا بعد دقيقة */
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    window.addEventListener('focus', check);
    setInterval(check, 30000);
  }

  function init() {
    try { _seenRaw = localStorage.getItem(STATE_KEY); } catch { _seenRaw = null; }
    _state = load();
    _baseJson = JSON.stringify(_state);
    const r = rollover();
    if (r.day || r.period || r.prayer) save();
    /* مزامنة مع window.STATE لو app.js بيستخدمه */
    window.STATE = _state;
    console.log(`[ZadState] v${STATE_VERSION} — streak: ${_state.streak}`);
    return _state;
  }

  /* ── Getters / Setters ────────────────────────────────────────────────── */
  function get(path) {
    if (!_state) init();
    if (!path) return _state;
    return path.split('.').reduce((o, k) => o?.[k], _state);
  }

  function set(path, value) {
    if (!_state) init();
    const keys = path.split('.');
    let obj = _state;
    for (let i = 0; i < keys.length - 1; i++) {
      if (obj[keys[i]] === undefined) obj[keys[i]] = {};
      obj = obj[keys[i]];
    }
    const lastKey = keys[keys.length - 1];
    const oldValue = obj[lastKey];
    obj[lastKey] = value;
    save();
    /* إخطار المشتركين */
    const topKey = keys[0];
    _listeners.get(topKey)?.forEach(fn => fn(get(topKey), oldValue));
    _listeners.get('*')?.forEach(fn => fn(_state));
  }

  function update(updater) {
    if (!_state) init();
    const next = updater({ ..._state });
    Object.assign(_state, next);
    window.STATE = _state;
    save();
    _listeners.get('*')?.forEach(fn => fn(_state));
  }

  /* ── Phase 0: merge-safe writes (no whole-object overwrite) ───────────── */
  function _deepMerge(target, src) {
    for (const k in src) {
      const v = src[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
        _deepMerge(target[k], v);
      } else {
        target[k] = v;
      }
    }
    return target;
  }

  /* patch: deep-merge a partial into state — sibling keys are preserved
     (this is what eliminates the lost-update / clobber class) */
  function patch(partial) {
    if (!_state) init();
    _deepMerge(_state, partial || {});
    window.STATE = _state;
    save();
    const touched = Object.keys(partial || {});
    touched.forEach(k => _listeners.get(k)?.forEach(fn => fn(get(k))));
    _listeners.get('*')?.forEach(fn => fn(_state));
  }

  /* transaction: read-modify-write under the single in-memory copy */
  function transaction(fn) {
    if (!_state) init();
    fn(_state);
    window.STATE = _state;
    save();
    _listeners.get('*')?.forEach(fn => fn(_state));
  }

  /* ── Pub/Sub ──────────────────────────────────────────────────────────── */
  function subscribe(key, fn) {
    if (!_listeners.has(key)) _listeners.set(key, new Set());
    _listeners.get(key).add(fn);
    return () => _listeners.get(key).delete(fn); /* unsubscribe */
  }

  /* ── Helpers لشيل التكرار من app.js ───────────────────────────────── */
  function markWorship(key, done = true) {
    if (!_state) init();
    setTick(key, done);
    _listeners.get('worship')?.forEach(fn => fn(get('worship')));
  }

  function addNotification(msg, type = 'info') {
    const notifs = get('notifications') || [];
    notifs.unshift({ id: Date.now(), msg, type, read: false, ts: new Date().toISOString() });
    set('notifications', notifs.slice(0, 30)); /* احتفظ بآخر 30 */
  }

  function markNotifRead(id) {
    const notifs = (get('notifications') || []).map(n => n.id === id ? { ...n, read: true } : n);
    set('notifications', notifs);
  }

  /* ── Export ─────────────────────────────────────────────────────────── */
  return {
    init, get, set, update, patch, transaction, subscribe, save, load, flush,
    suspendFlush, isStale,
    stampAdhkar: sec => { if (!isObj(_state.adhkarStamp)) _state.adhkarStamp = {}; _state.adhkarStamp[sec] = stampFor(sec); },
    applyPartial, reset, isTicked, setTick, addTakbeer, check,
    markWorship, addNotification, markNotifRead,
    /* للتوافق مع app.js */
    getState: () => _state,
    saveState: save,
  };
})();

window.ZadState = ZadState;

/* تهيئة فورية + مزامنة مع app.js */
ZadState.init();

/* اجعل saveState و STATE متاحَين عالمياً للتوافق مع app.js */
if (!window.saveState) window.saveState = ZadState.save;
