# Golden Vodiy — Telegram bot + to'lov servisi

Klinika Telegram boti (bemor ro'yxati, onlayn navbat, Payme/Click to'lov) —
mustaqil servis. Klinika dasturi (backend + front) lokal tarmoqda ishlashda
davom etadi; bu servis internetga qaraydigan qismlarni bajaradi.

## Server joylashuvi

| Nima | Qiymat |
|---|---|
| Server | 87.192.253.47 (payments-deploy foydalanuvchisi) |
| Kod | `/srv/golden-vodiy-payments/current` |
| Port | `127.0.0.1:3100` (nginx `payments.goldenvodiyclinic.uz` dan proksi qiladi) |
| Servis | `sudo systemctl restart golden-vodiy-payments.service` |
| Holat | `sudo systemctl status golden-vodiy-payments.service` |

## Nima qiladi

1. **Telegram bot** (long-polling) — bemor telefon raqami bilan ro'yxatdan
   o'tadi, onlayn navbat oladi, navbatlarini ko'radi/bekor qiladi,
   "📄 Mening natijalarim" bo'limida tekshiruv natijalarini PDF qilib oladi.
2. **Payme Merchant API** — `POST /api/payme`
   Callback: `https://payments.goldenvodiyclinic.uz/api/payme`
3. **Click SHOP API** — `POST /api/click` (Prepare va Complete bitta URL,
   `action` bilan ajratiladi). Callback: `https://payments.goldenvodiyclinic.uz/api/click`
4. Health: `GET /health` va `GET /api/health` -> `{"ok":true}`

To'lov o'tgach navbat izohiga "Тўланган" belgisi qo'yiladi va bemorga
Telegram orqali tasdiqlash xabari boradi. Payme/Click qaysi biri `.env` da
sozlangan bo'lsa, botda o'sha to'lov tugmalari chiqadi (ikkalasi ham bo'lishi mumkin).

## Baza bilan bog'lanish

Bot klinikaning MySQL bazasi bilan ishlaydi (patient, queue, inspection, user,
payme_transaction, click_transaction jadvallari). Klinika bazasi lokalda
turadi, shuning uchun **klinika serveridan VPS ga teskari SSH tunel** ochib
qo'yiladi — bitta baza, sinxronizatsiya kerak emas.

Klinika serverida (internetga chiqishi bor, Task Scheduler ga qo'yiladi):

```bash
ssh -N -R 3307:127.0.0.1:3306 payments-deploy@payments.goldenvodiyclinic.uz
```

Shunda VPS dagi bot `.env` da `DB_HOST=127.0.0.1`, `DB_PORT=3307` orqali
klinika bazasini ko'radi. Tunel uzilsa servis bazaga ulana olmay o'chadi,
systemd qayta ishga tushiraveradi — tunel qaytgach o'zi tiklanadi.

Klinika bazasida yangi jadval kerak: `click_transaction` — klinika backend
papkasida `db-migrate up` bajarilganda yaratiladi
(migrations/20260925090000-click-merchant-api.js).

**Natijalar (PDF)**: bot PDF yasamaydi va klinika backend'iga murojaat qila
olmaydi. Bemor natijani tanlaganda bot `bot_result_request` jadvaliga so'rov
qo'shadi; klinikadagi backend (`src/cron/bot-result-worker.js`) uni olib, PDF
yasaydi va o'z Bot API klienti orqali bemorga yuboradi. Backend 60 soniyada
javob bermasa bot so'rovni yopib, bemorga xabar beradi. Jadval klinika backend
papkasidagi migratsiya bilan yaratiladi (migrations/20261215120000-bot-result-request.js)
— botning yangi versiyasini serverga qo'yishdan OLDIN migratsiya qo'llangan va
backend yangilangan bo'lishi kerak.

## Yangilash (deploy) — faqat git orqali

Repo: https://github.com/MuhammadnodirAnvarjonov/goldenvodiy_bot
Serverdagi `/srv/golden-vodiy-payments/current` shu reponing checkouti
(`origin/main` ni kuzatadi). Deploy tartibi HAR DOIM:

```bash
# 1. Lokalda: o'zgarishlarni commit + push
git add -A && git commit -m "..." && git push origin main

# 2. Serverda (payments-deploy bilan):
cd /srv/golden-vodiy-payments/current
git pull
npm install          # package.json o'zgargan bo'lsa
sudo systemctl restart golden-vodiy-payments.service
sudo systemctl status golden-vodiy-payments.service
```

Serverga hech qachon scp bilan alohida fayl tashlanmaydi — hamma o'zgarish
git orqali boradi. `.env`, `start.sh`, `server.mjs` (eski placeholder) va
`node_modules` git nazorati ostida emas, `git pull` ularga tegmaydi.

`.env` fayli serverda `/srv/golden-vodiy-payments/current/.env` da turadi
(`.env.example` dan nusxa olib to'ldiriladi): `BOT_TOKEN`, `DB_*`, `PAYME_*`, `CLICK_*`.

## To'lov tizimlari kabinetlarига kiritiladigan ma'lumotlar

**Payme** (merchant.payme.uz):
- Endpoint: `https://payments.goldenvodiyclinic.uz/api/payme`
- Account maydoni: `order_id` (to'lov buyurtmasi — pay_order jadvali)
- Beradi: `PAYME_MERCHANT_ID`, `PAYME_KEY`, `PAYME_TEST_KEY` -> `.env` ga

**Click** (merchant.click.uz):
- Prepare URL ham, Complete URL ham: `https://payments.goldenvodiyclinic.uz/api/click`
- Beradi: `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID`, `CLICK_SECRET_KEY` -> `.env` ga
- Bot to'lov linki `transaction_param` sifatida `order_id` yuboradi

**To'lov modeli**: bemor botda BITTA hizmat tanlaydi, bitta navbat + bitta
to'lov buyurtmasi (pay_order) yaratiladi. To'lanadigan summa — belgilangan
**bron puli** (`BOT_BRON_SUMMA`, hozir 30 000 so'm), hizmatning qolgan qismi
klinikada to'lanadi. **To'lanmagan bron joyni band qilmaydi** — slot bo'sh
ko'rinaveradi, birinchi bo'lib to'lagan bemor joyni oladi (boshqa bemor band
qilsa, oldingi to'lanmagan buyurtma avtomatik bekor bo'ladi). Bemor klinikada
rasmiylashtirilganda to'langan bron summasi avtomatik kassaga
(registration_pay + register_kassa) tushadi.

## Klinika tomonida

Klinika backend'idan bot kodlari butunlay olib tashlangan (2026-09-28):
u endi umuman polling qilmaydi, `BOT_POLLING` flagi ham kerak emas.
Backend faqat natija-fayllarni bemorga yuborish uchun Bot API klientini
ushlab turadi (`BOT_TOKEN` backend `.env` da qoladi va bu yerdagi token
bilan BIR XIL bo'lishi kerak — bemor bitta bot bilan muloqot qilsin).

## Tekshirish

```bash
sudo systemctl status golden-vodiy-payments.service
curl http://127.0.0.1:3100/health                      # serverda
curl https://payments.goldenvodiyclinic.uz/api/health  # tashqaridan
```
