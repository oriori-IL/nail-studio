'use strict';
const crypto = require('crypto');
const { Pool, types } = require('pg');
const bcrypt = require('bcryptjs');

types.setTypeParser(20, (v) => Number(v)); // COUNT(*) / bigint -> number

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('[setup] DATABASE_URL is missing. Set it to your Supabase Postgres connection string (see README).');
  process.exit(1);
}
const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL);
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: isLocal || process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PG_POOL_MAX) || 5,
  idleTimeoutMillis: 30000,
});
pool.on('error', (e) => console.error('[db] idle client error', e.message));

async function q(text, params) { return (await pool.query(text, params)).rows; }
async function one(text, params) { return (await pool.query(text, params)).rows[0] || null; }
/** Run fn(client) inside a transaction. */
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn({ serial: true, q: async (t, p) => (await c.query(t, p)).rows, one: async (t, p) => (await c.query(t, p)).rows[0] || null });
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

// ---------------- schema ----------------
// Double bookings are made impossible by the database itself: an EXCLUDE constraint forbids two
// non-cancelled bookings on the same date whose [start, end + cleanup buffer) ranges overlap.
// It holds under any concurrency, across any number of server instances.
const SCHEMA = `
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS services (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price >= 0),
  price_from BOOLEAN NOT NULL DEFAULT FALSE,
  duration_min INTEGER NOT NULL CHECK (duration_min > 0 AND duration_min % 5 = 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  featured BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gallery (
  id SERIAL PRIMARY KEY,
  src TEXT NOT NULL,
  thumb TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  featured BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS testimonials (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS working_hours (
  weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
  is_open BOOLEAN NOT NULL DEFAULT FALSE,
  open_min INTEGER NOT NULL DEFAULT 540,
  close_min INTEGER NOT NULL DEFAULT 1140,
  CHECK (close_min > open_min)
);
CREATE TABLE IF NOT EXISTS blocks (
  id SERIAL PRIMARY KEY,
  date TEXT NOT NULL,
  start_min INTEGER,
  end_min INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blocks_date ON blocks(date);
CREATE TABLE IF NOT EXISTS bookings (
  id SERIAL PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
  service_name TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  date TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  block_end INTEGER NOT NULL,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','cancelled','completed','no_show')),
  source TEXT NOT NULL DEFAULT 'online',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_min > start_min AND block_end >= end_min),
  CONSTRAINT bookings_no_overlap EXCLUDE USING gist (date WITH =, int4range(start_min, block_end) WITH &&) WHERE (status <> 'cancelled')
);
CREATE INDEX IF NOT EXISTS bookings_date ON bookings(date, start_min);
CREATE INDEX IF NOT EXISTS bookings_phone ON bookings(phone);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at BIGINT NOT NULL);
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE services ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery ENABLE ROW LEVEL SECURITY;
ALTER TABLE testimonials ENABLE ROW LEVEL SECURITY;
ALTER TABLE working_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
`;
// RLS with no policies: Supabase's public REST API (anon key) cannot read or write these tables.
// The site's server connects as the database owner and is not affected.

// ---------------- settings ----------------
const DEFAULT_SETTINGS = {
  business_name: 'Atelier Noa',
  owner_name: 'נועה',
  tagline: 'סטודיו בוטיק לציפורניים',
  phone: '050-123-4567',
  whatsapp: '972501234567',
  instagram: 'atelier.noa.nails',
  address: 'רחוב הרצל 12, תל אביב',
  area_note: 'סטודיו פרטי ושקט, חניה ברחוב. הכתובת המדויקת נשלחת עם אישור התור.',
  hero_title: 'היופי נמצא בפרטים הקטנים',
  hero_subtitle: 'מניקור, לק ג׳ל ובניית ציפורניים בסטודיו פרטי ושקט. כל טיפול מתחיל בשיחה קצרה, ונגמר בציפורניים שמחזיקות שלושה שבועות ונראות טוב כל יום מהם.',
  about_title: 'סטודיו של לקוחה אחת בכל פעם',
  about_text: 'אני נועה, מניקוריסטית מוסמכת עם שמונה שנות ניסיון. בסטודיו יש כיסא אחד, כך שכל תור הוא רק שלך: בלי המתנה, בלי רעש, עם כלים מעוקרים בכל טיפול וחומרים מקצועיים שלא פוגעים בציפורן הטבעית.',
  booking_step: 15,
  buffer_min: 10,
  min_notice_min: 120,
  horizon_days: 60,
  auto_confirm: false,
  max_active_per_phone: 3,
  hero_image: 'https://images.unsplash.com/photo-1610992015762-45dca7fa3a85?auto=format&fit=crop&q=80&w=1100&h=1400',
  about_image: 'https://images.unsplash.com/photo-1632345031435-8727f6897d53?auto=format&fit=crop&q=80&w=900&h=1100',
  cancellation_policy: 'ביטול או שינוי עד 24 שעות לפני התור, בהודעת WhatsApp.',
};

async function getAllSettings() {
  const rows = await q('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) s[r.key] = r.value;
  return s;
}
async function getSetting(key, fallback = null) {
  const r = await one('SELECT value FROM settings WHERE key = $1', [key]);
  return r ? r.value : (key in DEFAULT_SETTINGS ? DEFAULT_SETTINGS[key] : fallback);
}
async function setSetting(key, value, db = { q }) {
  await db.q('INSERT INTO settings(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
}

// ---------------- first-run setup ----------------
async function init() {
  await tx(async (db) => {
    await db.q('SELECT pg_advisory_xact_lock(424242)'); // one instance migrates at a time
    await db.q(SCHEMA);
    if (!(await db.one("SELECT 1 FROM settings WHERE key = 'admin_password_hash'"))) {
      const initial = process.env.ADMIN_PASSWORD || 'Noa2024!';
      await setSetting('admin_password_hash', bcrypt.hashSync(initial, 12), db);
      if (!process.env.ADMIN_PASSWORD) console.log('[setup] Admin password set to the default "Noa2024!". Change it in the dashboard right away.');
    }
    if (!(await db.one('SELECT 1 FROM services LIMIT 1'))) {
      const rows = [
        ['מניקור קלאסי', 'טיפוח עור, עיצוב צורה, ציפורן טבעית מבריקה ולק רגיל לבחירה.', 90, false, 45, false],
        ['לק ג׳ל', 'הכנה יסודית, בסיס מחזק וגוון לבחירה מתוך יותר ממאה גוונים. מחזיק כשלושה שבועות.', 140, false, 60, true],
        ['בניית ציפורניים בג׳ל', 'הארכה ועיצוב צורה (אלמנד, סקוור, בלרינה) על תבנית, בהתאמה אישית לכף היד.', 280, false, 120, true],
        ['מילוי', 'מילוי צמיחה לבנייה קיימת, איזון מבנה וגוון חדש. מומלץ כל שלושה עד ארבעה שבועות.', 200, false, 90, true],
        ['הסרה', 'הסרה עדינה של ג׳ל או בנייה בלי לפגוע בציפורן, כולל טיפוח ושמן ציפורניים.', 60, false, 30, false],
        ['עיצובים מיוחדים', 'פרנץ׳, כרום, ציור ידני, אבנים ואפקטים. תוספת לכל טיפול ג׳ל או בנייה, לפי מורכבות.', 30, true, 20, false],
      ];
      for (const [i, r] of rows.entries()) await db.q('INSERT INTO services(name, description, price, price_from, duration_min, featured, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7)', [...r, i]);
    }
    if (!(await db.one('SELECT 1 FROM working_hours LIMIT 1'))) {
      for (let d = 0; d <= 6; d++) {
        await db.q('INSERT INTO working_hours(weekday, is_open, open_min, close_min) VALUES ($1,$2,$3,$4)',
          [d, d !== 6, 540, d === 5 ? 780 : 1140]); // Sun-Thu 9-19, Fri 9-13, Sat closed
      }
    }
    if (!(await db.one('SELECT 1 FROM testimonials LIMIT 1'))) {
      const rows = [
        ['מיכל ר.', 'שלושה שבועות עברו והג׳ל נראה כאילו יצאתי מהסטודיו הבוקר. נועה מקשיבה באמת למה שרוצים, ואז עושה את זה טוב יותר.', 'לקוחה קבועה כבר שנתיים'],
        ['שירן א.', 'הגעתי עם ציפורניים הרוסות אחרי בנייה במקום אחר. אחרי שני טיפולים הן חזרו להיות חזקות. הסבלנות והדיוק פשוט ברמה אחרת.', 'בנייה ומילוי'],
        ['דנה ל.', 'הזמנתי תור דרך האתר בשתי דקות, קיבלתי אישור באותו יום. הסטודיו שקט ונקי, והפרנץ׳ יצא מושלם לחתונה.', 'עיצוב לחתונה'],
        ['יעל כ.', 'הכי אוהבת שזה סטודיו של לקוחה אחת. אין לחץ, אין רעש, ויש קפה טוב. כבר המלצתי לכל החברות.', 'לק ג׳ל'],
      ];
      for (const [i, r] of rows.entries()) await db.q('INSERT INTO testimonials(name, text, detail, sort_order) VALUES ($1,$2,$3,$4)', [...r, i]);
    }
    if (!(await db.one('SELECT 1 FROM gallery LIMIT 1')) && !process.env.NO_SAMPLE_GALLERY) {
      // Sample photos (free Unsplash license, hotlinked). Replace them with real work from the dashboard.
      const u = (id, w) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&q=80&w=${w}`;
      const rows = [
        ['1612887390768-fb02affea7a6', 'ג׳ל ורוד חלבי', 'לק ג׳ל', true],
        ['1770210257340-dc2b0f44642a', 'אלמנד זהב', 'בנייה', true],
        ['1607779097040-26e80aa78e66', 'מוב וגליטר כסוף', 'עיצובים', true],
        ['1762373349045-c2decd4ec3f3', 'פרנץ׳ עדין', 'פרנץ׳', true],
        ['1643648855003-f536c436f399', 'נוד קלאסי', 'לק ג׳ל', true],
        ['1769687209448-025548dfca8b', 'בנייה עם עיטור', 'בנייה', true],
        ['1604654894610-df63bc536371', 'שילדקרט ושחור', 'עיצובים', true],
        ['1610992015732-2449b76344bc', 'מניקור טבעי', 'מניקור', false],
        ['1754799670410-b282791342c3', 'לבבות על בסיס חלבי', 'עיצובים', false],
        ['1754799670380-17640d939e32', 'מניקור עם טבעות', 'עיצובים', false],
        ['1736434518489-0eb84070017f', 'בנייה בגוון מוקה', 'בנייה', false],
        ['1519014816548-bf5fe059798b', 'Love באדום', 'עיצובים', false],
        ['1772322586649-fc11154e76b9', 'סקוור ורוד מט', 'לק ג׳ל', false],
        ['1720343409646-960f6dcccae3', 'בנייה ארוכה', 'בנייה', false],
        ['1604654894611-6973b376cbde', 'שחור מבריק', 'לק ג׳ל', false],
        ['1754799670312-8e7da8e40ad7', 'כחול, זהב ולבן', 'עיצובים', false],
      ];
      for (const [i, [id, title, cat, f]] of rows.entries()) {
        await db.q('INSERT INTO gallery(src, thumb, title, category, featured, sort_order) VALUES ($1,$2,$3,$4,$5,$6)', [u(id, 1600), u(id, 640) + '&h=800', title, cat, f, i]);
      }
    }
  });
}

module.exports = { pool, q, one, tx, init, getSetting, setSetting, getAllSettings, DEFAULT_SETTINGS, randomBytes: crypto.randomBytes };
