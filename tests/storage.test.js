'use strict';
// Exercises the Supabase Storage client against a small local mock of the Storage REST API.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');

const calls = [];
let server;
before(async () => {
  server = http.createServer((req, res) => {
    let body = []; req.on('data', (c) => body.push(c)); req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], size: Buffer.concat(body).length });
      if (req.method === 'GET' && req.url.startsWith('/storage/v1/bucket/')) { res.writeHead(404); return res.end('{}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, r));
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  process.env.SUPABASE_BUCKET = 'imgs';
});
after(() => server.close());

test('creates the bucket, uploads, returns a public URL and deletes', async () => {
  delete require.cache[require.resolve('../src/storage')];
  const storage = require('../src/storage');
  await storage.init();
  assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/storage/v1/bucket'));
  const url = await storage.put('abc.webp', Buffer.from('hello'));
  assert.equal(url, `${process.env.SUPABASE_URL}/storage/v1/object/public/imgs/abc.webp`);
  const up = calls.find((c) => c.url === '/storage/v1/object/imgs/abc.webp');
  assert.equal(up.auth, 'Bearer service-key');
  assert.equal(up.type, 'image/webp');
  assert.equal(up.size, 5);
  await storage.remove(url);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === '/storage/v1/object/imgs'));
  const before = calls.length;
  await storage.remove('https://images.unsplash.com/photo-1'); // sample photos are never deleted remotely
  assert.equal(calls.length, before);
});
