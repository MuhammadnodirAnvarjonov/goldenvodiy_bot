// "📄 Mening natijalarim" — bemor o'zi topshirgan tekshiruvlar natijasini PDF qilib oladi.
//
// Bemor tugmani bosadi -> hizmatlari ro'yxati chiqadi (eng yangisi birinchi) -> keraklisini
// tanlaydi -> bot navbatga so'rov qo'shadi (services/natija.service.js) -> klinikadagi
// backend PDF yasab, shu chatga yuboradi. PDF ni bot yasamaydi va yubormaydi.
//
// XAVFSIZLIK: ro'yxat ham, tanlangan natija ham faqat shu chatga bog'langan bemor bo'yicha
// olinadi. Tugmadagi id qo'lda almashtirilsa ham begona natija chiqmaydi — egalik har
// bosishda bazadan qayta tekshiriladi (va backend PDF yasashdan oldin yana tekshiradi).
const { InlineKeyboard, Keyboard } = require('grammy');
const patient = require('../services/patient.service');
const natija = require('../services/natija.service');
const { BTN_GUIDE } = require('./qollanma.bot');

const BTN_RESULTS = '📄 Mening natijalarim';

const SWEEP_MS = 10 * 1000;
const LABEL_MAX = 60;

const phoneKeyboard = new Keyboard()
    .requestContact('📱 Telefon raqamni yuborish')
    .row()
    .text(BTN_GUIDE)
    .resized();

const T = {
    noPatient: 'Iltimos avval /start bosing va telefon raqamingizni yuboring.',
    notFound: 'Natija topilmadi. Ro\'yxatni qaytadan oching: "📄 Mening natijalarim".',
    notReady: '⏳ Bu natija hali tayyor emas. Tayyor bo\'lgach shu yerdan yuklab olishingiz mumkin.',
    unpaid: '💳 Bu hizmat uchun to\'lov to\'liq qilinmagan. Natijani olish uchun klinika kassasiga murojaat qiling.',
    duplicate: '⏳ Bu natija tayyorlanmoqda, biroz kuting.',
    rate: 'Juda ko\'p so\'rov yuborildi. Bir daqiqadan so\'ng qayta urinib ko\'ring.',
    busy: 'Hozir so\'rovlar juda ko\'p. Bir daqiqadan so\'ng qayta urinib ko\'ring.',
    failed: 'Xatolik yuz berdi. Birozdan so\'ng qayta urinib ko\'ring.',
    timeout: '❗️ Hozircha natijani tayyorlab bo\'lmadi. Birozdan so\'ng qayta urinib ko\'ring.'
};

const icon = (it) => (!it.ready ? '⏳' : it.unpaid ? '💳' : '✅');

const label = (it) => {
    const text = `${icon(it)} ${it.date ? it.date + ' · ' : ''}${it.name}`;
    return text.length > LABEL_MAX ? text.slice(0, LABEL_MAX - 1) + '…' : text;
};

// Ro'yxat sahifasi: { text, kb } (kb = null — natijalar yo'q)
const buildList = async (p, page) => {
    const data = await natija.listResults(p.id, page);
    const name = patient.displayName(p);
    if (!data.total) {
        return { text: `${name} nomida hali tekshiruv natijalari yo'q.`, kb: null };
    }
    const kb = new InlineKeyboard();
    for (const it of data.items) {
        kb.text(label(it), `nr:${it.src}:${it.id}`).row();
    }
    if (data.pages > 1) {
        if (data.page > 0) kb.text('⬅️ Oldingi', `np:${data.page - 1}`);
        if (data.page < data.pages - 1) kb.text('Keyingi ➡️', `np:${data.page + 1}`);
        kb.row();
    }
    const text =
        `📄 Tekshiruv natijalari\n👤 ${name}\n\n` +
        'Kerakli natijani tanlang — bot uni PDF fayl qilib yuboradi.\n\n' +
        '✅ — tayyor\n' +
        '⏳ — hali tayyor emas\n' +
        '💳 — to\'lov to\'liq qilinmagan\n\n' +
        (data.pages > 1 ? `Sahifa ${data.page + 1} / ${data.pages} · ` : '') + `jami ${data.total} ta`;
    return { text, kb };
};

const chatIdOf = (ctx) => (ctx.chat ? ctx.chat.id : ctx.from.id);

// Javobsiz qolgan so'rov yopilganda bemorga xabar: "tayyorlanmoqda" xabari shu matnga almashadi
const notifyTimeout = async (bot, row) => {
    if (row.wait_msg_id) {
        try {
            await bot.api.editMessageText(row.chat_id, Number(row.wait_msg_id), T.timeout);
            return;
        } catch (e) {
            // xabar o'chirilgan bo'lishi mumkin — yangisini yuboramiz
        }
    }
    await bot.api.sendMessage(row.chat_id, T.timeout).catch(() => {});
};

// Javobsiz qolgan so'rovlarni bir marta yopib chiqadi. Qaytaradi: yopilganlar soni
const sweepOnce = (bot) => natija.sweep((row) => notifyTimeout(bot, row));

// mainMenu parametr bilan olinadi (navbat.bot.js bu fayldan BTN_RESULTS ni import qiladi —
// uni bu yerda require qilish aylanma bog'liqlik bo'lardi)
function registerResults(bot, mainMenu) {
    // Javobsiz qolgan so'rovlarni yopib turish. Xato (masalan baza uzilgan yoki jadval hali
    // yaratilmagan) har 10 soniyada jurnalni to'ldirmasligi uchun 10 daqiqada bir marta yoziladi.
    let lastErrorAt = 0;
    const timer = setInterval(() => {
        sweepOnce(bot).catch((e) => {
            if (Date.now() - lastErrorAt > 10 * 60 * 1000) {
                lastErrorAt = Date.now();
                console.error('Natija so\'rovlarini tozalash xato:', e.message);
            }
        });
    }, SWEEP_MS);
    timer.unref();

    // Ro'yxat
    bot.hears(BTN_RESULTS, async (ctx) => {
        try {
            const p = await patient.getOneByChatId(ctx.chat.id);
            if (!p) {
                return ctx.reply('Iltimos avval telefon raqamni yuboring', { reply_markup: phoneKeyboard });
            }
            const list = await buildList(p, 0);
            await ctx.reply(list.text, { reply_markup: list.kb || mainMenu });
        } catch (e) {
            console.error('BTN_RESULTS xato:', e.message);
            await ctx.reply(T.failed).catch(() => {});
        }
    });

    // Sahifalash
    bot.callbackQuery(/^np:(\d+)$/, async (ctx) => {
        try {
            const p = await patient.getOneByChatId(chatIdOf(ctx));
            if (!p) {
                return ctx.answerCallbackQuery({ text: T.noPatient, show_alert: true }).catch(() => {});
            }
            await ctx.answerCallbackQuery().catch(() => {});
            const list = await buildList(p, Number(ctx.match[1]));
            // Matn o'zgarmagan bo'lsa Telegram xato qaytaradi — e'tiborga olinmaydi
            await ctx.editMessageText(list.text, list.kb ? { reply_markup: list.kb } : {}).catch(() => {});
        } catch (e) {
            console.error('np xato:', e.message);
            await ctx.answerCallbackQuery({ text: T.failed, show_alert: true }).catch(() => {});
        }
    });

    // Natijani tanlash -> navbatga so'rov
    bot.callbackQuery(/^nr:([la]):(\d+)$/, async (ctx) => {
        const alert = (text) => ctx.answerCallbackQuery({ text, show_alert: true }).catch(() => {});
        try {
            const chatId = chatIdOf(ctx);
            const p = await patient.getOneByChatId(chatId);
            if (!p) return alert(T.noPatient);

            const r = await natija.findResult(p.id, ctx.match[1], Number(ctx.match[2]));
            if (!r) return alert(T.notFound);
            if (!r.ready) return alert(T.notReady);
            if (r.unpaid) return alert(T.unpaid);

            const limit = await natija.checkLimits(chatId, r.source, r.id);
            if (limit !== 'ok') return alert(T[limit]);

            await ctx.answerCallbackQuery().catch(() => {});
            const wait = await ctx.reply(`⏳ ${r.name}${r.date ? ' (' + r.date + ')' : ''} natijasi tayyorlanmoqda…`);
            try {
                await natija.createRequest({
                    patientId: p.id,
                    chatId,
                    source: r.source,
                    regInsId: r.id,
                    waitMsgId: wait && wait.message_id
                });
            } catch (e) {
                // So'rov navbatga tushmadi — "tayyorlanmoqda" xabari osilib qolmasin
                await ctx.api.editMessageText(chatId, wait.message_id, T.timeout).catch(() => {});
                throw e;
            }
        } catch (e) {
            console.error('nr xato:', e.description || e.message);
            await alert(T.failed);
        }
    });
}

module.exports = {
    BTN_RESULTS,
    registerResults,
    // sinovlar uchun
    sweepOnce,
};
