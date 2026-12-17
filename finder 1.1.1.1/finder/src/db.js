'use strict';
const { Pool, types } = require('pg');
types.setTypeParser(20, v => Number(v)); // bigint -> number (ids, counts, epoch ms)

const URL_ = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '';
const pool = URL_ ? new Pool({
  connectionString: URL_,
  max: +process.env.PG_POOL_MAX || 5,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000
}) : null;
if (pool) pool.on('error', e => console.error('pg pool error', e.message));

const need = () => { if (!pool) throw Object.assign(new Error('DATABASE_URL is not set'), { code: 'NO_DB' }); return pool; };
const mk = c => ({
  q: (t, p) => c.query(t, p),
  one: async (t, p) => (await c.query(t, p)).rows[0] || null,
  all: async (t, p) => (await c.query(t, p)).rows
});
const db = mk({ query: (t, p) => need().query(t, p) });
async function tx(fn) {
  const c = await need().connect();
  try {
    await c.query('BEGIN');
    const r = await fn(mk(c));
    await c.query('COMMIT');
    return r;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally { c.release(); }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id BIGSERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
  name TEXT, dob TEXT, gender TEXT, hobbies TEXT, pref TEXT,
  complete BOOLEAN NOT NULL DEFAULT false, banned BOOLEAN NOT NULL DEFAULT false, created BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS photos(
  id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT UNIQUE NOT NULL, pos INT NOT NULL, data BYTEA NOT NULL);
CREATE INDEX IF NOT EXISTS ix_photos_user ON photos(user_id, pos);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS swipes(
  from_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  liked BOOLEAN NOT NULL, t BIGINT NOT NULL, PRIMARY KEY(from_id, to_id));
CREATE TABLE IF NOT EXISTS matches(
  id BIGSERIAL PRIMARY KEY, a BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  t BIGINT NOT NULL, ended BOOLEAN NOT NULL DEFAULT false, UNIQUE(a, b));
CREATE TABLE IF NOT EXISTS messages(
  id BIGSERIAL PRIMARY KEY, match_id BIGINT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  sender BIGINT NOT NULL, body TEXT NOT NULL, t BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_msg ON messages(match_id, id);
CREATE TABLE IF NOT EXISTS blocks(a BIGINT NOT NULL, b BIGINT NOT NULL, PRIMARY KEY(a, b));
CREATE TABLE IF NOT EXISTS reports(
  id BIGSERIAL PRIMARY KEY, reporter BIGINT NOT NULL, target BIGINT NOT NULL, reason TEXT, t BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS rate(k TEXT PRIMARY KEY, n INT NOT NULL, reset BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_sessions(token TEXT PRIMARY KEY, expires BIGINT NOT NULL);
`;

let readyP = null;
function ready() {
  if (!readyP) {
    readyP = (async () => {
      const c = await need().connect();
      try {
        await c.query('SELECT pg_advisory_lock(727274)'); // serialise concurrent cold starts
        await c.query(SCHEMA);
      } finally {
        try { await c.query('SELECT pg_advisory_unlock(727274)'); } catch (_) { /* ignore */ }
        c.release();
      }
    })().catch(e => { readyP = null; throw e; });
  }
  return readyP;
}

module.exports = { pool, db, tx, ready };
