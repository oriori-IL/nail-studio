'use strict';
function str(v, { max = 200, min = 0 } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (s.length < min || s.length > max) return null;
  return s;
}
/** Israeli phone numbers, mobile or landline. Returns normalized "05XXXXXXXX" or null. */
function phone(v) {
  if (typeof v !== 'string') return null;
  let d = v.replace(/[\s\-().]/g, '');
  if (d.startsWith('+972')) d = '0' + d.slice(4);
  else if (d.startsWith('972')) d = '0' + d.slice(3);
  if (/^05\d{8}$/.test(d) || /^0[2-489]\d{7}$/.test(d) || /^07\d{8}$/.test(d)) return d;
  return null;
}
function int(v, { min = -Infinity, max = Infinity } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
module.exports = { str, phone, int };
