'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { promisify } = require('util');
const { db, tx, ready } = require('./db');
const scrypt = promisify(crypto.scrypt);

// ---------- config ----------
const SERVERLESS = !!(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
const PROD = process.env.NODE_ENV === 'production' || SERVERLESS;
const COOKIE_SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : PROD;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const CRON_SECRET = process.env.CRON_SECRET || '';
const MSG_MAX = +process.env.MSG_MAX || 100;
const TTL = (+process.env.CHAT_TTL_HOURS || 72) * 3600e3;
const SESSION_MS = 30 * 864e5;

// ---------- helpers ----------
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const validDob = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
function ageOf(dob) {
  const [y, m, d] = dob.split('-').map(Number), n = new Date();
  let a = n.getUTCFullYear() - y;
  if (n.getUTCMonth() + 1 < m || (n.getUTCMonth() + 1 === m && n.getUTCDate() < d)) a--;
  return a;
}
const parseCookies = req => Object.fromEntries((req.headers.cookie || '').split(';')
  .map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const setCookie = (res, name, val, maxAge) => res.append('Set-Cookie',
  `${name}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`);
const photoUrl = t => `/api/photo/${t}.jpg`;

async function photosFor(ids) {
  const m = new Map(ids.map(i => [i, []]));
  if (!ids.length) return m;
  const rows = await db.all('SELECT user_id, token FROM photos WHERE user_id = ANY($1::bigint[]) ORDER BY user_id, pos', [ids]);
  rows.forEach(r => m.get(r.user_id).push(photoUrl(r.token)));
  return m;
}
const pubList = async rows => {
  const ph = await photosFor(rows.map(r => r.id));
  return rows.map(u => ({ id: u.id, name: u.name, age: ageOf(u.dob), hobbies: u.hobbies, pref: u.pref, photos: ph.get(u.id) }));
};
async function own(u) {
  const photos = (await photosFor([u.id])).get(u.id);
  return { id: u.id, email: u.email, complete: !!u.complete,
    profile: u.complete || u.name ? { name: u.name || '', dob: u.dob || '', gender: u.gender || '', hobbies: u.hobbies || '', pref: u.pref || '', photos } : null };
}

async function startSession(res, uid) {
  const tok = crypto.randomBytes(32).toString('hex');
  await db.q('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [sha(tok), uid, Date.now() + SESSION_MS]);
  setCookie(res, 'fs', tok, SESSION_MS / 1000);
}
async function expireMatches() {
  const cut = Date.now() - TTL;
  await tx(async d => {
    await d.q('DELETE FROM messages WHERE match_id IN (SELECT id FROM matches WHERE NOT ended AND t<=$1)', [cut]);
    await d.q('UPDATE matches SET ended=true WHERE NOT ended AND t<=$1', [cut]);
  });
}
let lastClean = 0;
async function cleanup(force) {
  const n = Date.now();
  if (!force && n - lastClean < 60e3) return;
  lastClean = n;
  await db.q('DELETE FROM sessions WHERE expires<$1', [n]);
  await db.q('DELETE FROM admin_sessions WHERE expires<$1', [n]);
  await db.q('DELETE FROM rate WHERE reset<$1', [n]);
}
const expire = async force => { await expireMatches(); await cleanup(force); };
const endMatch = (d, id) => d.q('UPDATE matches SET ended=true WHERE id=$1', [id])
  .then(() => d.q('DELETE FROM messages WHERE match_id=$1', [id]));
const activeMatch = (id, uid) => Number.isInteger(id) ? db.one(
  'SELECT * FROM matches WHERE id=$1 AND (a=$2 OR b=$2) AND NOT ended AND t>$3', [id, uid, Date.now() - TTL]) : null;

// DB-backed rate limiter (works across serverless instances)
const limit = (name, max, windowMs) => ah(async (req, res, next) => {
  const now = Date.now();
  const r = await db.one(`INSERT INTO rate(k,n,reset) VALUES($1,1,$2) ON CONFLICT(k) DO UPDATE SET
      n = CASE WHEN rate.reset < $3 THEN 1 ELSE rate.n + 1 END,
      reset = CASE WHEN rate.reset < $3 THEN $2 ELSE rate.reset END RETURNING n`,
  [name + ':' + req.ip, now + windowMs, now]);
  if (r.n > max) return bad(res, 'Too many requests. Try again later.', 429);
  next();
});

// ---------- app ----------
const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY);
else if (SERVERLESS) app.set('trust proxy', true);
else if (PROD) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  });
  if (COOKIE_SECURE) res.set('Strict-Transport-Security', 'max-age=15552000');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.get('/healthz', (req, res) => res.send('ok'));
app.use('/api', ah(async (req, res, next) => { await ready(); next(); }));
app.use(express.json({ limit: '4mb' })); // Vercel rejects bodies over 4.5 MB
app.use((req, res, next) => { // basic CSRF defence on top of SameSite=Lax
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
    try { const oh = new URL(req.headers.origin).host; if (oh !== req.headers.host && oh !== req.headers['x-forwarded-host']) return bad(res, 'Bad origin.', 403); }
    catch (_) { return bad(res, 'Bad origin.', 403); }
  }
  next();
});

const auth = ah(async (req, res, next) => {
  const t = parseCookies(req).fs;
  if (t) {
    const u = await db.one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires>$2 AND NOT u.banned', [sha(t), Date.now()]);
    if (u) { req.user = u; return next(); }
  }
  bad(res, 'Please log in.', 401);
});

// ----- photos -----
app.get('/api/photo/:token', ah(async (req, res) => {
  const m = req.params.token.match(/^([a-f0-9]{32})\.jpg$/);
  const r = m && await db.one('SELECT data FROM photos WHERE token=$1', [m[1]]);
  if (!r) return bad(res, 'Not found.', 404);
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800, immutable' }).send(r.data);
}));

// ----- accounts -----
app.post('/api/signup', limit('auth', 20, 15 * 60e3), ah(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return bad(res, 'Enter a valid email.');
  if (pw.length < 8 || pw.length > 200) return bad(res, 'Password needs 8 to 200 characters.');
  if (req.body.over18 !== true) return bad(res, 'You must be 18 or older.');
  if (await db.one('SELECT 1 FROM users WHERE email=$1', [email])) return bad(res, 'Account already exists.', 409);
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(pw, salt, 64)).toString('hex');
  const u = await db.one('INSERT INTO users(email,salt,hash,created) VALUES($1,$2,$3,$4) RETURNING id', [email, salt, hash, Date.now()]);
  await startSession(res, u.id);
  res.json({ ok: true });
}));

app.post('/api/login', limit('auth', 20, 15 * 60e3), ah(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '').slice(0, 200);
  const u = await db.one('SELECT * FROM users WHERE email=$1', [email]);
  const h = await scrypt(pw, u ? u.salt : 'x'.repeat(32), 64);
  if (!u || !crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'))) return bad(res, 'Wrong email or password.', 401);
  if (u.banned) return bad(res, 'This account has been disabled.', 403);
  await startSession(res, u.id);
  res.json({ ok: true });
}));

app.post('/api/logout', ah(async (req, res) => {
  const t = parseCookies(req).fs;
  if (t) await db.q('DELETE FROM sessions WHERE token=$1', [sha(t)]);
  setCookie(res, 'fs', '', 0);
  res.json({ ok: true });
}));

app.get('/api/me', auth, ah(async (req, res) => res.json(await own(req.user))));

app.delete('/api/me', auth, limit('del', 5, 15 * 60e3), ah(async (req, res) => {
  const pw = String(req.body.password || '').slice(0, 200), u = req.user;
  const h = await scrypt(pw, u.salt, 64);
  if (!crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'))) return bad(res, 'Wrong password.', 401);
  await db.q('DELETE FROM users WHERE id=$1', [u.id]);
  setCookie(res, 'fs', '', 0);
  res.json({ ok: true });
}));

// ----- profile -----
const JPEG_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/;
const OWN_URL = /^\/api\/photo\/([a-f0-9]{32})\.jpg$/;
app.put('/api/profile', auth, ah(async (req, res) => {
  const b = req.body, u = req.user;
  const name = String(b.name || '').trim(), hobbies = String(b.hobbies || '').trim(), pref = String(b.pref || '').trim();
  if (!name || name.length > 40) return bad(res, 'Enter your name (40 characters max).');
  if (!validDob(b.dob)) return bad(res, 'Enter a valid date of birth.');
  const a = ageOf(b.dob);
  if (a < 18) return bad(res, 'Finder is for adults 18 and over.');
  if (a > 120) return bad(res, 'Enter a valid date of birth.');
  if (!['f', 'm'].includes(b.gender)) return bad(res, 'Select your gender.');
  if (!hobbies || hobbies.length > 150) return bad(res, 'Add your hobbies (150 characters max).');
  if (!pref || pref.length > 300) return bad(res, 'Say what you are looking for (300 characters max).');
  if (!Array.isArray(b.photos) || b.photos.length < 1 || b.photos.length > 3) return bad(res, 'Add 1 to 3 photos.');

  const have = new Set((await db.all('SELECT token FROM photos WHERE user_id=$1', [u.id])).map(r => r.token));
  const items = []; // { keep: token } or { data: Buffer }
  for (const p of b.photos) {
    const m = typeof p === 'string' && p.match(OWN_URL);
    if (m && have.has(m[1])) { items.push({ keep: m[1] }); continue; }
    const d = typeof p === 'string' && p.length < 1.7e6 && p.match(JPEG_URL);
    if (!d) return bad(res, 'Invalid photo.');
    const buf = Buffer.from(d[1], 'base64');
    if (buf.length > 1.2e6 || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return bad(res, 'Photos must be JPEG images under 1.2 MB.');
    items.push({ data: buf, token: crypto.randomBytes(16).toString('hex') });
  }
  const keepTokens = items.filter(i => i.keep).map(i => i.keep);
  await tx(async d => {
    await d.q('UPDATE users SET name=$1,dob=$2,gender=$3,hobbies=$4,pref=$5,complete=true WHERE id=$6', [name, b.dob, b.gender, hobbies, pref, u.id]);
    await d.q('DELETE FROM photos WHERE user_id=$1 AND token <> ALL($2::text[])', [u.id, keepTokens]);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.keep) await d.q('UPDATE photos SET pos=$1 WHERE user_id=$2 AND token=$3', [i, u.id, it.keep]);
      else await d.q('INSERT INTO photos(user_id,token,pos,data) VALUES($1,$2,$3,$4)', [u.id, it.token, i, it.data]);
    }
  });
  res.json(await own(await db.one('SELECT * FROM users WHERE id=$1', [u.id])));
}));

// ----- discover / swipe -----
const needProfile = (req, res, next) => req.user.complete ? next() : bad(res, 'Finish your profile first.', 403);

app.get('/api/deck', auth, needProfile, ah(async (req, res) => {
  const u = req.user;
  const rows = await db.all(`
    SELECT x.id,x.name,x.dob,x.hobbies,x.pref FROM users x
    WHERE x.id <> $1 AND NOT x.banned AND x.complete AND x.gender <> $2
      AND NOT EXISTS (SELECT 1 FROM swipes s WHERE s.from_id=$1 AND s.to_id=x.id)
      AND NOT EXISTS (SELECT 1 FROM blocks k WHERE (k.a=$1 AND k.b=x.id) OR (k.a=x.id AND k.b=$1))
    ORDER BY RANDOM() LIMIT 10`, [u.id, u.gender]);
  res.json({ users: await pubList(rows.filter(r => ageOf(r.dob) >= 18)) });
}));

app.post('/api/swipe', auth, needProfile, limit('swipe', 200, 60e3), ah(async (req, res) => {
  const u = req.user, to = Number(req.body.id), liked = req.body.like === true;
  const t = Number.isInteger(to) && to !== u.id ? await db.one('SELECT id,name,gender FROM users WHERE id=$1 AND NOT banned AND complete', [to]) : null;
  if (!t || t.gender === u.gender) return bad(res, 'Profile not found.', 404);
  const ins = await db.q('INSERT INTO swipes(from_id,to_id,liked,t) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [u.id, to, liked, Date.now()]);
  if (!ins.rowCount || !liked) return res.json({ match: null });
  if (!await db.one('SELECT 1 FROM swipes WHERE from_id=$1 AND to_id=$2 AND liked', [to, u.id])) return res.json({ match: null });
  const a = Math.min(u.id, to), b = Math.max(u.id, to);
  await db.q('INSERT INTO matches(a,b,t) VALUES($1,$2,$3) ON CONFLICT(a,b) DO NOTHING', [a, b, Date.now()]);
  const m = await db.one('SELECT id FROM matches WHERE a=$1 AND b=$2', [a, b]);
  const photo = (await photosFor([to])).get(to)[0];
  res.json({ match: { id: m.id, name: t.name, photo } });
}));

// ----- matches & chat -----
app.get('/api/matches', auth, ah(async (req, res) => {
  await expire();
  const u = req.user;
  const rows = await db.all(`
    SELECT m.id, m.t, o.name,
      (SELECT token FROM photos WHERE user_id=o.id ORDER BY pos LIMIT 1) AS ptoken,
      (SELECT COUNT(*) FROM messages WHERE match_id=m.id) AS n,
      (SELECT body FROM messages WHERE match_id=m.id ORDER BY id DESC LIMIT 1) AS lastbody,
      (SELECT sender FROM messages WHERE match_id=m.id ORDER BY id DESC LIMIT 1) AS lastsender
    FROM matches m JOIN users o ON o.id = CASE WHEN m.a=$1 THEN m.b ELSE m.a END
    WHERE (m.a=$1 OR m.b=$1) AND NOT m.ended ORDER BY m.t DESC`, [u.id]);
  res.json({ matches: rows.map(r => ({ id: r.id, name: r.name, photo: r.ptoken ? photoUrl(r.ptoken) : '', expires: r.t + TTL, count: r.n,
    last: r.lastbody ? { body: r.lastbody, mine: r.lastsender === u.id } : null })) });
}));

app.get('/api/matches/:id', auth, ah(async (req, res) => {
  await expireMatches();
  const u = req.user, m = await activeMatch(Number(req.params.id), u.id);
  if (!m) return bad(res, 'This chat has ended.', 404);
  const o = await db.one('SELECT id,name,dob,hobbies,pref FROM users WHERE id=$1', [m.a === u.id ? m.b : m.a]);
  const msgs = (await db.all('SELECT id,sender,body,t FROM messages WHERE match_id=$1 ORDER BY id', [m.id]))
    .map(x => ({ id: x.id, mine: x.sender === u.id, body: x.body, t: x.t }));
  res.json({ id: m.id, expires: m.t + TTL, max: MSG_MAX, other: (await pubList([o]))[0], messages: msgs });
}));

app.post('/api/matches/:id/messages', auth, limit('msg', 120, 60e3), ah(async (req, res) => {
  const u = req.user, m = await activeMatch(Number(req.params.id), u.id);
  if (!m) return bad(res, 'This chat has ended.', 404);
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 500) return bad(res, 'Message must be 1 to 500 characters.');
  const r = await tx(async d => {
    await d.q('SELECT pg_advisory_xact_lock($1)', [m.id]);
    const n = (await d.one('SELECT COUNT(*) AS n FROM messages WHERE match_id=$1', [m.id])).n;
    if (n >= MSG_MAX) return null;
    return d.one('INSERT INTO messages(match_id,sender,body,t) VALUES($1,$2,$3,$4) RETURNING id,t', [m.id, u.id, body, Date.now()]);
  });
  if (!r) return bad(res, `Message limit of ${MSG_MAX} reached.`, 409);
  res.json({ id: r.id, mine: true, body, t: r.t });
}));

app.delete('/api/matches/:id', auth, ah(async (req, res) => {
  const m = await activeMatch(Number(req.params.id), req.user.id);
  if (!m) return bad(res, 'This chat has ended.', 404);
  await tx(d => endMatch(d, m.id));
  res.json({ ok: true });
}));

app.post('/api/report', auth, limit('report', 20, 3600e3), ah(async (req, res) => {
  const u = req.user, to = Number(req.body.id);
  const t = Number.isInteger(to) ? await db.one('SELECT id FROM users WHERE id=$1', [to]) : null;
  if (!t || to === u.id) return bad(res, 'Profile not found.', 404);
  await tx(async d => {
    await d.q('INSERT INTO reports(reporter,target,reason,t) VALUES($1,$2,$3,$4)', [u.id, to, String(req.body.reason || '').slice(0, 300), Date.now()]);
    await d.q('INSERT INTO blocks(a,b) VALUES($1,$2) ON CONFLICT DO NOTHING', [u.id, to]);
    await d.q('INSERT INTO swipes(from_id,to_id,liked,t) VALUES($1,$2,false,$3) ON CONFLICT DO NOTHING', [u.id, to, Date.now()]);
    const m = await d.one('SELECT id FROM matches WHERE a=$1 AND b=$2 AND NOT ended', [Math.min(u.id, to), Math.max(u.id, to)]);
    if (m) await endMatch(d, m.id);
  });
  res.json({ ok: true });
}));

// ----- scheduled cleanup (Vercel Cron or any scheduler) -----
app.get('/api/cron/expire', ah(async (req, res) => {
  if (!CRON_SECRET || req.headers.authorization !== 'Bearer ' + CRON_SECRET) return bad(res, 'Unauthorized.', 401);
  await expire(true);
  res.json({ ok: true });
}));

// ----- admin -----
const adminAuth = ah(async (req, res, next) => {
  const t = parseCookies(req).fa;
  if (t && await db.one('SELECT 1 FROM admin_sessions WHERE token=$1 AND expires>$2', [sha(t), Date.now()])) return next();
  bad(res, 'Admin login required.', 401);
});
app.post('/api/admin/login', limit('admin', 8, 15 * 60e3), ah(async (req, res) => {
  if (!ADMIN_PASSWORD) return bad(res, 'Admin is disabled. Set ADMIN_PASSWORD on the server.', 503);
  const a = crypto.createHash('sha256').update(String(req.body.password || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) return bad(res, 'Incorrect password.', 401);
  const tok = crypto.randomBytes(32).toString('hex');
  await db.q('INSERT INTO admin_sessions(token,expires) VALUES($1,$2)', [sha(tok), Date.now() + 2 * 3600e3]);
  setCookie(res, 'fa', tok, 7200);
  res.json({ ok: true });
}));
app.post('/api/admin/logout', ah(async (req, res) => {
  const t = parseCookies(req).fa; if (t) await db.q('DELETE FROM admin_sessions WHERE token=$1', [sha(t)]);
  setCookie(res, 'fa', '', 0); res.json({ ok: true });
}));
app.get('/api/admin/summary', adminAuth, ah(async (req, res) => {
  await expire();
  const c = async q => (await db.one(q)).n;
  res.json({
    stats: {
      accounts: await c('SELECT COUNT(*) AS n FROM users'), profiles: await c('SELECT COUNT(*) AS n FROM users WHERE complete'),
      couples: await c('SELECT COUNT(*) AS n FROM matches'), active: await c('SELECT COUNT(*) AS n FROM matches WHERE NOT ended'),
      ended: await c('SELECT COUNT(*) AS n FROM matches WHERE ended'), messages: await c('SELECT COUNT(*) AS n FROM messages'),
      reports: await c('SELECT COUNT(*) AS n FROM reports')
    },
    couples: (await db.all(`SELECT m.id, m.t, m.ended, ua.name AS an, ub.name AS bn FROM matches m
      JOIN users ua ON ua.id=m.a JOIN users ub ON ub.id=m.b ORDER BY m.t DESC LIMIT 200`)).map(r => ({ ...r, ended: r.ended ? 1 : 0 })),
    reports: (await db.all(`SELECT r.id, r.t, r.reason, r.target, ut.name AS tn, ut.banned AS tb, ur.name AS rn FROM reports r
      LEFT JOIN users ut ON ut.id=r.target LEFT JOIN users ur ON ur.id=r.reporter ORDER BY r.t DESC LIMIT 200`))
  });
}));
app.post('/api/admin/ban', adminAuth, ah(async (req, res) => {
  const id = Number(req.body.id);
  if (!Number.isInteger(id)) return bad(res, 'Bad id.');
  await tx(async d => {
    await d.q('UPDATE users SET banned=true WHERE id=$1', [id]);
    await d.q('DELETE FROM sessions WHERE user_id=$1', [id]);
    for (const m of await d.all('SELECT id FROM matches WHERE (a=$1 OR b=$1) AND NOT ended', [id])) await endMatch(d, m.id);
  });
  res.json({ ok: true });
}));

// ----- static (Vercel serves public/ itself; this is for local and Docker) -----
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: PROD ? '5m' : 0 }));
app.use('/api', (req, res) => bad(res, 'Not found.', 404));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type === 'entity.too.large') return bad(res, 'Upload too large. Use smaller photos.', 413);
  if (err.type === 'entity.parse.failed') return bad(res, 'Bad request.');
  if (err.code === 'NO_DB') return bad(res, 'Database is not configured. Set DATABASE_URL.', 500);
  if (err.code === '23505') return bad(res, 'Account already exists.', 409);
  console.error(err);
  bad(res, 'Server error.', 500);
});

app.locals.expire = expire;
module.exports = app;
