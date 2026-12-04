# Scan & Pay — دليل النشر والنسخ الاحتياطي والاختبار (الباقة المجانية)

تم بناء **Scan & Pay** بالكامل باستخدام تقنيات مفتوحة المصدر وخدمات مجانية فقط (بدون أي خدمات SMS أو OTP أو QR أو PDF أو Excel مدفوعة).

---

## 1. حدود الباقة المجانية (شفافية كاملة)

لا توجد خدمة سحابية مجانية «غير محدودة». فيما يلي الحدود الرسمية للباقات المجانية المستخدمة:

| الخدمة | الباقة المجانية | الحدود التقريبية | بطاقة ائتمان؟ |
| :--- | :--- | :--- | :--- |
| **Cloudflare Pages** | Free | 500 عملية بناء شهرياً، نطاق HTTPS مجاني (`*.pages.dev`)، عدد زوار غير مقيد للملفات الثابتة | غير مطلوبة |
| **Cloudflare Pages Functions / Workers** | Free | 100,000 طلب API يومياً، 10ms CPU لكل طلب | غير مطلوبة |
| **Cloudflare D1 (SQLite)** | Free | 5 مليون صف مقروء يومياً، 100,000 صف مكتوب يومياً، 5 GB سعة تخزين | غير مطلوبة |
| **GitHub** | Free | مستودعات عامة وخاصة غير محدودة | غير مطلوبة |
| **QR / Excel / PDF** | مفتوحة المصدر محلياً | `qrcode`, `html5-qrcode`, `exceljs`, `jspdf` تعمل داخل المتصفح والخادم مجاناً 100% | لا يوجد |

---

## 2. متغيرات البيئة (Environment Variables)

انظر `.env.example`:

- `APP_URL`: الرابط العام للتطبيق (مثال: `https://student-scan-pay.pages.dev`).
- `DATABASE_PATH`: مسار ملف SQLite المحلي عند التشغيل عبر Node.js/Express (افتراضياً `./data/student_scan_pay.sqlite`).
- `ADMIN_INITIAL_PASSWORD`: (اختياري) كلمة مرور مدير النظام الأولية عبر الخادم. في حال تركها فارغة، يعرض التطبيق شاشة **«التهيئة الأولى لإنشاء حساب المدير»** لمرة واحدة فقط ثم يُغلقها نهائياً بعد إنشاء المدير.
- `ADMIN_RECOVERY_KEY`: (موصى به في الإنتاج) سرّ استرداد طوارئ مشفر (16 حرفاً على الأقل) لإعادة تعيين كلمة مرور المدير عند الطوارئ دون تخزين أي بيانات دخول في الواجهة الأمامية.

---

## 3. خطوات النشر على GitHub + Cloudflare Pages + Cloudflare D1

### الخطوة 1: رفع المشروع إلى GitHub
```bash
git init
git add .
git commit -m "Scan & Pay SaaS Multi-Tenant release"
git branch -M main
git remote add origin https://github.com/<USERNAME>/student-scan-pay.git
git push -u origin main
```

### الخطوة 2: قاعدة بيانات Cloudflare D1 والترحيلات (Migrations)

#### أ) للتنصيب الجديد من الصفر:
```bash
npx wrangler login
npx wrangler d1 create student_scan_pay_db
# انسخ database_id إلى wrangler.toml ثم نفّذ الترحيلين بالترتيب:
npx wrangler d1 execute student_scan_pay_db --remote --file=./migrations/0001_initial_schema.sql
npx wrangler d1 execute student_scan_pay_db --remote --file=./migrations/0002_saas_multi_tenant.sql
```

#### ب) لترقية قاعدة بيانات Cloudflare D1 قائمة بالفعل إلى نظام SaaS متعدد المؤسسات (بدون فقدان أي بيانات):
> **تنبيه هام**: لم يتم تنفيذ هذا الترحيل تلقائياً على قاعدة البيانات الإنتاجية. يجب أخذ نسخة احتياطية أولاً ثم تشغيل الترحيل يدوياً بالخطوات التالية:

```bash
# 1. أخذ نسخة احتياطية كاملة من قاعدة البيانات الإنتاجية قبل أي تعديل
npx wrangler d1 export student_scan_pay_db --remote --output=./backup_before_0002_$(date +%F).sql

# 2. تنفيذ ترحيل SaaS Multi-Tenant الآمن (إضافي بالكامل - لا يحذف أي جداول أو صفوف)
npx wrangler d1 execute student_scan_pay_db --remote --file=./migrations/0002_saas_multi_tenant.sql

# 3. التحقق من ربط جميع البيانات القائمة بالمؤسسة الافتراضية (#1) وترقية الأدمن الرئيسي إلى Super Admin
npx wrangler d1 execute student_scan_pay_db --remote --command="SELECT id, name, slug, status FROM tenants;"
npx wrangler d1 execute student_scan_pay_db --remote --command="SELECT pa.id, u.username, u.role, pa.is_active FROM platform_admins pa JOIN users u ON u.id = pa.user_id;"
npx wrangler d1 execute student_scan_pay_db --remote --command="SELECT tenant_id, COUNT(*) as students_count FROM students GROUP BY tenant_id;"
```

### ملاحظة مهمة عند وجود قاعدة غير متوافقة أو ترحيل SaaS جزئي

إذا كانت قاعدة D1 الحالية تحتوي على جدول `tenants` بمعرّف نصي مثل `main_tenant`، أو ظهر الخطأ `no such column: students.tenant_id`، فلا تشغّل ترحيل `0002` مرة أخرى على هذه القاعدة. هذا يعني أن بنيتها لا تطابق المخطط الذي يعتمد عليه كود المنصة (معرّف مؤسسة رقمي، وعمود `tenant_id` في كل الجداول التشغيلية).

المسار الآمن هو إنشاء قاعدة D1 جديدة مستقلة وترك القاعدة القديمة دون أي تعديل:
1. أنشئ قاعدة جديدة باسم `student_scan_pay_saas_db`.
2. حدّث `database_name` و`database_id` في `wrangler.toml` إلى بيانات القاعدة الجديدة، ثم اربط Binding باسم `DB` بقاعدة D1 الجديدة في إعدادات Cloudflare Pages.
3. نفّذ ترحيل `0001_initial_schema.sql` أولاً، ثم `0002_saas_multi_tenant.sql` مرة واحدة فقط، على القاعدة الجديدة.
4. تحقق من اكتمال الأعمدة قبل نشر التطبيق:

```sql
SELECT name FROM sqlite_master
WHERE type = 'table'
ORDER BY name;

PRAGMA table_info(students);
PRAGMA table_info(users);
PRAGMA table_info(tenants);

SELECT id, name, slug, status FROM tenants;
SELECT tenant_id, COUNT(*) AS students_count
FROM students
GROUP BY tenant_id;
```

يجب أن يكون `tenants.id` رقمياً، وأن يظهر `tenant_id` في جدول `students` وباقي الجداول المذكورة في ترحيل `0002`. لا تغيّر ربط Pages إلى القاعدة الجديدة إلا بعد نجاح الترحيل والتحقق. احتفظ بالقاعدة القديمة كنسخة احتياطية ولا تحذفها.

### الخطوة 3: ربط GitHub بـ Cloudflare Pages
1. افتح لوحة تحكم **Cloudflare Dashboard → Workers & Pages → Create application → Pages → Connect to Git**.
2. اختر مستودع `student-scan-pay`.
3. إعدادات البناء:
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. من **Settings → Functions → D1 database bindings**:
   - **Variable name**: `DB`
   - **D1 database**: `student_scan_pay_db`
5. اضغط **Save and Deploy**. ستحصل تلقائياً على رابط HTTPS يعمل عليه ماسح كاميرا الـ QR وتثبيت تطبيق الـ PWA على أندرويد وآيفون.

---

## 4. النسخ الاحتياطي والاستعادة (Backup & Restore)

### من داخل لوحة التحكم:
- انتقل إلى **الإعدادات → النسخ الاحتياطي → تنزيل نسخة احتياطية (JSON)** لحفظ نسخة فورية من جميع الجداول.

### عبر Cloudflare D1 CLI:
```bash
# أخذ نسخة احتياطية SQL كاملة من D1
npx wrangler d1 export student_scan_pay_db --remote --output=./backup_$(date +%F).sql

# استعادة النسخة الاحتياطية إلى D1
npx wrangler d1 execute student_scan_pay_db --remote --file=./backup_2026-01-01.sql
```

---

## 5. قائمة التحقق والاختبار الشاملة (22 نقطة)

1. **تسجيل الطالب الذاتي**: افتح `/register` واملأ البيانات ووافق على الإقرار.
2. **منع التكرار**: أعد التسجيل بنفس رقم الهاتف -> يرفض النظام برسالة واضحة.
3. **موافقة الإدارة**: من لوحة المدير → **طلبات التسجيل** → وافق وحدد المجموعة.
4. **الأرقام الدائمة**: تحقق من توليد `ST-000001` وعدم إعادة استخدامه بعد الرفض أو الأرشفة.
5. **توليد QR**: افتح بطاقة الطالب وتأكد أن الرمز يحتوي فقط على `SSP-...`.
6. **دخول الطالب**: سجل الدخول بكود الطالب وكلمة المرور.
7. **عزل صلاحيات الطالب**: تحقق أن الطالب لا يرى سوى بياناته فقط.
8. **مسح QR بالكاميرا** + **البحث اليدوي البديل**.
9. **تسجيل الحضور** وحفظ التاريخ والوقت في قاعدة البيانات.
10. **منع تكرار الحضور**: مسح نفس الطالب لنفس المجموعة في نفس اليوم يظهر تنبيه تكرار.
11. **إدارة المعلمين**: إضافة/تعديل/أرشفة + تقرير المعلم الشهري.
12. **إدارة المجموعات**: انتماء الطالب لأكثر من مجموعة باشتراكات مستقلة.
13. **توليد الاشتراكات الشهرية**: دون حذف الأشهر السابقة.
14. **سداد كامل** و **سداد جزئي** وحساب المتبقي تلقائياً.
15. **إيصال الدفع والطباعة وPDF** وتوليد رقم عملية `TXN-XXXXXX`.
16. **قيد العكس المالي**: عكس دفعة مع ذكر السبب دون حذفها من السجل.
17. **استيراد وتصدير Excel** وتصدير تقارير PDF باللغة العربية.
18. **ثبات البيانات** بعد التحديث وإعادة التشغيل.
19. **الأمان والصلاحيات**: فحص أدوار المدير، المعلم، المحاسب، مسؤول الحضور، الطالب.
20. **تثبيت PWA**: عبر زر «تثبيت التطبيق» على أندرويد أو دليل Safari على آيفون.
