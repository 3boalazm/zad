/* ═══════════════════════════════════════════════════════════════════════════
   زاد — core/state-manager.js
   ─────────────────────────────────────────────────────────────────────────
   State Management مركزي:
   - Versioned state (migration آمن عند التحديث)
   - Pub/Sub لتحديث الـ UI
   - يعمل بجانب app.js الحالي (مش بديل — مكمّل)
   ═══════════════════════════════════════════════════════════════════════════ */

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

  function todayStr() { return new Date().toISOString().split('T')[0]; }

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

  /* ── سجلّ النسخ/الاسترجاع (zad_v2.sync) ليس ملكاً لصفحات التطبيق ─────────
     تكتبه sync.html وحدها (ZadSync.writeSyncMeta) داخل zad_v2 نفسها: آخر مزامنة / نسخ
     احتياطي / استرجاع وصاحب الحساب. صفحة حُمّلت قبل ذلك تحمل حالة بلا هذا السجل، وكتابتها
     كاملةً كانت تمحوه فتقول sync.html «لا يوجد نسخ احتياطي» بعد نسخ ناجح.
     القاعدة: قبل كل كتابة نجعل _state.sync مطابقاً للمخزَّن الآن — أي ما ستقرؤه
     ZadSync.readSyncMeta: كائن sync المخزَّن إن وُجد، وإلا فلا سجل (مفتاح غير موجود بعد
     «مسح كل البيانات»، أو قيمة تالفة، أو سجل حُذف) فيُحذف من الذاكرة أيضاً.
     الكلفة: هذا المسار يعمل مع كل حفظ، فلا نحلّل JSON إلا إذا تغيّر المخزَّن عمّا رأيناه
     آخر مرة وكان فيه مفتاح "sync" أصلاً. لا يرمي أبداً. */
  let _syncSeenRaw;            /* آخر قيمة مخزَّنة وُفِّق معها السجل (undefined = لم نقرأ بعد) */
  let _syncSeenState = null;   /* كائن الحالة الذي جرى التوفيق عليه */

  function adoptStoredSync() {
    let raw;
    try { raw = localStorage.getItem(STATE_KEY); } catch { return; }   /* التخزين معطّل: لن يُكتب شيء أصلاً */
    if (raw === _syncSeenRaw && _state === _syncSeenState) return;     /* لم يكتب أحد غيرنا منذ آخر توفيق */
    try {
      let stored = null;
      if (raw && raw.indexOf('"sync"') !== -1) {
        try {
          const cur = JSON.parse(raw);
          const s = (cur && typeof cur === 'object' && !Array.isArray(cur)) ? cur.sync : null;
          if (s && typeof s === 'object' && !Array.isArray(s)) stored = s;
        } catch {}
      }
      if (stored) _state.sync = stored;
      else if ('sync' in _state) delete _state.sync;
      _syncSeenRaw = raw;
      _syncSeenState = _state;
    } catch {}
  }

  /* الكتابة الوحيدة للحالة إلى zad_v2 (المؤقّت المؤجّل والحفظ الفوري يمرّان من هنا) */
  function persist() {
    if (!_state) return;
    adoptStoredSync();
    try {
      const json = JSON.stringify(_state);
      localStorage.setItem(STATE_KEY, json);
      _syncSeenRaw = json;
      _syncSeenState = _state;
    } catch {}
  }

  function save() {
    clearTimeout(_saveTimer);
    if (_suspended) return;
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

  /* CHAOS: لو المستخدم قفل الصفحة أثناء الحفظ المؤجّل — احفظ فوراً */
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    /* صفحة أُعيدت من bfcache بعد استرجاع، أو استرجاع جرى في تبويب آخر */
    window.addEventListener('pageshow', (e) => { if (e.persisted) reloadIfRestored(); });
    window.addEventListener('storage', (e) => { if (e.key === RESTORE_MARKER_KEY) reloadIfRestored(); });
  }

  function init() {
    _state = load();
    /* daily reset */
    if (_state.day !== todayStr()) {
      const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
      const yStr = yesterday.toISOString().split('T')[0];
      if (_state.lastActive === yStr) _state.streak = (_state.streak || 0) + 1;
      else if (_state.lastActive !== todayStr()) _state.streak = 1;
      _state.day = todayStr();
      _state.lastActive = todayStr();
      _state.worship = {};
      _state.charityDone = [];
      save();
    }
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
    const worship = get('worship') || {};
    worship[key] = done;
    set('worship', worship);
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
