/**
 * زاد — API Client  (Z17)
 *
 * Z9a: health() + index()
 * Z9b: auth.login / auth.me / auth.logout
 * Z9c: worship.push / worship.list
 * Z11: auth.register
 * Z17: auth.changePassword / auth.deleteAccount / auth.logoutAll
 *      sync.push / sync.pull · state.get / state.put · reports.send
 *      errorMessage() · safe()
 *
 * القواعد الثابتة:
 *   - credentials: 'include'  على كل request
 *   - cache: 'no-store'       على كل request
 *   - لا Authorization header
 *   - لا credentials مخزّنة هنا
 *   - لا كتابة على zad_v2
 *   - لا window.STATE
 *
 * شكل النتيجة الموحّد لكل الدوال (عدا auth.register):
 *   Promise<{ ok: boolean, status: number, data: object|null, raw?: string, retryAfter?: number }>
 *   - الخطأ القادم من السيرفر موجود في  res.data.error.{code,message}
 *   - فشل الشبكة / انتهاء المهلة = Promise مرفوضة (كما كان من Z9a).
 *     استخدم ZadAPI.safe(promise) لتحويل الرفض إلى { ok:false, status:0, data:null }.
 *   - ZadAPI.errorMessage(res, fallback) يرجّع نصاً عربياً صالحاً للعرض.
 *
 * auth.register تحتفظ بشكلها الموثّق ولا ترفض أبداً:
 *   { ok:true, userId, email }
 *   { ok:false, code:'EMAIL_EXISTS'|'VALIDATION_ERROR'|'RATE_LIMITED'|'SERVER_ERROR'|'NETWORK_ERROR', ... }
 */

'use strict';

(function () {

  var ZAD_API_PREFIX = '/api/v1';
  var TIMEOUT_MS     = 10000;   /* القراءة والطلبات الخفيفة */
  var TIMEOUT_AUTH   = 20000;   /* عمليات كلمة المرور (argon2 + cold start) */
  var TIMEOUT_BULK   = 45000;   /* دفعات النسخ الاحتياطي / الاسترجاع */

  /* ── رسائل عربية ───────────────────────────────────────────────────── */

  var MSG_RATE_LIMITED = 'محاولات كثيرة خلال وقت قصير — انتظر قليلاً ثم حاول مرة أخرى.';
  var MSG_UNAVAILABLE  = 'الخادم غير متاح الآن — تحقق من اتصالك بالإنترنت ثم حاول لاحقاً.';
  var MSG_GENERIC      = 'تعذّر تنفيذ الطلب — حاول مرة أخرى.';

  /* رموز الأخطاء المعروفة ← نص عربي (الرموز غير المذكورة هنا تعرض رسالة السيرفر كما هي) */
  var CODE_AR = {
    INVALID_CREDENTIALS: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
    INVALID_INPUT:       'أدخل البريد الإلكتروني وكلمة المرور.',
    NO_SESSION:          'يلزم تسجيل الدخول أولاً.',
    SESSION_INVALID:     'انتهت الجلسة — سجّل الدخول من جديد.',
    USER_NOT_FOUND:      'الحساب غير موجود — سجّل الدخول من جديد.',
    EMAIL_EXISTS:        'هذا البريد الإلكتروني مسجّل مسبقاً.',
    QUOTA_EXCEEDED:      'تجاوزت المساحة المتاحة لحسابك على الخادم.',
    DB_UNAVAILABLE:      MSG_UNAVAILABLE,
    RATE_LIMITED:        MSG_RATE_LIMITED
  };

  /* ── helpers ───────────────────────────────────────────────────────── */

  function fetchWithTimeout(url, opts, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var controller = new AbortController();
      var timer = setTimeout(function () {
        controller.abort();
        reject(new Error('timeout'));
      }, timeoutMs || TIMEOUT_MS);

      fetch(url, Object.assign({}, opts, {
        signal:      controller.signal,
        credentials: 'include',
        cache:       'no-store'
      }))
        .then(function (r) { clearTimeout(timer); resolve(r); })
        .catch(function (e) { clearTimeout(timer); reject(e); });
    });
  }

  /**
   * safeJsonResponse — يمسك حالات السيرفر رجع non-JSON
   * (nginx 502، HTML error page، إلخ)
   * بدلاً من SyntaxError غير واضح، يرجّع:
   *   { ok: false, status: N, data: null, raw: '<first 200 chars>' }
   */
  function safeJsonResponse(r) {
    return r.text().then(function (text) {
      var out;
      var data;
      try {
        data = JSON.parse(text);
        out = { ok: r.ok, status: r.status, data: data };
      } catch (_) {
        out = { ok: false, status: r.status, data: null, raw: text.slice(0, 200) };
      }
      /* Retry-After (ثوانٍ) — يرافق 429 */
      try {
        var ra = r.headers && r.headers.get ? Number(r.headers.get('Retry-After')) : NaN;
        if (isFinite(ra) && ra > 0) { out.retryAfter = Math.ceil(ra); }
      } catch (_) {}
      return out;
    });
  }

  function get(url, timeoutMs) {
    return fetchWithTimeout(url, { method: 'GET' }, timeoutMs).then(safeJsonResponse);
  }

  function sendJson(method, url, body, timeoutMs) {
    return fetchWithTimeout(url, {
      method:  method,
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body)
    }, timeoutMs).then(safeJsonResponse);
  }

  function postJson(url, body, timeoutMs) {
    return sendJson('POST', url, body, timeoutMs);
  }

  function postNoBody(url, timeoutMs) {
    return fetchWithTimeout(url, { method: 'POST' }, timeoutMs).then(safeJsonResponse);
  }

  /** يبني query string ويتجاهل القيم الفارغة (undefined / null / '') */
  function buildQuery(params) {
    if (!params || typeof params !== 'object') { return ''; }
    var parts = [];
    Object.keys(params).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === '') { return; }
      if (Array.isArray(v)) {
        if (!v.length) { return; }
        v = v.join(',');
      }
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  /** الانتظار المقترح بصيغة مقروءة */
  function waitHint(seconds) {
    if (!seconds || !isFinite(seconds) || seconds <= 0) { return ''; }
    if (seconds < 90) { return ' (بعد ' + Math.ceil(seconds) + ' ثانية تقريباً)'; }
    return ' (بعد ' + Math.ceil(seconds / 60) + ' دقيقة تقريباً)';
  }

  /**
   * errorMessage — نص عربي صالح للعرض من أي نتيجة ZadAPI
   *   429        → «محاولات كثيرة»
   *   5xx / 0    → «الخادم غير متاح»
   *   غير ذلك    → res.data.error.message (أو نص عربي للرمز المعروف) ثم fallback
   */
  function errorMessage(res, fallback) {
    var fb = fallback || MSG_GENERIC;
    if (!res || typeof res !== 'object') { return MSG_UNAVAILABLE; }

    var status = Number(res.status) || 0;
    if (status === 429) { return MSG_RATE_LIMITED.replace(/\.$/, '') + waitHint(res.retryAfter) + '.'; }
    if (status === 0 || status >= 500) { return MSG_UNAVAILABLE; }

    var data = res.data;
    if (data && typeof data === 'object') {
      var err = data.error;
      if (err && typeof err === 'object') {
        if (err.code && Object.prototype.hasOwnProperty.call(CODE_AR, err.code)) { return CODE_AR[err.code]; }
        if (typeof err.message === 'string' && err.message) { return err.message; }
      }
      /* الشكل القديم لمسار الذكاء الاصطناعي: { error: "نص" } */
      if (typeof err === 'string' && err) { return err; }
      if (typeof data.detail === 'string' && data.detail) { return data.detail; }
    }
    return fb;
  }

  /** رمز الخطأ القادم من السيرفر (أو '' إن لم يوجد) */
  function errorCode(res) {
    var err = res && res.data && res.data.error;
    return (err && typeof err === 'object' && typeof err.code === 'string') ? err.code : '';
  }

  /**
   * safe — يحوّل الرفض (شبكة / مهلة) إلى نتيجة عادية:
   *   { ok:false, status:0, data:null, networkError:true, detail:'...' }
   */
  function safe(promise) {
    return Promise.resolve(promise).then(
      function (res) { return res; },
      function (err) {
        return { ok: false, status: 0, data: null, networkError: true, detail: String((err && err.message) || err) };
      }
    );
  }

  /* ── public API ─────────────────────────────────────────────────────── */

  window.ZadAPI = {

    /* Z9a */
    health: function () {
      return get('/health/ready');
    },

    index: function () {
      return get(ZAD_API_PREFIX);
    },

    /* Z9b + Z11 + Z17 */
    auth: {
      login: function (email, password) {
        return postJson(ZAD_API_PREFIX + '/auth/login', { email: email, password: password }, TIMEOUT_AUTH);
      },

      me: function () {
        return get(ZAD_API_PREFIX + '/auth/me');
      },

      /**
       * register — الشكل الموثّق (لا يرفض أبداً):
       *   201 → { ok:true, userId, email }
       *   409 → { ok:false, code:'EMAIL_EXISTS' }
       *   422 → { ok:false, code:'VALIDATION_ERROR', detail }
       *   429 → { ok:false, code:'RATE_LIMITED', status:429, retryAfter? }
       *   غيره → { ok:false, code:'SERVER_ERROR', status }
       *   شبكة → { ok:false, code:'NETWORK_ERROR', detail }
       * كل نتيجة فاشلة تحمل أيضاً message عربية جاهزة للعرض.
       */
      register: function (email, password) {
        return postJson(ZAD_API_PREFIX + '/auth/register', { email: email, password: password }, TIMEOUT_AUTH)
          .then(function (res) {
            var data = res.data || {};
            if (res.status === 201) {
              return { ok: true, status: 201, userId: data.userId, email: data.email };
            }
            if (res.status === 409) {
              return { ok: false, status: 409, code: 'EMAIL_EXISTS', message: errorMessage(res) };
            }
            if (res.status === 422) {
              var detail = data.detail || (data.error && data.error.message) || '';
              return { ok: false, status: 422, code: 'VALIDATION_ERROR', detail: detail, message: detail || errorMessage(res) };
            }
            if (res.status === 429) {
              return { ok: false, status: 429, code: 'RATE_LIMITED', retryAfter: res.retryAfter, message: errorMessage(res) };
            }
            return { ok: false, status: res.status, code: 'SERVER_ERROR', message: errorMessage(res) };
          })
          .catch(function (err) {
            return { ok: false, status: 0, code: 'NETWORK_ERROR', detail: String(err), message: MSG_UNAVAILABLE };
          });
      },

      logout: function () {
        return postNoBody(ZAD_API_PREFIX + '/auth/logout');
      },

      /** logoutAll — يلغي كل جلسات الحساب على كل الأجهزة → { status:'ok', revoked } */
      logoutAll: function () {
        return postNoBody(ZAD_API_PREFIX + '/auth/logout-all');
      },

      /** changePassword → 200 { status:'ok' } | 401 INVALID_CREDENTIALS | 422 VALIDATION_ERROR | 429 */
      changePassword: function (currentPassword, newPassword) {
        return postJson(
          ZAD_API_PREFIX + '/auth/change-password',
          { currentPassword: currentPassword, newPassword: newPassword },
          TIMEOUT_AUTH
        );
      },

      /** deleteAccount — حذف نهائي للحساب وبياناته على السيرفر → 200 { status:'ok' } | 401 | 429 */
      deleteAccount: function (password) {
        return sendJson('DELETE', ZAD_API_PREFIX + '/auth/account', { password: password }, TIMEOUT_AUTH);
      }
    },

    /* Z9c — worship logs */
    worship: {
      /**
       * push — ترسل سجل عبادة ليوم معين
       * @param {string}  log_date          "YYYY-MM-DD"
       * @param {object}  payload           { worship, streak, takbeer_total, history_today? }
       * @param {string}  [idempotency_key] اختياري
       */
      push: function (log_date, payload, idempotency_key) {
        var body = { log_date: log_date, payload: payload };
        if (idempotency_key) { body.idempotency_key = idempotency_key; }
        return postJson(ZAD_API_PREFIX + '/worship/logs', body);
      },

      /**
       * list — تجيب سجلات المستخدم المصادق
       * @param {object} [params] { since:'YYYY-MM-DD', after_seq:int, limit:1..100, order:'asc'|'desc' }
       */
      list: function (params) {
        return get(ZAD_API_PREFIX + '/worship/logs' + buildQuery(params));
      }
    },

    /* Z17 — delta sync لسجلات العبادة */
    sync: {
      /**
       * push — دفعة تغييرات (حتى 50)
       * @param {Array<{log_date, payload, idempotency_key?}>} changes
       * → { results:[{log_date,status,server_seq?,error?}], meta:{...} }
       */
      push: function (changes) {
        return postJson(ZAD_API_PREFIX + '/sync/push', { changes: changes }, TIMEOUT_BULK);
      },

      /**
       * pull — الصفوف التي server_seq لها > after_seq
       * → { data:[{id,log_date,payload,server_seq,created_at,updated_at}], meta:{count,has_more,next_after_seq} }
       */
      pull: function (after_seq, limit) {
        var body = { after_seq: Number(after_seq) || 0 };
        if (limit !== undefined && limit !== null) { body.limit = limit; }
        return postJson(ZAD_API_PREFIX + '/sync/pull', body, TIMEOUT_BULK);
      }
    },

    /* Z17 — مخزن مفاتيح/قيم لكل مستخدم (النسخ الاحتياطي الكامل) */
    state: {
      /**
       * get — صفحة من مفاتيح المستخدم
       * @param {object} [params] { after_seq:int, limit:1..200, keys:string[]|string }
       * → { data:[{key,value,deleted,client_updated_at,server_seq,updated_at}], meta:{count,has_more,next_after_seq} }
       */
      get: function (params) {
        return get(ZAD_API_PREFIX + '/state' + buildQuery(params), TIMEOUT_BULK);
      },

      /**
       * put — حفظ حتى 100 مفتاح
       * @param {Array<{key, value, client_updated_at?, deleted?}>} items
       * → { results:[{key,status,server_seq?,error?}], meta:{saved,unchanged,deleted,rejected,last_seq} }
       */
      put: function (items) {
        return sendJson('PUT', ZAD_API_PREFIX + '/state', { items: items }, TIMEOUT_BULK);
      }
    },

    /* Z17 — بلاغات المشاكل (الجلسة اختيارية) */
    reports: {
      /**
       * send — { message (مطلوب), kind?, page?, contact?, details?, appVersion? }
       * → 201 { status:'ok', id } | 422 VALIDATION_ERROR | 429 | 503
       */
      send: function (report) {
        return postJson(ZAD_API_PREFIX + '/reports', report || {}, TIMEOUT_AUTH);
      }
    },

    /* helpers */
    errorMessage: errorMessage,
    errorCode:    errorCode,
    safe:         safe
  };

})();
