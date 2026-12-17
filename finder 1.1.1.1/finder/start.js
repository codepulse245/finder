'use strict';
// Long-running server for local use, Docker, Render, Railway, VPS. (Vercel uses api/index.js instead.)
const app = require('./src/app');
const { pool } = require('./src/db');
const PORT = +process.env.PORT || 3000;
const srv = app.listen(PORT, () => console.log(`Finder listening on :${PORT}`));
setInterval(() => app.locals.expire().catch(e => console.error(e.message)), 60e3).unref();
const stop = () => { srv.close(() => { (pool ? pool.end() : Promise.resolve()).finally(() => process.exit(0)); }); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
