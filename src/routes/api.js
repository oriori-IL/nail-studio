'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const { q, one } = require('../db');
const B = require('../bookings');
const T = require('../time');
const V = require('../validate');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.get('/services', wrap(async (req, res) => {
  res.json(await q('SELECT id, name, description, price, price_from, duration_min FROM services WHERE active ORDER BY sort_order, id'));
}));

async function getService(id) {
  const n = V.int(id, { min: 1 });
  return n ? one('SELECT * FROM services WHERE id = $1 AND active', [n]) : null;
}

router.get('/availability', wrap(async (req, res) => {
  const svc = await getService(req.query.service_id);
  if (!svc) return res.status(400).json({ error: 'יש לבחור טיפול.' });
  const date = String(req.query.date || '');
  if (!T.isValidDate(date)) return res.status(400).json({ error: 'תאריך לא תקין.' });
  res.set('Cache-Control', 'no-store');
  res.json({ date, times: (await B.availableStarts(date, svc.duration_min)).map(T.toHHMM) });
}));

// Days in a month with at least one free start, for the calendar (one round of queries for the whole month).
router.get('/availability/month', wrap(async (req, res) => {
  const svc = await getService(req.query.service_id);
  if (!svc) return res.status(400).json({ error: 'יש לבחור טיפול.' });
  const month = String(req.query.month || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'חודש לא תקין.' });
  const now = T.nowParts();
  const dates = [];
  for (let d = 1; d <= 31; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    if (!T.isValidDate(date)) break;
    dates.push(date);
  }
  const ctx = await B.loadContext(dates[0], dates.at(-1));
  const days = Object.fromEntries(dates.map((d) => [d, B.computeStarts(d, svc.duration_min, ctx, now).length]));
  res.set('Cache-Control', 'no-store');
  res.json({ month, today: now.date, maxDate: T.addDays(now.date, Number(ctx.settings.horizon_days)), days });
}));

const bookingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.BOOKING_RATE_LIMIT) || 10, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'יותר מדי ניסיונות הזמנה. אפשר לנסות שוב בעוד כמה דקות, או לכתוב לנו ב-WhatsApp.' } });

router.post('/bookings', bookingLimiter, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(400).json({ error: 'הבקשה נחסמה.' }); // honeypot field, hidden from people
  const svc = await getService(b.service_id);
  if (!svc) return res.status(400).json({ error: 'יש לבחור טיפול.', field: 'service' });
  const name = V.str(b.customer_name, { min: 2, max: 60 });
  if (!name) return res.status(400).json({ error: 'יש להזין שם מלא (לפחות 2 תווים).', field: 'customer_name' });
  const phone = V.phone(b.phone);
  if (!phone) return res.status(400).json({ error: 'מספר הטלפון לא תקין. לדוגמה: 050-1234567', field: 'phone' });
  const notes = V.str(b.notes, { max: 500 });
  if (notes === null) return res.status(400).json({ error: 'ההערות ארוכות מדי (עד 500 תווים).', field: 'notes' });
  const start = T.fromHHMM(b.time);
  if (start === null) return res.status(400).json({ error: 'יש לבחור שעה.', field: 'time' });
  const booking = await B.createBooking({ service_id: svc.id, date: b.date, start_min: start, customer_name: name, phone, notes }, 'public');
  res.status(201).json({
    ref: booking.ref, status: booking.status, service: booking.service_name, price: booking.price,
    date: booking.date, time: T.toHHMM(booking.start_min), end: T.toHHMM(booking.end_min), name: booking.customer_name,
  });
}));

module.exports = router;
