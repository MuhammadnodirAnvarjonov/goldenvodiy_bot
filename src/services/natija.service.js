// Bemorning tekshiruv natijalari: ro'yxat, bitta natijani tekshirish va PDF so'rovlari navbati.
//
// PDF ni bot YASAMAYDI — bot faqat bot_result_request jadvaliga so'rov qo'shadi.
// Klinikadagi backend (backend/src/cron/bot-result-worker.js) so'rovni olib, PDF yasaydi
// va o'zi yuboradi. Bot bilan backend faqat shu jadval orqali gaplashadi.
//
// Natija 6 oydan eski bo'lsa arxiv jadvallarida turadi — shuning uchun manba ikki xil:
// 'live' (l) va 'arxiv' (a). Egalik va tayyorlik qoidalari backenddagi
// services/natija-pdf/data.js bilan BIR XIL bo'lishi shart (u yerda qayta tekshiriladi).
const { QueryTypes } = require('sequelize');
const sequelize = require('../db');
const BotResultRequestModel = require('../models/bot_result_request.model');

// Natija kiritilgan (tayyor) holatlar: 'complate' — dasturdagi asosiy yozilishi,
// 'complete' — eski yozuvlarda uchraydi.
const READY_STATUSES = ['complate', 'complete'];
const isReady = (status) => READY_STATUSES.includes(String(status || '').trim());
// Desktopdagi Telegram tugmasi qoidasi: hizmat uchun qarz bo'lsa natija yuborilmaydi
const isUnpaid = (backlog) => Number(backlog) > 0;

const PAGE_SIZE = 8;
// Tayyor bo'lmagan hizmatlar ro'yxatda shuncha kun ko'rinadi (natijasiz hizmatlar
// ro'yxatni to'ldirib yubormasligi uchun), tayyor natijalar esa doim ko'rinadi
const RECENT_DAYS = 14;

// Navbat cheklovlari
const RATE_WINDOW_SEC = 60;     // bitta chatdan shu vaqt ichida...
const RATE_MAX = 5;             // ...ko'pi bilan shuncha so'rov
const DUP_WINDOW_SEC = 180;     // shu natija uchun bajarilmagan so'rov bo'lsa qayta qo'shilmaydi
const QUEUE_MAX = 30;           // navbatda kutayotgan so'rovlar chegarasi (hamma bemorlar bo'yicha)
const PENDING_TTL_SEC = 60;     // backend shu vaqt ichida olmasa — "vaqt tugadi" (backend 50 s dan eskisini olmaydi)
const PROCESSING_TTL_SEC = 120; // backend olgan, lekin shu vaqt ichida tugatmagan
const NOTIFY_MAX_AGE_SEC = 600; // bundan eski so'rov yopilsa bemorga xabar yuborilmaydi

const select = (sql, replacements = {}) =>
    sequelize.query(sql, { replacements, type: QueryTypes.SELECT, logging: false });
// Qaytaradi: o'zgargan qatorlar soni
const update = async (sql, replacements = {}) => {
    const res = await sequelize.query(sql, { replacements, type: QueryTypes.UPDATE, logging: false });
    return Number(res && res[1]) || 0;
};

// Arxiv jadvallari birinchi arxivlashda yaratiladi — yo'q bo'lishi ham mumkin
let arxivExists = false;
const hasArxiv = async () => {
    if (arxivExists) return true;
    const rows = await select(
        `SELECT COUNT(*) AS n FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME IN ('registration_arxiv', 'registration_inspection_arxiv')`
    );
    arxivExists = Number(rows[0].n) === 2;
    return arxivExists;
};

const pad = (n) => String(n).padStart(2, '0');
// Tekshiruv sanasi 'DD.MM.YYYY' (backenddagi resultDate bilan bir xil — PDF nomidagi sana shu).
// date_doctor — 'YYYY-MM-DDTHH:mm' (mahalliy vaqt), bo'lmasa date_time (unix soniya).
const resultDate = (row) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(row.date_doctor || ''));
    if (m) return `${m[3]}.${m[2]}.${m[1]}`;
    const sec = Number(row.date_time);
    if (sec > 0) {
        const d = new Date(sec * 1000);
        return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
    }
    return '';
};

const toItem = (r) => ({
    src: r.src,                                   // 'l' | 'a'
    id: Number(r.id),
    name: String(r.ins_name || '').trim() || 'Tekshiruv',
    date: resultDate(r),
    ready: isReady(r.status),
    unpaid: isUnpaid(r.backlog)
});

// Bemorning ro'yxatda ko'rinadigan hizmatlari (bitta manba uchun).
// Tashrif (registration) egasi bemor bo'lishi shart; tekshiruv qatoridagi patient_id
// to'ldirilgan bo'lsa u ham mos kelishi kerak. Qaytarilgan (vazvrat) hizmatlar chiqmaydi.
const partSql = (sfx, src) => `
    SELECT '${src}' AS src, ri.id, ri.status, ri.backlog, ri.date_time, ri.date_doctor,
           CAST(ri.date_time AS UNSIGNED) AS ts, i.name AS ins_name
    FROM registration${sfx} g
    JOIN registration_inspection${sfx} ri ON ri.registration_id = g.id
    LEFT JOIN inspection i ON i.id = ri.inspection_id
    WHERE g.patient_id = :pid
      AND (ri.patient_id IS NULL OR ri.patient_id = 0 OR ri.patient_id = :pid)
      AND (ri.vazvrat IS NULL OR ri.vazvrat = 0)
      AND (ri.status IN (:ready) OR CAST(ri.date_time AS UNSIGNED) >= UNIX_TIMESTAMP() - :recent)`;

// Bemor natijalarining bitta sahifasi (eng yangisi birinchi).
// Qaytaradi: { items, page, pages, total }
const listResults = async (patientId, page = 0) => {
    const pid = Number(patientId);
    if (!pid) return { items: [], page: 0, pages: 0, total: 0 };
    const union = (await hasArxiv())
        ? `${partSql('', 'l')} UNION ALL ${partSql('_arxiv', 'a')}`
        : partSql('', 'l');
    const replacements = { pid, ready: READY_STATUSES, recent: RECENT_DAYS * 86400 };

    const cnt = await select(`SELECT COUNT(*) AS n FROM (${union}) t`, replacements);
    const total = Number(cnt[0].n) || 0;
    const pages = Math.ceil(total / PAGE_SIZE);
    if (!total) return { items: [], page: 0, pages: 0, total: 0 };
    // Ro'yxat ochiq turganda natijalar soni o'zgargan bo'lishi mumkin — sahifani chegaraga keltiramiz
    const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);

    const rows = await select(
        `SELECT * FROM (${union}) t ORDER BY t.ts DESC, t.id DESC LIMIT :lim OFFSET :off`,
        { ...replacements, lim: PAGE_SIZE, off: p * PAGE_SIZE }
    );
    return { items: rows.map(toItem), page: p, pages, total };
};

// Bitta natija — faqat shu bemorniki bo'lsa. src: 'l' | 'a'.
// Qaytaradi: null yoki { src, source, id, name, date, ready, unpaid }
const findResult = async (patientId, src, id) => {
    const pid = Number(patientId);
    const rid = Number(id);
    if (!pid || !Number.isInteger(rid) || rid <= 0) return null;
    if (src !== 'l' && src !== 'a') return null;
    const sfx = src === 'a' ? '_arxiv' : '';
    if (sfx && !(await hasArxiv())) return null;

    const rows = await select(
        `SELECT ri.id, ri.status, ri.backlog, ri.vazvrat, ri.date_time, ri.date_doctor, ri.patient_id,
                g.patient_id AS reg_patient_id, i.name AS ins_name
         FROM registration_inspection${sfx} ri
         JOIN registration${sfx} g ON g.id = ri.registration_id
         LEFT JOIN inspection i ON i.id = ri.inspection_id
         WHERE ri.id = :id
         LIMIT 1`,
        { id: rid }
    );
    const r = rows[0];
    if (!r) return null;
    if (Number(r.reg_patient_id) !== pid) return null;
    const own = Number(r.patient_id);
    if (own && own !== pid) return null;
    if (Number(r.vazvrat)) return null;
    return { ...toItem({ ...r, src }), source: src === 'a' ? 'arxiv' : 'live' };
};

// So'rov qo'shishdan oldingi cheklovlar. Qaytaradi: 'ok' | 'duplicate' | 'rate' | 'busy'
const checkLimits = async (chatId, source, regInsId) => {
    const mine = await select(
        `SELECT reg_ins_id, source, status, (UNIX_TIMESTAMP() - created_at) AS age
         FROM bot_result_request
         WHERE chat_id = :chat AND created_at >= UNIX_TIMESTAMP() - :win`,
        { chat: chatId, win: Math.max(RATE_WINDOW_SEC, DUP_WINDOW_SEC) }
    );
    const active = mine.some(r =>
        Number(r.reg_ins_id) === Number(regInsId) && r.source === source &&
        (r.status === 'pending' || r.status === 'processing')
    );
    if (active) return 'duplicate';
    if (mine.filter(r => Number(r.age) <= RATE_WINDOW_SEC).length >= RATE_MAX) return 'rate';

    const waiting = await select(
        `SELECT COUNT(*) AS n FROM bot_result_request
         WHERE status = 'pending' AND created_at >= UNIX_TIMESTAMP() - :ttl`,
        { ttl: PENDING_TTL_SEC }
    );
    if (Number(waiting[0].n) >= QUEUE_MAX) return 'busy';
    return 'ok';
};

// Navbatga so'rov qo'shadi. waitMsgId — bemorga yuborilgan "tayyorlanmoqda" xabari
// (backend natijani yuborgach uni o'chiradi). Qaytaradi: so'rov id si
const createRequest = async ({ patientId, chatId, source, regInsId, waitMsgId }) => {
    const row = await BotResultRequestModel.create({
        patient_id: patientId,
        chat_id: chatId,
        reg_ins_id: regInsId,
        source,
        status: 'pending',
        wait_msg_id: waitMsgId || null,
        // Vaqt bazadan olinadi: bot (VPS) va backend (klinika) soatlari farq qilishi mumkin
        created_at: sequelize.fn('UNIX_TIMESTAMP')
    }, { logging: false });
    return Number(row.id) || 0;
};

// Javobsiz qolgan so'rovlarni yopadi: backend o'chiq yoki band bo'lsa bemor cheksiz kutib
// qolmasligi kerak. Holat sharti bilan yangilanadi — backend shu orada olib ulgurgan
// so'rovga tegilmaydi (va aksincha, backend yopilgan so'rov bo'yicha xabar yubormaydi).
// notify(row) — yopilgan har bir so'rov uchun chaqiriladi (bemorga xabar berish).
const sweep = async (notify) => {
    const stale = await select(
        `SELECT id, chat_id, wait_msg_id, status, (UNIX_TIMESTAMP() - created_at) AS age
         FROM bot_result_request
         WHERE (status = 'pending' AND created_at < UNIX_TIMESTAMP() - :pttl)
            OR (status = 'processing' AND started_at < UNIX_TIMESTAMP() - :rttl)
         ORDER BY id ASC
         LIMIT 50`,
        { pttl: PENDING_TTL_SEC, rttl: PROCESSING_TTL_SEC }
    );
    let closed = 0;
    for (const r of stale) {
        const next = r.status === 'pending' ? 'expired' : 'failed';
        const changed = await update(
            `UPDATE bot_result_request
             SET status = :next, error = 'timeout', done_at = UNIX_TIMESTAMP()
             WHERE id = :id AND status = :prev`,
            { id: r.id, next, prev: r.status }
        );
        if (!changed) continue;
        closed++;
        // Bot uzoq o'chib turgan bo'lsa eski so'rovlar jimgina yopiladi
        if (notify && Number(r.age) <= NOTIFY_MAX_AGE_SEC) {
            try {
                await notify(r);
            } catch (e) {
                // xabar yetmasa ham so'rov yopilgan — davom etamiz
            }
        }
    }
    return closed;
};

module.exports = {
    listResults,
    findResult,
    checkLimits,
    createRequest,
    sweep,
    resultDate,
    isReady,
    isUnpaid,
    PAGE_SIZE,
    RATE_MAX,
    QUEUE_MAX,
    PENDING_TTL_SEC,
    PROCESSING_TTL_SEC,
};
