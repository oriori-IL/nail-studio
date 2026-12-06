'use strict';
const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const rateLimit = require('express-rate-limit');
const { q, one, tx, getSetting, setSetting, getAllSettings, DEFAULT_SETTINGS } = require('../db');
const B = require('../bookings');
const T = require('../time');
const V = require('../validate');
const auth = require('../auth');
const storage = require('../storage');

const router = express.Router();
const bad = (res, msg, status = 400) => res.status(status).json({ error: msg });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- auth ----------
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'יותר מדי ניסיונות התחברות. אפשר לנסות שוב בעוד 15 דקות.' } });

router.post('/login', loginLimiter, wrap(async (req, res) => {
  if (!auth.sameOrigin(req)) return bad(res, 'בקשה נחסמה.', 403);
  if (await auth.login(req, res, req.body?.password)) return res.json({ ok: true });
  bad(res, 'הסיסמה שגויה.', 401);
}));
router.post('/logout', wrap(async (req, res) => { await auth.logout(req, res); res.json({ ok: true }); }));

router.use(auth.requireAdmin);

// ---------- bookings ----------
const fmt = (b) => b && ({ ...b, time: T.toHHMM(b.start_min), end: T.toHHMM(b.end_min), duration_min: b.end_min - b.start_min });

router.get('/bookings', wrap(async (req, res) => {
  const now = T.nowParts();
  const where = []; const args = [];
  const p = (v) => { args.push(v); return `$${args.length}`; };
  if (req.query.scope === 'upcoming') where.push(`(date > ${p(now.date)} OR (date = $${args.length} AND end_min >= ${p(now.minutes)}))`);
  if (req.query.scope === 'past') where.push(`(date < ${p(now.date)} OR (date = $${args.length} AND end_min < ${p(now.minutes)}))`);
  if (T.isValidDate(req.query.from)) where.push(`date >= ${p(req.query.from)}`);
  if (T.isValidDate(req.query.to)) where.push(`date <= ${p(req.query.to)}`);
  if (B.STATUSES.includes(req.query.status)) where.push(`status = ${p(req.query.status)}`);
  else if (req.query.status === 'active') where.push("status IN ('pending','confirmed')");
  const qtext = V.str(req.query.q, { max: 60 });
  if (qtext) {
    const l = `%${qtext.replace(/[%_\\]/g, '')}%`;
    where.push(`(customer_name ILIKE ${p(l)} OR phone LIKE ${p(l.replace(/[\s-]/g, ''))} OR ref ILIKE $${args.length - 1})`);
  }
  const order = req.query.scope === 'past' ? 'date DESC, start_min DESC' : 'date ASC, start_min ASC';
  const rows = await q(`SELECT * FROM bookings ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT 500`, args);
  res.json({ today: now.date, now: now.minutes, bookings: rows.map(fmt) });
}));

async function parseManual(b, res) {
  const service_id = V.int(b.service_id, { min: 1 });
  if (!service_id || !(await one('SELECT 1 FROM services WHERE id = $1', [service_id]))) return bad(res, 'יש לבחור טיפול.'), null;
  const name = V.str(b.customer_name, { min: 2, max: 60 });
  if (!name) return bad(res, 'יש להזין שם לקוחה.'), null;
  const phone = V.phone(b.phone || '');
  if (!phone) return bad(res, 'מספר טלפון לא תקין.'), null;
  const notes = V.str(b.notes, { max: 500 });
  if (notes === null) return bad(res, 'ההערות ארוכות מדי.'), null;
  const start = T.fromHHMM(b.time);
  if (start === null) return bad(res, 'יש לבחור שעה.'), null;
  if (!T.isValidDate(b.date)) return bad(res, 'תאריך לא תקין.'), null;
  let duration_min = null;
  if (b.duration_min !== undefined && b.duration_min !== '' && b.duration_min !== null) {
    duration_min = V.int(b.duration_min, { min: 5, max: 600 });
    if (!duration_min || duration_min % 5) return bad(res, 'משך הטיפול צריך להיות בקפיצות של 5 דקות.'), null;
  }
  let price;
  if (b.price !== undefined && b.price !== '' && b.price !== null) {
    price = V.int(b.price, { min: 0, max: 100000 });
    if (price === null) return bad(res, 'מחיר לא תקין.'), null;
  }
  return { service_id, customer_name: name, phone, notes, start_min: start, date: b.date, duration_min, price };
}

router.post('/bookings', wrap(async (req, res) => {
  const input = await parseManual(req.body || {}, res);
  if (!input) return;
  const booking = await B.createBooking({ ...input, status: 'confirmed' }, req.body.force ? 'force' : 'admin');
  res.status(201).json(fmt(booking));
}));

router.patch('/bookings/:id', wrap(async (req, res) => {
  const id = V.int(req.params.id, { min: 1 });
  const b = req.body || {};
  if (!id || !(await one('SELECT 1 FROM bookings WHERE id = $1', [id]))) return bad(res, 'התור לא נמצא.', 404);
  // validate everything first, then apply
  const upd = {};
  if (b.customer_name !== undefined) { upd.customer_name = V.str(b.customer_name, { min: 2, max: 60 }); if (!upd.customer_name) return bad(res, 'שם לא תקין.'); }
  if (b.phone !== undefined) { upd.phone = V.phone(b.phone); if (!upd.phone) return bad(res, 'מספר טלפון לא תקין.'); }
  if (b.notes !== undefined) { upd.notes = V.str(b.notes, { max: 500 }); if (upd.notes === null) return bad(res, 'ההערות ארוכות מדי.'); }
  if (b.price !== undefined) { upd.price = V.int(b.price, { min: 0, max: 100000 }); if (upd.price === null) return bad(res, 'מחיר לא תקין.'); }
  let move = null;
  if (b.date !== undefined || b.time !== undefined) {
    const start = T.fromHHMM(b.time);
    if (start === null) return bad(res, 'שעה לא תקינה.');
    let duration_min;
    if (b.duration_min) {
      duration_min = V.int(b.duration_min, { min: 5, max: 600 });
      if (!duration_min || duration_min % 5) return bad(res, 'משך הטיפול צריך להיות בקפיצות של 5 דקות.');
    }
    move = { date: b.date, start_min: start, duration_min };
  }
  if (b.status !== undefined) await B.setStatus(id, b.status);
  if (move) await B.reschedule(id, move, b.force ? 'force' : 'admin');
  const keys = Object.keys(upd);
  if (keys.length) await q(`UPDATE bookings SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}, updated_at = now() WHERE id = $${keys.length + 1}`, [...keys.map((k) => upd[k]), id]);
  res.json(fmt(await one('SELECT * FROM bookings WHERE id = $1', [id])));
}));

// Free start times for the admin (ignores online notice/horizon; honors hours, blocks and existing bookings).
router.get('/availability', wrap(async (req, res) => {
  const date = String(req.query.date || '');
  if (!T.isValidDate(date)) return bad(res, 'תאריך לא תקין.');
  const sid = V.int(req.query.service_id, { min: 1 });
  const svc = sid ? await one('SELECT * FROM services WHERE id = $1', [sid]) : null;
  const duration = V.int(req.query.duration_min, { min: 5, max: 600 }) || svc?.duration_min;
  if (!duration) return bad(res, 'יש לבחור טיפול.');
  const ignore = V.int(req.query.ignore, { min: 1 });
  const settings = { ...(await getAllSettings()), horizon_days: 100000, min_notice_min: 0 };
  const now = T.nowParts();
  const pseudoNow = date === now.date ? now : { date, minutes: -1e6 };
  const rules = await B.dayRules(date);
  const ctx = await B.loadContext(date, date, { settings, ignoreBookingId: ignore });
  res.json({ open: rules.open, hours: rules.open ? [T.toHHMM(rules.openMin), T.toHHMM(rules.closeMin)] : null,
    times: date < now.date ? [] : B.computeStarts(date, duration, ctx, pseudoNow).map(T.toHHMM) });
}));

router.get('/customers', wrap(async (req, res) => {
  res.json(await q(`
    SELECT phone,
      (ARRAY_AGG(customer_name ORDER BY created_at DESC))[1] AS name,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status IN ('confirmed','completed')) AS kept,
      COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled,
      COALESCE(SUM(price) FILTER (WHERE status = 'completed'), 0) AS spent,
      MAX(date) AS last_date, MIN(created_at) AS first_seen
    FROM bookings GROUP BY phone ORDER BY last_date DESC`));
}));

router.get('/customers/:phone', wrap(async (req, res) => {
  const phone = V.phone(req.params.phone);
  if (!phone) return bad(res, 'מספר לא תקין.');
  res.json((await q('SELECT * FROM bookings WHERE phone = $1 ORDER BY date DESC, start_min DESC', [phone])).map(fmt));
}));

router.get('/stats', wrap(async (req, res) => {
  const now = T.nowParts();
  const month = now.date.slice(0, 7);
  const d = new Date(month + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1);
  const prevMonth = d.toISOString().slice(0, 7);
  const since = T.addDays(now.date, -90);
  const TZ = T.TZ;
  const monthAgg = (m) => one(`SELECT COUNT(*) n, COALESCE(SUM(price),0) revenue FROM bookings WHERE substr(date,1,7) = $1 AND status IN ('confirmed','completed','pending')`, [m]);
  const [todayCount, weekCount, pending, mAgg, pAgg, cancel, customers, newCust, topServices, byWeekday, online] = await Promise.all([
    one(`SELECT COUNT(*) n FROM bookings WHERE date = $1 AND status IN ('pending','confirmed','completed')`, [now.date]),
    one(`SELECT COUNT(*) n FROM bookings WHERE date BETWEEN $1 AND $2 AND status IN ('pending','confirmed')`, [now.date, T.addDays(now.date, 6)]),
    one(`SELECT COUNT(*) n FROM bookings WHERE status = 'pending' AND date >= $1`, [now.date]),
    monthAgg(month), monthAgg(prevMonth),
    one(`SELECT COUNT(*) total, COUNT(*) FILTER (WHERE status = 'cancelled') c FROM bookings WHERE date >= $1`, [since]),
    one('SELECT COUNT(DISTINCT phone) n FROM bookings'),
    one(`SELECT COUNT(*) n FROM (SELECT phone, MIN(created_at) f FROM bookings GROUP BY phone) x WHERE to_char(f AT TIME ZONE '${TZ}', 'YYYY-MM') = $1`, [month]),
    q(`SELECT service_name AS name, COUNT(*) n, SUM(price) revenue FROM bookings WHERE status <> 'cancelled' AND date >= $1 GROUP BY service_name ORDER BY n DESC LIMIT 6`, [since]),
    q(`SELECT EXTRACT(DOW FROM date::date)::int AS wd, COUNT(*) n FROM bookings WHERE status <> 'cancelled' AND date >= $1 GROUP BY wd`, [since]),
    one(`SELECT COUNT(*) FILTER (WHERE source = 'online') online, COUNT(*) total FROM bookings WHERE date >= $1`, [since]),
  ]);
  res.json({
    today: now.date, todayCount: todayCount.n, weekCount: weekCount.n, pending: pending.n,
    month: mAgg, prevMonth: pAgg, cancelRate: cancel.total ? Math.round((cancel.c / cancel.total) * 100) : 0,
    customers: customers.n, newCustomersMonth: newCust.n, topServices, byWeekday, online,
  });
}));

// ---------- services ----------
function parseService(b, res) {
  const name = V.str(b.name, { min: 2, max: 60 });
  if (!name) return bad(res, 'יש להזין שם טיפול.'), null;
  const description = V.str(b.description, { max: 300 });
  if (description === null) return bad(res, 'התיאור ארוך מדי (עד 300 תווים).'), null;
  const price = V.int(b.price, { min: 0, max: 100000 });
  if (price === null) return bad(res, 'מחיר לא תקין.'), null;
  const duration_min = V.int(b.duration_min, { min: 5, max: 600 });
  if (!duration_min || duration_min % 5) return bad(res, 'משך הטיפול צריך להיות בין 5 ל-600 דקות, בקפיצות של 5.'), null;
  return [name, description, price, duration_min, !!b.price_from, !(b.active === false || b.active === 0), !!b.featured];
}
router.get('/services', wrap(async (req, res) => res.json(await q('SELECT * FROM services ORDER BY sort_order, id'))));
router.post('/services', wrap(async (req, res) => {
  const s = parseService(req.body || {}, res); if (!s) return;
  res.status(201).json(await one(`INSERT INTO services(name, description, price, duration_min, price_from, active, featured, sort_order)
    VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM services)) RETURNING *`, s));
}));
router.put('/services/:id', wrap(async (req, res) => {
  const s = parseService(req.body || {}, res); if (!s) return;
  const r = await one('UPDATE services SET name=$1, description=$2, price=$3, duration_min=$4, price_from=$5, active=$6, featured=$7 WHERE id=$8 RETURNING *', [...s, V.int(req.params.id, { min: 1 }) || 0]);
  if (!r) return bad(res, 'הטיפול לא נמצא.', 404);
  res.json(r);
}));
router.delete('/services/:id', wrap(async (req, res) => {
  await q('DELETE FROM services WHERE id = $1', [V.int(req.params.id, { min: 1 }) || 0]); // past bookings keep the service name
  res.json({ ok: true });
}));
const reorder = (table) => wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => V.int(x, { min: 1 })).filter(Boolean) : [];
  await tx(async (db) => { for (const [i, id] of ids.entries()) await db.q(`UPDATE ${table} SET sort_order = $1 WHERE id = $2`, [i, id]); });
  res.json({ ok: true });
});
router.post('/services/order', reorder('services'));

// ---------- gallery ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 20 },
  fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png|webp|heic|heif|avif)$/.test(file.mimetype)),
});
router.get('/gallery', wrap(async (req, res) => res.json(await q('SELECT * FROM gallery ORDER BY sort_order, id DESC'))));
router.post('/gallery', upload.array('photos', 20), wrap(async (req, res) => {
  if (!req.files?.length) return bad(res, 'לא נבחרו תמונות (JPG, PNG, WEBP או HEIC, עד 12MB לתמונה).');
  const category = V.str(req.body.category, { max: 40 }) || '';
  const title = V.str(req.body.title, { max: 80 }) || '';
  let order = ((await one('SELECT MIN(sort_order) m FROM gallery')).m ?? 0) - req.files.length;
  const added = [];
  for (const f of req.files) {
    const base = crypto.randomBytes(10).toString('hex');
    let full, thumb;
    try {
      const img = sharp(f.buffer, { failOn: 'error' }).rotate();
      full = await img.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
      thumb = await img.clone().resize({ width: 640, height: 800, fit: 'cover' }).webp({ quality: 78 }).toBuffer();
    } catch {
      return bad(res, `לא הצלחנו לקרוא את הקובץ ${f.originalname}. אפשר לנסות קובץ JPG או PNG.`);
    }
    const [src, th] = await Promise.all([storage.put(`${base}.webp`, full), storage.put(`${base}-t.webp`, thumb)]);
    added.push(await one('INSERT INTO gallery(src, thumb, title, category, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *', [src, th, title, category, order++]));
  }
  res.status(201).json(added);
}));
router.put('/gallery/:id', wrap(async (req, res) => {
  const title = V.str(req.body?.title, { max: 80 }); const category = V.str(req.body?.category, { max: 40 });
  if (title === null || category === null) return bad(res, 'ערכים לא תקינים.');
  res.json(await one('UPDATE gallery SET title = $1, category = $2, featured = $3 WHERE id = $4 RETURNING *', [title, category, !!req.body?.featured, V.int(req.params.id, { min: 1 }) || 0]));
}));
router.delete('/gallery/:id', wrap(async (req, res) => {
  const g = await one('DELETE FROM gallery WHERE id = $1 RETURNING *', [V.int(req.params.id, { min: 1 }) || 0]);
  if (!g) return bad(res, 'התמונה לא נמצאה.', 404);
  await Promise.all([storage.remove(g.src), storage.remove(g.thumb)]);
  res.json({ ok: true });
}));
router.post('/gallery/order', reorder('gallery'));

// ---------- testimonials ----------
function parseT(b, res) {
  const name = V.str(b.name, { min: 2, max: 40 }); const text = V.str(b.text, { min: 5, max: 600 }); const detail = V.str(b.detail, { max: 60 });
  if (!name || !text || detail === null) return bad(res, 'יש למלא שם וטקסט המלצה.'), null;
  return [name, text, detail, b.active !== false];
}
router.get('/testimonials', wrap(async (req, res) => res.json(await q('SELECT * FROM testimonials ORDER BY sort_order, id'))));
router.post('/testimonials', wrap(async (req, res) => {
  const t = parseT(req.body || {}, res); if (!t) return;
  res.status(201).json(await one('INSERT INTO testimonials(name, text, detail, active, sort_order) VALUES ($1,$2,$3,$4,(SELECT COALESCE(MAX(sort_order),0)+1 FROM testimonials)) RETURNING *', t));
}));
router.put('/testimonials/:id', wrap(async (req, res) => {
  const t = parseT(req.body || {}, res); if (!t) return;
  await q('UPDATE testimonials SET name=$1, text=$2, detail=$3, active=$4 WHERE id=$5', [...t, V.int(req.params.id, { min: 1 }) || 0]);
  res.json({ ok: true });
}));
router.delete('/testimonials/:id', wrap(async (req, res) => { await q('DELETE FROM testimonials WHERE id = $1', [V.int(req.params.id, { min: 1 }) || 0]); res.json({ ok: true }); }));

// ---------- hours & blocks ----------
router.get('/hours', wrap(async (req, res) => res.json((await q('SELECT * FROM working_hours ORDER BY weekday')).map((h) => ({ ...h, open: T.toHHMM(h.open_min), close: T.toHHMM(h.close_min) })))));
router.put('/hours', wrap(async (req, res) => {
  const rows = Array.isArray(req.body) ? req.body : [];
  const parsed = [];
  for (const r of rows) {
    const wd = V.int(r.weekday, { min: 0, max: 6 }); const o = T.fromHHMM(r.open); const c = T.fromHHMM(r.close);
    if (wd === null || o === null || c === null) return bad(res, 'שעה לא תקינה.');
    if (r.is_open && c <= o) return bad(res, 'שעת הסגירה צריכה להיות אחרי שעת הפתיחה.');
    parsed.push([!!r.is_open, o, c > o ? c : Math.min(o + 60, 1439), wd]);
  }
  await tx(async (db) => { for (const p of parsed) await db.q('UPDATE working_hours SET is_open = $1, open_min = $2, close_min = $3 WHERE weekday = $4', p); });
  res.json({ ok: true });
}));
router.get('/blocks', wrap(async (req, res) => {
  res.json((await q('SELECT * FROM blocks WHERE date >= $1 ORDER BY date, start_min NULLS FIRST', [T.nowParts().date]))
    .map((b) => ({ ...b, start: b.start_min === null ? null : T.toHHMM(b.start_min), end: b.end_min === null ? null : T.toHHMM(b.end_min) })));
}));
router.post('/blocks', wrap(async (req, res) => {
  const b = req.body || {};
  if (!T.isValidDate(b.date)) return bad(res, 'יש לבחור תאריך.');
  const endDate = b.end_date && T.isValidDate(b.end_date) ? b.end_date : b.date;
  if (endDate < b.date) return bad(res, 'תאריך הסיום לפני תאריך ההתחלה.');
  if (T.addDays(b.date, 366) < endDate) return bad(res, 'טווח ארוך מדי.');
  const reason = V.str(b.reason, { max: 80 }) || '';
  let s = null, e = null;
  if (!b.full_day) {
    s = T.fromHHMM(b.start); e = T.fromHHMM(b.end);
    if (s === null || e === null || e <= s) return bad(res, 'טווח השעות לא תקין.');
  }
  let created = 0;
  await tx(async (db) => { for (let d = b.date; d <= endDate; d = T.addDays(d, 1)) { await db.q('INSERT INTO blocks(date, start_min, end_min, reason) VALUES ($1,$2,$3,$4)', [d, s, e, reason]); created++; } });
  // Existing bookings inside the new block are not cancelled automatically - the owner is shown them.
  const clashes = s === null
    ? await q(`SELECT * FROM bookings WHERE status IN ('pending','confirmed') AND date BETWEEN $1 AND $2 ORDER BY date, start_min`, [b.date, endDate])
    : await q(`SELECT * FROM bookings WHERE status IN ('pending','confirmed') AND date BETWEEN $1 AND $2 AND start_min < $3 AND end_min > $4 ORDER BY date, start_min`, [b.date, endDate, e, s]);
  res.status(201).json({ created, clashes: clashes.map(fmt) });
}));
router.delete('/blocks/:id', wrap(async (req, res) => { await q('DELETE FROM blocks WHERE id = $1', [V.int(req.params.id, { min: 1 }) || 0]); res.json({ ok: true }); }));

// ---------- settings ----------
const EDITABLE = Object.keys(DEFAULT_SETTINGS).filter((k) => !k.endsWith('_image'));
router.get('/settings', wrap(async (req, res) => {
  const s = await getAllSettings();
  res.json(Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, s[k]])));
}));
router.put('/settings', wrap(async (req, res) => {
  const b = req.body || {};
  const nums = { booking_step: [5, 120], buffer_min: [0, 120], min_notice_min: [0, 1440], horizon_days: [1, 365], max_active_per_phone: [1, 20] };
  const out = {};
  for (const k of EDITABLE) {
    if (b[k] === undefined) continue;
    if (k in nums) {
      const v = V.int(b[k], { min: nums[k][0], max: nums[k][1] });
      if (v === null) return bad(res, `ערך לא תקין בשדה ${k}.`);
      if ((k === 'booking_step' || k === 'buffer_min') && v % 5) return bad(res, 'המרווחים צריכים להיות בקפיצות של 5 דקות.');
      out[k] = v;
    } else if (k === 'auto_confirm') out[k] = !!b[k];
    else if (k === 'whatsapp') {
      const p = V.phone(String(b[k]));
      if (!p) return bad(res, 'מספר ה-WhatsApp לא תקין.');
      out[k] = '972' + p.slice(1);
    } else if (k === 'instagram') out[k] = String(b[k]).trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/[/?#].*$/, '').slice(0, 40);
    else {
      const v = V.str(b[k], { max: k.endsWith('text') || k.endsWith('subtitle') ? 600 : 160 });
      if (v === null) return bad(res, `הטקסט בשדה ${k} ארוך מדי.`);
      out[k] = v;
    }
  }
  await tx(async (db) => { for (const [k, v] of Object.entries(out)) await setSetting(k, v, db); });
  res.json({ ok: true });
}));

// Replace the home page hero / about photos
router.post('/site-image/:key', upload.single('photo'), wrap(async (req, res) => {
  const key = req.params.key;
  if (!['hero_image', 'about_image'].includes(key)) return bad(res, 'לא נמצא.', 404);
  if (!req.file) return bad(res, 'לא נבחרה תמונה.');
  let buf;
  try {
    buf = await sharp(req.file.buffer, { failOn: 'error' }).rotate().resize({ width: 1100, height: 1400, fit: 'cover' }).webp({ quality: 84 }).toBuffer();
  } catch { return bad(res, 'לא הצלחנו לקרוא את התמונה. אפשר לנסות JPG או PNG.'); }
  const src = await storage.put(crypto.randomBytes(10).toString('hex') + '.webp', buf);
  const old = await getSetting(key);
  await setSetting(key, src);
  await storage.remove(old);
  res.json({ src });
}));

router.post('/password', wrap(async (req, res) => {
  const err = await auth.changePassword(req.body?.current, req.body?.next);
  if (err) return bad(res, err);
  await auth.logout(req, res);
  res.json({ ok: true });
}));

module.exports = router;
