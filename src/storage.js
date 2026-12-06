'use strict';
// Image storage: Supabase Storage when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set
// (survives restarts and redeploys on Render), otherwise a local folder (for development).
const path = require('path');
const fs = require('fs/promises');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = process.env.SUPABASE_BUCKET || 'studio-images';
const LOCAL_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'uploads');
const remote = !!(SUPABASE_URL && KEY);
const headers = () => ({ Authorization: `Bearer ${KEY}`, apikey: KEY });

async function init() {
  if (!remote) { await fs.mkdir(LOCAL_DIR, { recursive: true }); return; }
  const r = await fetch(`${SUPABASE_URL}/storage/v1/bucket/${BUCKET}`, { headers: headers() });
  if (r.ok) return;
  const c = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
    method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ['image/webp'] }),
  });
  if (!c.ok && c.status !== 409) throw new Error(`[storage] could not create bucket "${BUCKET}": ${c.status} ${await c.text()}`);
}

/** Save a WEBP buffer, return its public URL. */
async function put(name, buffer) {
  if (!remote) {
    await fs.writeFile(path.join(LOCAL_DIR, name), buffer);
    return `/uploads/${name}`;
  }
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${name}`, {
    method: 'POST', headers: { ...headers(), 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=31536000', 'x-upsert': 'true' }, body: buffer,
  });
  if (!r.ok) throw new Error(`[storage] upload failed: ${r.status} ${await r.text()}`);
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${name}`;
}

/** Remove a file that this app stored (ignores sample/external URLs). */
async function remove(url) {
  if (!url) return;
  try {
    if (url.startsWith('/uploads/')) return await fs.rm(path.join(LOCAL_DIR, path.basename(url)), { force: true });
    const prefix = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/`;
    if (remote && url.startsWith(prefix)) {
      await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [url.slice(prefix.length)] }),
      });
    }
  } catch (e) { console.error('[storage] delete failed', e.message); }
}

module.exports = { init, put, remove, remote, LOCAL_DIR, SUPABASE_URL };
