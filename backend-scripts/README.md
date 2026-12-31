# `backend-scripts/`

سكربتات تشغيلية للواجهة الخلفية. اثنان منها جزء من مسار العمل الحالي (Vercel + PostgreSQL مُدار): منفّذ الهجرات `migrate.mjs` وسكربت فحص النشر `smoke_vercel.mjs`. البقية من مرحلة النشر القديم على VPS وتُركت للمرجع.

الدليل الكامل: [`docs/VERCEL_BACKEND.md`](../docs/VERCEL_BACKEND.md).

## الحالي

| الملف | الغرض | التشغيل |
|---|---|---|
| `migrate.mjs` | منفّذ الهجرات: يطبّق `api/db/migrations/NNN_name.sql` بالترتيب، كلٌّ في transaction، ويسجّلها في `db_migrations` | `npm run migrate` · `npm run migrate:status` · `node backend-scripts/migrate.mjs --dry-run` · `--on-build` (يستدعيه `npm run build`) |
| `smoke_vercel.mjs` | فحص نشر حي: يستدعي الـ API عبر HTTPS بحساب مؤقت ينشئه ثم يحذفه، ويطبع جدول `PASS` / `FAIL` / `SKIP` | `node backend-scripts/smoke_vercel.mjs https://<deployment-url>` · أو `npm run smoke -- https://<deployment-url>` |

### `migrate.mjs`

- رابط القاعدة: أول متغير معرّف من `MIGRATE_DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL`, `POSTGRES_URL`. محلياً يقرأ `.env.local` ثم `.env` من جذر المشروع.
- يحتاج `node_modules` (يستورد `pg`): نفّذ `npm ci` أولاً على نسخة نظيفة.
- هو الملف الوحيد من هذا المجلد الذي يُرفع إلى Vercel (`.vercelignore` يستثني الباقي، ومنه `smoke_vercel.mjs`).
- التفاصيل في القسم 5 من الدليل.

### `smoke_vercel.mjs`

```bash
node backend-scripts/smoke_vercel.mjs https://<deployment-url> \
  [--no-ai-chat] [--skip-report] [--allow-no-cron] [--timeout=<ms>] [--json]
```

- بلا اعتماديات (Node 24) ولا يحتاج رابط القاعدة ولا أي سر من أسرار النشر. يُشغَّل من جهازك على عنوان النشر؛ `http://` مقبول لـ `localhost` فقط.
- الخطوات: `health/live`، `health/ready` (يشترط `db: "ok"`)، فهرس الـ API، حارس المصادقة، حارس الـ cron، ثم دورة حساب كاملة (تسجيل، `me`، كتابة العبادة وقراءتها مع إعادة idempotent، دفع وسحب المزامنة، `PUT`/`GET` للحالة، بلاغ، المساعد الذكي، خروج ودخول، حذف الحساب، والتأكد أن الدخول بعد الحذف مرفوض).
- **ما يفعله بلا خيارات — اقرأه قبل التشغيل على الإنتاج:**

  | الخيار | بدونه | معه |
  |---|---|---|
  | `--no-ai-chat` | يرسل **طلب محادثة حقيقياً واحداً إلى Groq** إن كان المفتاح مضبوطاً | يجسّ المسار بمحادثة فارغة: 400 ⇒ المفتاح مضبوط، 503 ⇒ غير مضبوط. بلا تكلفة |
  | `--skip-report` | يكتب **صفاً دائماً واحداً** في `reports` بـ `kind = 'smoke-test'` | لا يكتب بلاغاً (الخطوة `SKIP`) |
  | `--allow-no-cron` | `503 CRON_NOT_CONFIGURED` من مسار التنظيف ⇒ `FAIL` (اضبط `CRON_SECRET` ثم أعد النشر) | نفس الرد يُسجَّل `SKIP` — لبيئة يُترك فيها السر بلا ضبط عمداً |
  | `--timeout=<ms>` | 30000 لكل طلب | 1000..300000 |
  | `--json` | جدول نصي | النتائج JSON |

- حارس الـ cron يرسل `GET /api/v1/maintenance/cleanup` بلا ترويسة `Authorization` وبلا cookies: `401 UNAUTHORIZED` يعني أن السر مضبوط والمسار مغلق. السر نفسه لا يُرسَل، والتنظيف لا يُنفَّذ.
- أكواد الخروج: `0` كل الخطوات نجحت أو تُخطّيت · `1` فشلت خطوة أو قد يكون الحساب المؤقت باقياً · `2` استخدام خاطئ.
- نشر preview محمي: عرّف `VERCEL_AUTOMATION_BYPASS_SECRET` في بيئة الـ shell؛ يُرسَل في الترويسة `x-vercel-protection-bypass` ولا يُطبع.
- ما يتركه خلفه: الحساب المؤقت (`smoke-<عشوائي>@zad-test.invalid`) يُحذف عبر الـ API. يبقى صف البلاغ (ما لم تستخدم `--skip-report`)، وصف فاشل واحد في `login_events` للبريد المؤقت مع IP و user agent الجهاز الذي شغّل السكربت (من فحص «الدخول بعد الحذف»؛ تحذفه مهمة التنظيف بعد 90 يوماً)، وعدّادات `rate_limits` التي تنتهي وحدها.
- لا يُرفع إلى Vercel، ولم يُشغَّل بعد على نشر حي (لا يوجد نشر حتى 2026-12-31).
- الشرح الكامل (جدول الخطوات، ما لا يغطيه) في القسم 8 من الدليل.

## قديم — خاص بالـ VPS (لا يُستخدم مع Vercel)

هذه الملفات تفترض الخادم القديم: مسار `/opt/codeandcanvas/apps/zad/...`، حاوية Docker باسم `zad-postgres`، مجلد `src/` داخل `api/`، والـ API على `localhost:4010`. لا شيء منها يُستدعى من `package.json` ولا من البناء.

| الملف | ما كان يفعله | لماذا لا يصلح الآن |
|---|---|---|
| `smoke_test.sh` | اختبار smoke لمرحلة Z5.1 (preflight، هجرات، مصادقة) | يستخدم `docker exec zad-postgres psql` ويفترض مسار الخادم |
| `smoke_test_z6.sh` | اختبار smoke لمرحلة Z6 (health، عبادة، مزامنة) | نفس الافتراضات |
| `server_sprint_patch.sh` | ترقيع نص `sprint` في `src/server.ts` على الخادم ثم إعادة البناء | المسار `src/server.ts` لم يعد موجوداً؛ ترقيع لمرة واحدة انتهى غرضه |
| `preflight.sql` | فحص القاعدة قبل الهجرات عبر `psql` (الإصدار، الامتدادات، الجداول) | يعمل على أي PostgreSQL عبر `psql` لكنه غير مطلوب: `npm run migrate:status` يكفي |
| `verify.sql` | التحقق بعد الهجرات عبر `psql` | يغطي الهجرات 001–005 فقط، لا يعرف 006–008 |
| `create_test_user.js` | ينشئ مستخدماً اختبارياً بإدراج مباشر في `users` و`users_auth` ويطبع بيانات دخوله | يتجاوز الـ API ويستخدم معاملات argon2 مختلفة عن `backend-src/auth/password.ts` (`parallelism: 1` بدل 4). الدخول بحسابه يعمل لأن المعاملات محفوظة داخل التجزئة، لكن الأفضل إنشاء الحساب عبر `POST /api/v1/auth/register` |
| `cleanup_test_user.js` | يحذف مستخدماً بالبريد مباشرة من القاعدة | لا يحذف صفوف `login_events` الخاصة به؛ البديل `DELETE /api/v1/auth/account` |

## ما يقابلها اليوم

| الحاجة | البديل الحالي |
|---|---|
| تطبيق الهجرات والتحقق منها | `npm run migrate` / `npm run migrate:status` |
| اختبار المسارات على قاعدة حقيقية | `backend-src/tests/integration.test.ts` مع `TEST_DATABASE_URL` (القسم 9 من الدليل) |
| التحقق من نشر Vercel | `smoke_vercel.mjs` (أعلاه)؛ وأوامر `curl` في القسم 8 من الدليل كبديل يدوي |
| حذف حساب اختباري | `DELETE /api/v1/auth/account` (سكربت الفحص يحذف حسابه بنفسه) |
