'use strict';
// Run with: TEST_DATABASE_URL=postgres://... npm test
// WARNING: the test wipes the database it is pointed at. Never point it at the live Supabase database.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { Client } = require('pg');

if (!process.env.TEST_DATABASE_URL) { console.log('Skipping: set TEST_DATABASE_URL to a throwaway Postgres database.'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'test-pass-123';
process.env.BOOKING_RATE_LIMIT = '1000';
process.env.NO_SAMPLE_GALLERY = '1';
delete process.env.SUPABASE_URL;

let app, db, T, GEL, BUILD;
let server, base, cookie = '';
before(async () => {
  const c = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await c.connect(); await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); await c.end();
  app = require('../server'); db = require('../src/db'); T = require('../src/time');
  await app.ready;
  GEL = await db.one("SELECT * FROM services WHERE name = 'לק ג׳ל'");
  BUILD = await db.one("SELECT * FROM services WHERE name = 'בניית ציפורניים בג׳ל'");
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.pool.end(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = async (method, url, body, extra = {}) => {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie, ...extra }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie'); if (sc && sc.startsWith('studio_admin=')) cookie = sc.split(';')[0];
  return { status: res.status, body: await res.json().catch(() => null) };
};

// a working weekday (Sun-Thu) at least 3 days ahead
function nextWorkday() {
  let d = T.addDays(T.nowParts().date, 3);
  while (T.weekday(d) > 4) d = T.addDays(d, 1);
  return d;
}
const gel = () => GEL; // 60 min
const build = () => BUILD; // 120 min

let phoneN = 0;
const nextPhone = () => `05${String(20000000 + ++phoneN).padStart(8, '0')}`;
const book = (svc, date, time, extra = {}) => call('POST', '/api/bookings', { service_id: svc.id, date, time, customer_name: 'בדיקה', phone: nextPhone(), ...extra });

test('availability lists only times inside working hours', async () => {
  const d = nextWorkday();
  const r = await call('GET', `/api/availability?service_id=${gel().id}&date=${d}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.times[0], '09:00');
  assert.equal(r.body.times.at(-1), '18:00'); // 60 min service must end by 19:00
});

test('a booking is saved and its time disappears from availability', async () => {
  const d = nextWorkday();
  const r = await book(gel(), d, '10:00');
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  const row = await db.one('SELECT * FROM bookings WHERE ref = $1', [r.body.ref]);
  assert.ok(row);
  const a = await call('GET', `/api/availability?service_id=${gel().id}&date=${d}`);
  // 10:00-11:00 + 10 min buffer => starts from 09:15 to 11:00 overlap
  for (const t of ['09:15', '09:30', '09:45', '10:00', '10:30', '10:45', '11:00']) assert.ok(!a.body.times.includes(t), t + ' should be taken');
  assert.ok(a.body.times.includes('09:00') === false); // 09:00-10:00 + buffer 10 overlaps 10:00
  assert.ok(a.body.times.includes('11:15'));
});

test('same slot cannot be booked twice, and overlapping longer service is rejected', async () => {
  const d = nextWorkday();
  const r1 = await book(gel(), d, '14:00');
  assert.equal(r1.status, 201);
  const r2 = await book(gel(), d, '14:00');
  assert.equal(r2.status, 409);
  const r3 = await book(build(), d, '12:30'); // 12:30-14:30 overlaps
  assert.equal(r3.status, 409);
});

test('20 simultaneous requests for one slot: exactly one succeeds', async () => {
  const d = T.addDays(nextWorkday(), 1);
  const date = T.weekday(d) > 4 ? T.addDays(d, 2) : d;
  const results = await Promise.all(Array.from({ length: 20 }, () => book(gel(), date, '16:00')));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 19);
  assert.equal((await db.one("SELECT COUNT(*) c FROM bookings WHERE date = $1 AND start_min = 960 AND status <> 'cancelled'", [date])).c, 1);
});

test('database rejects overlaps even from separate processes writing at once', async () => {
  const date = '2031-01-07';
  const script = `
    process.env.DATABASE_URL = ${JSON.stringify(process.env.TEST_DATABASE_URL)};
    const B = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'bookings'))});
    const db = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'db'))});
    (async () => {
      const svc = await db.one('SELECT id FROM services LIMIT 1');
      const go = Number(process.argv[1]);
      while (Date.now() < go) {}
      try { await B.createBooking({ service_id: svc.id, date: '${date}', start_min: 600 + Number(process.argv[2]) * 5, customer_name: 'proc', phone: '0500000000', duration_min: 60 }, 'force'); console.log('ok'); }
      catch (e) { console.log(e.code || e.message); }
      await db.pool.end();
    })();`;
  const go = Date.now() + 2500;
  const outs = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((i) => new Promise((res) => {
    const p = spawn(process.execPath, ['-e', script, String(go), String(i)]);
    let out = ''; p.stdout.on('data', (c) => (out += c)); p.stderr.on('data', (c) => (out += c));
    p.on('close', () => res(out.trim()));
  })));
  assert.equal(outs.filter((o) => o === 'ok').length, 1, outs.join(' | '));
  assert.ok(outs.filter((o) => o !== 'ok').every((o) => o === 'slot_taken'), outs.join(' | '));
});

test('closed days, past dates and blocks are not bookable', async () => {
  let sat = T.addDays(T.nowParts().date, 1);
  while (T.weekday(sat) !== 6) sat = T.addDays(sat, 1);
  assert.equal((await book(gel(), sat, '10:00')).status, 409);
  assert.equal((await book(gel(), '2020-01-05', '10:00')).status, 409);
  // block a range through the admin and check
  assert.equal((await call('POST', '/api/admin/login', { password: 'nope' })).status, 401);
  assert.equal((await call('POST', '/api/admin/login', { password: 'test-pass-123' })).status, 200);
  const d = T.addDays(nextWorkday(), 7);
  const day = T.weekday(d) > 4 ? T.addDays(d, 2) : d;
  const blk = await call('POST', '/api/admin/blocks', { date: day, full_day: false, start: '12:00', end: '14:00', reason: 'test' });
  assert.equal(blk.status, 201);
  assert.equal((await book(gel(), day, '12:30')).status, 409);
  assert.equal((await book(gel(), day, '11:30')).status, 409); // would run into the block
  assert.equal((await book(gel(), day, '14:00')).status, 201);
});

test('admin: list, confirm, cancel frees the slot, reschedule, manual add, auth required', async () => {
  const saved = cookie; cookie = '';
  assert.equal((await call('GET', '/api/admin/bookings')).status, 401);
  cookie = saved;
  const d = T.addDays(nextWorkday(), 14);
  const day = T.weekday(d) > 4 ? T.addDays(d, 2) : d;
  const r = await book(gel(), day, '09:00');
  const list = await call('GET', `/api/admin/bookings?from=${day}&to=${day}`);
  const b = list.body.bookings.find((x) => x.ref === r.body.ref);
  assert.equal((await call('PATCH', `/api/admin/bookings/${b.id}`, { status: 'confirmed' })).body.status, 'confirmed');
  // reschedule to 15:00
  const moved = await call('PATCH', `/api/admin/bookings/${b.id}`, { date: day, time: '15:00' });
  assert.equal(moved.body.time, '15:00');
  assert.equal((await book(gel(), day, '09:00')).status, 201); // old time is free again
  assert.equal((await book(gel(), day, '15:00')).status, 409);
  // cancel frees the slot
  await call('PATCH', `/api/admin/bookings/${b.id}`, { status: 'cancelled' });
  const again = await book(gel(), day, '15:00');
  assert.equal(again.status, 201);
  // restoring the cancelled booking now conflicts
  const restore = await call('PATCH', `/api/admin/bookings/${b.id}`, { status: 'confirmed' });
  assert.equal(restore.status, 409);
  // manual booking by admin: outside hours requires force
  const m1 = await call('POST', '/api/admin/bookings', { service_id: gel().id, date: day, time: '20:00', customer_name: 'ידני', phone: '0501111111' });
  assert.equal(m1.status, 400);
  const m2 = await call('POST', '/api/admin/bookings', { service_id: gel().id, date: day, time: '20:00', customer_name: 'ידני', phone: '0501111111', force: true });
  assert.equal(m2.status, 201);
  // cross-site write is blocked
  const cs = await call('POST', '/api/admin/bookings', { service_id: gel().id, date: day, time: '21:30', customer_name: 'x', phone: '0501111111', force: true }, { origin: 'https://evil.example' });
  assert.equal(cs.status, 403);
  const stats = await call('GET', '/api/admin/stats');
  assert.equal(stats.status, 200);
  assert.ok(stats.body.customers > 0);
});

test('validation: bad phone, missing name, honeypot', async () => {
  const d = nextWorkday();
  assert.equal((await call('POST', '/api/bookings', { service_id: gel().id, date: d, time: '17:00', customer_name: 'אבג', phone: '123' })).status, 400);
  assert.equal((await call('POST', '/api/bookings', { service_id: gel().id, date: d, time: '17:00', customer_name: '', phone: '0501234567' })).status, 400);
  assert.equal((await call('POST', '/api/bookings', { service_id: gel().id, date: d, time: '17:00', customer_name: 'בוט', phone: '0501234567', website: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/bookings', { service_id: gel().id, date: d, time: '17:07', customer_name: 'שעה עקומה', phone: '0501234567' })).status, 409);
});

test('admin settings and services edits show on the site', async () => {
  const s = await call('PUT', '/api/admin/settings', { business_name: 'Studio Test', whatsapp: '052-555-1234', instagram: '@my.nails' });
  assert.equal(s.status, 200);
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('Studio Test'));
  assert.ok(html.includes('wa.me/972525551234'));
  assert.ok(html.includes('instagram.com/my.nails'));
  const svc = await call('POST', '/api/admin/services', { name: 'פדיקור', description: 'טיפול כף רגל', price: 150, duration_min: 50 });
  assert.equal(svc.status, 201);
  assert.ok((await (await fetch(base + '/services')).text()).includes('פדיקור'));
  assert.equal((await call('POST', '/api/admin/services', { name: 'שבור', price: 10, duration_min: 33 })).status, 400);
});

test('the database itself rejects overlapping rows, even with raw SQL', async () => {
  const ins = (start, end, status = 'confirmed') => db.q(`INSERT INTO bookings(ref, service_name, date, start_min, end_min, block_end, customer_name, phone, status)
    VALUES (md5(random()::text), 'x', '2032-02-02', $1, $2, $2, 'raw', '0500000000', $3)`, [start, end, status]);
  await ins(600, 660);
  await assert.rejects(ins(630, 700), (e) => e.code === '23P01');
  await ins(660, 720);               // back-to-back is fine
  await ins(600, 660, 'cancelled');  // cancelled rows never block
});
