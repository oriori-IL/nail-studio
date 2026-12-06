'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const { q, init, getAllSettings } = require('./src/db');
const storage = require('./src/storage');
const { BookingError, loadContext, computeStarts } = require('./src/bookings');
const auth = require('./src/auth');
const T = require('./src/time');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', 1); // behind Render / Railway / nginx
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      styleSrcAttr: ["'unsafe-inline'"], // dynamic chart widths in the dashboard
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://images.unsplash.com', ...(storage.SUPABASE_URL ? [storage.SUPABASE_URL] : [])],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: '100kb' }));

const ONE_WEEK = 7 * 24 * 3600 * 1000;
app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: process.env.NODE_ENV === 'production' ? ONE_WEEK : 0 }));
app.use('/uploads', express.static(storage.LOCAL_DIR, { maxAge: '30d', immutable: true }));

// Settings and helpers available in every template
app.use(async (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/static/') || req.path.startsWith('/uploads/')) return next();
  try {
    const s = await getAllSettings();
    res.locals.s = s;
    res.locals.path = req.path;
    res.locals.fmtDuration = fmtDuration;
    res.locals.waLink = (text) => `https://wa.me/${s.whatsapp}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
    res.locals.v = ASSET_VERSION;
    res.locals.fmtDate = (d, opts = { weekday: 'long', day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat('he-IL', { ...opts, timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
    res.locals.dayNames = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
    next();
  } catch (e) { next(e); }
});
function fmtDuration(m) {
  if (m < 60) return `${m} דק׳`;
  const h = Math.floor(m / 60), r = m % 60;
  const hs = h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  if (!r) return hs;
  if (r === 30) return `${hs} וחצי`;
  if (r === 15) return `${hs} ורבע`;
  return `${hs} ו-${r} דק׳`;
}
const ASSET_VERSION = Date.now().toString(36);

app.use('/api', require('./src/routes/api'));
app.use('/api/admin', require('./src/routes/admin'));

// ---------- pages ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const services = () => q('SELECT * FROM services WHERE active ORDER BY sort_order, id');
const gallery = () => q('SELECT * FROM gallery ORDER BY sort_order, id DESC');
const testimonials = () => q('SELECT * FROM testimonials WHERE active ORDER BY sort_order, id');
const hours = async () => (await q('SELECT * FROM working_hours ORDER BY weekday')).map((h) => ({ ...h, open: T.toHHMM(h.open_min), close: T.toHHMM(h.close_min) }));

// The next free appointment, shown on the home page (a live value from the booking system).
async function nextFree(list) {
  const svc = list.find((x) => x.featured) || list[0];
  if (!svc) return null;
  const now = T.nowParts();
  const ctx = await loadContext(now.date, T.addDays(now.date, 21));
  for (let i = 0; i <= 21; i++) {
    const date = T.addDays(now.date, i);
    const times = computeStarts(date, svc.duration_min, ctx, now);
    if (times.length) return { date, time: T.toHHMM(times[0]), service: svc, isToday: i === 0, isTomorrow: i === 1 };
  }
  return null;
}

app.get('/', wrap(async (req, res) => {
  const [g, list, t, h] = await Promise.all([gallery(), services(), testimonials(), hours()]);
  const featured = g.filter((x) => x.featured);
  res.render('index', { title: null, services: list, next: await nextFree(list), gallery: (featured.length >= 6 ? featured : g).slice(0, 7), testimonials: t, hours: h });
}));
app.get('/services', wrap(async (req, res) => res.render('services', { title: 'טיפולים ומחירון', services: await services() })));
app.get('/gallery', wrap(async (req, res) => {
  const g = await gallery();
  res.render('gallery', { title: 'גלריית עבודות', gallery: g, categories: [...new Set(g.map((x) => x.category).filter(Boolean))] });
}));
app.get('/book', wrap(async (req, res) => res.render('book', { title: 'קביעת תור', services: await services(), preselect: Number(req.query.service) || null })));
app.get('/contact', wrap(async (req, res) => res.render('contact', { title: 'יצירת קשר', hours: await hours() })));

app.get('/admin/login', wrap(async (req, res) => ((await auth.isAuthed(req)) ? res.redirect('/admin') : res.render('admin/login', { title: 'כניסה לניהול' }))));
app.get('/admin', wrap(async (req, res) => {
  if (!(await auth.isAuthed(req))) return res.redirect('/admin/login');
  res.set('Cache-Control', 'no-store');
  res.render('admin/dashboard', { title: 'ניהול' });
}));

app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /admin\nDisallow: /api\n'));
app.get('/healthz', wrap(async (req, res) => { await q('SELECT 1'); res.json({ ok: true }); }));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'לא נמצא.' });
  res.status(404).render('404', { title: 'העמוד לא נמצא' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof BookingError) return res.status(err.status).json({ error: err.message, code: err.code });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'בקשה לא תקינה.' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'אחת התמונות גדולה מדי (עד 12MB).' });
  console.error(err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'משהו השתבש בשרת. אפשר לנסות שוב.' });
  res.status(500).send('שגיאת שרת');
});

const PORT = Number(process.env.PORT) || 3000;
const ready = Promise.all([init(), storage.init()]);
if (require.main === module) {
  ready.then(() => app.listen(PORT, () => console.log(`Studio site running on http://localhost:${PORT}`)))
    .catch((e) => { console.error('[startup] failed:', e.message); process.exit(1); });
}
module.exports = app;
module.exports.ready = ready;
