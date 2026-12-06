'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { q, one, getSetting, setSetting } = require('./db');

const COOKIE = 'studio_admin';
const TTL_MS = 1000 * 60 * 60 * 12; // 12h session
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');

function cookieOpts(req) {
  return { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/', maxAge: TTL_MS };
}

async function login(req, res, password) {
  if (typeof password !== 'string' || password.length > 200) return false;
  if (!(await bcrypt.compare(password, await getSetting('admin_password_hash')))) return false;
  await q('DELETE FROM sessions WHERE expires_at < $1', [Date.now()]);
  const token = crypto.randomBytes(32).toString('base64url');
  await q('INSERT INTO sessions(token_hash, expires_at) VALUES ($1, $2)', [hash(token), Date.now() + TTL_MS]);
  res.cookie(COOKIE, token, cookieOpts(req));
  return true;
}

async function logout(req, res) {
  const t = req.cookies?.[COOKIE];
  if (t) await q('DELETE FROM sessions WHERE token_hash = $1', [hash(t)]);
  res.clearCookie(COOKIE, { path: '/' });
}

async function isAuthed(req) {
  const t = req.cookies?.[COOKIE];
  if (!t || typeof t !== 'string') return false;
  const s = await one('SELECT expires_at FROM sessions WHERE token_hash = $1', [hash(t)]);
  return !!s && s.expires_at > Date.now();
}

function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true; // cookie is SameSite=Strict, so cross-site requests carry no session anyway
  try { return new URL(origin).host === req.get('host'); } catch { return false; }
}

/** API guard. Also blocks cross-site writes. */
async function requireAdmin(req, res, next) {
  try {
    if (!(await isAuthed(req))) return res.status(401).json({ error: 'נדרשת התחברות מחדש.' });
    if (req.method !== 'GET' && !sameOrigin(req)) return res.status(403).json({ error: 'בקשה נחסמה.' });
    next();
  } catch (e) { next(e); }
}

async function changePassword(current, next) {
  if (!(await bcrypt.compare(String(current || ''), await getSetting('admin_password_hash')))) return 'הסיסמה הנוכחית שגויה.';
  if (typeof next !== 'string' || next.length < 8) return 'הסיסמה החדשה צריכה להכיל לפחות 8 תווים.';
  await setSetting('admin_password_hash', bcrypt.hashSync(next, 12));
  await q('DELETE FROM sessions'); // sign out everywhere
  return null;
}

module.exports = { login, logout, isAuthed, requireAdmin, changePassword, sameOrigin, COOKIE };
