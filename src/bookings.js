'use strict';
const crypto = require('crypto');
const { q, one, tx, getAllSettings } = require('./db');
const T = require('./time');

class BookingError extends Error {
  constructor(message, status = 400, code = 'invalid') { super(message); this.status = status; this.code = code; }
}
const TAKEN = () => new BookingError('השעה הזו נתפסה הרגע. אפשר לבחור שעה אחרת.', 409, 'slot_taken');
const ACTIVE = "status <> 'cancelled'";

async function dayRules(date, db = { q, one }) {
  // a transaction client must run its queries one at a time
  const h = await db.one('SELECT * FROM working_hours WHERE weekday = $1', [T.weekday(date)]);
  const blocks = await db.q('SELECT * FROM blocks WHERE date = $1', [date]);
  const fullDayBlock = blocks.find((b) => b.start_min === null);
  if (!h || !h.is_open || fullDayBlock) return { open: false, blocks, reason: fullDayBlock ? 'blocked' : 'closed' };
  return { open: true, openMin: h.open_min, closeMin: h.close_min, blocks };
}
const overlapsBlock = (blocks, s, e) => blocks.some((b) => b.start_min !== null && s < b.end_min && e > b.start_min);

/** Load everything needed to compute availability for dates in [from, to]. */
async function loadContext(from, to, { settings = null, db = { q, one }, ignoreBookingId = null } = {}) {
  const jobs = [
    () => settings || getAllSettings(),
    () => db.q('SELECT * FROM working_hours'),
    () => db.q('SELECT * FROM blocks WHERE date BETWEEN $1 AND $2', [from, to]),
    () => db.q(`SELECT date, start_min, block_end FROM bookings WHERE date BETWEEN $1 AND $2 AND ${ACTIVE} AND id <> $3`, [from, to, ignoreBookingId || 0]),
  ];
  let results;
  if (db.serial) { results = []; for (const j of jobs) results.push(await j()); } // a transaction client runs one query at a time
  else results = await Promise.all(jobs.map((j) => j()));
  const [s, hours, blocks, busy] = results;
  const group = (rows) => rows.reduce((m, r) => ((m[r.date] ||= []).push(r), m), {});
  return { settings: s, hours: Object.fromEntries(hours.map((h) => [h.weekday, h])), blocks: group(blocks), busy: group(busy) };
}

/** Pure computation of free start times (minutes) for one date. Mirrors what createBooking() accepts. */
function computeStarts(date, durationMin, ctx, now = T.nowParts()) {
  if (!T.isValidDate(date)) return [];
  const s = ctx.settings;
  const step = Number(s.booking_step) || 15, notice = Number(s.min_notice_min), buffer = Number(s.buffer_min) || 0;
  if (date < now.date || date > T.addDays(now.date, Number(s.horizon_days))) return [];
  const h = ctx.hours[T.weekday(date)];
  const blocks = ctx.blocks[date] || [];
  if (!h || !h.is_open || blocks.some((b) => b.start_min === null)) return [];
  const busy = ctx.busy[date] || [];
  const earliest = date === now.date ? now.minutes + notice : (date === T.addDays(now.date, 1) ? now.minutes + notice - 1440 : -Infinity);
  const out = [];
  for (let st = h.open_min; st + durationMin <= h.close_min; st += step) {
    if (st < earliest) continue;
    const end = st + durationMin, blockEnd = Math.min(1440, end + buffer);
    if (overlapsBlock(blocks, st, end)) continue;
    if (busy.some((b) => st < b.block_end && blockEnd > b.start_min)) continue;
    out.push(st);
  }
  return out;
}

async function availableStarts(date, durationMin, { ignoreBookingId = null, now = T.nowParts(), settings = null, db = { q, one } } = {}) {
  if (!T.isValidDate(date)) return [];
  const ctx = await loadContext(date, date, { settings, db, ignoreBookingId });
  return computeStarts(date, durationMin, ctx, now);
}

/** Map Postgres' exclusion-constraint violation to a friendly 409. */
function mapPgError(e) {
  if (e && e.code === '23P01') return TAKEN();
  return e;
}

function newRef() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(6)) s += abc[b % abc.length];
  return s;
}

async function checkRules(db, date, start, duration, mode, ignoreId, settings) {
  if (mode === 'force') return;
  if (mode === 'public') {
    const ok = (await availableStarts(date, duration, { ignoreBookingId: ignoreId, settings, db })).includes(start);
    if (!ok) throw new BookingError('השעה הזו כבר לא פנויה. אפשר לבחור שעה אחרת.', 409, 'slot_taken');
    return;
  }
  const rules = await dayRules(date, db);
  if (!rules.open) throw new BookingError(rules.reason === 'blocked' ? 'היום הזה חסום ביומן. אפשר לסמן "מחוץ לשעות הפעילות" כדי לקבוע בכל זאת.' : 'הסטודיו סגור ביום הזה. אפשר לסמן "מחוץ לשעות הפעילות" כדי לקבוע בכל זאת.', 400, 'outside_hours');
  if (start < rules.openMin || start + duration > rules.closeMin) throw new BookingError('השעה מחוץ לשעות הפעילות. אפשר לסמן "מחוץ לשעות הפעילות" כדי לקבוע בכל זאת.', 400, 'outside_hours');
  if (overlapsBlock(rules.blocks, start, start + duration)) throw new BookingError('השעה חופפת לזמן חסום ביומן.', 400, 'outside_hours');
}

/**
 * mode: 'public' (all rules), 'admin' (hours + blocks), 'force' (only the no-overlap rule).
 * The bookings_no_overlap EXCLUDE constraint is the final guarantee against double booking.
 */
async function createBooking(input, mode = 'public') {
  const settings = await getAllSettings();
  try {
    return await tx(async (db) => {
      const service = await db.one('SELECT * FROM services WHERE id = $1', [input.service_id]);
      if (!service || (mode === 'public' && !service.active)) throw new BookingError('הטיפול שנבחר לא זמין.');
      const duration = input.duration_min && mode !== 'public' ? input.duration_min : service.duration_min;
      const { date, start_min: start } = input;
      if (!T.isValidDate(date)) throw new BookingError('תאריך לא תקין.');
      if (!Number.isInteger(start) || start < 0 || start + duration > 1440) throw new BookingError('שעה לא תקינה.');
      await checkRules(db, date, start, duration, mode, null, settings);
      if (mode === 'public') {
        const now = T.nowParts();
        const max = Number(settings.max_active_per_phone);
        const n = (await db.one(`SELECT COUNT(*) c FROM bookings WHERE phone = $1 AND status IN ('pending','confirmed') AND (date > $2 OR (date = $2 AND start_min >= $3))`, [input.phone, now.date, now.minutes])).c;
        if (n >= max) throw new BookingError(`למספר הטלפון הזה כבר יש ${max} תורים פעילים. לשינויים אפשר לפנות אלינו ב-WhatsApp.`, 429, 'too_many');
      }
      const status = mode === 'public' ? (settings.auto_confirm ? 'confirmed' : 'pending') : (input.status || 'confirmed');
      const end = start + duration;
      const blockEnd = Math.min(1440, end + (Number(settings.buffer_min) || 0));
      return db.one(`INSERT INTO bookings(ref, service_id, service_name, price, date, start_min, end_min, block_end, customer_name, phone, notes, status, source)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [newRef(), service.id, service.name, input.price ?? service.price, date, start, end, blockEnd, input.customer_name, input.phone, input.notes || '', status, mode === 'public' ? 'online' : 'admin']);
    });
  } catch (e) { throw mapPgError(e); }
}

async function reschedule(id, { date, start_min, duration_min }, mode = 'admin') {
  const settings = await getAllSettings();
  try {
    return await tx(async (db) => {
      const b = await db.one('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [id]);
      if (!b) throw new BookingError('התור לא נמצא.', 404);
      if (b.status === 'cancelled') throw new BookingError('אי אפשר להזיז תור מבוטל. אפשר לשחזר אותו קודם.');
      const duration = duration_min || (b.end_min - b.start_min);
      if (!T.isValidDate(date)) throw new BookingError('תאריך לא תקין.');
      if (!Number.isInteger(start_min) || start_min < 0 || start_min + duration > 1440) throw new BookingError('שעה לא תקינה.');
      await checkRules(db, date, start_min, duration, mode, id, settings);
      const end = start_min + duration;
      return db.one(`UPDATE bookings SET date = $1, start_min = $2, end_min = $3, block_end = $4, updated_at = now() WHERE id = $5 RETURNING *`,
        [date, start_min, end, Math.min(1440, end + (Number(settings.buffer_min) || 0)), id]);
    });
  } catch (e) { throw mapPgError(e); }
}

const STATUSES = ['pending', 'confirmed', 'cancelled', 'completed', 'no_show'];
async function setStatus(id, status) {
  if (!STATUSES.includes(status)) throw new BookingError('סטטוס לא תקין.');
  try {
    // Cancelling frees the time immediately (the constraint ignores cancelled rows).
    // Restoring a cancelled booking fails with 409 if someone else took the time meanwhile.
    const b = await one(`UPDATE bookings SET status = $1, updated_at = now() WHERE id = $2 RETURNING *`, [status, id]);
    if (!b) throw new BookingError('התור לא נמצא.', 404);
    return b;
  } catch (e) { throw mapPgError(e); }
}

module.exports = { BookingError, availableStarts, loadContext, computeStarts, dayRules, createBooking, reschedule, setStatus, STATUSES };
