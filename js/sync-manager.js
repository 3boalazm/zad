/**
 * ZAD — js/sync-manager.js
 * Sprint Z17 — المزامنة اليدوية + النسخ الاحتياطي الكامل / الاسترجاع
 *
 * مبادئ ثابتة:
 *  - localStorage = source of truth دايماً (offline-first)
 *  - لا شيء هنا يعمل تلقائياً: كل دالة تُستدعى بضغطة من المستخدم فقط
 *  - syncNow / backupAll لا يكتبان على zad_v2 إلا sync metadata (zad_v2.sync)
 *  - restoreAll هو المسار الوحيد الذي يكتب بيانات المستخدم محلياً، وبطلب صريح منه،
 *    ولا يحذف أبداً بيانات محلية غير موجودة على السيرفر
 *  - يبقى على الجهاز ولا يُرفع أبداً: الموقع والمدينة واسم المسجد، وصورة الحساب وصور بطاقات
 *    المشاركة، وسجلات الجهاز (انظر SYNC_KEYS و LOCAL_ONLY_PATHS) — والاسترجاع لا يمسّها
 *  - sync metadata تخص حساباً واحداً (zad_v2.sync.userId): حساب آخر على الجهاز لا يرثها
 *  - لا credentials في الكود — لا JWT، لا Authorization header
 *  - لا uncaught errors — كل الدوال ترجّع { ok:false, ... } بدل الرمي
 *
 * يعتمد على window.ZadAPI (js/api-client.js) ويُحمَّل بعده.
 */

(function () {
  'use strict';

  /* ── constants ─────────────────────────────────────────────────────── */

  var ZAD_LS_KEY   = 'zad_v2';
  var ZAD_VERSION  = 'Z17';
  var DATE_RE      = /^\d{4}-\d{2}-\d{2}$/;

  var PUSH_BATCH         = 50;             /* حد /sync/push */
  var PULL_PAGE          = 500;            /* حد /sync/pull */
  var STATE_MAX_ITEMS    = 100;            /* حد PUT /state */
  var STATE_BATCH_BYTES  = 1400 * 1024;    /* كل طلب PUT أقل من ~1.5MB (حد السيرفر 2MB) */
  var STATE_VALUE_BYTES  = 512 * 1024;     /* حد القيمة الواحدة */
  var STATE_PAGE_START   = 25;             /* حجم صفحة GET /state (يصغر تلقائياً لو الرد أكبر من المسموح) */
  var MAX_PAGES          = 400;            /* حماية من حلقة لا نهائية */

  /**
   * SYNC_KEYS — مفاتيح localStorage التي تحمل «بيانات المستخدم» وتتبعه بين الأجهزة.
   * كل مفتاح هنا مُتحقَّق من وجوده فعلياً في الكود (قراءة/كتابة).
   *
   * مُستثنى عمداً (يبقى على الجهاز فقط):
   *   الموقع (zad_lat / zad_lng / zad_city / zad_last_location / zad_saved_location)،
   *   الكاش (zad_prayer_cache / zad_prayer_today* / zad_month_table_* / zad_lib_cache_v1 /
   *          zad_clock* / zad_hijri_today / zad_hijri_anchor_* / zad_media_last_*)،
   *   السجلات والتشخيص (zad_net_log_v1 / zad_diag* / zad_dev / zad_ai_guard_log / zad_ai_reports)،
   *   حالة جدولة الإشعارات (zad_notif_* / zad_prayer_notif_last / zad_notifications / zad_vapid)،
   *   حالة الواجهة (مواضع/تمرير/تنبيهات مُغلقة / zad_nav_mode / zad_profile_skipped)،
   *   اختيارات الخصوصية (zad_net_policy) و zad_sync_enabled،
   *   ومفكرات اليوم المؤقتة ذات الأسماء المتغيّرة (zad_zahra_cl_<date>)،
   *   وعلامة الاسترجاع (__zad_restore_marker — انظر RESTORE_MARKER_KEY).
   *
   * وداخل المفاتيح المرفوعة نفسها حقول لا تُرفع أبداً وتبقى على الجهاز (LOCAL_ONLY_PATHS):
   *   zad_v2             ← sync (متقلّب) · lastLat / lastLng / lastCity (موقع الجهاز) ·
   *                        profile.avatar (صورة الحساب base64 — settings.html)
   *   zad_profile        ← city (المدينة — profile.js يملؤها من zad_city)
   *   zad_share_identity ← logo / bg (شعار وخلفية بطاقات المشاركة base64 — share-studio.js)
   *   zad_iqama_v1       ← mosque (اسم المسجد — iqama.js)
   * هذه الحقول تُحذف من النسخة المرفوعة، وعند الاسترجاع (استبدال أو ملء) تبقى قيم هذا الجهاز
   * كما هي وتُهمَل أي قيمة لها قادمة من الخادم. والمقارنات («بلا تغيير») تتم بعد حذفها من الطرفين.
   */
  var SYNC_KEYS = [
    /* الحالة الأساسية والملف الشخصي */
    'zad_v2', 'zad_profile',
    /* القرآن: الورد، الختمة، الحفظ، التسميع، القارئ، العلامات */
    'zad_wird_v1', 'zad_khatma_v1', 'zad_khatma_plan', 'zad_srs_v1', 'zad_tasmee_history',
    'zad_quran_prefs', 'zad_quran_last', 'zad_quran_bm', 'zad_quran_reciter',
    'zad_mushaf_bm', 'zad_mushaf_pages', 'zad_mfont', 'zad_custom_from', 'zad_custom_to',
    /* الصلاة والتقويم */
    'zad_iqama_v1', 'zad_prayer_notif', 'zad_prayer_method', 'zad_prayer_method_id',
    'zad_prayer_madhab', 'zad_ten_days_method', 'zad_hijri_offset', 'zad_reminders',
    /* الفقه والمواسم */
    'zad_zakat_v3', 'zad_qada_v1', 'zad_mirath_v1', 'zad_ramadan', 'zad_arafah_v2', 'zadAlAshr',
    /* الأذكار والأسماء والأربعون */
    'zad_hasn_counters', 'zad_adhkar_favorites',
    'asma_fav', 'asma_reflected', 'zad_badges_asma', 'nw_read', 'nw_last_open',
    /* الأطفال */
    'zad_kids_v2', 'zad_ghars_v1', 'ghars_takbeer',
    /* المكتبة */
    'zad_lib_bookmarks', 'zad_lib_read', 'zad_lib_read_ids',
    /* الصوتيات */
    'zad_radio_favs', 'zad_radio_last', 'zad_radio_bgplay', 'pl_likes',
    /* التفضيلات الشخصية */
    'zad_a11y_v1', 'zad_share_prefs', 'zad_share_identity', 'zad_lang', 'zad_theme',
    'zad_font_size', 'zad_sound_on', 'zad_pattern'
  ];

  var SYNC_KEY_SET = {};
  SYNC_KEYS.forEach(function (k) { SYNC_KEY_SET[k] = true; });

  /**
   * حقول تبقى على الجهاز داخل مفاتيح تُرفع: موقع (إحداثيات/مدينة/اسم مسجد) أو صورة base64.
   * كل عنصر مسار داخل القيمة: ['profile', 'avatar'] = zad_v2.profile.avatar.
   * (zad_v2.sync يُحذف من المرفوع أيضاً — انظر stripLocalOnly — لأنه متقلّب لا لأنه خاص.)
   */
  var LOCAL_ONLY_PATHS = {
    zad_v2:             [['lastLat'], ['lastLng'], ['lastCity'], ['profile', 'avatar']],
    zad_profile:        [['city']],
    zad_share_identity: [['logo'], ['bg']],
    zad_iqama_v1:       [['mosque']]
  };

  /**
   * علامة صغيرة غير متزامنة (ليست في SYNC_KEYS ولا تبدأ بـ zad_ فلا يلتقطها تصدير/استيراد الإعدادات):
   * يكتبها restoreAll فقط حين يغيّر بيانات على الجهاز. js/app.js و js/core/state-manager.js يلتقطان
   * قيمتها عند التحميل؛ إن تغيّرت بعد ذلك (صفحة أُعيدت من bfcache أو تبويب آخر) يوقفان كل
   * مسارات الحفظ ويعيدان تحميل الصفحة حتى لا تُكتب حالة قديمة فوق البيانات المسترجَعة.
   */
  var RESTORE_MARKER_KEY = '__zad_restore_marker';

  var ACCOUNT_CHANGED_AR = 'تغيّر الحساب المسجَّل على هذا الجهاز — راجع الحساب ثم أعد المحاولة';

  var ITEM_ERROR_AR = {
    QUOTA_EXCEEDED:  'تجاوز المساحة المتاحة للحساب',
    VALUE_TOO_LARGE: 'حجم البيانات أكبر من المسموح',
    INVALID_KEY:     'اسم مفتاح غير مقبول',
    INVALID_ITEM:    'صيغة غير مقبولة'
  };

  /* ── localStorage helpers ──────────────────────────────────────────── */

  function lsGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function lsSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  /**
   * قرأ zad_v2 من localStorage — بدون أي كتابة
   * @returns {object|null}
   */
  function readLocalState() {
    try {
      var raw = localStorage.getItem(ZAD_LS_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  /** معرّف الحساب كنص ('' لو غير معروف) */
  function userIdOf(user) {
    var id = user ? (user.userId || user.id) : null;
    return (id === undefined || id === null) ? '' : String(id);
  }

  /**
   * sync metadata تخص حساباً واحداً (meta.userId). ما سُجِّل لحساب آخر — أو بلا مالك معروف —
   * يُعامَل كأنه غير موجود: حساب ثانٍ على الجهاز نفسه لا يرث «نسخ/استرجع من قبل».
   */
  function metaOwnedBy(meta, userId) {
    var uid = (userId === undefined || userId === null) ? '' : String(userId);
    if (!uid || !isPlainObject(meta) || String(meta.userId || '') !== uid) return {};
    return meta;
  }

  /**
   * اكتب sync metadata فقط داخل zad_v2.sync — لا تلمس أي حاجة تانية في zad_v2
   * (لو zad_v2 غير موجودة لا ننشئها: التطبيق نفسه هو من ينشئ الحالة الأولى)
   * userId: الحساب صاحب العملية — لو اختلف عن صاحب الـ meta المخزَّنة تبدأ meta جديدة له.
   */
  function writeSyncMeta(fields, userId) {
    try {
      var raw = localStorage.getItem(ZAD_LS_KEY);
      if (!raw) return false;
      var state = JSON.parse(raw);
      if (!isPlainObject(state)) return false;
      if (!isPlainObject(state.sync)) state.sync = {};
      var uid = (userId === undefined || userId === null) ? '' : String(userId);
      if (uid) {
        if (String(state.sync.userId || '') !== uid) state.sync = {};
        state.sync.userId = uid;
      }
      Object.keys(fields).forEach(function (k) {
        state.sync[k] = fields[k];
      });
      localStorage.setItem(ZAD_LS_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      return false;
    }
  }

  function readSyncMeta() {
    var state = readLocalState();
    return (state && isPlainObject(state.sync)) ? state.sync : {};
  }

  /* ── dates ─────────────────────────────────────────────────────────── */

  function isValidDate(v) {
    if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
    var t = Date.parse(v + 'T00:00:00Z');
    return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }

  /** نفس حساب js/app.js todayStr() — مفتاح اليوم المحلي للجهاز */
  function localToday() {
    return (function(d){return d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);})(new Date());
  }

  /**
   * مفتاح اليوم المعتمد في التطبيق: state.day لو صالح، وإلا حساب todayStr() نفسه.
   * أساس واحد لـ log_date وللبحث في history.
   */
  function appDay(state) {
    if (state && isValidDate(state.day)) return state.day;
    return localToday();
  }

  /* ── hashing / comparison ──────────────────────────────────────────── */

  /** JSON بمفاتيح مرتّبة — نفس البيانات تعطي نفس النص مهما كان ترتيب المفاتيح */
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      var s = JSON.stringify(value);
      return s === undefined ? 'null' : s;
    }
    if (Array.isArray(value)) {
      return '[' + value.map(function (v) { return stableStringify(v); }).join(',') + ']';
    }
    var keys = Object.keys(value).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      var v = value[keys[i]];
      if (v === undefined || typeof v === 'function') continue;
      parts.push(JSON.stringify(keys[i]) + ':' + stableStringify(v));
    }
    return '{' + parts.join(',') + '}';
  }

  /** hash قصير ثابت (FNV-1a + djb2 — 16 خانة hex) */
  function shortHash(str) {
    var h1 = 0x811c9dc5;
    var h2 = 5381;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 = (Math.imul(h2, 33) ^ c) | 0;
    }
    function hex(n) { return ('0000000' + (n >>> 0).toString(16)).slice(-8); }
    return hex(h1) + hex(h2);
  }

  /**
   * idempotency_key حتمي: 'z17-' + log_date + '-' + hash(payload)
   * إعادة إرسال نفس البيانات = نفس المفتاح = لا تكرار على السيرفر
   */
  function makeIdempotencyKey(log_date, payload) {
    return 'z17-' + log_date + '-' + shortHash(stableStringify(payload));
  }

  function payloadEqual(a, b) {
    try { return stableStringify(a) === stableStringify(b); } catch (e) { return false; }
  }

  function simpleChecksum(str) {
    var hash = 0;
    for (var i = 0; i < str.length; i++) {
      var chr = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + chr;
      hash |= 0;
    }
    return Math.abs(hash).toString(16);
  }

  /** بصمة سريعة لـ object — لـ before/after equality check */
  function hashObject(obj) {
    try {
      var str = JSON.stringify(obj);
      return 'len:' + str.length + ':check:' + simpleChecksum(str);
    } catch (e) {
      return 'err';
    }
  }

  /** مقارنة two snapshots من zad_v2 — يتجاهل sync metadata */
  function productDataEqual(snapBefore, snapAfter) {
    if (!snapBefore || !snapAfter) return false;
    try {
      var b = JSON.parse(JSON.stringify(snapBefore));
      var a = JSON.parse(JSON.stringify(snapAfter));
      delete b.sync;
      delete a.sync;
      return JSON.stringify(b) === JSON.stringify(a);
    } catch (e) {
      return false;
    }
  }

  var _encoder = null;
  function byteLength(str) {
    try {
      if (typeof TextEncoder !== 'undefined') {
        if (!_encoder) _encoder = new TextEncoder();
        return _encoder.encode(str).length;
      }
    } catch (e) {}
    var n = 0;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  /* ── payload builders ──────────────────────────────────────────────── */

  /**
   * payload سجل اليوم الحالي من zad_v2 — الحقول المتفق عليها مع الـ backend
   */
  function buildWorshipPayload(state, log_date) {
    var payload = {};

    /* worship checklist */
    if (state.worship !== undefined) {
      payload.worship = state.worship;
    }

    /* streak */
    if (state.streak !== undefined) {
      payload.streak = state.streak;
    }

    /* takbeer total — موجود في state.takbeer.total */
    if (isPlainObject(state.takbeer) && state.takbeer.total !== undefined) {
      payload.takbeer_total = state.takbeer.total;
    } else if (state.takbeer_total !== undefined) {
      payload.takbeer_total = state.takbeer_total;   /* شكل قديم */
    }

    /* history entry for this day */
    if (isPlainObject(state.history) && state.history[log_date] !== undefined) {
      payload.history_today = state.history[log_date];
    }

    return payload;
  }

  /** مدخل history من payload صف على السيرفر (history_day ثم history_today) */
  function historyOfPayload(payload) {
    if (!isPlainObject(payload)) return null;
    if (isPlainObject(payload.history_day)) return payload.history_day;
    if (isPlainObject(payload.history_today)) return payload.history_today;
    return null;
  }

  /**
   * تغييرات /sync/push: كل يوم في history + اليوم الحالي.
   *  - اليوم الحالي: نفس payload المزامنة اليومية
   *  - الأيام السابقة: { history_day: <المدخل كما هو> } — بدون اختراع بيانات غير موجودة
   *  - اليوم المطابق لما على السيرفر لا يُرسَل (حتى لا نستبدل صفاً أغنى بلا داعٍ)
   */
  function collectDayChanges(state, serverByDate) {
    var out = { changes: [], total: 0, unchanged: 0, skipped: 0 };
    if (!state) return out;

    var today   = appDay(state);
    var history = isPlainObject(state.history) ? state.history : {};
    var seen    = {};
    var dates   = [];

    Object.keys(history).forEach(function (d) {
      if (isValidDate(d) && !seen[d]) { seen[d] = true; dates.push(d); }
    });
    if (!seen[today]) { dates.push(today); }
    dates.sort();

    dates.forEach(function (d) {
      var payload;
      var same = false;
      var remote = serverByDate ? serverByDate[d] : undefined;

      if (d === today) {
        payload = buildWorshipPayload(state, d);
        if (!Object.keys(payload).length) { out.skipped++; return; }
        same = remote !== undefined && payloadEqual(remote, payload);
      } else {
        if (!isPlainObject(history[d])) { out.skipped++; return; }
        payload = { history_day: history[d] };
        same = remote !== undefined && payloadEqual(historyOfPayload(remote), history[d]);
      }

      out.total++;
      if (same) { out.unchanged++; return; }

      var change = { log_date: d, payload: payload };
      /* المفتاح الحتمي يحمي إعادة المحاولة حين لا نعرف ما على السيرفر. أما لو عرفنا أن
         الصف موجود ومختلف فالمفتاح قد يطابق إرسالاً أقدم (A ثم B ثم A) فيُتجاهَل التحديث —
         نرسله بلا مفتاح (upsert عادي)، وإعادة التشغيل تقارن من جديد فلا تكرار. */
      if (remote === undefined) {
        change.idempotency_key = makeIdempotencyKey(d, payload);
      }
      out.changes.push(change);
    });

    return out;
  }

  /* ── /state value encoding ─────────────────────────────────────────── */

  function isRawWrapper(v) {
    if (!isPlainObject(v)) return false;
    var keys = Object.keys(v);
    return keys.length === 1 && keys[0] === '__raw' && typeof v.__raw === 'string';
  }

  /**
   * نص localStorage ← قيمة JSON للسيرفر.
   * JSON صالح يُرسَل مُحلَّلاً؛ غير ذلك (أو ما لا يعود لنفس النص حرفياً) يُغلَّف {"__raw": "..."}
   */
  function encodeValue(raw) {
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return { __raw: raw }; }
    if (parsed === null) return { __raw: raw };
    if (typeof parsed === 'object') {
      return isRawWrapper(parsed) ? { __raw: raw } : parsed;
    }
    /* أرقام/نصوص/منطقي: فقط لو التحويل العكسي يعطي النص نفسه ("1.0" لا تصير "1") */
    return JSON.stringify(parsed) === raw ? parsed : { __raw: raw };
  }

  /** قيمة السيرفر ← نص localStorage (أو null لو لا يمكن تمثيلها) */
  function decodeValue(value) {
    if (value === undefined || value === null) return null;
    if (isRawWrapper(value)) return value.__raw;
    try {
      var s = JSON.stringify(value);
      return typeof s === 'string' ? s : null;
    } catch (e) {
      return null;
    }
  }

  /* ── حقول تبقى على الجهاز (LOCAL_ONLY_PATHS) ────────────────────────── */

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function shallowCopy(obj) {
    var copy = {};
    if (isPlainObject(obj)) Object.keys(obj).forEach(function (k) { copy[k] = obj[k]; });
    return copy;
  }

  /** قيمة المسار داخل obj أو undefined */
  function pathGet(obj, path) {
    var cur = obj;
    for (var i = 0; i < path.length; i++) {
      if (!isPlainObject(cur) || !hasOwn(cur, path[i])) return undefined;
      cur = cur[path[i]];
    }
    return cur;
  }

  /** نسخة من obj بلا المسار — النسخ على طول المسار فقط، والأصل لا يُمَس */
  function pathRemove(obj, path) {
    if (!isPlainObject(obj) || !hasOwn(obj, path[0])) return obj;
    var copy = shallowCopy(obj);
    if (path.length === 1) delete copy[path[0]];
    else copy[path[0]] = pathRemove(obj[path[0]], path.slice(1));
    return copy;
  }

  /** نسخة من obj والمسار فيها = value (تُنشأ الكائنات الوسيطة عند الحاجة) */
  function pathSet(obj, path, value) {
    var copy = shallowCopy(obj);
    copy[path[0]] = path.length === 1 ? value : pathSet(copy[path[0]], path.slice(1), value);
    return copy;
  }

  /** القيمة بلا حقولها المحلية — هذا ما يُرفع وما يُقارَن */
  function stripLocalFields(key, value) {
    var paths = LOCAL_ONLY_PATHS[key];
    if (!paths || !isPlainObject(value) || isRawWrapper(value)) return value;
    var out = value;
    paths.forEach(function (p) { out = pathRemove(out, p); });
    return out;
  }

  /** هل في القيمة المحلية حقل محلي له قيمة؟ */
  function hasLocalFields(key, local) {
    var paths = LOCAL_ONLY_PATHS[key];
    if (!paths || !isPlainObject(local)) return false;
    for (var i = 0; i < paths.length; i++) {
      if (pathGet(local, paths[i]) !== undefined) return true;
    }
    return false;
  }

  /**
   * قيمة الخادم بعد إهمال حقولها المحلية (نسخة قديمة قد تحملها) ووضع قيم هذا الجهاز مكانها:
   * الاسترجاع لا يمحو صورة أو مدينة محلية، ولا يجلب صورة أو مدينة من جهاز آخر.
   */
  function keepLocalFields(key, remote, local) {
    var paths = LOCAL_ONLY_PATHS[key];
    if (!paths || !isPlainObject(remote)) return remote;
    var out = remote;
    paths.forEach(function (p) {
      out = pathRemove(out, p);
      var mine = pathGet(local, p);
      if (mine !== undefined) out = pathSet(out, p, mine);
    });
    return out;
  }

  /** نسخة zad_v2 المرفوعة: بدون sync المتقلّب وبدون موقع الجهاز وصورة الحساب */
  function stripLocalOnly(state) {
    var copy = {};
    Object.keys(state).forEach(function (k) {
      if (k !== 'sync') copy[k] = state[k];
    });
    return stripLocalFields(ZAD_LS_KEY, copy);
  }

  /** نص localStorage ← القيمة التي تُرفع فعلاً لهذا المفتاح (بعد حذف الحقول المحلية) */
  function uploadValue(key, raw) {
    var value = encodeValue(raw);
    if (!isPlainObject(value) || isRawWrapper(value)) return value;
    var out = (key === ZAD_LS_KEY) ? stripLocalOnly(value) : stripLocalFields(key, value);
    /* لو صار الباقي على شكل {"__raw": "..."} نغلّفه حتى لا يُفكّ عند الاسترجاع كنص خام */
    return isRawWrapper(out) ? { __raw: JSON.stringify(out) } : out;
  }

  /** نفس البيانات؟ (مقارنة بمفاتيح مرتّبة — ترتيب المفاتيح والمسافات لا يُحسبان فرقاً) */
  function sameValue(a, b) {
    try { return stableStringify(a) === stableStringify(b); } catch (e) { return false; }
  }

  /** عناصر PUT /state لكل مفتاح موجود محلياً */
  function collectStateItems(nowIso) {
    var out = { items: [], tooLarge: [] };
    SYNC_KEYS.forEach(function (key) {
      var raw = lsGet(key);
      if (raw === null || raw === undefined) return;

      var value = uploadValue(key, raw);

      var item = { key: key, value: value, client_updated_at: nowIso };
      var valueBytes;
      try { valueBytes = byteLength(JSON.stringify(value)); } catch (e) { valueBytes = Infinity; }
      if (valueBytes > STATE_VALUE_BYTES) { out.tooLarge.push(key); return; }

      out.items.push({ item: item, bytes: valueBytes + key.length + 96 });
    });
    return out;
  }

  /** تقسيم العناصر على طلبات: ≤100 عنصر و ≤ ~1.4MB لكل طلب */
  function batchStateItems(entries) {
    var batches = [];
    var cur = [];
    var curBytes = 0;
    entries.forEach(function (e) {
      if (cur.length && (cur.length >= STATE_MAX_ITEMS || curBytes + e.bytes > STATE_BATCH_BYTES)) {
        batches.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(e.item);
      curBytes += e.bytes;
    });
    if (cur.length) batches.push(cur);
    return batches;
  }

  /**
   * دمج zad_v2 المسترجَعة مع المحلية: sync والثيم وموقع الجهاز وصورة الحساب تبقى كما على الجهاز
   * (وأي قيمة لها في نسخة الخادم تُهمَل)، وأيام history المحلية لا تُحذف
   */
  function mergeRestoredState(remote, local) {
    var next = {};
    Object.keys(remote).forEach(function (k) { next[k] = remote[k]; });
    delete next.sync;
    next = keepLocalFields(ZAD_LS_KEY, next, isPlainObject(local) ? local : null);

    if (isPlainObject(local)) {
      if (isPlainObject(local.sync)) next.sync = local.sync;
      if (typeof local.theme === 'string' && local.theme) next.theme = local.theme;
      if (isPlainObject(local.history)) {
        var merged = {};
        Object.keys(local.history).forEach(function (d) { merged[d] = local.history[d]; });
        if (isPlainObject(next.history)) {
          Object.keys(next.history).forEach(function (d) { merged[d] = next.history[d]; });
        }
        next.history = merged;
      }
    }
    return next;
  }

  /* ── API helpers ───────────────────────────────────────────────────── */

  function apiReady() {
    var api = window.ZadAPI;
    return !!(api && api.auth && api.worship);
  }

  function bulkReady() {
    var api = window.ZadAPI;
    return !!(api && api.auth && api.sync && api.state);
  }

  /** الرفض (شبكة/مهلة) ← { ok:false, status:0 } */
  function apiSafe(promise) {
    if (window.ZadAPI && typeof window.ZadAPI.safe === 'function') {
      return window.ZadAPI.safe(promise);
    }
    return Promise.resolve(promise).then(
      function (res) { return res; },
      function (err) { return { ok: false, status: 0, data: null, networkError: true, detail: String(err) }; }
    );
  }

  function errMsg(res, fallback) {
    if (window.ZadAPI && typeof window.ZadAPI.errorMessage === 'function') {
      return window.ZadAPI.errorMessage(res, fallback);
    }
    var e = res && res.data && res.data.error;
    return (e && e.message) || fallback || 'تعذّر تنفيذ الطلب';
  }

  /** تصنيف الفشل: 401 / 429 / 5xx-أو-شبكة / غير ذلك */
  function failureStatus(res, otherwise) {
    var st = res ? (Number(res.status) || 0) : 0;
    if (st === 401) return 'AUTH_REQUIRED';
    if (st === 429) return 'RATE_LIMITED';
    if (st === 0 || st >= 500) return 'SERVER_UNAVAILABLE';
    return otherwise || 'REQUEST_FAILED';
  }

  /**
   * يطبّع response من auth.me() / auth.login() بغض النظر عن الـ shape
   */
  function normalizeAuthUser(res) {
    if (!res || !res.ok) return null;
    if (res.user) return res.user;
    if (res.data && (res.data.userId || res.data.email)) {
      return {
        id:               res.data.userId,
        userId:           res.data.userId,
        email:            res.data.email,
        emailVerified:    res.data.emailVerified,
        displayName:      res.data.displayName,
        isAnonymous:      res.data.isAnonymous,
        sessionExpiresAt: res.data.sessionExpiresAt
      };
    }
    return null;
  }

  /**
   * يستخرج array من rows من أي response shape ممكن:
   *   { data: [...] } · { data: { data: [...] } } · { data: { data: { data: [...] } } }
   */
  function extractRows(res) {
    if (!res) return [];
    if (Array.isArray(res.data)) return res.data;
    if (res.data && Array.isArray(res.data.data)) return res.data.data;
    if (res.data && res.data.data && Array.isArray(res.data.data.data)) return res.data.data.data;
    return [];
  }

  function rowDate(row) {
    return row && row.log_date ? String(row.log_date).slice(0, 10) : '';
  }

  /** جلسة مطلوبة: { ok:true, user } أو { ok:false, status, message } */
  function requireUser() {
    return apiSafe(window.ZadAPI.auth.me()).then(function (res) {
      var user = normalizeAuthUser(res);
      if (user) return { ok: true, user: user };
      var st = failureStatus(res, 'AUTH_REQUIRED');
      return {
        ok:         false,
        status:     st,
        httpStatus: res ? res.status : 0,
        message:    st === 'AUTH_REQUIRED' ? 'يلزم تسجيل الدخول أولاً' : errMsg(res, 'تعذّر التحقق من الجلسة')
      };
    });
  }

  function emit(onProgress, info) {
    if (typeof onProgress !== 'function') return;
    try { onProgress(info); } catch (e) {}
  }

  /** عملية واحدة طويلة في المرة — النداء الثاني أثناء التشغيل يرجع BUSY بدل تشغيل مزدوج */
  var _busy = null;
  function exclusive(name, fn) {
    if (_busy) {
      return Promise.resolve({
        ok: false, status: 'BUSY', error: 'هناك عملية جارية بالفعل — انتظر حتى تنتهي', version: ZAD_VERSION
      });
    }
    _busy = name;
    var p;
    try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
    return p
      .catch(function (err) {
        return { ok: false, status: 'ERROR', error: String((err && err.message) || err), version: ZAD_VERSION };
      })
      .then(function (result) { _busy = null; return result; });
  }

  /** كل صفوف /sync/pull من after_seq = 0 */
  function pullAllWorship(onPage) {
    var rows = [];
    var after = 0;
    var pages = 0;
    function next() {
      return apiSafe(window.ZadAPI.sync.pull(after, PULL_PAGE)).then(function (res) {
        if (!res || !res.ok) return { ok: false, res: res, rows: rows };
        var data = extractRows(res);
        rows = rows.concat(data);
        pages++;
        if (onPage) onPage(rows.length);
        var meta = (res.data && res.data.meta) || {};
        var nextSeq = Number(meta.next_after_seq);
        if (meta.has_more && isFinite(nextSeq) && nextSeq > after && pages < MAX_PAGES) {
          after = nextSeq;
          return next();
        }
        return { ok: true, rows: rows };
      });
    }
    return next();
  }

  /** كل صفوف GET /state من after_seq = 0 — حجم الصفحة يصغر لو الرد تجاوز حد المنصّة */
  function fetchAllState(onPage) {
    var rows = [];
    var after = 0;
    var pages = 0;
    var limit = STATE_PAGE_START;
    function next() {
      return apiSafe(window.ZadAPI.state.get({ after_seq: after, limit: limit })).then(function (res) {
        if (!res || !res.ok) {
          var st = res ? (Number(res.status) || 0) : 0;
          if ((st === 413 || st === 500 || st === 502) && limit > 1) {
            limit = Math.max(1, Math.floor(limit / 2));
            return next();
          }
          return { ok: false, res: res, rows: rows };
        }
        var data = extractRows(res);
        rows = rows.concat(data);
        pages++;
        if (onPage) onPage(rows.length);
        var meta = (res.data && res.data.meta) || {};
        var nextSeq = Number(meta.next_after_seq);
        if (meta.has_more && isFinite(nextSeq) && nextSeq > after && pages < MAX_PAGES) {
          after = nextSeq;
          return next();
        }
        return { ok: true, rows: rows };
      });
    }
    return next();
  }

  /* ── ZadSync public API ────────────────────────────────────────────── */

  var ZadSync = {};

  ZadSync.VERSION   = ZAD_VERSION;
  ZadSync.SYNC_KEYS = SYNC_KEYS.slice();
  ZadSync.RESTORE_MARKER_KEY = RESTORE_MARKER_KEY;
  /** الحقول التي لا تُرفع أبداً من كل مفتاح (نسخة للقراءة) */
  ZadSync.LOCAL_ONLY_PATHS = JSON.parse(JSON.stringify(LOCAL_ONLY_PATHS));

  /**
   * checkAuth — تحقق من الـ session الحالي
   * @returns {Promise<{ok, user}|{ok:false, reason, status}>}
   */
  ZadSync.checkAuth = function () {
    if (!window.ZadAPI || !window.ZadAPI.auth) {
      return Promise.resolve({ ok: false, reason: 'ZadAPI_MISSING' });
    }
    return requireUser()
      .then(function (auth) {
        if (auth.ok) return { ok: true, user: auth.user };
        if (auth.status === 'AUTH_REQUIRED') return { ok: false, reason: 'NO_SESSION', status: auth.status };
        return { ok: false, reason: 'AUTH_ERROR', status: auth.status, detail: auth.message };
      })
      .catch(function (err) {
        return { ok: false, reason: 'AUTH_ERROR', detail: String(err) };
      });
  };

  /**
   * syncNow — المزامنة اليدوية لسجل اليوم
   *   1. snapshot من zad_v2 قبل الـ sync
   *   2. تحقق من الـ session (401 / 429 / 5xx تُميَّز)
   *   3. push لليوم (مفتاح اليوم في التطبيق) بمفتاح idempotency حتمي
   *   4. readback بـ worship.list({ since: log_date }) والتأكد أن المحفوظ = المُرسَل
   *   5. snapshot بعد الـ sync — يتأكد إن product data لم تتغير
   *   6. يكتب sync metadata فقط
   *
   * @returns {Promise<SyncResult>}
   */
  ZadSync.syncNow = function () {
    var snapBefore = readLocalState();
    var hashBefore = hashObject(snapBefore);

    if (!apiReady()) {
      return Promise.resolve({
        ok: false, status: 'SKIP', message: 'ZadAPI غير متاحة', version: ZAD_VERSION
      });
    }

    function readBack(log_date, pushRes) {
      return apiSafe(window.ZadAPI.worship.list({ since: log_date, limit: 100 })).then(function (listRes) {
        var rows = (listRes && listRes.ok) ? extractRows(listRes) : [];
        var found = null;
        for (var i = 0; i < rows.length; i++) {
          if (rowDate(rows[i]) === log_date) { found = rows[i]; break; }
        }
        if (found) return { row: found, source: 'list' };

        /* fallback: رد الـ push نفسه */
        var pushed = pushRes && pushRes.data ? (pushRes.data.data || pushRes.data) : null;
        if (pushed && rowDate(pushed) === log_date) return { row: pushed, source: 'pushResponseFallback' };
        return { row: null, source: null };
      });
    }

    /* الجلسة أولاً (قبل فحص localStorage): AUTH_REQUIRED يرجع حتى لو مفيش zad_v2 */
    return requireUser()
      .then(function (auth) {
        if (!auth.ok) {
          return {
            ok: false, status: auth.status, httpStatus: auth.httpStatus,
            message: auth.message, version: ZAD_VERSION
          };
        }
        var authUser = auth.user;

        if (!snapBefore) {
          return {
            ok: false, status: 'SKIP', user: authUser,
            message: 'لا توجد بيانات محلية (zad_v2) للمزامنة', version: ZAD_VERSION
          };
        }

        var log_date    = appDay(snapBefore);
        var payload     = buildWorshipPayload(snapBefore, log_date);
        var idempotency = makeIdempotencyKey(log_date, payload);

        function pushFailed(res) {
          return {
            ok: false,
            status: failureStatus(res, 'PUSH_FAILED'),
            httpStatus: res ? res.status : 0,
            message: errMsg(res, 'تعذّر حفظ سجل اليوم على الخادم'),
            user: authUser, log_date: log_date, idempotency_key: idempotency,
            version: ZAD_VERSION
          };
        }

        function finish(pushRes, rb, repushed) {
          var pushedAt  = new Date().toISOString();
          var verified  = !!(rb.row && payloadEqual(rb.row.payload, payload));

          writeSyncMeta({
            lastPushedAt:     pushedAt,
            lastPushedDate:   log_date,
            lastPushedStatus: 'ok',
            lastPushedKey:    idempotency
          }, userIdOf(authUser));

          var snapAfter = readLocalState();
          return {
            ok: true,
            status: 'PUSHED',
            message: verified
              ? 'تمت المزامنة — سجل اليوم محفوظ على الخادم'
              : 'تم إرسال سجل اليوم (لم يكتمل التحقق من النسخة المحفوظة)',
            user:            authUser,
            log_date:        log_date,
            idempotency_key: idempotency,
            pushedAt:        pushedAt,
            pushResponse:    pushRes,
            readback:        rb.row,
            readbackSource:  rb.source,
            verified:        verified,
            repushed:        !!repushed,
            localIntegrity: {
              hashBefore:       hashBefore,
              hashAfter:        hashObject(snapAfter),
              productDataEqual: productDataEqual(snapBefore, snapAfter)
            },
            version: ZAD_VERSION
          };
        }

        return apiSafe(window.ZadAPI.worship.push(log_date, payload, idempotency))
          .then(function (pushRes) {
            if (!pushRes || !pushRes.ok) return pushFailed(pushRes);

            return readBack(log_date, pushRes).then(function (rb) {
              /* المفتاح الحتمي قد يطابق إرسالاً أقدم (A ثم B ثم A): السيرفر يعيد الرد المخزَّن
                 ولا يكتب، فتبقى B. لو المحفوظ ≠ المُرسَل نعيد الإرسال مرة واحدة بلا مفتاح. */
              if (rb.row && rb.source === 'list' && !payloadEqual(rb.row.payload, payload)) {
                return apiSafe(window.ZadAPI.worship.push(log_date, payload)).then(function (again) {
                  if (!again || !again.ok) return pushFailed(again);
                  return readBack(log_date, again).then(function (rb2) {
                    return finish(again, rb2, true);
                  });
                });
              }
              return finish(pushRes, rb, false);
            });
          });
      })
      .catch(function (err) {
        return {
          ok: false, status: 'ERROR',
          message: String((err && err.message) || err), version: ZAD_VERSION
        };
      });
  };

  /**
   * backupAll — نسخ احتياطي كامل (يتطلب تسجيل الدخول، لا يعمل تلقائياً)
   *   1. كل أيام zad_v2.history + اليوم الحالي عبر /sync/push (دفعات 50)
   *   2. كل مفاتيح SYNC_KEYS الموجودة محلياً عبر PUT /state (كل طلب < ~1.5MB)
   *
   * الحقول المحلية (LOCAL_ONLY_PATHS: الموقع/المدينة/اسم المسجد/الصور) لا تُرفع.
   * expectedUserId: الحساب الذي قرّرت له الواجهة النسخ — لو الجلسة صارت لحساب آخر
   * يتوقف بـ ACCOUNT_CHANGED قبل أي رفع (حتى لا يتجاوز النسخُ حارسَ «أول نسخ» لحساب مختلف).
   *
   * @param {{onProgress?: function, expectedUserId?: string}} [opts]
   * @returns {Promise<{ok, status, days:{total,sent,unchanged,failed,skipped},
   *                    keys:{total,saved,unchanged,rejected,failed}, errors:[], error?}>}
   */
  ZadSync.backupAll = function (opts) {
    var onProgress = opts && opts.onProgress;
    var expected = (opts && opts.expectedUserId !== undefined && opts.expectedUserId !== null)
      ? String(opts.expectedUserId) : '';

    return exclusive('backup', function () {
      var summary = {
        ok: false,
        status: 'RUNNING',
        days: { total: 0, sent: 0, unchanged: 0, failed: 0, skipped: 0 },
        keys: { total: 0, saved: 0, unchanged: 0, rejected: 0, failed: 0 },
        errors: [],
        startedAt: new Date().toISOString(),
        version: ZAD_VERSION
      };

      function stop(status, message) {
        summary.ok = false;
        summary.status = status;
        summary.error = message;
        summary.finishedAt = new Date().toISOString();
        return summary;
      }

      if (!bulkReady()) return stop('SKIP', 'ZadAPI غير متاحة');

      return requireUser().then(function (auth) {
        if (!auth.ok) return stop(auth.status, auth.message);
        summary.user = auth.user;
        var uid = userIdOf(auth.user);
        if (expected && uid !== expected) return stop('ACCOUNT_CHANGED', ACCOUNT_CHANGED_AR);

        var state  = readLocalState();
        var nowIso = new Date().toISOString();
        var fatal  = null;     /* { status, message } — يوقف بقية الطلبات */

        /* ── المرحلة 1: الأيام ─────────────────────────────────────── */
        emit(onProgress, { phase: 'days', done: 0, total: 0, message: 'قراءة السجلات المحفوظة على الخادم…' });

        return pullAllWorship(null)
          .then(function (pulled) {
            var serverByDate = null;
            if (pulled.ok) {
              serverByDate = {};
              pulled.rows.forEach(function (row) {
                var d = rowDate(row);
                if (d) serverByDate[d] = isPlainObject(row.payload) ? row.payload : {};
              });
            } else {
              var pst = failureStatus(pulled.res, 'REQUEST_FAILED');
              if (pst === 'AUTH_REQUIRED' || pst === 'RATE_LIMITED' || pst === 'SERVER_UNAVAILABLE') {
                fatal = { status: pst, message: errMsg(pulled.res, 'تعذّر قراءة السجلات من الخادم') };
                return null;
              }
              /* خطأ غير قاتل في القراءة: نرسل كل الأيام (المفاتيح الحتمية تمنع التكرار) */
            }

            var plan = collectDayChanges(state, serverByDate);
            summary.days.total     = plan.total;
            summary.days.unchanged = plan.unchanged;
            summary.days.skipped   = plan.skipped;

            var batches = [];
            for (var i = 0; i < plan.changes.length; i += PUSH_BATCH) {
              batches.push(plan.changes.slice(i, i + PUSH_BATCH));
            }

            var done = plan.unchanged;
            emit(onProgress, { phase: 'days', done: done, total: plan.total, message: 'رفع سجلات الأيام…' });

            var chain = Promise.resolve();
            batches.forEach(function (batch) {
              chain = chain.then(function () {
                if (fatal) return null;
                return apiSafe(window.ZadAPI.sync.push(batch)).then(function (res) {
                  if (!res || !res.ok) {
                    summary.days.failed += batch.length;
                    var st = failureStatus(res, 'REQUEST_FAILED');
                    var msg = errMsg(res, 'تعذّر رفع سجلات الأيام');
                    summary.errors.push({ scope: 'days', error: msg, count: batch.length });
                    if (st !== 'REQUEST_FAILED') fatal = { status: st, message: msg };
                  } else {
                    var results = (res.data && Array.isArray(res.data.results)) ? res.data.results : [];
                    var answered = 0;
                    results.forEach(function (r) {
                      answered++;
                      if (r && (r.status === 'accepted' || r.status === 'updated' || r.status === 'skipped_duplicate')) {
                        summary.days.sent++;
                      } else {
                        summary.days.failed++;
                        summary.errors.push({
                          scope: 'day', log_date: r && r.log_date, error: (r && r.error) || 'failed'
                        });
                      }
                    });
                    if (answered < batch.length) {
                      summary.days.failed += batch.length - answered;
                      summary.errors.push({ scope: 'days', error: 'رد ناقص من الخادم', count: batch.length - answered });
                    }
                  }
                  done += batch.length;
                  emit(onProgress, { phase: 'days', done: done, total: plan.total, message: 'رفع سجلات الأيام…' });
                  return null;
                });
              });
            });
            return chain;
          })

          /* ── المرحلة 2: المفاتيح ───────────────────────────────────── */
          .then(function () {
            if (fatal) return null;

            var collected = collectStateItems(nowIso);
            summary.keys.total = collected.items.length + collected.tooLarge.length;

            collected.tooLarge.forEach(function (key) {
              summary.keys.rejected++;
              summary.errors.push({
                scope: 'key', key: key, error: 'VALUE_TOO_LARGE', message: ITEM_ERROR_AR.VALUE_TOO_LARGE
              });
            });

            var batches = batchStateItems(collected.items);
            var done = collected.tooLarge.length;
            emit(onProgress, { phase: 'keys', done: done, total: summary.keys.total, message: 'رفع بيانات الأقسام…' });

            var chain = Promise.resolve();
            batches.forEach(function (batch) {
              chain = chain.then(function () {
                if (fatal) return null;
                return apiSafe(window.ZadAPI.state.put(batch)).then(function (res) {
                  if (!res || !res.ok) {
                    summary.keys.failed += batch.length;
                    var st = failureStatus(res, 'REQUEST_FAILED');
                    var msg = errMsg(res, 'تعذّر رفع بيانات الأقسام');
                    summary.errors.push({ scope: 'keys', error: msg, count: batch.length });
                    if (st !== 'REQUEST_FAILED') fatal = { status: st, message: msg };
                  } else {
                    var results = (res.data && Array.isArray(res.data.results)) ? res.data.results : [];
                    var answered = {};
                    results.forEach(function (r) {
                      if (!r || typeof r.key !== 'string') return;
                      answered[r.key] = true;
                      if (r.status === 'saved' || r.status === 'deleted') summary.keys.saved++;
                      else if (r.status === 'unchanged') summary.keys.unchanged++;
                      else {
                        summary.keys.rejected++;
                        var code = r.error || 'REJECTED';
                        summary.errors.push({
                          scope: 'key', key: r.key, error: code, message: ITEM_ERROR_AR[code] || code
                        });
                      }
                    });
                    batch.forEach(function (item) {
                      if (!answered[item.key]) {
                        summary.keys.failed++;
                        summary.errors.push({ scope: 'key', key: item.key, error: 'NO_RESULT', message: 'لا رد من الخادم لهذا المفتاح' });
                      }
                    });
                    var lastSeq = res.data && res.data.meta ? Number(res.data.meta.last_seq) : NaN;
                    if (isFinite(lastSeq)) summary.lastSeq = lastSeq;
                  }
                  done += batch.length;
                  emit(onProgress, { phase: 'keys', done: done, total: summary.keys.total, message: 'رفع بيانات الأقسام…' });
                  return null;
                });
              });
            });
            return chain;
          })

          /* ── الخلاصة ───────────────────────────────────────────────── */
          .then(function () {
            summary.finishedAt = new Date().toISOString();

            if (fatal) {
              summary.ok = false;
              summary.status = fatal.status;
              summary.error = fatal.message;
            } else if (summary.errors.length) {
              summary.ok = false;
              summary.status = 'PARTIAL';
              summary.error = 'اكتمل النسخ مع بعض الأخطاء — راجع التفاصيل';
            } else {
              summary.ok = true;
              summary.status = 'DONE';
            }

            var stored = summary.days.sent + summary.days.unchanged + summary.keys.saved + summary.keys.unchanged;
            if (summary.ok || stored > 0) {
              writeSyncMeta({
                lastBackupAt:     summary.finishedAt,
                lastBackupStatus: summary.ok ? 'ok' : 'partial',
                lastBackupDays:   summary.days.sent + summary.days.unchanged,
                lastBackupKeys:   summary.keys.saved + summary.keys.unchanged
              }, uid);
            }

            emit(onProgress, { phase: 'done', done: 1, total: 1, message: summary.ok ? 'اكتمل النسخ الاحتياطي' : 'انتهى مع أخطاء' });
            return summary;
          });
      });
    });
  };

  /**
   * restoreAll — استرجاع البيانات من الخادم (يتطلب تسجيل الدخول، لا يعمل تلقائياً)
   *   mode 'replace' (الافتراضي): قيم الخادم تستبدل القيم المحلية لمفاتيح SYNC_KEYS
   *   mode 'fill': يكتب فقط المفاتيح غير الموجودة محلياً
   * في الحالتين: لا يُحذف أي مفتاح محلي، و zad_v2 تحتفظ بـ sync المحلي وثيم الجهاز،
   * والحقول المحلية (LOCAL_ONLY_PATHS: الموقع/المدينة/اسم المسجد/الصور) تبقى بقيم هذا الجهاز،
   * وأيام history الناقصة محلياً تُملأ من /sync/pull.
   * لا يُكتب أي شيء محلياً إلا بعد اكتمال تنزيل كل الصفحات بنجاح.
   *
   * عدّادات keys:
   *   restored = كُتبت على الجهاز · skipped = بلا تغيير (مطابقة للخادم أو محذوفة عليه) ·
   *   kept = (وضع fill فقط) موجودة على الجهاز وتختلف عن الخادم ولم تُستبدل · failed · ignored
   * changed = true فقط لو كُتبت بيانات؛ وعندها تُكتب علامة RESTORE_MARKER_KEY.
   *
   * @param {{onProgress?: function, mode?: 'replace'|'fill', expectedUserId?: string}} [opts]
   * @returns {Promise<{ok, status, mode, changed, keys:{total,restored,skipped,kept,ignored,failed},
   *                    history:{rows,filled}, restoredKeys:[], keptKeys:[], errors:[], error?}>}
   */
  ZadSync.restoreAll = function (opts) {
    var onProgress = opts && opts.onProgress;
    var mode = (opts && opts.mode === 'fill') ? 'fill' : 'replace';
    var expected = (opts && opts.expectedUserId !== undefined && opts.expectedUserId !== null)
      ? String(opts.expectedUserId) : '';

    return exclusive('restore', function () {
      var summary = {
        ok: false,
        status: 'RUNNING',
        mode: mode,
        changed: false,
        keys: { total: 0, restored: 0, skipped: 0, kept: 0, ignored: 0, failed: 0 },
        history: { rows: 0, filled: 0 },
        restoredKeys: [],
        keptKeys: [],
        errors: [],
        startedAt: new Date().toISOString(),
        version: ZAD_VERSION
      };

      function stop(status, message) {
        summary.ok = false;
        summary.status = status;
        summary.error = message;
        summary.finishedAt = new Date().toISOString();
        return summary;
      }

      if (!bulkReady()) return stop('SKIP', 'ZadAPI غير متاحة');

      return requireUser().then(function (auth) {
        if (!auth.ok) return stop(auth.status, auth.message);
        summary.user = auth.user;
        var uid = userIdOf(auth.user);
        if (expected && uid !== expected) return stop('ACCOUNT_CHANGED', ACCOUNT_CHANGED_AR);

        emit(onProgress, { phase: 'state', done: 0, total: 0, message: 'تنزيل بيانات الأقسام…' });

        return fetchAllState(function (n) {
          emit(onProgress, { phase: 'state', done: n, total: 0, message: 'تنزيل بيانات الأقسام…' });
        }).then(function (fetched) {
          if (!fetched.ok) {
            return stop(failureStatus(fetched.res, 'REQUEST_FAILED'), errMsg(fetched.res, 'تعذّر تنزيل البيانات من الخادم'));
          }

          emit(onProgress, { phase: 'history', done: 0, total: 0, message: 'تنزيل سجلات الأيام…' });

          return pullAllWorship(function (n) {
            emit(onProgress, { phase: 'history', done: n, total: 0, message: 'تنزيل سجلات الأيام…' });
          }).then(function (pulled) {
            if (!pulled.ok) {
              return stop(failureStatus(pulled.res, 'REQUEST_FAILED'), errMsg(pulled.res, 'تعذّر تنزيل سجلات الأيام من الخادم'));
            }

            /* ── كل شيء نزل بنجاح — نبدأ الكتابة المحلية ───────────── */
            var latest = {};          /* آخر نسخة لكل مفتاح (الأعلى server_seq) */
            var order  = [];
            fetched.rows.forEach(function (row) {
              if (!row || typeof row.key !== 'string') return;
              if (!Object.prototype.hasOwnProperty.call(latest, row.key)) order.push(row.key);
              latest[row.key] = row;
            });

            summary.keys.total = order.length;
            emit(onProgress, { phase: 'apply', done: 0, total: order.length, message: 'كتابة البيانات على هذا الجهاز…' });

            order.forEach(function (key, idx) {
              var row = latest[key];

              if (!SYNC_KEY_SET[key]) { summary.keys.ignored++; return; }
              if (row.deleted || row.value === null || row.value === undefined) { summary.keys.skipped++; return; }

              var localRaw   = lsGet(key);
              var hasLocal   = localRaw !== null && localRaw !== undefined;
              var localValue = hasLocal ? encodeValue(localRaw) : null;     /* بنفس ترميز قيمة الخادم */
              var localObj   = (isPlainObject(localValue) && !isRawWrapper(localValue)) ? localValue : null;
              var remoteIsObj = isPlainObject(row.value) && !isRawWrapper(row.value);

              /* next = ما سيُكتب في وضع الاستبدال: قيمة الخادم وحقول هذا الجهاز المحلية فوقها */
              var next;
              var invalid = false;
              if (key === ZAD_LS_KEY) {
                if (remoteIsObj) next = mergeRestoredState(row.value, localObj);
                else invalid = true;
              } else if (LOCAL_ONLY_PATHS[key] && remoteIsObj) {
                next = keepLocalFields(key, row.value, localObj);
              } else if (LOCAL_ONLY_PATHS[key] && hasLocalFields(key, localObj)) {
                invalid = true;      /* نسخة خادم ليست كائناً ستمحو حقلاً محلياً (صورة/مدينة) */
              } else {
                next = row.value;
              }

              var same = hasLocal && !invalid && sameValue(next, localValue);

              if (mode === 'fill' && hasLocal) {
                /* «املأ الناقص فقط»: الموجود لا يُستبدل — ونفرّق بين المطابق للخادم والمختلف عنه */
                if (same) { summary.keys.skipped++; }
                else { summary.keys.kept++; summary.keptKeys.push(key); }
                return;
              }

              var text = null;
              if (!invalid) text = (key === ZAD_LS_KEY) ? JSON.stringify(next) : decodeValue(next);

              if (typeof text !== 'string') {
                summary.keys.failed++;
                summary.errors.push({ scope: 'key', key: key, error: 'INVALID_REMOTE_VALUE', message: 'نسخة الخادم غير صالحة' });
                return;
              }

              if (same || text === localRaw) { summary.keys.skipped++; return; }

              if (lsSet(key, text)) {
                summary.keys.restored++;
                summary.restoredKeys.push(key);
              } else {
                summary.keys.failed++;
                summary.errors.push({ scope: 'key', key: key, error: 'LOCAL_WRITE_FAILED', message: 'تعذّرت الكتابة على هذا الجهاز (المساحة ممتلئة؟)' });
              }

              emit(onProgress, { phase: 'apply', done: idx + 1, total: order.length, message: 'كتابة البيانات على هذا الجهاز…' });
            });

            /* ── أيام history الناقصة محلياً ─────────────────────────── */
            summary.history.rows = pulled.rows.length;
            var state = readLocalState();
            if (state) {
              var history = isPlainObject(state.history) ? state.history : {};
              var filled = 0;
              pulled.rows.forEach(function (row) {
                var d = rowDate(row);
                if (!isValidDate(d)) return;
                var entry = historyOfPayload(row.payload);
                if (!entry) return;
                if (history[d] === undefined) { history[d] = entry; filled++; }
              });
              if (filled > 0) {
                state.history = history;
                if (lsSet(ZAD_LS_KEY, JSON.stringify(state))) {
                  summary.history.filled = filled;
                } else {
                  summary.errors.push({ scope: 'history', error: 'LOCAL_WRITE_FAILED', message: 'تعذّرت كتابة سجل الأيام على هذا الجهاز' });
                }
              }
            }

            summary.finishedAt = new Date().toISOString();
            if (summary.errors.length) {
              summary.ok = false;
              summary.status = 'PARTIAL';
              summary.error = 'اكتمل الاسترجاع مع بعض الأخطاء — راجع التفاصيل';
            } else {
              summary.ok = true;
              summary.status = 'DONE';
            }
            summary.changed = summary.keys.restored > 0 || summary.history.filled > 0;

            writeSyncMeta({
              lastRestoreAt:     summary.finishedAt,
              lastRestoreMode:   mode,
              lastRestoreStatus: summary.ok ? 'ok' : 'partial',
              lastRestoreKeys:   summary.keys.restored,
              lastRestoreKept:   summary.keys.kept,
              lastRestoreDays:   summary.history.filled
            }, uid);

            /* بيانات الجهاز تغيّرت: الصفحات المفتوحة/المحفوظة في bfcache تحمل حالة أقدم — نعلّمها */
            if (summary.changed) {
              var mark = summary.finishedAt;
              if (lsGet(RESTORE_MARKER_KEY) === mark) mark += '+';
              lsSet(RESTORE_MARKER_KEY, mark);
            }

            emit(onProgress, { phase: 'done', done: 1, total: 1, message: summary.ok ? 'اكتمل الاسترجاع' : 'انتهى مع أخطاء' });
            return summary;
          });
        });
      });
    });
  };

  /**
   * remoteSummary — هل يوجد على الحساب بيانات محفوظة؟ (قراءة فقط، صف واحد من كل مخزن)
   * @returns {Promise<{ok, hasData, hasState, hasDays}|{ok:false, status, error}>}
   */
  ZadSync.remoteSummary = function () {
    if (!bulkReady()) {
      return Promise.resolve({ ok: false, status: 'SKIP', error: 'ZadAPI غير متاحة' });
    }
    return Promise.all([
      apiSafe(window.ZadAPI.state.get({ after_seq: 0, limit: 1 })),
      apiSafe(window.ZadAPI.sync.pull(0, 1))
    ]).then(function (pair) {
      var bad = !pair[0].ok ? pair[0] : (!pair[1].ok ? pair[1] : null);
      if (bad) {
        return { ok: false, status: failureStatus(bad, 'REQUEST_FAILED'), error: errMsg(bad, 'تعذّر قراءة حالة الحساب') };
      }
      var hasState = extractRows(pair[0]).length > 0;
      var hasDays  = extractRows(pair[1]).length > 0;
      return { ok: true, hasData: hasState || hasDays, hasState: hasState, hasDays: hasDays };
    }).catch(function (err) {
      return { ok: false, status: 'ERROR', error: String((err && err.message) || err) };
    });
  };

  /**
   * backupDecision — حارس «أول نسخ من هذا الجهاز» كدالة صِرفة (بلا شبكة ولا كتابة):
   *   'run'     ارفع مباشرة: لهذا الحساب على هذا الجهاز نسخ مسجَّل (كامل أو جزئي)، أو آخر استرجاع
   *             كان كاملاً (replace + ok)، أو قُرئ الحساب بنجاح ولا نسخة عليه من جهاز آخر
   *   'check'   لا نعرف بعد: اقرأ remoteSummary() ثم اسأل من جديد
   *   'confirm' على الحساب نسخة لم تأتِ من هذا الجهاز: اطلب تأكيداً صريحاً
   *   'error'   تعذّرت قراءة حالة الحساب: لا يُرفع شيء
   * meta المسجَّلة لحساب آخر (أو بلا مالك) تُعامَل كأنها غير موجودة.
   *
   * @param {object} meta    ناتج getSyncMeta()
   * @param {string} userId  الحساب الحالي
   * @param {object} [remote] ناتج remoteSummary() — يُترك فارغاً في السؤال الأول
   * @returns {'run'|'check'|'confirm'|'error'}
   */
  ZadSync.backupDecision = function (meta, userId, remote) {
    var mine = metaOwnedBy(meta, userId);
    var restoredFully = !!mine.lastRestoreAt && mine.lastRestoreMode === 'replace' && mine.lastRestoreStatus === 'ok';
    if (mine.lastBackupAt || restoredFully) return 'run';
    if (remote === undefined || remote === null) return 'check';
    if (!remote.ok) return 'error';
    /* نسخة كاملة موجودة، أو أيام مرفوعة وهذا الجهاز لم يزامن يوماً قط لهذا الحساب = بيانات من جهاز آخر */
    if (remote.hasState || (remote.hasDays && !mine.lastPushedAt)) return 'confirm';
    return 'run';
  };

  /**
   * localSummary — ما الذي سيُرفع من هذا الجهاز + آخر نسخ/استرجاع (بدون أي شبكة أو كتابة)
   * الحجم محسوب بعد حذف الحقول المحلية (ما يُرفع فعلاً).
   * userId (اختياري): لو أُعطي فتواريخ آخر مزامنة/نسخ/استرجاع تُعرض فقط إن كانت لهذا الحساب.
   */
  ZadSync.localSummary = function (userId) {
    var state = readLocalState();
    var meta  = (state && isPlainObject(state.sync)) ? state.sync : {};
    if (userId !== undefined && userId !== null && userId !== '') meta = metaOwnedBy(meta, userId);
    var keys  = 0;
    var bytes = 0;
    SYNC_KEYS.forEach(function (k) {
      var raw = lsGet(k);
      if (raw === null || raw === undefined) return;
      keys++;
      try { bytes += byteLength(JSON.stringify(uploadValue(k, raw))); } catch (e) { bytes += byteLength(raw); }
    });
    return {
      found:             !!state,
      day:               appDay(state),
      days:              collectDayChanges(state, null).total,
      keys:              keys,
      bytes:             bytes,
      metaUserId:        meta.userId || null,
      lastPushedAt:      meta.lastPushedAt  || null,
      lastBackupAt:      meta.lastBackupAt  || null,
      lastBackupStatus:  meta.lastBackupAt  ? (meta.lastBackupStatus  || null) : null,
      lastRestoreAt:     meta.lastRestoreAt || null,
      lastRestoreMode:   meta.lastRestoreAt ? (meta.lastRestoreMode   || null) : null,
      lastRestoreStatus: meta.lastRestoreAt ? (meta.lastRestoreStatus || null) : null
    };
  };

  /**
   * previewPayload — يعرض الـ payload اللي هيتبعت بدون ما يبعته
   */
  ZadSync.previewPayload = function () {
    var state = readLocalState();
    if (!state) {
      return { ok: false, message: 'zad_v2 not found' };
    }
    var log_date = appDay(state);
    var payload  = buildWorshipPayload(state, log_date);
    return {
      ok:              true,
      log_date:        log_date,
      payload:         payload,
      idempotency_key: makeIdempotencyKey(log_date, payload),
      hashNow:         hashObject(state)
    };
  };

  /**
   * getLocalIntegrity — snapshot hash من zad_v2 في أي وقت
   */
  ZadSync.getLocalIntegrity = function () {
    var state = readLocalState();
    return {
      found:       !!state,
      hash:        hashObject(state),
      hasSyncMeta: !!(state && state.sync)
    };
  };

  /** getSyncMeta — نسخة من zad_v2.sync (آخر مزامنة / نسخ / استرجاع) */
  ZadSync.getSyncMeta = function () {
    var meta = readSyncMeta();
    var copy = {};
    Object.keys(meta).forEach(function (k) { copy[k] = meta[k]; });
    return copy;
  };

  /**
   * clearSyncMeta — يمسح sync metadata فقط (للـ testing) — ما بيلمسش product data
   */
  ZadSync.clearSyncMeta = function () {
    try {
      var raw = localStorage.getItem(ZAD_LS_KEY);
      if (!raw) return false;
      var state = JSON.parse(raw);
      if (!isPlainObject(state)) return false;
      delete state.sync;
      localStorage.setItem(ZAD_LS_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      return false;
    }
  };

  /* ── expose globally ───────────────────────────────────────────────── */

  window.ZadSync = ZadSync;

})();
