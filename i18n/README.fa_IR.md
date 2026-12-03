# Kitsune Router

**Your models. Your routes.**

درگاه هوش مصنوعی محلی‌محور و بی‌طرف نسبت به ارائه‌دهندگان، با نگهداری و حمایت [ByKitsune](https://bykitsune.com). مدل‌ها، حساب‌ها و ترتیب مسیر جایگزین را شما انتخاب می‌کنید. حساب ByKitsune یا خرید API میزبانی‌شده الزامی نیست. درخواست‌ها همچنان به ارائه‌دهندگان تنظیم‌شده می‌روند؛ محلی‌محور به معنی استنتاج آفلاین نیست.

[English](../README.md) · [مخزن](https://github.com/ByKitsune/kitsune-router) · [تغییرات](../CHANGELOG.md) · [مهاجرت](../docs/MIGRATION.md)

## ارائه‌دهندهٔ رسمی ByKitsune

ByKitsune به‌عنوان ارائه‌دهندهٔ رسمی اصلی برجسته شده است. در **Providers** گزینهٔ **Connect ByKitsune** را انتخاب کنید، کلیدی از [داشبورد کلیدهای ByKitsune](https://bykitsune.com/dashboard?tab=keys) اضافه کنید و سپس **Fetch Models** را بزنید. نشانی پایهٔ API برابر `https://api.bykitsune.com/v1` است و از احراز هویت Bearer استفاده می‌کند؛ مسیرهای `bykitsune/<model-id>` را از فهرست دریافت‌شده انتخاب کنید. انتخاب حساب‌ها و ترتیب مسیریابی همچنان با شماست.

این یکپارچه‌سازی مربوط به کد منبع فعلی است.

## وضعیت انتشار و نصب

**Kitsune Router 1.1.0**. پیش از نصب، برچسب انتشار، نسخهٔ بستهٔ npm و برچسب تصویر کانتینر را بررسی کنید. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

### سابقهٔ انتشار در نوامبر ۲۰۲۶

**نسخهٔ 1.0.8 در npm، GitHub Release و GHCR رسمی منتشر شده است.** [گزارش انتشار](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) یکپارچگی، منشأ و نصب و اجرای موفق بستهٔ عمومی را ثبت می‌کند. انتشار و runtime در GHCR با احراز هویت تأیید شدند؛ درخواست مجوز pull ناشناس HTTP 401 داد و تنظیم دیدپذیری بسته را اثبات نمی‌کند.

این اصلاح وابستگی‌های runtime مربوط به SQLite و tray را نگه می‌دارد. برای npm 11.17، lifecycle دقیق CLI را طبق [راهنمای نصب](../docs/INSTALLATION.md#npm-1117-script-review) بازبینی کنید؛ تأیید یک‌باره فقط برای نصب سراسری همان نسخه است.

**سابقهٔ 1.0.7:** npm، GHCR و GitHub Release از `b7f77d07` منتشر شدند، اما نصب‌های پیاپی SQLite و tray با `--no-save` وابستگی‌های یکدیگر را حذف می‌کنند. اجرای آفلاین مشاهده‌شده هنگام ترمیم runtime در ۳۰ ثانیه به health نرسید؛ خرابی قطعی پایگاه داده اثبات نشده است. تگ و فایل‌های منتشرشده تغییر نمی‌کنند؛ جزئیات در گزارش بالا است.

**سوابق توزیع 1.0.2 (نتایج خواندن در همان زمان):**

**کانتینر 1.0.2 خصوصی منتشر شده؛ دسترسی ناشناس در انتظار است و npm مسدود مانده.** سورس ثابت `65c8b97d`: ۹۰۴۱ موفق، ۱۰۰ کنارگذاشته، بدون شکست. بازیابی `40485038668` نسخه‌های GHCR `1.0.2`/`latest` را منتشر کرد؛ خواندن احرازشدهٔ digest/provenance/SPDX و smoke مستقل ایمیج منتشرشده موفق‌اند. در آخرین خواندن بسته هنوز **private** است؛ مالک تغییر به Public را انتخاب کرده ولی اتمام تأیید نشده و grant ناشناس HTTP 401 است. npm همچنان E403/خواندن عمومی HTTP 404 و تعویض token تأییدنشده است. فرمان npm فقط پس از تأیید انتشار npm؛ فعلاً سورس یا دسترسی مجاز کانتینر خصوصی را به کار ببرید. GitHub Release یا استقرار تولید انجام نشده. [شواهد 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

تگ‌ها جابه‌جا نمی‌شوند: `v1.0.1` روی `74583402` در SSH/CI موفق بود، اما gate مربوط به GHCR پیش از login/push شکست خورد و ایمیج اصلی منتشر نشد. فرمان npm publish با علت هنوز نامعلوم شکست خورد؛ خواندن عمومی در 2026-10-27 پاسخ HTTP 404 داد و GitHub Release ساخته نشد. `v1.0.0` روی `390a6567` پس از شکست تست مهاجرت هیچ npm/GHCR منتشر نکرد. [تلاش 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [نامزد 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). ساعت تست و عیب‌یابی npm ترتیب یا بررسی مالکیت fail-closed تولید را تغییر نمی‌دهند. آمار قدیمی تأیید 1.0.2 نیست؛ منشأ 0.x حفظ می‌شود.

### نصب

نیازمند **Node.js >=22.19.0**. فقط پس از انتشار:

```bash
npm install -g @bykitsune/router@1.1.0
kitsune-router
# یا: npx @bykitsune/router@1.1.0
```

اجرای سورس از مخزن رسمی تأییدشده یا checkout موجود، در ریشه است؛ زیرپوشهٔ `app/` وجود ندارد:

فقط برای نصب **جدید**، secret را یک‌بار در `kitsune-router.source.env` خصوصی بسازید (POSIX shell/Bun). `next dev` مولد launcher را اجرا نمی‌کند؛ بدون `JWT_SECRET` تصادفی با حداقل ۳۲ نویسه ورود شکست می‌خورد. در مهاجرت مقادیر مؤثر `JWT_SECRET`، `API_KEY_SECRET`، `MACHINE_ID_SALT` و `DATA_DIR` مطلق قبلی را حفظ کنید. فایل را بررسی و مقادیر نمونه را فقط در نصب جدید عوض کنید؛ `kitsune-router.source.env` را منتشر یا commit نکنید.

برای توسعه و اجرای تولید از سورس، از Bun استفاده کنید. [نصب سورس با Bun](../docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

پیش از دسترسی عمومی، `INITIAL_PASSWORD` قوی تنظیم کنید. در `http://localhost:20128/dashboard` ارائه‌دهندهٔ مجاز را متصل و کلید درگاه را ایجاد/کپی کنید. نشانی پایهٔ کلاینت `http://localhost:20128/v1` است. مدل را از فهرست واقعی انتخاب کنید؛ `/api/health` دسترسی به upstream را ثابت نمی‌کند.

## اتصال ابزارها

فرمان اجرایی **`kitsune-router`** و شناسهٔ ارائه‌دهنده **`kitsunerouter`** است. Codex از `~/.codex/config.toml` استفاده می‌کند:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

ابتدا combo نمونهٔ `my-route` را بسازید. متغیر محیطی کلید صادرشده را نگه می‌دارد و کلید ایجاد نمی‌کند. Claude Code از `ANTHROPIC_BASE_URL=http://localhost:20128` استفاده و `/v1/messages` را اضافه می‌کند. تغییرات preset را بررسی و سایر تنظیمات را حفظ کنید. [نمونه‌های کامل](../docs/INTEGRATIONS.md).

## مهاجرت و امنیت

درگاه قدیمی و helperها را متوقف و از **تمام** پوشهٔ خصوصی داده پشتیبان بگیرید. راه‌اندازی می‌تواند `~/.zenrouter` یا `~/.9router` را به `~/.kitsune-router` منتقل کند (در ویندوز زیر `%APPDATA%`)، با snapshot سازگار SQLite و بررسی فایل‌های کپی‌شده. اصل داده باقی می‌ماند و مقصد موجود بازنویسی نمی‌شود. `DATA_DIR` صریح اولویت دارد و جابه‌جا نمی‌شود.

`db/data.sqlite`، `secrets.json`، `machine-id`، `auth/` و `mitm/` را حفظ کنید. salt رمزنگاری یا گواهی ریشهٔ مورد اعتماد را صرفاً برای تغییر نام عوض نکنید. رمزگذاری همهٔ اطلاعات ورود در حالت ذخیره تضمین نشده است. متغیرها `KITSUNE_ROUTER_*`، هدرها `x-kitsune-router-*` و شناسهٔ جدید `kitsunerouter` هستند. `/v1/*` و پورت 20128 ثابت می‌مانند؛ alias قدیمی فرمان/شناسه الزامی نیست.

Docker باید volume/mount قبلی را در `DATA_DIR` مؤثر نگه دارد: پیش‌فرض `/app/data` یا مسیر مطلق سفارشی پشتیبانی‌شده؛ فقط linux/amd64. در Linux محدود ابتدا توقف/پشتیبان و سپس `DATA_DIR` صریح بدون جابه‌جایی یا بررسی با مجوز بالاتر؛ خطای دسترسی را نادیده نگیرید. ایمیج را بررسی و mirror اختیاری است. [نصب](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [عملیات](../docs/OPERATIONS.md).

صرفه‌جویی فشرده‌سازی به بار کاری بستگی دارد؛ درصد ثابت، سهمیهٔ نامحدود یا دسترس‌پذیری دائمی تضمین نمی‌شود. تخمین هزینه صورتحساب نیست و قیمت نامعلوم رایگان نیست. مجوز حساب، منطقه و شرایط ارائه‌دهنده پابرجاست. سرویس میزبانی‌شدهٔ پیش‌فرض Kitsune وجود ندارد و همگام‌سازی قدیمی حذف شده است. تست سورس یا فایل محلی اثبات انتشار registry نیست. [شواهد 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md).

## قدردانی و مجوز

سپاس از نویسندگان و مشارکت‌کنندگان ZenRouter/9Router از جمله Joy و نیز [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)، [RTK](https://github.com/rtk-ai/rtk)، [Caveman](https://github.com/JuliusBrussee/caveman) و [Ponytail](https://github.com/DietrichGebert/ponytail). اعلان‌های کپی‌رایت و منشأ تاریخی حفظ می‌شوند. MIT: [LICENSE](../LICENSE).
