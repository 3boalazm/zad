# `api/` — نقطة دخول Vercel وهجرات قاعدة البيانات

هذا المجلد لم يعد يحتوي كود الـ API. الكود المصدري في `backend-src/` في جذر المشروع، والدليل الكامل للنشر والتشغيل في **[`docs/VERCEL_BACKEND.md`](../docs/VERCEL_BACKEND.md)**.

## ما يوجد هنا

```
api/
├── index.ts           نقطة الدخول الوحيدة على Vercel — سطر واحد:
│                      export { default } from '../backend-src/app.js'
├── db/
│   └── migrations/    ملفات SQL مرقّمة 001..008 (المخطط الكامل)
├── docs/              وثائق إقفال sprints قديمة (Z3–Z6) — تاريخية، تصف النشر القديم على VPS
├── .env.example       مؤشّر فقط: القالب الفعلي هو ../.env.example
└── README.md          هذا الملف
```

لا يوجد هنا `package.json` ولا `src/` ولا `tsconfig.json`: كلها في جذر المشروع.

## لماذا ملف واحد فقط في `api/`

Vercel يعامل كل ملف داخل `api/` كدالة (Function) مستقلة. لإبقاء الـ API دالة واحدة وُضع تطبيق Express كله في `backend-src/`، و`api/index.ts` يعيد تصديره. `vercel.json` يوجّه `/api/*` و`/health*` إلى `/api/index`.

لا تضف ملفات `.ts` أو `.js` أخرى داخل `api/` إلا إذا كنت تقصد إنشاء دالة جديدة.

## أين يوجد كل شيء

| الموضوع | المكان |
|---|---|
| تطبيق Express وتركيب المسارات | `backend-src/app.ts` |
| نقطة الدخول للتشغيل الذاتي / المحلي | `backend-src/server.ts` |
| الإعدادات ومتغيرات البيئة | `backend-src/config/index.ts`، والقالب `.env.example` في الجذر |
| الـ pool و TLS و transactions | `backend-src/db/index.ts` |
| المسارات | `backend-src/{auth,worship,sync,state,library,reports,maintenance,ai,health}/` |
| الـ middleware | `backend-src/middleware/` |
| rate limiting وأدوات مشتركة | `backend-src/lib/` |
| الاختبارات | `backend-src/tests/` |
| منفّذ الهجرات | `backend-scripts/migrate.mjs` |
| فحص نشر حي (smoke) | `backend-scripts/smoke_vercel.mjs` |
| إعدادات النشر | `vercel.json`, `.vercelignore`, `build-static.mjs` |

## الهجرات

| الملف | المحتوى |
|---|---|
| `001_init.sql` | `pgcrypto`، جدول `db_migrations`، الدالة `fn_set_updated_at()` |
| `002_identity.sql` | `users` |
| `003_worship.sql` | `worship_log` |
| `004_sync.sql` | `sync_cursors`, `idempotency_keys` |
| `005_auth.sql` | `users_auth`, `sessions`, `login_events` |
| `006_hardening.sql` | `rate_limits` + فهارس المزامنة والتنظيف |
| `007_user_state.sql` | `user_state` |
| `008_reports.sql` | `reports` |

تُطبَّق من جذر المشروع:

```bash
npm run migrate:status   # عرض المطبّق والمعلّق دون تغيير
npm run migrate          # تطبيق المعلّق
```

كل ملف idempotent ويُنفَّذ داخل transaction خاصة به. شرح الأعمدة، وطريقة إضافة هجرة جديدة، وسلوك `MIGRATE_ON_BUILD` في القسمين 4 و5 من `docs/VERCEL_BACKEND.md`.

## أوامر سريعة (من جذر المشروع)

```bash
npm ci              # مرة واحدة: تثبيت الاعتماديات
npm run dev         # build:api ثم node dist/server.js — الـ API محلياً على http://localhost:4010
npm run typecheck
npm test            # اختبارات الوحدة (يجب أن تنتهي خضراء)؛ الاختبار التكاملي يعمل فقط مع TEST_DATABASE_URL
npm run smoke -- https://<deployment-url>   # = node backend-scripts/smoke_vercel.mjs — فحص نشر حي
```

`npm run dev` يترجم `backend-src/` إلى `dist/` ثم يشغّل الناتج، بلا إعادة تشغيل تلقائية (بعد تعديل الكود أوقفه وشغّله من جديد). `ts-node-dev` لم يعد مستخدماً. سكربت الفحص يرسل افتراضياً طلباً حقيقياً إلى Groq ويكتب بلاغاً دائماً؛ خياراته وما يتركه خلفه في القسم 8 من `docs/VERCEL_BACKEND.md`.

## المسارات

```
GET    /health  ·  /health/live  ·  /health/ready
GET    /api/v1
POST   /api/v1/auth/register | login | logout | logout-all | change-password
GET    /api/v1/auth/me
DELETE /api/v1/auth/account
POST   /api/v1/worship/logs        GET /api/v1/worship/logs
POST   /api/v1/sync/pull           POST /api/v1/sync/push
GET    /api/v1/state               PUT  /api/v1/state
GET    /api/v1/library/categories | hadiths | hadiths/:id
POST   /api/v1/reports
GET|POST /api/v1/maintenance/cleanup
POST   /api/gemini                 GET  /api/gemini
```

الطلبات والردود وحدود rate limiting لكل مسار في القسم 7 من `docs/VERCEL_BACKEND.md`.
