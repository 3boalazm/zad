# ZAD — الواجهة الخلفية على Vercel (الدليل المرجعي)

هذا هو المرجع المعتمد لتشغيل الـ API الخاص بتطبيق زاد على Vercel مع قاعدة بيانات PostgreSQL مُدارة.
كل ما فيه مأخوذ من الكود الحالي (`backend-src/`, `api/`, `backend-scripts/migrate.mjs`, `backend-scripts/smoke_vercel.mjs`, `vercel.json`, `package.json`).
المجموعة التكاملية شُغِّلت على PostgreSQL حقيقي ونجحت كاملة (التفاصيل في القسم [9](#الاختبارات))، لكن **لا يوجد نشر على Vercel بعد**؛ ما تحقّق منه وما لم يُجرَّب مذكور صراحةً في القسم [11](#11-ما-تحقق-منه-وما-لم-يُتحقق-منه-بعد).

الإصدار الموثَّق: `API_VERSION = 0.8.0` (في `backend-src/app.ts`).

## المحتويات

1. [المعمارية على Vercel](#1-المعمارية-على-vercel)
2. [لماذا كانت كل مسارات البيانات ترجع 503 وما الذي تغيّر](#2-لماذا-كانت-كل-مسارات-البيانات-ترجع-503-وما-الذي-تغيّر)
3. [قاعدة البيانات](#3-قاعدة-البيانات)
4. [مرجع المخطط (Schema)](#4-مرجع-المخطط-schema)
5. [الهجرات (Migrations)](#5-الهجرات-migrations)
6. [متغيرات البيئة](#6-متغيرات-البيئة)
7. [مرجع المسارات (Endpoints)](#7-مرجع-المسارات-endpoints)
8. [أول نشر خطوة بخطوة + استكشاف الأعطال](#8-أول-نشر-خطوة-بخطوة)
9. [التطوير المحلي](#9-التطوير-المحلي)
10. [ما لا تغطيه هذه الواجهة الخلفية](#10-ما-لا-تغطيه-هذه-الواجهة-الخلفية)
11. [ما تحقق منه وما لم يُتحقق منه بعد](#11-ما-تحقق-منه-وما-لم-يُتحقق-منه-بعد)

---

## 1. المعمارية على Vercel

```
المتصفح (PWA — نفس الـ origin)
  │
  ├─ ملفات ثابتة (HTML/JS/CSS/خطوط/أيقونات) ──► Vercel CDN ◄── public/  (ينتجه build-static.mjs)
  │
  └─ /api/*  و  /health*  ──(rewrites في vercel.json)──► Function واحدة: api/index.ts
                                                            │  export { default } from '../backend-src/app.js'
                                                            ▼
                                                   Express app  (backend-src/app.ts)
                                                            │
                         ┌──────────────────────────────────┼──────────────────────────────┐
                         ▼                                  ▼                              ▼
              PostgreSQL (DATABASE_URL)        api.groq.com + mcp.tafsir.net        hadeethenc.com
              auth / worship / sync /          (المساعد الذكي /api/gemini)          (وسيط المكتبة)
              state / reports / rate limits

Vercel Cron (يومياً 03:17 UTC) ──► GET /api/v1/maintenance/cleanup
```

### Function واحدة

- `api/index.ts` سطر واحد يعيد تصدير التطبيق من `backend-src/app.ts`. الكود الفعلي خارج مجلد `api/` عمداً حتى لا يعدّ Vercel كل ملف TypeScript دالة مستقلة.
- `backend-src/app.ts` يصدّر `createApp()` (يستخدمها `server.ts` والاختبارات) ويصدّر افتراضياً تطبيق Express جاهزاً (هذا ما يستدعيه Vercel).
- Vercel هو من يترجم `api/index.ts`؛ السكربت `npm run build:api` (الذي يكتب `dist/`) يُستخدم للاختبارات والتشغيل الذاتي فقط وليس جزءاً من النشر.
- إعدادات الدالة في `vercel.json`:
  - `maxDuration: 60` ثانية.
  - `includeFiles: node_modules/argon2/prebuilds/linux-x64/**` لضمّ الملف الثنائي لمكتبة argon2 إلى حزمة الدالة.
- `express.json` بحد 256 KB لكل المسارات، و2 MB تحت `/api/v1/state`.
- كل الردود تحمل `Cache-Control: no-store` افتراضياً (ما عدا ردود المكتبة الناجحة) و`X-Request-Id`.
- لا يوجد CORS: الـ API على نفس الـ origin مع الصفحات.
- على Vercel يُفعَّل `trust proxy` تلقائياً، فيكون `req.ip` عنوان العميل الحقيقي.

### الموقع الثابت

- `buildCommand` هو `npm run build` = `node build-static.mjs && node backend-scripts/migrate.mjs --on-build`.
- `build-static.mjs` يمسح `public/` ثم ينسخ إليه:
  - ملفات الجذر ذات الامتدادات `.html .js .css .png .svg .txt .xml` وملف `manifest.json`.
  - المجلدات `.well-known`, `css`, `fonts`, `icons`, `i18n`, `js`, `tools`.
  - يستثني `js/gemini.js` و`js/gemini.min.js` (كود خادم قديم لا يُنشر؛ المساعد الذكي صار داخل الـ API).
- `outputDirectory` هو `public`، و`framework` قيمته `null` (لا إطار عمل).
- `.vercelignore` يمنع رفع: ملفات `.env*` (عدا `.env.example`)، `dist/`, `public/`, `node_modules/`, الاختبارات، `docs/`, ملفات `*.md`، وكل `backend-scripts/` **ما عدا** `migrate.mjs` (لأن البناء قد يطبّق الهجرات).

### Rewrites

| المصدر | الوجهة |
|---|---|
| `/health` | `/api/index` |
| `/health/(.*)` | `/api/index` |
| `/api` | `/api/index` |
| `/api/(.*)` | `/api/index` |

أي مسار آخر يُخدَّم من `public/`.

### المنطقة (Region)

`vercel.json` يثبّت الدالة في `fra1` (فرانكفورت). الطلب الواحد ينفّذ عدة استعلامات متتالية (التحقق من الجلسة، عدّاد rate limit، ثم استعلامات المسار؛ و`PUT /state` وحده أربعة إلى خمسة استعلامات داخل transaction). كل استعلام رحلة شبكة كاملة، فإذا كانت قاعدة البيانات في منطقة بعيدة يتضاعف التأخير بعدد الاستعلامات. لذلك:

- أنشئ قاعدة البيانات في أقرب منطقة لفرانكفورت (على Neon: `AWS eu-central-1`).
- إن كانت القاعدة في منطقة أخرى فغيّر `regions` في `vercel.json` لتطابقها، لا العكس.

### Cron

```json
"crons": [{ "path": "/api/v1/maintenance/cleanup", "schedule": "17 3 * * *" }]
```

- مرة يومياً، الساعة 03:17 بتوقيت UTC، بطلب `GET`.
- Vercel يرسل `Authorization: Bearer <CRON_SECRET>` إذا كان المتغير `CRON_SECRET` معرّفاً في المشروع.
- بدون `CRON_SECRET` يرد المسار `503 CRON_NOT_CONFIGURED` ولا يُحذف شيء.
- تفاصيل ما يُحذف في [مسار الصيانة](#79-الصيانة-maintenance).

---

## 2. لماذا كانت كل مسارات البيانات ترجع 503 وما الذي تغيّر

**السبب:** كان الـ pool يُنشأ داخل `backend-src/server.ts` فقط. هذا الملف هو نقطة الدخول للتشغيل الذاتي (`npm run dev` / `npm start`) ولا يعمل على Vercel إطلاقاً؛ هناك نقطة الدخول هي `api/index.ts` ← `app.ts`. فكانت `getPool()` ترجع `null` دائماً، وكل مسار يحتاج قاعدة البيانات يرد `503 DB_UNAVAILABLE` حتى مع ضبط `DATABASE_URL` بشكل صحيح.

**التغيير:** `getPool()` في `backend-src/db/index.ts` صارت تنشئ الـ pool عند أول استخدام (lazy) من `config.databaseUrl` وتحتفظ به على مستوى الـ module (أي طوال عمر نسخة الدالة). ترجع `null` في حالتين فقط: لا يوجد `DATABASE_URL`/`POSTGRES_URL`، أو فشل إنشاء الـ pool. `server.ts` يستدعي نفس الدالة عند الإقلاع.

إضافات مرتبطة في نفس الملف:

- على Vercel يُسجَّل الـ pool عبر `attachDatabasePool()` من `@vercel/functions` (إن توفّرت) لتحرير الاتصالات الخاملة قبل تعليق النسخة.
- أعمدة `DATE` ترجع نصاً `YYYY-MM-DD` (type parser 1082) بدل كائن `Date`.
- `GET /health/ready` يرد 503 على النشر الإنتاجي إذا لم تُضبط قاعدة البيانات، فلا يمرّ هذا الخطأ صامتاً مرة أخرى.

---

## 3. قاعدة البيانات

### المزوّد

الكود لا يعتمد على مزوّد بعينه: `node-postgres` (`pg`) مع SQL عادي، بلا ORM وبلا امتدادات سوى `pgcrypto` (لـ `gen_random_uuid()`، ينشئه `001_init.sql`). أي PostgreSQL مُدار يصلح. المُوصى به **Neon** لأن تكامله مع Vercel يحقن `DATABASE_URL` (pooled) و`DATABASE_URL_UNPOOLED` (direct) تلقائياً، وهما الاسمان اللذان يقرأهما الكود.

كل الاستعلامات متوافقة مع pooler بنمط transaction: الأقفال المستخدمة هي `pg_advisory_xact_lock` (على مستوى الـ transaction)، ولا يوجد `LISTEN` ولا prepared statements مسمّاة ولا أقفال على مستوى الـ session.

### رابطان: pooled للتشغيل و direct للهجرات

| الاستخدام | المتغير | النوع |
|---|---|---|
| طلبات الـ API (runtime) | `DATABASE_URL` (البديل: `POSTGRES_URL`) | **pooled** — على Neon اسم الـ host يحتوي `-pooler` |
| `npm run migrate` | `DATABASE_URL_UNPOOLED` | **direct** (بدون pooler) |

- لماذا pooled للتشغيل: كل نسخة من الدالة تفتح حتى `DB_POOL_MAX` اتصالاً، وعدد النسخ يتغير مع الحمل. الـ pooler يمنع استنزاف حد الاتصالات في PostgreSQL.
- لماذا direct للهجرات: أوامر DDL تُنفَّذ على اتصال مباشر. إن لم يوجد رابط direct يستخدم السكربت `DATABASE_URL`.
- ترتيب بحث `migrate.mjs` عن الرابط (أول متغير معرّف): `MIGRATE_DATABASE_URL` ← `DATABASE_URL_UNPOOLED` ← `POSTGRES_URL_NON_POOLING` ← `DATABASE_URL` ← `POSTGRES_URL`.
- الرابط يجب أن يبدأ بـ `postgresql://` أو `postgres://`. غير ذلك يجعل `config/index.ts` يرمي خطأً عند التحميل، فتفشل الدالة كلها.

### قواعد TLS (`buildPoolConfig`)

بالترتيب، أول قاعدة تنطبق هي المعتمدة:

| # | الحالة | النتيجة |
|---|---|---|
| 1 | الرابط يحتوي `sslmode=` أو `ssl=` | خيار `ssl` لا يُضبط في الكود؛ `pg` يتبع الرابط |
| 2 | `DB_SSL` = `false` أو `disable` أو `0` | اتصال TCP بلا تشفير |
| 3 | `DB_SSL` = `no-verify` | TLS بدون التحقق من الشهادة (تجنّبه) |
| 4 | `DB_SSL` = `true` أو `require` أو `1` | TLS مع التحقق من الشهادة |
| 5 | غير ذلك | TLS مع التحقق لأي host بعيد، وTCP عادي لـ `localhost` / `127.0.0.1` / `::1` / `*.localhost` |

ملاحظات:

- `DB_SSL` لا أثر له إذا كان الرابط نفسه يحمل `sslmode` أو `ssl`.
- `sslmode=require` أو `prefer` أو `verify-ca` في الرابط يُعاد كتابتها إلى `sslmode=verify-full` قبل إنشاء الـ pool (`normalizeSslMode`). هذا هو سلوك `pg` 8 الفعلي أصلاً (تحقق كامل من الشهادة)؛ الكتابة الصريحة تثبّته وتُسكت تحذير الإصدار القادم. الرابط الذي يحتوي `uselibpqcompat=true` يُترك كما هو.
- `migrate.mjs` يطبّق القواعد نفسها.

### حجم الـ pool

| الإعداد | على Vercel (serverless) | تشغيل ذاتي |
|---|---|---|
| `max` الافتراضي | 5 | 10 |
| `idleTimeoutMillis` | 5 ثوانٍ | 30 ثانية |
| `connectionTimeoutMillis` | 10 ثوانٍ | 10 ثوانٍ |

`DB_POOL_MAX` يغيّر `max` (عدد صحيح من 1 إلى 50؛ أي قيمة أخرى تُهمل ويُستخدم الافتراضي). مهلة الاتصال 10 ثوانٍ تغطي إيقاظ قاعدة بيانات متوقفة (scale to zero).

---

## 4. مرجع المخطط (Schema)

المصدر: `api/db/migrations/001..008`. كل الجداول في `public`.

### نظرة عامة

| الجدول | الهجرة | الغرض |
|---|---|---|
| `db_migrations` | 001 | سجل الهجرات المطبّقة |
| `users` | 002 | هوية المستخدم (الصف الأب لكل بياناته) |
| `worship_log` | 003 | سجل العبادة اليومي — صف لكل (مستخدم، يوم) |
| `sync_cursors` | 004 | آخر `server_seq` لكل مستخدم في مزامنة العبادة |
| `idempotency_keys` | 004 | ردود محفوظة لمنع تكرار الكتابة عند إعادة المحاولة |
| `users_auth` | 005 | بيانات الدخول (بريد + تجزئة كلمة المرور) |
| `sessions` | 005 | الجلسات (تجزئة SHA-256 للرمز) |
| `login_events` | 005 | سجل تدقيق لمحاولات الدخول |
| `rate_limits` | 006 | عدّادات rate limiting |
| `user_state` | 007 | نسخة احتياطية عامة key/value لمفاتيح localStorage |
| `reports` | 008 | بلاغات المشاكل والملاحظات |

يُنشئ `001_init.sql` أيضاً الامتداد `pgcrypto` والدالة `fn_set_updated_at()` التي تستخدمها triggers تحديث `updated_at` في: `users`, `worship_log`, `sync_cursors`, `users_auth`, `sessions`, `user_state`.

### `db_migrations`

| العمود | النوع | ملاحظات |
|---|---|---|
| `version` | `INTEGER` PK | رقم الهجرة (1..8) |
| `name` | `TEXT NOT NULL` | مثل `006_hardening` |
| `applied_at` | `TIMESTAMPTZ` | افتراضي `now()` |

### `users`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | `UUID` PK | افتراضي `gen_random_uuid()`؛ مسار التسجيل يولّده في الكود |
| `is_anonymous` | `BOOLEAN NOT NULL` | افتراضي `true`؛ التسجيل يكتب `false` |
| `display_name` | `TEXT` | اختياري |
| `locale` | `TEXT NOT NULL` | افتراضي `'ar'` |
| `deleted_at` | `TIMESTAMPTZ` | حذف ناعم؛ استعلامات الدخول تشترط `deleted_at IS NULL` |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | |

فهرس: `idx_users_active (created_at DESC) WHERE deleted_at IS NULL`.

### `users_auth`

| العمود | النوع | ملاحظات |
|---|---|---|
| `user_id` | `UUID` PK | FK ← `users(id)` `ON DELETE CASCADE` |
| `email` | `VARCHAR(254) NOT NULL` | يُخزَّن بأحرف صغيرة |
| `password_hash` | `TEXT NOT NULL` | سلسلة PHC لـ argon2id |
| `email_verified` | `BOOLEAN NOT NULL` | افتراضي `false`؛ لا يوجد مسار تحقق من البريد حالياً |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | |

فهرس فريد: `idx_users_auth_email_lower (LOWER(email))` — البريد فريد دون حساسية لحالة الأحرف.

### `sessions`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | `UUID` PK | |
| `user_id` | `UUID NOT NULL` | FK ← `users(id)` `ON DELETE CASCADE` |
| `token_hash` | `TEXT NOT NULL UNIQUE` | SHA-256 للرمز؛ الرمز الخام لا يُخزَّن أبداً |
| `ip_address`, `user_agent` | `TEXT` | للتدقيق |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | 30 يوماً من الإنشاء |
| `revoked_at` | `TIMESTAMPTZ` | يُضبط عند الخروج أو تغيير كلمة المرور |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | |

فهارس: `idx_sessions_token_hash_active (token_hash) WHERE revoked_at IS NULL`، `idx_sessions_user_id`، `idx_sessions_expires_at (expires_at) WHERE revoked_at IS NULL`، و`idx_sessions_revoked_at (revoked_at) WHERE revoked_at IS NOT NULL` (من 006).

### `login_events`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | `UUID` PK | |
| `user_id` | `UUID` | FK ← `users(id)` `ON DELETE SET NULL`؛ `NULL` إن لم يوجد الحساب |
| `email_attempted` | `VARCHAR(254) NOT NULL` | البريد المُرسَل في الطلب |
| `success` | `BOOLEAN NOT NULL` | |
| `ip_address`, `user_agent` | `TEXT` | |
| `failure_reason` | `TEXT` | القيم التي يكتبها الكود: `invalid_password`, `user_not_found`, `input_too_long` |
| `created_at` | `TIMESTAMPTZ` | |

فهارس: `idx_login_events_user_id (user_id, created_at DESC) WHERE user_id IS NOT NULL`، `idx_login_events_email_failed (LOWER(email_attempted), created_at DESC) WHERE success = false`، و`idx_login_events_created (created_at)` (من 006).

### `worship_log`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | `UUID` PK | |
| `user_id` | `UUID NOT NULL` | FK ← `users(id)` `ON DELETE CASCADE` |
| `log_date` | `DATE NOT NULL` | |
| `payload` | `JSONB NOT NULL` | افتراضي `'{}'` |
| `server_seq` | `BIGINT NOT NULL` | تسلسل تصاعدي لكل مستخدم (`MAX+1` تحت قفل استشاري) |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | |

قيد فريد: `(user_id, log_date)`. فهارس: `idx_worship_log_user_date (user_id, log_date DESC)` و`idx_worship_log_user_seq (user_id, server_seq)` (من 006).

### `sync_cursors`

| العمود | النوع | ملاحظات |
|---|---|---|
| `user_id` | `UUID` PK | FK ← `users(id)` `ON DELETE CASCADE` |
| `last_seq` | `BIGINT NOT NULL` | أعلى `server_seq` كُتب للمستخدم |
| `updated_at` | `TIMESTAMPTZ` | |

### `idempotency_keys`

| العمود | النوع | ملاحظات |
|---|---|---|
| `key` | `TEXT` | المفتاح الذي يرسله العميل |
| `user_id` | `UUID NOT NULL` | FK ← `users(id)` `ON DELETE CASCADE` |
| `status` | `INTEGER` | كود HTTP للرد المحفوظ |
| `body` | `JSONB` | جسم الرد المحفوظ |
| `created_at` | `TIMESTAMPTZ` | |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | افتراضي `now() + 24 hours` |

المفتاح الأساسي `(user_id, key)` — المفاتيح معزولة لكل مستخدم. فهارس: `idx_idempotency_keys_user`، `idx_idempotency_keys_expires`.

### `rate_limits`

| العمود | النوع | ملاحظات |
|---|---|---|
| `bucket` | `TEXT NOT NULL` | `<اسم>:<تجزئة>` — تجزئة SHA-256 مقتطعة، لا IP ولا بريد خام |
| `window_start` | `TIMESTAMPTZ NOT NULL` | بداية النافذة الثابتة |
| `hits` | `INTEGER NOT NULL` | |
| `expires_at` | `TIMESTAMPTZ NOT NULL` | بداية النافذة + ضعف طولها |

المفتاح الأساسي `(bucket, window_start)`. فهرس: `idx_rate_limits_expires`.

### `user_state`

| العمود | النوع | ملاحظات |
|---|---|---|
| `user_id` | `UUID NOT NULL` | FK ← `users(id)` `ON DELETE CASCADE` |
| `key` | `TEXT NOT NULL` | اسم مفتاح localStorage؛ قيد `char_length(key) BETWEEN 1 AND 64` |
| `value` | `JSONB` | `NULL` عند الحذف |
| `deleted` | `BOOLEAN NOT NULL` | tombstone لنشر الحذف إلى الأجهزة الأخرى |
| `client_updated_at` | `TIMESTAMPTZ` | وقت آخر تغيير على الجهاز (تلميح فقط) |
| `server_seq` | `BIGINT NOT NULL` | تسلسل تصاعدي لكل مستخدم |
| `created_at`, `updated_at` | `TIMESTAMPTZ` | |

المفتاح الأساسي `(user_id, key)`. فهرس: `idx_user_state_user_seq (user_id, server_seq)`.

تعليق الهجرة يصف المفتاح بأنه «allow-listed by the API»؛ التنفيذ الفعلي يتحقق من **شكل** المفتاح فقط (`^[A-Za-z][A-Za-z0-9_.:-]{0,63}$`) ولا توجد قائمة أسماء مسموحة في الخادم.

### `reports`

| العمود | النوع | ملاحظات |
|---|---|---|
| `id` | `UUID` PK | |
| `user_id` | `UUID` | FK ← `users(id)` `ON DELETE SET NULL`؛ البلاغ المجهول مسموح |
| `kind` | `TEXT NOT NULL` | افتراضي `'problem'`؛ طول 1..32 |
| `message` | `TEXT NOT NULL` | طول 1..5000 |
| `page`, `contact` | `TEXT` | |
| `details` | `JSONB NOT NULL` | افتراضي `'{}'` |
| `user_agent`, `app_version` | `TEXT` | |
| `ip_hash` | `TEXT` | تجزئة مقتطعة للـ IP؛ الـ IP الخام لا يُخزَّن |
| `status` | `TEXT NOT NULL` | `new` (افتراضي) / `seen` / `resolved` / `spam` |
| `created_at` | `TIMESTAMPTZ` | |

فهارس: `idx_reports_created (created_at DESC)`، `idx_reports_status (status, created_at DESC)`.
لا يوجد مسار API لقراءة البلاغات أو تغيير `status`؛ ذلك يتم مباشرة في قاعدة البيانات.

### ما يحدث عند حذف الحساب

`DELETE /api/v1/auth/account` يحذف صف `users`، فيتبعه بالـ CASCADE: `users_auth`, `sessions`, `worship_log`, `sync_cursors`, `idempotency_keys`, `user_state`. صفوف `reports` تبقى مع `user_id = NULL`. صفوف `login_events` تُحذف صراحةً في نفس الـ transaction (بالـ `user_id` وبالبريد).

---

## 5. الهجرات (Migrations)

المنفّذ: `backend-scripts/migrate.mjs`. يقرأ الملفات المطابقة للنمط `NNN_name.sql` من `api/db/migrations/` بالترتيب، ويطبّق كل ملف غير مسجَّل في `db_migrations` داخل transaction خاصة به، ثم يسجّله. إعادة التشغيل آمنة. محلياً يقرأ `.env.local` ثم `.env` من جذر المشروع.

### الأوامر

```bash
npm run migrate            # يطبّق الهجرات المعلّقة
npm run migrate:status     # يعرض applied / PENDING ولا يغيّر شيئاً
node backend-scripts/migrate.mjs --dry-run   # نفس العرض مع عبارة "dry run, nothing changed"
```

- يطبع اسم المتغير المستخدم واسم الـ host (لا يطبع كلمة المرور).
- بلا رابط قاعدة بيانات: يخرج بكود 1 مع قائمة المتغيرات المقبولة.
- فشل أي هجرة: `ROLLBACK` لتلك الهجرة وخروج بكود 1؛ ما سبقها يبقى مطبّقاً.
- تشغيلان متزامنان: كل هجرة تأخذ `pg_advisory_xact_lock(hashtext('zad_db_migrations'))` ثم تعيد التحقق، فلا تُطبَّق مرتين.

### `MIGRATE_ON_BUILD`

`npm run build` ينتهي بـ `node backend-scripts/migrate.mjs --on-build`. سلوك `--on-build`:

| الحالة | النتيجة |
|---|---|
| `MIGRATE_ON_BUILD` غير `1` | تخطٍّ (خروج 0) — هذا هو الوضع الافتراضي |
| `MIGRATE_ON_BUILD=1` على Vercel و`VERCEL_ENV` ليس `production` | تخطٍّ (خروج 0)؛ نشرات preview لا تغيّر المخطط |
| `MIGRATE_ON_BUILD=1` على Vercel production | تُطبَّق الهجرات المعلّقة أثناء البناء |
| `MIGRATE_ON_BUILD=1` ولا يوجد رابط قاعدة بيانات | تخطٍّ مع رسالة (خروج 0) |
| فشل هجرة أثناء البناء | خروج 1، فيفشل البناء ولا يُنشر الإصدار |

تنبيهان:

- لكي يعمل ذلك يجب أن يكون رابط قاعدة البيانات (ويُفضَّل `DATABASE_URL_UNPOOLED`) متاحاً لبيئة Production وقت البناء.
- شرط «production فقط» يُفحص عندما `VERCEL=1`. إذا وضعت `MIGRATE_ON_BUILD=1` في `.env.local` ثم شغّلت `npm run build` محلياً فستُطبَّق الهجرات على القاعدة المذكورة في `.env.local`.

### إضافة الهجرة 009

1. أنشئ `api/db/migrations/009_<name>.sql`. الاسم يجب أن يطابق `^\d{3}_[A-Za-z0-9_]+\.sql$`، ورقم الإصدار لا يتكرر (التكرار يوقف المنفّذ).
2. اجعلها idempotent مثل البقية: `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, وفحص `pg_trigger` قبل إنشاء trigger.
3. لا تضع `BEGIN`/`COMMIT` داخل الملف: المنفّذ يلفّه في transaction. للسبب نفسه لا يصلح `CREATE INDEX CONCURRENTLY`.
4. أنهِ الملف بسطر التسجيل كما في الملفات الحالية (المنفّذ يسجّل أيضاً، والتكرار غير ضار بسبب `ON CONFLICT DO NOTHING`):
   ```sql
   INSERT INTO db_migrations (version, name)
   VALUES (9, '009_<name>')
   ON CONFLICT (version) DO NOTHING;
   ```
5. لا تعدّل هجرة طُبّقت؛ المنفّذ يتخطى أي إصدار مسجَّل. التغيير اللاحق = هجرة جديدة.
6. `npm run migrate:status` ثم `npm run migrate`، وحدّث القسم 4 من هذا الدليل.
7. إن كان الجدول الجديد يحتاج تنظيفاً دورياً فأضف خطوة إلى `CLEANUP_STEPS` في `backend-src/maintenance/maintenance.router.ts`.

---

## 6. متغيرات البيئة

على Vercel: Project → Settings → Environment Variables. محلياً: `.env.local` في جذر المشروع (انسخ `.env.example`). لا تضع قيماً حقيقية في أي ملف يُرفع إلى المستودع.

### متغيرات تضبطها أنت

| الاسم | مطلوب؟ | أين يُقرأ | شكل القيمة (مثال بلا أسرار) |
|---|---|---|---|
| `DATABASE_URL` | نعم لكل مسارات البيانات | `backend-src/config/index.ts` | `postgresql://USER:PASSWORD@HOST/DB?sslmode=require` (الرابط pooled) |
| `POSTGRES_URL` | لا — بديل يُقرأ إذا غاب `DATABASE_URL` | `config/index.ts`, `migrate.mjs` | نفس الشكل |
| `DATABASE_URL_UNPOOLED` | مُوصى به للهجرات | `backend-scripts/migrate.mjs` | نفس الشكل، host مباشر بلا pooler |
| `MIGRATE_DATABASE_URL` | لا — يتقدّم على كل روابط الهجرة | `migrate.mjs` | نفس الشكل |
| `POSTGRES_URL_NON_POOLING` | لا — بديل لرابط direct | `migrate.mjs` | نفس الشكل |
| `DB_SSL` | لا | `db/index.ts` (`buildPoolConfig`), `migrate.mjs` | `false` / `disable` / `true` / `require` / `no-verify` |
| `DB_POOL_MAX` | لا | `db/index.ts` | عدد صحيح `1`..`50` |
| `MIGRATE_ON_BUILD` | لا | `migrate.mjs --on-build` | `1` |
| `GROQ_API_KEY` | نعم للمساعد الذكي فقط | `config/index.ts` ← `ai/ai.router.ts` | مفتاح Groq (نص سري) |
| `CRON_SECRET` | نعم لمهمة التنظيف | `config/index.ts` ← `maintenance/maintenance.router.ts` | نص عشوائي طويل |

### للتشغيل الذاتي فقط (لا تعرّفها على Vercel)

| الاسم | الافتراضي | أين يُقرأ | ملاحظات |
|---|---|---|---|
| `PORT` | `4010` | `config/index.ts` ← `server.ts` | عدد صحيح 1..65535 |
| `NODE_ENV` | `development` | `config/index.ts` | `production` يفعّل Secure cookie ويخفي stack traces |
| `API_PREFIX` | `/api/v1` | `config/index.ts` ← `app.ts` | يجب أن يبدأ بـ `/`. الواجهة الأمامية و`vercel.json` (مسار cron) يفترضان `/api/v1` |
| `TRUST_PROXY` | غير مضبوط (= `false`) | `app.ts` | عدد الـ proxies أمام الـ API (nginx = `1`) أو `true` |

### متغيرات تضبطها المنصة ويقرأها الكود

| الاسم | الأثر |
|---|---|
| `VERCEL` | `=1` ⇒ `config.isVercel`، `trust proxy`، إعدادات pool للـ serverless، تسجيل الـ pool في `attachDatabasePool`، وعدم تحميل ملفات `.env` |
| `VERCEL_ENV` | أي قيمة غير `development` على Vercel ⇒ `config.isProduction = true`؛ وتحدد هل يعمل `--on-build` |
| `AWS_LAMBDA_FUNCTION_NAME` | وجوده يفعّل إعدادات pool للـ serverless أيضاً |

بعد تغيير أي متغير على Vercel يلزم نشر جديد ليصل إلى الدالة.

سكربت الفحص `backend-scripts/smoke_vercel.mjs` يقرأ متغيراً واحداً من بيئة الجهاز الذي يشغّله (لا من Vercel): `VERCEL_AUTOMATION_BYPASS_SECRET`، ويرسله في الترويسة `x-vercel-protection-bypass` لاختبار نشر preview محمي. التفاصيل في [القسم 8](#سكربت-الفحص-smoke_vercelmjs).

---

## 7. مرجع المسارات (Endpoints)

المسارات مركّبة في `backend-src/app.ts`. البادئة `/api/v1` هي قيمة `API_PREFIX` الافتراضية.

### 7.1 قواعد عامة

**شكل الخطأ** (كل المسارات عدا `/api/gemini`):

```json
{ "error": { "code": "UPPER_SNAKE", "message": "...", "reqId": "..." } }
```

- أخطاء `requireAuth` (`NO_SESSION`, `SESSION_INVALID`, و`DB_UNAVAILABLE` الصادرة منه) لا تحمل `reqId` في الجسم؛ الترويسة `X-Request-Id` موجودة دائماً.
- خارج الإنتاج تحمل أخطاء 5xx حقل `stack` إضافياً.

**أخطاء قد تصدر من أي مسار** (عدا `/api/gemini`: هناك حتى `BAD_JSON` و`PAYLOAD_TOO_LARGE` يرجعان نصاً بلا كود — انظر [7.10](#710-المساعد-الذكي-apigemini)):

| الحالة | الكود | السبب |
|---|---|---|
| 400 | `BAD_JSON` | جسم الطلب ليس JSON صالحاً |
| 400 | `INVALID_INPUT` | PostgreSQL رفض قيمة (أكواد 22007 / 22008 / 22P02 / 22001) |
| 404 | `NOT_FOUND` | مسار غير موجود |
| 413 | `PAYLOAD_TOO_LARGE` | الجسم أكبر من 256 KB (أو 2 MB تحت `/api/v1/state`) |
| 429 | `RATE_LIMITED` | تجاوز الحد؛ مع ترويسة `Retry-After` والحقل `error.retryAfterSec` |
| 500 | `INTERNAL_ERROR` | خطأ غير متوقع (يُسجَّل في السجلات مع `reqId`) |
| 503 | `DB_UNAVAILABLE` | لا يوجد `DATABASE_URL` أو تعذّر الاتصال بالقاعدة |
| 503 | `DB_SCHEMA_OUTDATED` | جدول أو عمود مفقود (أكواد 42P01 / 42703) — الهجرات لم تُطبَّق |

**المصادقة:** الجلسة في cookie اسمه `zad_sid`: `HttpOnly`، `SameSite=Lax`، `Path=/`، `Secure` في الإنتاج، مدته 30 يوماً. قيمته 64 حرفاً hex؛ أي شكل آخر يُرفض دون استعلام. المسارات المحمية ترد:

| الحالة | الكود | المعنى |
|---|---|---|
| 401 | `NO_SESSION` | لا يوجد cookie |
| 401 | `SESSION_INVALID` | الجلسة منتهية أو ملغاة أو شكل الرمز غير صالح (يُمسح الـ cookie) |
| 503 | `DB_UNAVAILABLE` | القاعدة غير مضبوطة أو فشل استعلام الجلسة |

في المسارات المحمية تعمل المصادقة قبل التحقق من المدخلات، فطلب خاطئ بلا cookie يرد 401 لا 400.

**Rate limiting** (`backend-src/lib/rateLimit.ts`): نافذة ثابتة تُعدّ في جدول `rate_limits` باستعلام upsert واحد. الردود التي تمر عبر الـ middleware تحمل `RateLimit-Limit` و`RateLimit-Remaining`. السلوك fail-open: إن فشل استعلام العدّاد يُسمح بالطلب، وبدون قاعدة بيانات لا يعمل الحد أصلاً. يتطلب الهجرة 006.

هذا مقبول للمسارات التي تحتاج القاعدة نفسها، لأنها سترد 503 على أي حال. **الاستثناء هو `/api/gemini` بفعليه (`POST` و`GET`):** المسار لا يستخدم القاعدة فيبقى يعمل حين تتعطل؛ و`POST` يصرف من مفتاح مدفوع، و`GET` يفتح في كل طلب جلسة جديدة على خادم MCP. لذلك حين لا يعطي عدّاد القاعدة حكماً (لا توجد قاعدة، أو لم يرد الاستعلام خلال 2.5 ثانية، أو فشل) لا يُرفض الطلب ولا يمرّ بلا حد، بل يُحسب على حد احتياطي في ذاكرة نسخة الدالة: 15 طلباً في الدقيقة لكل IP للمحادثة (`POST`)، و10 طلبات في الدقيقة لكل IP للتشخيص (`GET`)، بعدّادين منفصلين لا يستهلك أحدهما رصيد الآخر. تفاصيله في [7.10](#710-المساعد-الذكي-apigemini).

| الـ bucket | المسار | الحد | المفتاح |
|---|---|---|---|
| `auth:register` | `POST /auth/register` | 10 / ساعة | IP |
| `auth:login-ip` | `POST /auth/login` | 60 / 15 دقيقة | IP |
| `auth:login` | `POST /auth/login` | 10 / 15 دقيقة | IP + البريد |
| `auth:change-password` | `POST /auth/change-password` | 10 / ساعة | المستخدم |
| `auth:delete-account` | `DELETE /auth/account` | 10 / ساعة | المستخدم |
| `sync:write` | `POST /worship/logs` + `POST /sync/push` (رصيد مشترك) | 240 / ساعة | المستخدم |
| `state:write` | `PUT /state` | 120 / ساعة | المستخدم |
| `reports` | `POST /reports` | 5 / ساعة | IP |
| `ai:min` | `POST /api/gemini` | 12 / دقيقة | IP |
| `ai:day` | `POST /api/gemini` | 150 / يوم | IP |
| `ai:diag` | `GET /api/gemini` | 10 / دقيقة | IP |
| — (في الذاكرة، ليس في `rate_limits`) | `POST /api/gemini` **فقط حين يتعذّر عدّاد القاعدة** | 15 / دقيقة | IP، لكل نسخة من الدالة |
| — (في الذاكرة، عدّاد منفصل عن السابق) | `GET /api/gemini` **فقط حين يتعذّر عدّاد القاعدة** | 10 / دقيقة | IP، لكل نسخة من الدالة |

### 7.2 Health والفهرس

| المسار | المصادقة | الرد |
|---|---|---|
| `GET /health` و `GET /health/live` | لا | `200 { status: "ok", service: "zad-api", check: "live", ts }` — لا يفحص القاعدة |
| `GET /health/ready` | لا | `200 { status: "ok", service, check: "ready", db, ts }` أو `503 { status: "degraded", ... }` |
| `GET /api/v1` | لا | `200 { service, version, sprint, message, endpoints: [...] }` |

قيم `db` في `/health/ready`:

| `db` | الحالة |
|---|---|
| `ok` | 200 — نجح `SELECT 1` |
| `not_configured` | 200 خارج الإنتاج، **503 في الإنتاج** |
| `error` | 503 — الـ pool موجود والاستعلام فشل |

قائمة `endpoints` في `GET /api/v1` (الثابت `API_ENDPOINTS` في `backend-src/app.ts`) تذكر 22 مساراً: `/health/live` و`/health/ready`، مسارات `auth` السبعة، `worship` و`sync` و`state` (اثنان لكل منها)، مسارات `library` الثلاثة، `POST /api/v1/reports`، `GET /api/v1/maintenance/cleanup`، و`POST /api/gemini` و`GET /api/gemini`. ما لا تذكره وهو موجود فعلاً: الصيغة `POST` لمسار `/api/v1/maintenance/cleanup` فقط (وكذلك الاسمان البديلان `GET /health` و`GET /api/v1` نفسه).

### 7.3 المصادقة (`/api/v1/auth`)

#### `POST /auth/register`

- المصادقة: لا. الحد: `auth:register`.
- الطلب: `{ "email": "...", "password": "..." }`
  - `email`: يُقصّ ويُحوَّل لأحرف صغيرة؛ طوله 5..254؛ يحتوي `@` و`.`؛ بلا مسافات.
  - `password`: 8..256 حرفاً.
- الترتيب: التحقق ← rate limit ← التنفيذ (الطلب غير الصالح لا يستهلك الرصيد ولا يلمس القاعدة).

| الحالة | الجسم |
|---|---|
| 201 | `{ "status": "ok", "userId": "<uuid>", "email": "..." }` + `Set-Cookie: zad_sid` |
| 409 | `EMAIL_EXISTS` |
| 422 | `{ "error": { "code": "VALIDATION_ERROR", "message", "reqId" }, "detail": "<نفس الرسالة>" }` |
| 429 / 503 | عام |

المستخدم وبيانات الدخول والجلسة تُنشأ في transaction واحدة.

#### `POST /auth/login`

- المصادقة: لا. الحدود: `auth:login-ip` ثم `auth:login`.
- الطلب: `{ "email": "...", "password": "..." }`

| الحالة | الجسم |
|---|---|
| 200 | `{ "status": "ok", "userId": "<uuid>", "email": "..." }` + `Set-Cookie: zad_sid` |
| 400 | `INVALID_INPUT` — `email` أو `password` مفقود أو ليس نصاً |
| 401 | `INVALID_CREDENTIALS` — رسالة واحدة سواء وُجد الحساب أم لا |
| 429 / 503 | عام |

كل محاولة (ناجحة أو فاشلة) تُسجَّل في `login_events`. البريد غير الموجود يستهلك عملية argon2 واحدة حتى لا يكشف زمن الرد وجود الحساب.

#### `GET /auth/me`

- المصادقة: cookie (يُفحص داخل المسار).

| الحالة | الجسم |
|---|---|
| 200 | `{ "userId", "email", "emailVerified", "displayName", "isAnonymous", "sessionExpiresAt" }` |
| 401 | `NO_SESSION` / `SESSION_INVALID` / `USER_NOT_FOUND` (الأخيران يمسحان الـ cookie) |
| 503 | `DB_UNAVAILABLE` |

#### `POST /auth/logout`

- المصادقة: لا تُشترط. يرد دائماً `200 { "status": "ok" }` حتى لو كانت القاعدة غير متاحة (فشل إلغاء الجلسة يُسجَّل كتحذير فقط).
- **الـ cookie يُمسح فقط إذا حمله الطلب نفسه** (بأي شكل، حتى لو كانت قيمته تالفة لا تصلح كرمز جلسة). طلب بلا `zad_sid` يرد 200 **بلا** ترويسة `Set-Cookie`.
  - السبب: `SameSite=Lax` يمنع إرسال الـ cookie مع `POST` قادم من موقع آخر، لكنه لا يمنع المتصفح من تطبيق `Set-Cookie` الراجع في رد تنقّل علوي. لو كان المسح غير مشروط لاستطاعت أي صفحة خارجية تسجيل خروج الزائر من زاد بنموذج يُرسَل تلقائياً. الخروج الحقيقي من صفحات زاد يحمل الـ cookie دائماً فلا يتأثر.
- إلغاء الجلسة في القاعدة يُحاوَل فقط حين يحمل الـ cookie قيمة نصية غير فارغة والقاعدة متاحة.

#### `POST /auth/logout-all`

- المصادقة: نعم.
- `200 { "status": "ok", "revoked": <عدد الجلسات الملغاة> }` ويمسح الـ cookie.

#### `POST /auth/change-password`

- المصادقة: نعم. الحد: `auth:change-password`.
- الطلب: `{ "currentPassword": "...", "newPassword": "..." }` — الجديدة 8..256 حرفاً ومختلفة عن الحالية.

| الحالة | الجسم |
|---|---|
| 200 | `{ "status": "ok" }` |
| 401 | `INVALID_CREDENTIALS` — كلمة المرور الحالية خاطئة |
| 422 | `VALIDATION_ERROR` مع `detail` (نفس شكل register) |
| 401 / 429 / 503 | عام |

الجلسة الحالية تبقى، وكل الجلسات الأخرى تُلغى في نفس الـ transaction. على العميل التمييز بـ `error.code`: `INVALID_CREDENTIALS` هنا ليست انتهاء جلسة.

#### `DELETE /auth/account`

- المصادقة: نعم. الحد: `auth:delete-account`.
- الطلب: `{ "password": "..." }`

| الحالة | الجسم |
|---|---|
| 200 | `{ "status": "ok" }` ويمسح الـ cookie |
| 401 | `INVALID_CREDENTIALS` — كلمة المرور خاطئة أو مفقودة أو ليست نصاً |
| 401 / 429 / 503 | عام |

الحذف نهائي (انظر [ما يحدث عند حذف الحساب](#ما-يحدث-عند-حذف-الحساب)).

### 7.4 سجل العبادة (`/api/v1/worship`)

#### `POST /worship/logs`

- المصادقة: نعم. الحد: `sync:write`.
- الطلب:
  ```json
  { "log_date": "2026-12-30", "payload": { }, "idempotency_key": "optional" }
  ```
  - `log_date`: تاريخ حقيقي `YYYY-MM-DD` بين `2000-01-01` و`2100-12-31`.
  - `payload`: كائن JSON لا يتجاوز 64 KB ولا يحتوي محرف NUL. غيابه أو `null` يُخزَّن `{}`.
  - `idempotency_key`: نص 1..128 حرفاً بلا محارف تحكم. غيابه أو `null` = بلا مفتاح.

| الحالة | الجسم |
|---|---|
| 200 | `{ "data": { "id", "user_id", "log_date", "payload", "server_seq", "created_at", "updated_at" } }` |
| 400 | `INVALID_LOG_DATE` / `INVALID_PAYLOAD` / `INVALID_IDEMPOTENCY_KEY` |
| 401 / 429 / 503 | عام |

- upsert على `(user_id, log_date)`: الكتابة لنفس اليوم تستبدل `payload` كاملاً وترفع `server_seq`.
- `server_seq` يرجع نصاً (BIGINT).
- إذا سبق استخدام `idempotency_key` لنفس المستخدم خلال 24 ساعة يُعاد الرد المحفوظ كما هو مع الترويسة `Idempotent-Replay: true` ولا يُكتب شيء.

#### `GET /worship/logs`

- المصادقة: نعم. بلا rate limit.
- Query:
  - `since`: `YYYY-MM-DD` — السجلات من هذا التاريخ فصاعداً.
  - `after_seq`: عدد صحيح ≥ 0 — السجلات ذات `server_seq` أكبر منه.
  - `limit`: 1..100 (الافتراضي 50؛ القيمة غير الصالحة ترجع للافتراضي).
  - `order`: `asc` (افتراضي) أو `desc` حسب `server_seq`.

| الحالة | الجسم |
|---|---|
| 200 | `{ "data": [ { "id", "log_date", "payload", "server_seq", "created_at", "updated_at" } ], "meta": { "count", "has_more", "next_after_seq" } }` |
| 400 | `INVALID_SINCE` / `INVALID_AFTER_SEQ` / `INVALID_ORDER` |
| 401 / 503 | عام |

مع `order=asc`: إذا كان `has_more` صحيحاً مرّر `meta.next_after_seq` كقيمة `after_seq` التالية. مع `order=desc` (الأحدث أولاً) يكون `next_after_seq` دائماً `null`.

### 7.5 المزامنة (`/api/v1/sync`)

#### `POST /sync/pull`

- المصادقة: نعم. بلا rate limit.
- الطلب: `{ "after_seq": 0, "limit": 100 }` — `after_seq` افتراضي 0؛ `limit` 1..500 (افتراضي 100).

| الحالة | الجسم |
|---|---|
| 200 | `{ "data": [ ...صفوف worship_log... ], "meta": { "count", "has_more", "next_after_seq" } }` |
| 400 | `INVALID_AFTER_SEQ` |
| 401 / 503 | عام |

الترتيب تصاعدي حسب `server_seq`. `next_after_seq` هنا رقم (آخر تسلسل في الصفحة، أو `after_seq` نفسه إن كانت فارغة).

#### `POST /sync/push`

- المصادقة: نعم. الحد: `sync:write` (مشترك مع `POST /worship/logs`).
- الطلب: `{ "changes": [ { "log_date", "payload"?, "idempotency_key"? } ] }` — 50 عنصراً كحد أقصى، بنفس قواعد `POST /worship/logs` لكل عنصر.

| الحالة | الجسم |
|---|---|
| 200 | `{ "results": [ { "log_date", "status", "server_seq"?, "error"? } ], "meta": { "accepted", "updated", "skipped_duplicate", "failed" } }` |
| 400 | `INVALID_BODY` (`changes` ليست مصفوفة) / `BATCH_TOO_LARGE` |
| 401 / 429 / 503 | عام |

حالات العنصر:

| `status` | المعنى |
|---|---|
| `accepted` | صف جديد |
| `updated` | صف موجود استُبدل |
| `skipped_duplicate` | `idempotency_key` سبقت معالجته |
| `failed` | مع `error`: `change must be an object` / `invalid log_date` / `payload too large` / `payload contains NUL characters` / `payload must be object` / `invalid idempotency_key` / `internal error` |

- الدفعة كلها في transaction واحدة مع `SAVEPOINT` لكل عنصر: فشل عنصر لا يُسقط الباقي.
- انقطاع الاتصال أو غياب جدول يُلغي الدفعة كاملة برد 503 (لا يُحفظ شيء).
- مصفوفة فارغة ترد 200 بأصفار.

### 7.6 حالة المستخدم (`/api/v1/state`)

نسخة احتياطية عامة: صف لكل (مستخدم، مفتاح localStorage).

**ما يرفعه العميل وما لا يرفعه** (قرار في `js/sync-manager.js`؛ الخادم نفسه يقبل أي JSON ولا يعرف هذه القاعدة):

- يُرفع فقط ما في القائمة `SYNC_KEYS`، وفقط بضغطة من المستخدم في `sync.html`: زر «نسخ احتياطي كامل» يرفع كل الأقسام، وزر «مزامنة الآن» يرفع سجل عبادة اليوم فقط. لا شيء يُرفع تلقائياً.
- **لا يُرفع أبداً:** الموقع (المفاتيح `zad_lat` / `zad_lng` / `zad_city` وما يشبهها، والحقول `lastLat` / `lastLng` / `lastCity` داخل `zad_v2`)، **الصورة الشخصية** (`zad_v2.profile.avatar`)، **والمدينة** داخل `zad_profile` (الحقل `city`)، **واسم المسجد** (`zad_iqama_v1.mosque`)، **وصور بطاقات المشاركة** (`zad_share_identity.logo` و`bg`). القائمة الكاملة في `LOCAL_ONLY_PATHS` داخل `js/sync-manager.js`. تُحذف هذه الحقول من نسخة القيمة قبل إرسالها؛ القيمة المحلية لا تُمسّ.
- **عند الاستعادة يحتفظ الجهاز بصورته ومدينته هو.** النسخة القادمة من الخادم لا تحمل الحقلين أصلاً، فيُعاد وضع القيمتين المحليتين على ما استُعيد قبل كتابته، ولا تُمسح صورة الجهاز ولا تُستبدل مدينته بمدينة جهاز آخر.
- بهذا يبقى نصّا الواجهة صحيحين: «محفوظة على جهازك فقط — لا تُرفع لأيِّ خادم» تحت الصورة في الإعدادات، و«يبقى على هذا الجهاز ولا يُرفع أبداً: موقعك، ومدينتك، واسم مسجدك، وصورة حسابك وصور بطاقات المشاركة، وسجلات الجهاز.» في `sync.html`.
- **حارس أول نسخ احتياطي** (`sync.html`): قبل أول رفع من جهاز لم يُسجَّل عليه **لهذا الحساب** نسخ احتياطي (كامل أو جزئي) ولا استعادة كاملة (وضع الاستبدال، بنتيجة ناجحة)، تقرأ الصفحة حالة الحساب على الخادم. السجل مرتبط بالحساب (`zad_v2.sync.userId`)، فحساب آخر على الجهاز نفسه يُسأل من جديد. إن كان فيه نسخة محفوظة تطلب تأكيداً صريحاً قبل الكتابة فوقها. **وإن تعذّرت قراءة حالة الحساب (خطأ شبكة، مهلة، 5xx، 429) لا يُرفع شيء** وتظهر رسالة خطأ تطلب إعادة المحاولة؛ الاستعادة بوضع «املأ الناقص فقط» أو الاستعادة الجزئية لا تعطّل هذا الحارس.

الحدود (`STATE_LIMITS`):

| الحد | القيمة |
|---|---|
| عناصر في طلب `PUT` واحد | 100 |
| حجم القيمة الواحدة (JSON, UTF-8) | 512 KB |
| مفاتيح حيّة لكل مستخدم | 300 |
| إجمالي البايتات لكل مستخدم | 8 MB (تقريبي) |
| tombstones محفوظة لكل مستخدم | 500 (الأقدم يُحذف) |
| عمق التداخل في القيمة | 64 |
| حجم الصفحة في `GET` | افتراضي 100، أقصى 200 |
| شكل المفتاح | `^[A-Za-z][A-Za-z0-9_.:-]{0,63}$` |
| حجم جسم الطلب | 2 MB |

#### `GET /state`

- المصادقة: نعم. بلا rate limit.
- Query: `after_seq` (افتراضي 0)، `limit` (يُقيَّد إلى 1..200، لا يُعدّ خطأً)، `keys=a,b,c` (اختياري).

| الحالة | الجسم |
|---|---|
| 200 | `{ "data": [ { "key", "value", "deleted", "client_updated_at", "server_seq", "updated_at" } ], "meta": { "count", "has_more", "next_after_seq" } }` |
| 400 | `INVALID_AFTER_SEQ` / `INVALID_KEYS` |
| 401 / 503 | عام |

`server_seq` و`next_after_seq` أرقام. الصف المحذوف يرجع `deleted: true` و`value: null`.

#### `PUT /state`

- المصادقة: نعم. الحد: `state:write`.
- الطلب:
  ```json
  { "items": [
      { "key": "zad_profile", "value": { }, "client_updated_at": "2026-12-30T10:00:00.000Z" },
      { "key": "zad_old_key", "deleted": true }
  ] }
  ```
  - `value`: أي JSON (مطلوب ما لم يكن `deleted: true`).
  - `deleted`: boolean فقط.
  - `client_updated_at`: لحظة ISO-8601 كاملة مع offset (ما ينتجه `toISOString()`)؛ أي شيء آخر يُخزَّن `NULL` دون رفض العنصر.

| الحالة | الجسم |
|---|---|
| 200 | `{ "results": [ { "key", "status", "server_seq"?, "error"? } ], "meta": { "saved", "unchanged", "deleted", "rejected", "last_seq" } }` |
| 400 | `INVALID_ITEMS` — ليست مصفوفة، فارغة، أكثر من 100، أو مفتاح مكرر |
| 401 / 413 / 429 / 503 | عام |

حالات العنصر:

| `status` | المعنى |
|---|---|
| `saved` | كُتبت القيمة بتسلسل جديد |
| `unchanged` | القيمة مطابقة للمخزَّن (مقارنة `jsonb` بنيوية: ترتيب المفاتيح والمسافات لا يهم) — بلا كتابة |
| `deleted` | كُتب tombstone، أو كان المفتاح محذوفاً أصلاً (بلا كتابة) |
| `rejected` | مع `error`: `INVALID_KEY` / `INVALID_ITEM` / `VALUE_TOO_LARGE` / `QUOTA_EXCEEDED` |

- الطلب كله في transaction واحدة تحت قفل استشاري لكل مستخدم.
- الكتابة التي لا تزيد الاستهلاك لا تُرفض بسبب الحصة، فمن بلغ الحد يستطيع التصغير أو الحذف.
- محرف NUL وأنصاف surrogate غير المقترنة تُستبدل بـ U+FFFD قبل التخزين، فقد تختلف القيمة المسحوبة عن المرفوعة بهذا الاستبدال فقط.
- `unchanged` و`deleted` قد يحملان `server_seq` أقدم من `meta.last_seq`.

### 7.7 المكتبة (`/api/v1/library`)

وسيط (proxy) لـ HadeethEnc العام. بلا مصادقة، بلا rate limit، ولا يستخدم قاعدة البيانات.

| المسار | Query |
|---|---|
| `GET /library/categories` | `language` (افتراضي `ar`) |
| `GET /library/hadiths` | `language`، `category_id` (غير الرقمي ⇒ `1`)، `page` (1..500، افتراضي 1)، `per_page` (1..50، افتراضي 20) |
| `GET /library/hadiths/:id` | `language`؛ `id` من 1 إلى 7 أرقام |

| الحالة | الجسم |
|---|---|
| 200 | مستند JSON من المصدر كما هو |
| 400 | `INVALID_ID` (للمسار `:id` فقط) |
| 502 | `UPSTREAM_UNAVAILABLE` — خطأ شبكة، مهلة 8 ثوانٍ، حالة غير 2xx، جسم أكبر من 2 MB أو ليس JSON |

- الردود الناجحة تحمل `Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400` و`X-Zad-Cache: hit|miss`. الأخطاء تبقى `no-store`.
- يوجد cache في ذاكرة النسخة (5 دقائق، 200 مدخلة) كتحسين فقط؛ لا شيء يعتمد على بقائه.

### 7.8 البلاغات (`/api/v1/reports`)

#### `POST /reports`

- المصادقة: اختيارية. جلسة صالحة تربط البلاغ بالمستخدم؛ غير ذلك يُخزَّن مجهولاً. الحد: `reports`.
- الترتيب: التحقق ← rate limit ← التخزين.
- الطلب:

| الحقل | مطلوب؟ | القيد |
|---|---|---|
| `message` | نعم | نص 1..5000 حرف بعد التنظيف |
| `kind` | لا | ≤ 32 حرفاً؛ الافتراضي `problem` |
| `page` | لا | ≤ 300 حرف |
| `contact` | لا | ≤ 200 حرف |
| `appVersion` | لا | ≤ 32 حرفاً (camelCase) |
| `details` | لا | كائن JSON ≤ 8 KB |

| الحالة | الجسم |
|---|---|
| 201 | `{ "status": "ok", "id": "<uuid>" }` |
| 422 | `{ "error": { "code": "VALIDATION_ERROR", "message", "field", "reqId" } }` — بلا `detail` علوي |
| 429 / 503 | عام |

الـ IP الخام لا يُخزَّن (تجزئة فقط)، والبلاغ لا يُعاد في الرد.

### 7.9 الصيانة (Maintenance)

#### `GET | POST /api/v1/maintenance/cleanup`

- المصادقة: `Authorization: Bearer <CRON_SECRET>` (مقارنة بزمن ثابت).

| الحالة | الجسم |
|---|---|
| 200 | `{ "status": "ok", "deleted": { "idempotency_keys", "sessions", "login_events", "rate_limits", "reports" }, "ts" }` |
| 200 | `{ "status": "partial", "deleted": { ...الفاشل = null... }, "errors": { "<table>": "DB_UNAVAILABLE" \| "DB_SCHEMA_OUTDATED" \| "QUERY_FAILED" }, "ts" }` |
| 401 | `UNAUTHORIZED` مع `WWW-Authenticate: Bearer` |
| 503 | `CRON_NOT_CONFIGURED` — `CRON_SECRET` غير مضبوط |
| 503 | `DB_UNAVAILABLE` |

ما يُحذف:

| الجدول | الشرط |
|---|---|
| `idempotency_keys` | `expires_at < now()` |
| `sessions` | انتهت أو أُلغيت منذ أكثر من 7 أيام |
| `login_events` | أقدم من 90 يوماً |
| `rate_limits` | `expires_at < now()` |
| `reports` | `status = 'spam'` وأقدم من 30 يوماً |

كل جدول باستعلام مستقل خارج transaction. إن لم ينجح أي جدول يُرفع الخطأ الأول (رد غير 2xx) ليظهر تشغيل الـ cron فاشلاً.

### 7.10 المساعد الذكي (`/api/gemini`)

المسار تاريخي (تستدعيه `js/app.js`)؛ النموذج الفعلي `openai/gpt-oss-120b` عبر Groq، مع أدوات خادم MCP التابع لمركز تفسير. إن تعذّر الوصول إلى خادم MCP يعمل المساعد على Groq وحده.

**شكل الخطأ هنا مختلف:** `{ "error": "<نص>" }` (نص مباشر لا كائن)، **في كل الحالات بلا استثناء**. الواجهة تعرض `data.text || data.error` مباشرة، فيجب أن يكون `error` نصاً قابلاً للعرض لا كائناً.
يشمل ذلك ما يُرفض قبل الوصول إلى هذا الـ router: JSON غير صالح (400) أو جسم أكبر من 256 KB (413) يرفضهما `express.json` العام، لكن `errorHandler` يعامل أي مسار يبدأ بـ `/api/gemini` معاملة خاصة ويرد `{ "error": "طلب غير صالح." }` بنفس كود الحالة — لا `BAD_JSON` ولا `PAYLOAD_TOO_LARGE` ولا `reqId` في الجسم (الترويسة `X-Request-Id` موجودة). أخطاء 5xx التي تصل إلى المعالج العام من هذا المسار ترجع نصاً عربياً عاماً بنفس الشكل.

#### `POST /api/gemini`

- المصادقة: لا. الحدود: `ai:min` ثم `ai:day`.
- ترتيب الفحص: same-origin ← وجود المفتاح ← التحقق ← rate limit ← الاستدعاء الخارجي.
- الطلب: `{ "messages": [ { "role": "user" | "assistant", "content": "..." } ] }`
  - تُستخدم آخر 20 رسالة غير `system`؛ أكثر من 100 عنصر ⇒ 400.
  - رسائل `system` من العميل تُحذف. `bot` يُقبل كمرادف لـ `assistant`.
  - كل رسالة تُقصّ إلى 4000 حرف، وإجمالي السياق 32,000 حرف (الأقدم يسقط أولاً).
  - لضبط حد Groq (8K token في الدقيقة): يُعرض على النموذج 6 أدوات فقط من أدوات التفسير، ونتيجة كل أداة تُقصّ إلى 3000 حرف، وأقصى عدد جولات 3 والأخيرة بلا استدعاء أدوات.

| الحالة | المعنى |
|---|---|
| 200 | `{ "text": "...", "_meta": { "mcpConnected", "toolsDiscovered", "toolsUsed", "mcpError" } }` |
| 400 | صيغة الطلب أو إحدى الرسائل غير صالحة |
| 403 | ترويسة `Origin` موجودة ولا تطابق `Host` |
| 413 | Groq رفض حجم المحادثة |
| 429 | حدّنا (مع `Retry-After`) أو حد Groq |
| 502 | خطأ من Groq أو تعذّر الاتصال |
| 503 | `GROQ_API_KEY` غير مضبوط |
| 504 | تجاوز الميزانية الزمنية (26 ثانية إجمالاً) |

**الحد عند تعطّل القاعدة (الحد الاحتياطي).** هذا المسار لا يحتاج قاعدة البيانات ليجيب، فلا يُرفض الطلب إذا تعذّر عدّاد `rate_limits`، لكنه أيضاً لا يمرّ بلا حد:

- **متى يُستخدم:** فقط حين لا يعطي عدّاد القاعدة حكماً — لا يوجد `DATABASE_URL`، أو لم يرد استعلام العدّاد خلال 2.5 ثانية، أو فشل الاستعلام (قاعدة متوقفة، جدول `rate_limits` مفقود). طلب عدّته القاعدة في الحدّين `ai:min` و`ai:day` لا يلمس الحد الاحتياطي إطلاقاً.
- **ما هو:** عدّاد في ذاكرة نسخة الدالة، 15 طلباً في الدقيقة لكل IP (نافذة ثابتة تبدأ من أول طلب)، يُحسب عليه الطلب مرة واحدة. عند تجاوزه يرد المسار 429 مع `Retry-After` بنفس رسالة الحد الدقيقي.
- **حدوده:** العدّاد خاص بكل نسخة من الدالة ويضيع بإعادة تشغيلها، فعلى Vercel قد يتجاوز المجموع الفعلي 15/دقيقة إذا توزّعت الطلبات على أكثر من نسخة. والحد اليومي (150) لا يُطبَّق في هذا الوضع. هو أرضية تمنع الاستنزاف المفتوح للمفتاح أثناء عطل القاعدة، لا بديل عن عدّاد القاعدة.
- **`GET /api/gemini` (التشخيص):** لا يصرف من المفتاح، لكن كل طلب يفتح جلسة جديدة على خادم MCP، فله في الحالات نفسها حد احتياطي خاص به: 10 طلبات في الدقيقة لكل IP، بعدّاد منفصل في ذاكرة النسخة وبنفس قيود العدّاد أعلاه. طلبات التشخيص لا تُحسب على رصيد المحادثة (15/دقيقة) وطلبات المحادثة لا تُحسب على رصيد التشخيص، وطلب تشخيص عدّته القاعدة في `ai:diag` لا يلمس الحد الاحتياطي إطلاقاً. عند تجاوزه يرد المسار 429 مع `Retry-After` بنفس رسالة `ai:diag`، ولا تُفتح جلسة MCP.

لا يُرسل إلى Groq أو خادم MCP أي شيء عن العميل (IP، cookies، ترويسات)، ومحتوى الرسائل لا يُسجَّل.

#### `GET /api/gemini`

تشخيص. الحد: `ai:diag` (10/دقيقة لكل IP). حين يتعذّر عدّاد القاعدة يُطبَّق بدلاً منه حد احتياطي في الذاكرة بالقيمة نفسها، منفصل عن حد المحادثة (انظر «الحد عند تعطّل القاعدة» أعلاه). تجاوز أيٍّ منهما ⇒ 429 مع `Retry-After` و`{ "error": "<نص>" }`.

```json
{ "aiConfigured": true, "model": "openai/gpt-oss-120b", "mcpConnected": true,
  "mcpUrl": "https://mcp.tafsir.net/mcp", "sessionOpened": false,
  "toolsDiscovered": 17, "tools": ["..."], "error": null }
```

لا يعيد المفتاح أبداً؛ `aiConfigured` يخبر فقط هل هو مضبوط. (القيم أعلاه مثال على الشكل.)

#### غير ذلك على نفس المسار

- `OPTIONS` ⇒ 204 بلا ترويسات CORS.
- أي method آخر ⇒ `405 { "error": "Method not allowed" }` مع `Allow: GET, HEAD, POST`.
- أي مسار فرعي ⇒ `404 { "error": "Not found" }`.

### 7.11 ما تعرضه الواجهة عن الحساب

ليست مسارات، لكنها الجزء من الواجهة الذي يجب أن يبقى مطابقاً لما في هذا القسم:

- **مدخل الحساب الوحيد** هو `sync.html` (الدخول، النسخ الاحتياطي والاستعادة، تغيير كلمة المرور، الخروج من كل الأجهزة، حذف الحساب) و`register.html` لإنشاء الحساب. في `settings.html` بطاقة واحدة تقود إلى `sync.html`.
- **لوحة «المزامنة السحابية» القديمة أُزيلت من `settings.html`** (العنصر `sync-panel` وسكربت `js/sync-module`). كانت بقايا تجربة Dexie Cloud لم تُفعَّل قط: تعرض «معطّلة — بياناتك على هذا الجهاز فقط» وزراً لا يعمل، فوق رابط الحساب الذي يعمل فعلاً. لا علاقة لها بهذا الـ API.
- **`privacy.html` تصف الآن الحساب الاختياري** بدل القول إن شيئاً لا يغادر الجهاز إطلاقاً. ما يجب أن يطابقه نصّها هو ما يخزّنه الخادم فعلاً:
  - بلا حساب: لا يخزّن هذا الـ API شيئاً من بيانات العبادة أو الملف الشخصي. ما يصله عندئذٍ طلبات يبدؤها المستخدم نفسه: بلاغ من `report.html` (يُخزَّن نصّه مع تجزئة الـ IP لا الـ IP الخام)، سؤال للمساعد الذكي (لا يُخزَّن ولا يُسجَّل محتواه)، وتصفّح المكتبة.
  - مع الحساب: البريد وتجزئة كلمة المرور `argon2id` (`users_auth`)؛ عنوان IP و user agent لكل جلسة (`sessions`) ولكل محاولة دخول (`login_events`، تُحذف بعد 90 يوماً)؛ سجل العبادة اليومي (`worship_log`)؛ وما يختار المستخدم نسخه احتياطياً (`user_state`) — دون الموقع والصورة والمدينة كما في [7.6](#76-حالة-المستخدم-apiv1state).
  - القيم تُخزَّن JSONB عادياً: لا يوجد تشفير على مستوى التطبيق. الحماية هي HTTPS في النقل وتشفير المزوّد للقرص.
  - حذف الحساب من `sync.html` فوري ونهائي (انظر [ما يحدث عند حذف الحساب](#ما-يحدث-عند-حذف-الحساب)).

---

## 8. أول نشر خطوة بخطوة

**الحالة حتى 2026-12-31:** قاعدة البيانات جاهزة — مشروع Neon باسم `zad` في فرانكفورت (`aws-eu-central-1`) بفرعين: `main` (الإنتاج) و`test` (للاختبار التكاملي)، والهجرات 001–008 مطبّقة على الفرعين. **لم يُنشأ مشروع Vercel بعد ولم يُنشر شيء.** فالخطوتان 1 و3 أدناه منجزتان لهذا المشروع (تحقّق منهما بـ `npm run migrate:status`)، وما بقي يبدأ من الخطوة 2.

### القائمة

1. **أنشئ قاعدة البيانات.** PostgreSQL مُدار (المُوصى به Neon) في أقرب منطقة لـ `fra1`. احصل على رابطين: pooled و direct.
2. **اضبط المتغيرات في Vercel** (Project → Settings → Environment Variables) لبيئة Production على الأقل:
   - `DATABASE_URL` = الرابط pooled.
   - `DATABASE_URL_UNPOOLED` = الرابط direct.
   - `CRON_SECRET` = نص عشوائي طويل.
   - `GROQ_API_KEY` = مفتاح Groq (إن أردت المساعد الذكي).
   - لا تعرّف `NODE_ENV` ولا `PORT`.
   - إن استخدمت تكامل Vercel ↔ Neon فالمتغيران الأولان يُحقنان تلقائياً.
3. **طبّق الهجرات** بإحدى طريقتين:
   - من جهازك: ضع `DATABASE_URL_UNPOOLED` في `.env.local` ثم:
     ```bash
     npm ci                   # مرة واحدة على نسخة نظيفة: migrate.mjs يستورد pg من node_modules
     npm run migrate:status
     npm run migrate
     ```
     بدون `npm ci` على مجلد بلا `node_modules` يفشل السكربت بـ `ERR_MODULE_NOT_FOUND` للحزمة `pg`.
   - أو أثناء البناء: أضف `MIGRATE_ON_BUILD=1` لبيئة Production (انظر [القسم 5](#migrate_on_build)).
4. **شغّل الاختبارات.** `npm test` يجب أن ينتهي أخضر كاملاً قبل أي نشر. المجموعة التكاملية شُغِّلت فعلاً على فرع `test` في Neon ونجحت كاملة (30 من 30، في 2026-12-30 ثم في 2026-12-31 — التفاصيل في [القسم 11](#11-ما-تحقق-منه-وما-لم-يُتحقق-منه-بعد))؛ **أعد تشغيلها بعد أي تعديل على SQL أو الهجرات أو المسارات**، على فرع الاختبار لا على قاعدة الإنتاج، كما في [القسم 9](#الاختبارات).
5. **انشر.** أنشئ مشروع Vercel واربطه بالمستودع ثم ادفع إلى الفرع المربوط، أو استخدم Vercel CLI من جذر المشروع. أمر البناء `npm run build`.
6. **تحقق من النشر بسكربت الفحص** — هذه هي الطريقة الأساسية:

   ```bash
   node backend-scripts/smoke_vercel.mjs https://<your-deployment>
   # الاسم المختصر لنفس الأمر (لاحظ الفاصل -- قبل المعاملات):
   npm run smoke -- https://<your-deployment>
   ```

   المتوقع: جدول كل صفوفه `PASS` (أو `SKIP` مبرَّر)، السطر الأخير `PASS — … passed, 0 failed`، وكود الخروج `0`. **اقرأ قبل التشغيل** ما يفعله السكربت افتراضياً وما يتركه خلفه في [سكربت الفحص](#سكربت-الفحص-smoke_vercelmjs) أدناه: بلا خيارات يرسل طلباً حقيقياً واحداً إلى Groq ويكتب صفاً دائماً واحداً في `reports`.

   السكربت لا ينفّذ مهمة التنظيف نفسها (يتأكد فقط أن `CRON_SECRET` مضبوط وأن المسار مغلق أمام من لا يحمله)، فنفّذ بعده الأمر رقم 9 من القائمة البديلة مرة واحدة، ثم الخطوة 7.

   **البديل اليدوي** إن تعذّر تشغيل Node على الجهاز، أو لعزل خطوة بعينها — أوامر `curl` تغطي الأساسيات (السكربت يفحص أكثر منها)؛ استبدل `BASE` بعنوان نشرك:

   ```bash
   BASE="https://<your-deployment>"

   # 1) الدالة تعمل
   curl -s "$BASE/health/live"

   # 2) قاعدة البيانات متصلة — المتوقع 200 و "db":"ok"
   curl -s -i "$BASE/health/ready"

   # 3) الفهرس
   curl -s "$BASE/api/v1"

   # 4) دورة حساب كاملة (بريد اختباري وكلمة مرور اختبارية من عندك)
   curl -s -i -c cookies.txt -H 'Content-Type: application/json' \
     -d '{"email":"<test-email>","password":"<test-password>"}' \
     "$BASE/api/v1/auth/register"                      # 201 + Set-Cookie: zad_sid
   curl -s -b cookies.txt "$BASE/api/v1/auth/me"       # 200

   # 5) الهجرة 007 مطبّقة
   curl -s -b cookies.txt -X PUT -H 'Content-Type: application/json' \
     -d '{"items":[{"key":"zad_smoke","value":{"ok":true}}]}' \
     "$BASE/api/v1/state"                              # 200، status: saved
   curl -s -b cookies.txt "$BASE/api/v1/state?keys=zad_smoke"

   # 6) الهجرة 003/004 مطبّقة
   curl -s -b cookies.txt -H 'Content-Type: application/json' \
     -d '{"log_date":"2026-01-01","payload":{"smoke":true}}' \
     "$BASE/api/v1/worship/logs"                       # 200

   # 7) نظّف الحساب الاختباري
   curl -s -b cookies.txt -X DELETE -H 'Content-Type: application/json' \
     -d '{"password":"<test-password>"}' \
     "$BASE/api/v1/auth/account"                       # 200

   # 8) المساعد الذكي — aiConfigured يجب أن تكون true
   curl -s "$BASE/api/gemini"

   # 9) مهمة التنظيف (CRON_SECRET من متغيرات بيئتك المحلية، لا تكتبه في الأمر)
   curl -s -i -H "Authorization: Bearer $CRON_SECRET" \
     "$BASE/api/v1/maintenance/cleanup"                # 200، status: ok
   ```

   هذه الأوامر، وسكربت الفحص نفسه، مشتقة من الكود ولم تُشغَّل على نشر حي بعد (لا يوجد نشر حتى 2026-12-31).
7. **راقب أول تشغيل للـ cron** في Vercel (Cron Jobs) وسجلات الدالة.

### سكربت الفحص (`smoke_vercel.mjs`)

`backend-scripts/smoke_vercel.mjs` يختبر الـ API الحي عبر HTTPS بحساب مؤقت ينشئه ثم يحذفه، ويطبع جدول `PASS` / `FAIL` / `SKIP`. بلا اعتماديات (Node 24: `fetch` و`AbortSignal.timeout`)، ولا يحتاج `npm ci` ولا رابط قاعدة البيانات ولا أي سر من أسرار النشر.

```bash
node backend-scripts/smoke_vercel.mjs https://<deployment-url> \
  [--no-ai-chat] [--skip-report] [--allow-no-cron] [--timeout=<ms>] [--json]
```

- العنوان يجب أن يكون `https://` (يُقبل `http://` لـ `localhost` و`127.0.0.1` فقط)، وبلا بيانات دخول داخله.
- إعادات التوجيه لا تُتبع: مرّر العنوان النهائي.
- `npm run smoke -- <العنوان> [الخيارات]` اسم مختصر لنفس الأمر.

**الخطوات بالترتيب:**

| الخطوة | ما تتحقق منه |
|---|---|
| `health/live` | الدالة تعمل |
| `health/ready` | 200 و`db: "ok"` — القاعدة متصلة |
| `api index` | `GET /api/v1` يرجع `version` وقائمة `endpoints`، والرد يحمل `Cache-Control: no-store` |
| `auth guard` | `GET /state` و`GET /auth/me` بلا cookie يردان `401 NO_SESSION` |
| `cron guard` | `GET /api/v1/maintenance/cleanup` **بلا ترويسة `Authorization` وبلا cookies**: `401 UNAUTHORIZED` ⇒ `CRON_SECRET` مضبوط والمسار مغلق (`PASS`). `503 CRON_NOT_CONFIGURED` ⇒ السر غير مضبوط ومهمة التنظيف اليومية لن تعمل (`FAIL` مع التلميح: اضبط `CRON_SECRET` ثم أعد النشر). السر نفسه لا يُرسَل ولا يلزم، والتنظيف لا يُنفَّذ |
| `register` | إنشاء الحساب المؤقت (201)، وأن الـ cookie يحمل `HttpOnly` و`SameSite=Lax`، و`Secure` حين يكون العنوان `https://` |
| `me` | الـ cookie مقبول ويعيد نفس الحساب |
| `worship write` | أول كتابة تأخذ `server_seq = 1`، وإعادة الطلب بنفس `idempotency_key` تعيد الرد المحفوظ مع `Idempotent-Replay: true` |
| `worship read` | الصف يُقرأ كما كُتب |
| `sync push + pull` | تغيير مقبول وآخر بتاريخ مستحيل يفشل وحده؛ السحب على صفحتين بالمؤشر الصحيح |
| `state put` | ثلاث قيم تُحفظ؛ `PUT` مطابق يرجع `unchanged` دون رفع التسلسل |
| `state get` | القيم ترجع كما أُرسلت (كائن متداخل، نص، `null`)؛ ثم tombstone |
| `report` | بلاغ يُخزَّن (201) |
| `ai route` | المساعد يجيب (200)، أو يرد 503 بنص عربي إن لم يُضبط المفتاح |
| `logout + login` | الخروج يمسح الـ cookie؛ الدخول بكلمة المرور يفتح جلسة جديدة |
| `delete account` | حذف الحساب المؤقت بكلمة مروره |
| `login after deletion` | الدخول بعد الحذف يرد `401 INVALID_CREDENTIALS` |
| `cleanup: delete account` | تظهر فقط إذا لم ينجح الحذف العادي: يدخل السكربت من جديد ويحذف الحساب قبل الخروج |

**الخيارات، وما يحدث بدونها:**

| الخيار | الافتراضي (بدون الخيار) | مع الخيار |
|---|---|---|
| `--no-ai-chat` | **يُرسَل طلب محادثة حقيقي واحد إلى Groq** (رسالة «السلام عليكم») إن كان المفتاح مضبوطاً: يُخصم من رصيد المفتاح ويُحسب على حدّي `ai:min` و`ai:day` | يُجسّ المسار بمحادثة فارغة تُرفض قبل أي اتصال خارجي: 400 ⇒ المفتاح مضبوط، 503 ⇒ غير مضبوط. بلا تكلفة |
| `--skip-report` | **يُكتب صف دائم واحد في `reports`** بـ `kind = 'smoke-test'` ورسالة تبدأ بـ `[smoke-test <run>]` | خطوة `report` تُسجَّل `SKIP` ولا يُكتب شيء |
| `--allow-no-cron` | `503 CRON_NOT_CONFIGURED` في خطوة `cron guard` ⇒ `FAIL` | نفس الرد يُسجَّل `SKIP` — لبيئة يُترك فيها `CRON_SECRET` بلا ضبط عمداً. أي رد غير متوقع آخر يبقى `FAIL` |
| `--timeout=<ms>` | 30000 لكل طلب | عدد صحيح بين 1000 و300000. طلب المحادثة الحقيقي يُمهَل 40000 على الأقل |
| `--json` | جدول نصي | كائن JSON: `target`, `run`, `passed`, `failed`, `skipped`, `accountLeftBehind`, `results[]` |
| `-h`, `--help` | — | يطبع سطر الاستخدام ويخرج بـ 0 |

في خطوة `ai route` الرد 503 يُسجَّل `PASS` مع ملاحظة «not configured» في عمود `DETAIL`، لأن المساعد اختياري: اقرأ العمود إن كنت تتوقع أن المفتاح مضبوط.

**أكواد الخروج:**

| الكود | المعنى |
|---|---|
| `0` | كل الخطوات `PASS` أو `SKIP`، والحساب المؤقت حُذف |
| `1` | خطوة واحدة على الأقل `FAIL`، أو تعذّر التأكد من حذف الحساب المؤقت (يُطبع بريده لحذفه يدوياً) |
| `2` | استخدام خاطئ: عنوان مفقود أو غير صالح أو ليس `https://`، خيار غير معروف، أو قيمة `--timeout` خارج المدى |

**نشر preview محمي (Vercel Authentication / Deployment Protection):** عرّف المتغير `VERCEL_AUTOMATION_BYPASS_SECRET` في بيئة الـ shell قبل التشغيل (قيمته من إعدادات Deployment Protection في المشروع: Protection Bypass for Automation). السكربت يرسله في الترويسة `x-vercel-protection-bypass` مع كل طلب ولا يطبعه أبداً. لا تكتب القيمة في سطر الأمر ولا في أي ملف يُرفع. بدونه يرد Vercel صفحة HTML بحالة 401 قبل الوصول إلى الـ API، والسكربت يسمّي هذه الحالة صراحةً في عمود `DETAIL`.

**ما يتركه خلفه:**

- **الحساب المؤقت** (`smoke-<عشوائي>@zad-test.invalid` بكلمة مرور عشوائية لا تُطبع) يُحذف عبر `DELETE /api/v1/auth/account` مع كل ما يتبعه. إن فشلت خطوة في المنتصف يدخل السكربت من جديد ويحذفه قبل الخروج؛ وإن تعذّر حتى ذلك يطبع البريد ويخرج بالكود 1.
- **صف واحد في `reports`** (ما لم تستخدم `--skip-report`): لا يوجد مسار HTTP لحذف البلاغات، فيبقى حتى يُحذف من القاعدة يدوياً. يُعرف بـ `kind = 'smoke-test'`.
- **صف واحد فاشل في `login_events`**: حذف الحساب يمسح سجل دخوله، لكن الفحص الأخير `login after deletion` (وكذلك دخول مسار التنظيف عند فشل خطوة) هو نفسه محاولة دخول ببريد لم يعد موجوداً، فيسجّلها الخادم: البريد المؤقت في `email_attempted`، و`failure_reason = 'user_not_found'`، وعنوان IP و user agent للجهاز الذي شغّل السكربت. تحذفه مهمة التنظيف اليومية بعد 90 يوماً (ولا يُحذف أبداً إن لم يكن الـ cron مضبوطاً).
- **عدّادات `rate_limits`** تنتهي وحدها. كل تشغيل يستهلك من `auth:register` (10 في الساعة لكل IP) ومن `reports` (5 في الساعة لكل IP): بعد استنفاد الأول تفشل خطوة `register` برسالة واضحة، وبعد استنفاد الثاني تُسجَّل خطوة `report` كـ `SKIP`.

**ما لا يغطيه:** تنفيذ مهمة التنظيف فعلاً بالسر الصحيح (الأمر 9 في القائمة البديلة ومراقبة أول تشغيل للـ cron)، الواجهة الأمامية في متصفح حقيقي، أيّ طريقتي argon2 تعمل على المنصة (تظهر في سجلات الدالة فقط)، وترويسات cache المكتبة على الـ CDN.

### استكشاف الأعطال

| العَرَض | السبب المحتمل | الحل |
|---|---|---|
| `503 DB_UNAVAILABLE` على كل مسارات البيانات، و`/health/ready` يرد `db: "not_configured"` | `DATABASE_URL` (أو `POSTGRES_URL`) غير معرّف في بيئة هذا النشر، أو أُضيف بعد آخر نشر | عرّفه للبيئة الصحيحة (Production / Preview) ثم أعد النشر |
| `503 DB_UNAVAILABLE` و`/health/ready` يرد `db: "error"` | القاعدة غير قابلة للوصول: رابط خاطئ، كلمة مرور خاطئة، فشل TLS، قاعدة متوقفة تستيقظ ببطء، أو استنزاف الاتصالات | راجع سجلات الدالة (`db health check failed` مع `code`). تأكد أن الرابط pooled، وراجع `DB_SSL` و`sslmode`. خطأ `53300` يعني تجاوز حد الاتصالات: استخدم الرابط pooled أو قلّل `DB_POOL_MAX` |
| `503 DB_SCHEMA_OUTDATED` | جدول أو عمود مفقود: الهجرات لم تُطبَّق (غالباً 006 / 007 / 008) | `npm run migrate:status` ثم `npm run migrate` |
| الدالة تفشل في كل طلب (500 من Vercel قبل أي رد JSON) | `DATABASE_URL` لا يبدأ بـ `postgresql://` أو `postgres://`، فيرمي `config/index.ts` عند التحميل | صحّح الرابط وأعد النشر |
| `429 RATE_LIMITED` | تجاوز أحد الحدود في [7.1](#71-قواعد-عامة) | انتظر `Retry-After` ثانية. لتصفير حد أثناء الاختبار احذف صفوفه: `DELETE FROM rate_limits WHERE bucket LIKE 'auth:login%';` |
| الحدود لا تعمل إطلاقاً | الهجرة 006 غير مطبّقة أو القاعدة غير متاحة (fail-open بالتصميم). المساعد الذكي وحده يبقى محدوداً في هذه الحالة بحدّيه الاحتياطيين (المحادثة 15/دقيقة والتشخيص 10/دقيقة، لكل IP لكل نسخة) | طبّق الهجرات؛ ابحث في السجلات عن `rate limit check failed` |
| سجل تحذير `native argon2 addon unavailable` | الملف الثنائي لـ argon2 لم يُحمَّل في بيئة التشغيل | إن كان الحقل `fallback` = `builtin` فالتجزئة تعمل بـ argon2 المدمج في `node:crypto` (يتطلب Node ≥ 24.7) والتجزئات متوافقة بين الطريقتين — لا إجراء مطلوب. إن كان `none`: التسجيل وتغيير كلمة المرور يردان 500 والدخول يفشل؛ تحقق من `includeFiles` في `vercel.json` ومن إصدار Node |
| الدخول يرد 200 لكن الطلبات التالية ترد `401 NO_SESSION` | الـ cookie لم يُخزَّن أو لم يُرسَل | في الإنتاج الـ cookie يحمل `Secure` فيتطلب HTTPS. الصفحة والـ API يجب أن يكونا على نفس الـ origin (لا يوجد CORS، و`SameSite=Lax`). تأكد أن `fetch` لا يستخدم `credentials: 'omit'`. محلياً: لا تضبط `NODE_ENV=production` على HTTP |
| `401 SESSION_INVALID` بعد تغيير كلمة المرور من جهاز آخر | سلوك مقصود: كل الجلسات الأخرى تُلغى | سجّل الدخول من جديد |
| المساعد الذكي يرد 503 برسالة عربية، و`GET /api/gemini` يرد `aiConfigured: false` | `GROQ_API_KEY` غير مضبوط في بيئة هذا النشر | عرّفه ثم أعد النشر |
| المساعد الذكي يرد 403 | ترويسة `Origin` لا تطابق `Host` (استدعاء من نطاق آخر أو عبر proxy يغيّر `Host`) | استدعِ المسار من نفس نطاق الموقع |
| المساعد الذكي يرد 429 بسرعة | حدّنا (12/دقيقة، 150/يوم لكل IP؛ أو الحد الاحتياطي 15/دقيقة حين يتعذّر عدّاد القاعدة) أو حد مفتاح Groq نفسه | نص الرسالة يميّز بين حدّنا وحد Groq؛ راجع السجل `ai chat` وحقل `upstreamStatus`. إن تكرر مع قاعدة متعطلة فأصلح القاعدة أولاً (`/health/ready`) |
| سكربت الفحص يفشل في `cron guard` بـ `503 CRON_NOT_CONFIGURED` | `CRON_SECRET` غير مضبوط في بيئة هذا النشر، أو أُضيف بعد آخر نشر | عرّفه في Vercel ثم أعد النشر. إن كان غيابه مقصوداً في هذه البيئة فشغّل السكربت بـ `--allow-no-cron` |
| سكربت الفحص يفشل في `register` برسالة rate limited | أكثر من 10 تشغيلات في الساعة من نفس الـ IP (`auth:register`) | انتظر المدة المذكورة في الرسالة |
| الـ cron يرد `503 CRON_NOT_CONFIGURED` | `CRON_SECRET` غير مضبوط | عرّفه في Vercel ثم أعد النشر |
| الـ cron يرد `401 UNAUTHORIZED` | القيمة المرسلة لا تطابق `CRON_SECRET` | وحّد القيمة؛ عند الاستدعاء اليدوي استخدم `Authorization: Bearer <القيمة>` |
| التنظيف يرد `status: "partial"` | أحد الجداول فشل (انظر `errors`) | `DB_SCHEMA_OUTDATED` ⇒ طبّق الهجرات؛ التفاصيل في السجل `maintenance cleanup step failed` |
| `curl` على نشر preview يرد صفحة HTML أو 401 من Vercel لا من الـ API | Deployment Protection مفعّل على المشروع | اختبر على نطاق الإنتاج، أو استخدم آلية التجاوز من إعدادات المشروع (مع سكربت الفحص: المتغير `VERCEL_AUTOMATION_BYPASS_SECRET`) |
| الخروج لا يمسح الـ cookie عند استدعاء `POST /auth/logout` يدوياً | الطلب لم يحمل `zad_sid`، والمسار يمسح الـ cookie فقط إذا حمله الطلب | سلوك مقصود (انظر [7.3](#73-المصادقة-apiv1auth)). أرسل الطلب مع الـ cookie (`curl -b cookies.txt`) |
| `413 PAYLOAD_TOO_LARGE` عند النسخ الاحتياطي | جسم `PUT /state` أكبر من 2 MB | قسّم العناصر على أكثر من طلب |

لتتبّع أي خطأ 5xx: خذ `reqId` من الرد (أو ترويسة `X-Request-Id`) وابحث عنه في سجلات الدالة؛ كل 5xx يُسجَّل بسطر JSON فيه `code` و`pgCode`.

---

## 9. التطوير المحلي

المتطلبات: Node 24.x (`engines` في `package.json`) و`node_modules` مثبّتة.

### `.env.local`

انسخ `.env.example` إلى `.env.local` في جذر المشروع واملأ ما تحتاجه. `backend-src/config/loadEnv.ts` و`migrate.mjs` يحمّلان `.env.local` ثم `.env`، ولا يستبدلان متغيراً معرّفاً مسبقاً في البيئة. الملفان خارج Git (`.gitignore`) وخارج الرفع إلى Vercel (`.vercelignore`).

مثال لقاعدة محلية:

```
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/zad
```

(لـ `localhost` لا يُستخدم TLS افتراضياً.)

### الأوامر

```bash
npm ci               # مرة واحدة: تثبيت الاعتماديات
npm run dev          # build:api ثم node dist/server.js — http://localhost:4010
npm run typecheck    # tsc --noEmit
npm test             # build:api ثم node --test "dist/tests/*.test.js"
npm run build:api    # يترجم backend-src إلى dist/
npm start            # node dist/server.js (بعد build:api)
npm run build:static # ينسخ الموقع الثابت إلى public/
npm run migrate      # يطبّق الهجرات على قاعدة .env.local
npm run smoke -- http://localhost:4010 --no-ai-chat --skip-report   # سكربت الفحص على الخادم المحلي
```

- `npm run dev` = `npm run build:api && node dist/server.js`: يترجم ثم يشغّل الناتج، **بلا إعادة تشغيل تلقائية**؛ بعد تعديل الكود أوقفه (Ctrl+C) وشغّله من جديد. السكربت السابق (`ts-node-dev`) أُزيل مع اعتماديته لأنه لم يكن يقلع أصلاً: كل الاستيرادات النسبية في `backend-src/` مكتوبة بلاحقة `.js`، وهذه لا تُحَلّ إلى ملفات `.ts` تحت CommonJS إلا بعد الترجمة.
- `npm run smoke` اسم مختصر لـ `node backend-scripts/smoke_vercel.mjs`؛ المعاملات تأتي بعد `--`. على الخادم المحلي يحتاج قاعدة بيانات مضبوطة (خطوة `health/ready` تشترط `db: "ok"`)، وخطوة `cron guard` تفشل ما لم يكن `CRON_SECRET` معرّفاً في `.env.local` أو تستخدم `--allow-no-cron`. شرحه الكامل في [القسم 8](#سكربت-الفحص-smoke_vercelmjs). **تنبيه:** الخادم المحلي يكتب في القاعدة التي يشير إليها `.env.local`؛ لا تشغّل السكربت محلياً و`.env.local` يشير إلى فرع الإنتاج.
- بدون `DATABASE_URL` يقلع الخادم المحلي، و`/health/ready` يرد 200 مع `db: "not_configured"`، ومسارات البيانات ترد `503 DB_UNAVAILABLE`.
- `npm run dev` يشغّل الـ API فقط. الصفحات تستدعي مسارات نسبية (`/api/v1/...`)، فلتجربة الواجهة مع الـ API معاً يجب أن يكونا على نفس الـ origin (مثلاً خلف proxy محلي يوجّه `/api` و`/health` إلى المنفذ 4010).

### الاختبارات

**اختبارات الوحدة (بلا قاعدة بيانات).** `npm test` يعمل على أي جهاز: الملفات `config`, `health`, `auth`, `worship`, `library`, `state`, `reports`, `maintenance`, `ai` في `backend-src/tests/` تبني التطبيق وتستدعيه عبر HTTP على منفذ مؤقت، وتستخدم بدائل (doubles) للـ pool ولـ `fetch`.

**الاختبار التكاملي على PostgreSQL حقيقي.** `backend-src/tests/integration.test.ts` يُتخطّى كاملاً ما لم يكن `TEST_DATABASE_URL` معرّفاً في بيئة العملية (`npm test` لا يحمّل `.env.local`، فالمتغير يجب أن يُمرَّر في سطر الأمر أو يُصدَّر في الـ shell).

1. جهّز قاعدة مؤقتة قابلة للإتلاف (PostgreSQL محلي أو فرع Neon). **لا تستخدم قاعدة الإنتاج**: المجموعة تنشئ حسابات وتحذفها وتستدعي مسار التنظيف.
2. طبّق الهجرات عليها مرة واحدة:
   ```bash
   MIGRATE_DATABASE_URL="$TEST_DATABASE_URL" npm run migrate
   ```
3. شغّل:
   ```bash
   TEST_DATABASE_URL='postgresql://USER:PASSWORD@HOST/DB' npm test
   ```
   PowerShell:
   ```powershell
   $env:TEST_DATABASE_URL = 'postgresql://USER:PASSWORD@HOST/DB'; npm test
   ```

ما تفعله المجموعة: تضبط `DATABASE_URL = TEST_DATABASE_URL` و`CRON_SECRET` عشوائياً و`TRUST_PROXY=1` وتحذف `GROQ_API_KEY` قبل تحميل التطبيق، تتأكد من وجود الجداول العشرة (وتفشل برسالة تطلب تطبيق الهجرات إن نقص أحدها)، ثم تشغّل التطبيق الحقيقي على منفذ مؤقت وتستدعيه عبر HTTP. كل تشغيل يستخدم عناوين بريد وعناوين IP عشوائية خاصة به، ويحذف في النهاية ما أنشأه (الحساب، `login_events`، البلاغات، صفوف `rate_limits`)، فيمكن تكراره على نفس القاعدة. لا يُرسَل أي طلب إلى Groq.

**آخر تشغيل موثَّق.** المجموعة التكاملية (30 اختباراً) شُغِّلت على قاعدة حقيقية: الفرع `test` من مشروع Neon المسمّى `zad` (فرانكفورت، `aws-eu-central-1`)، PostgreSQL 17، بعد تطبيق الهجرات 001–008 عليه. النتيجة **30 ناجحاً من 30** في 2026-12-30، ثم 30 من 30 مرة ثانية في 2026-12-31 بعد آخر تعديلات على الكود. لم تُشغَّل على الفرع `main` (الإنتاج) ولا يجوز تشغيلها عليه. ما تثبته هذه النتيجة وما لا تثبته في [القسم 11](#11-ما-تحقق-منه-وما-لم-يُتحقق-منه-بعد).

---

## 10. ما لا تغطيه هذه الواجهة الخلفية

المجموعات العائلية وإشعارات الدفع ليست جزءاً من هذا الـ API: كود المجموعات (`js/groups.firebase.js`, `js/firebase-init.js`, `js/firebase-auth.js`, وقواعد `firebase/database.rules.json`) وكود الإشعارات (`js/firebase-push.js`, `firebase-messaging-sw.js`) يتصل بـ Firebase / FCM مباشرة من المتصفح، ولا توجد له مسارات ولا جداول هنا، وحساب زاد (cookie `zad_sid`) مستقل عن هوية Firebase. توثيقهما في `docs/family-competition-backend.md` و`docs/push-notifications-setup.md`. كذلك لا يوجد في هذا الـ API مسار لاستعادة كلمة المرور ولا للتحقق من البريد (العمود `email_verified` موجود ولا يُحدَّث)، ولا واجهة إدارية لقراءة البلاغات.

---

## 11. ما تحقق منه وما لم يُتحقق منه بعد

الحالة حتى 2026-12-31.

### ما تحقق منه

- **الـ SQL يعمل على PostgreSQL حقيقي.** المجموعة التكاملية `backend-src/tests/integration.test.ts` (30 اختباراً) شُغِّلت على الفرع `test` من مشروع Neon المسمّى `zad` (فرانكفورت، `aws-eu-central-1`، PostgreSQL 17) ونجحت **30 من 30** في 2026-12-30، ثم 30 من 30 مرة ثانية في 2026-12-31 بعد آخر تعديلات على الكود. المجموعة تشغّل التطبيق الحقيقي على منفذ محلي مؤقت وتستدعيه عبر HTTP، فتنفّذ فعلياً استعلامات المصادقة والجلسات، upsert العبادة والمزامنة مع مفاتيح idempotency، استعلامات `user_state`، إدراج البلاغات، استعلام `rate_limits`، ومسار التنظيف.
- **الهجرات 001–008 مطبّقة** على فرعي Neon: `main` (الإنتاج) و`test`.
- **اختبارات الوحدة:** `npm test` يجب أن ينتهي أخضر كاملاً (بلا قاعدة بيانات وبلا شبكة)، ومعه `npm run typecheck`.

ما **لا** تثبته هذه النتيجة: المجموعة التكاملية تشغّل تطبيق Express (`createApp()`) على جهاز المطوّر لا داخل دالة Vercel، وتحذف `GROQ_API_KEY` قبل التحميل فلا تختبر من المساعد الذكي إلا رد 503 بلا مفتاح، ولا تفتح أي صفحة من الواجهة. وهي دليل على حالة الكود لحظة تشغيلها فقط: أعد تشغيلها بعد أي تعديل لاحق على SQL أو الهجرات أو المسارات.

### ما لم يُتحقق منه بعد

- **لا يوجد نشر على Vercel، ولا مشروع Vercel أصلاً.** لم يُختبر شيء على المنصة: إعدادات `vercel.json` (rewrites، المنطقة، `includeFiles`، `maxDuration`)، الاتصال بالقاعدة من الدالة عبر الرابط pooled، علامة `Secure` على الـ cookie، تطابق `Origin`/`Host` على نطاق الإنتاج، واحترام الـ CDN لترويسات cache المكتبة. سكربت الفحص `backend-scripts/smoke_vercel.mjs` وأوامر `curl` في القسم 8 لم تُشغَّل على نشر حي.
- **تحميل argon2 الأصلي على بيئة تشغيل Vercel.** لم يُجرَّب أن الملف الثنائي المضموم بـ `includeFiles` يُحمَّل هناك. إن لم يُحمَّل فالبديل المدمج في `node:crypto` مكتوب لهذه الحالة، لكنه هو أيضاً لم يُجرَّب على المنصة.
- **مهمة الـ cron.** لم يستدعِ Vercel Cron المسار ولا مرة: لا إرساله `Authorization: Bearer <CRON_SECRET>` ولا الجدولة مُجرَّبان. منطق المسار نفسه مغطّى بالمجموعة التكاملية.
- **المساعد الذكي بمفتاح حقيقي.** لم يُرسَل أي طلب حقيقي إلى Groq؛ جانب Groq اختُبر ببديل فقط. خادم MCP جُرِّب حياً للـ `initialize` و`tools/list`.
- **الواجهة الأمامية في متصفح حقيقي.** صفحات المزامنة والنسخ الاحتياطي والتسجيل والبلاغات اختُبرت على محاكاة للعقد المكتوب لا في متصفح أمام هذا الـ API؛ يشمل ذلك حارس أول نسخ احتياطي، واستثناء الصورة والمدينة من الرفع، وسلوك الـ Service Worker بعد التحديث.
- حد الحصة 8 MB في `user_state` تقريبي: الصفوف المخزَّنة تُحسب بـ `pg_column_size` (بعد الضغط) والقيم الجديدة بحجم نص JSON.

أول نشر على Vercel هو أول اختبار فعلي لهذه النقاط؛ نفّذ قائمة التحقق في القسم 8 كاملةً وابدأ بسكربت الفحص.
