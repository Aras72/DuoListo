# DuoListo
ربات تلگرامی فارسی برای مدیریت فهرست‌های مشترک دو نفره؛ قابل استفاده در چت خصوصی و گروه.

## Stack
- Node.js 22+
- grammY / Telegram Bot API
- PostgreSQL
- Long polling (بدون نیاز به دامنه یا پورت ورودی)

## Local setup
1. Node.js 22 یا جدیدتر نصب کنید.
2. `npm install`
3. `.env.example` را به `.env` کپی و `BOT_TOKEN` و `DATABASE_URL` را تنظیم کنید.
4. `npm start`

برنامه هنگام شروع جداول را ایجاد می‌کند.

## Altare deployment
1. در Altare یک App از GitHub بسازید و این مخزن را متصل کنید.
2. Runtime: Node.js 22 یا 24
3. Install command: `npm install` (پس از تولید lockfile می‌توان از `npm ci` استفاده کرد).
4. Start command: `npm start`
5. Environment variables / Secrets:
   - `BOT_TOKEN`: توکن BotFather
   - `DATABASE_URL`: رشته اتصال PostgreSQL
6. اپ را به‌صورت worker اجرا کنید؛ پورت ورودی لازم نیست.
7. لاگ‌ها را بررسی کنید و در تلگرام `/start` بزنید.

هرگز توکن یا رشته اتصال واقعی را در GitHub ثبت نکنید.

## Commands
- `/start` ساخت یا نمایش فضای مشترک
- `/invite` ساخت لینک دعوت نفر دوم
- `/groupinvite` ساخت کد اتصال گروه
- `/connect CODE` اتصال گروه (در گروه)
- `/list` نمایش منو
- `/add shopping شیر` افزودن مورد
- دسته‌ها: `shopping`, `home`, `daily`, `notes`
- `/help` راهنما

هر کاربر در این نسخه عضو یک فضای مشترک است و هر فضا حداکثر دو عضو دارد.

## MVP notes
نسخه اولیه برای تست خصوصی آماده شده است؛ پیش از انتشار عمومی باید دعوت هم‌زمان، مجوزهای گروه، خطاهای شبکه و محدودیت‌های سرویس میزبانی آزمایش شوند.
