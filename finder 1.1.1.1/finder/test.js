'use strict';
// End-to-end API test against a temporary database.
process.env.ADMIN_PASSWORD = 'test-admin-pass';
process.env.MSG_MAX = '3';
const assert = require('assert');
let app, srv, base, epg;
// Uses TEST_DATABASE_URL if set (must be an empty throwaway database); otherwise starts a temporary
// embedded Postgres (devDependency; cannot run as root).
async function setup() {
  if (!process.env.TEST_DATABASE_URL) {
    const EmbeddedPostgres = require('embedded-postgres').default;
    const dir = require('fs').mkdtempSync(require('os').tmpdir() + '/finder-pg-');
    epg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: 54329, persistent: false });
    await epg.initialise(); await epg.start(); await epg.createDatabase('finder');
    process.env.TEST_DATABASE_URL = 'postgres://postgres:pw@127.0.0.1:54329/finder';
  }
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  app = require('./src/app');
  srv = app.listen(0);
  base = 'http://127.0.0.1:' + srv.address().port;
}
const JPG = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]).toString('base64');

function client() {
  let cookie = '';
  return async (p, method = 'GET', body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.getSetCookie(); if (sc.length) cookie = sc.map(c => c.split(';')[0]).join('; ');
    return { s: r.status, d: await r.json().catch(() => ({})) };
  };
}
async function mk(email, name, gender, dob = '1995-05-05') {
  const c = client();
  assert.equal((await c('/api/signup', 'POST', { email, password: 'password123', over18: true })).s, 200);
  const r = await c('/api/profile', 'PUT', { name, dob, gender, hobbies: 'hiking, jazz', pref: 'Someone kind', photos: [JPG] });
  assert.equal(r.s, 200, JSON.stringify(r.d));
  return c;
}
(async () => {
  await setup();
  const a = client();
  assert.equal((await a('/api/me')).s, 401);
  assert.equal((await a('/api/signup', 'POST', { email: 'x@y.com', password: 'password123' })).s, 400, 'needs over18');
  const alice = await mk('alice@x.com', 'Alice', 'f');
  assert.equal((await alice('/api/signup', 'POST', { email: 'alice@x.com', password: 'password123', over18: true })).s, 409, 'dup email');
  // no other users -> empty deck (no AI, no demo profiles)
  assert.deepEqual((await alice('/api/deck')).d.users, []);
  // under 18 rejected
  const kid = client(); await kid('/api/signup', 'POST', { email: 'k@x.com', password: 'password123', over18: true });
  const yr = new Date().getFullYear() - 16;
  assert.equal((await kid('/api/profile', 'PUT', { name: 'K', dob: yr + '-01-01', gender: 'm', hobbies: 'a', pref: 'b', photos: [JPG] })).s, 400);
  // bad photo rejected
  assert.equal((await kid('/api/profile', 'PUT', { name: 'K', dob: '1990-01-01', gender: 'm', hobbies: 'a', pref: 'b', photos: ['data:image/jpeg;base64,AAAA'] })).s, 400);
  const bob = await mk('bob@x.com', 'Bob', 'm');
  const carl = await mk('carl@x.com', 'Carl', 'm');
  const deck = (await alice('/api/deck')).d.users;
  assert.deepEqual(deck.map(u => u.name).sort(), ['Bob', 'Carl']);
  assert.ok(deck[0].photos[0].startsWith('/api/photo/'));
  assert.equal((await bob('/api/deck')).d.users.map(u => u.name).join(), 'Alice');
  // same-gender swipe refused
  const bobId = deck.find(u => u.name === 'Bob').id, carlId = deck.find(u => u.name === 'Carl').id;
  assert.equal((await bob('/api/swipe', 'POST', { id: carlId, like: true })).s, 404);
  // alice likes bob: no match yet
  assert.equal((await alice('/api/swipe', 'POST', { id: bobId, like: true })).d.match, null);
  // already swiped users leave the deck
  assert.deepEqual((await alice('/api/deck')).d.users.map(u => u.name), ['Carl']);
  // bob likes alice: match
  const aliceId = (await alice('/api/me')).d.id;
  const m = (await bob('/api/swipe', 'POST', { id: aliceId, like: true })).d.match;
  assert.ok(m && m.name === 'Alice');
  // chat + message cap
  assert.equal((await bob(`/api/matches/${m.id}/messages`, 'POST', { body: 'hi' })).s, 200);
  assert.equal((await alice(`/api/matches/${m.id}/messages`, 'POST', { body: 'hello' })).s, 200);
  assert.equal((await alice(`/api/matches/${m.id}/messages`, 'POST', { body: 'again' })).s, 200);
  assert.equal((await alice(`/api/matches/${m.id}/messages`, 'POST', { body: 'over' })).s, 409, 'cap');
  assert.equal((await alice(`/api/matches/${m.id}`)).d.messages.length, 3);
  // outsider cannot read chat
  const carlC = carl; assert.equal((await carlC(`/api/matches/${m.id}`)).s, 404);
  assert.equal((await alice('/api/matches')).d.matches.length, 1);
  // admin
  const adm = client();
  assert.equal((await adm('/api/admin/summary')).s, 401);
  assert.equal((await adm('/api/admin/login', 'POST', { password: 'nope' })).s, 401);
  assert.equal((await adm('/api/admin/login', 'POST', { password: 'test-admin-pass' })).s, 200);
  const sum = (await adm('/api/admin/summary')).d;
  assert.equal(sum.stats.couples, 1); assert.equal(sum.stats.active, 1);
  // report ends chat and hides user
  assert.equal((await alice('/api/report', 'POST', { id: bobId, reason: 'test' })).s, 200);
  assert.equal((await alice(`/api/matches/${m.id}`)).s, 404);
  assert.equal((await adm('/api/admin/ban', 'POST', { id: bobId })).s, 200);
  assert.equal((await bob('/api/me')).s, 401, 'banned user loses session');
  // expiry: force match older than 72h
  const carlId2 = (await carl('/api/me')).d.id;
  await alice('/api/swipe', 'POST', { id: carlId2, like: true });
  const mm = (await carl('/api/swipe', 'POST', { id: aliceId, like: true })).d.match;
  await carl(`/api/matches/${mm.id}/messages`, 'POST', { body: 'x' });
  const { Client } = require('pg'); const pgc = new Client({ connectionString: process.env.DATABASE_URL }); await pgc.connect();
  await pgc.query('UPDATE matches SET t=$1 WHERE id=$2', [Date.now() - 73 * 3600e3, mm.id]); await pgc.end();
  assert.equal((await carl(`/api/matches/${mm.id}`)).s, 404, 'expired after 72h');
  assert.equal((await adm('/api/admin/summary')).d.stats.messages, 0, 'expired messages deleted');
  // photo is served from the database
  const pu = deck[0].photos[0];
  const pr = await fetch(base + pu); assert.equal(pr.status, 200); assert.equal(pr.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(base + '/api/photo/' + 'a'.repeat(32) + '.jpg')).status, 404);
  // rate limiting (DB-backed): login is limited to 20 per 15 min per IP
  let last; for (let i = 0; i < 25; i++) last = (await client()('/api/login', 'POST', { email: 'nobody@x.com', password: 'wrongpass1' })).s;
  assert.equal(last, 429, 'rate limit');
  // Netlify function wrapper (path rewriting, cookies, binary photo)
  const { handler } = require('./netlify/functions/api');
  const call = (method, p, body, cookie) => handler({ httpMethod: method, path: p, headers: { host: 'site.netlify.app', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    queryStringParameters: {}, body: body ? JSON.stringify(body) : null, isBase64Encoded: false }, {});
  let r = await call('GET', '/.netlify/functions/api/me'); assert.equal(r.statusCode, 401);
  r = await call('POST', '/api/signup', { email: 'n@x.com', password: 'password123', over18: true }); assert.equal(r.statusCode, 200);
  const sc = [].concat(r.multiValueHeaders?.['set-cookie'] || r.headers?.['set-cookie'] || []); assert.ok(sc.length, 'cookie set');
  const ck = sc.map(c => c.split(';')[0]).join('; ');
  assert.equal((await call('GET', '/.netlify/functions/api/me', null, ck)).statusCode, 200);
  r = await call('GET', pu); assert.equal(r.statusCode, 200); assert.equal(r.isBase64Encoded, true); assert.ok(r.body.length > 100, 'photo body');
  console.log('ALL TESTS PASSED');
  srv.close(); if (epg) await epg.stop(); process.exit(0);
})().catch(async e => { console.error('FAIL', e); try { if (epg) await epg.stop(); } catch (_) {} process.exit(1); });
