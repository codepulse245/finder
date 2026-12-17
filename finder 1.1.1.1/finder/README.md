# Finder

Swipe-based dating app for real people only. No bots, no demo profiles, no AI matchmaking.
When nobody is available to show, the deck says "No matches found".

- Email and password accounts, 18+ confirmation, date of birth checked on the server
- Profile with up to 3 photos, hobbies and what you are looking for
- Swipe deck: like or pass. A match exists only when two real people like each other
- Private chat per match: 100 messages max, deleted 72 hours after the match
- Unmatch and report (reported users are hidden from the reporter)
- Admin dashboard at `/#admin`: couples count, active and ended chats, reports, ban

Stack: Node 20+, Express, Postgres. Photos are stored in Postgres. One codebase runs on
Vercel or Netlify (serverless) or on any normal server (Docker, Render, Railway, VPS).

## Deploy on Netlify (free)

1. **Database.** Create a free Postgres database at neon.tech and copy the connection string
   (it ends in `?sslmode=require`).
2. **GitHub.** Push this folder to a GitHub repo (the Upload files button on github.com works).
3. **Import.** On app.netlify.com choose Add new site, Import an existing project, pick the repo.
   Leave the build command empty. `netlify.toml` already sets the publish folder (`public`) and
   the functions folder.
4. **Environment variables** (Site configuration, Environment variables):
   - `DATABASE_URL` the Postgres connection string
   - `ADMIN_PASSWORD` a long password for the admin dashboard
5. **Deploy.** If you added the variables after the first deploy, trigger a new deploy
   (Deploys, Trigger deploy). Open your `.netlify.app` link. Tables are created on the first request.
6. **Test with two accounts** (one woman, one man) in two different browsers.

Expired chats are removed by a daily scheduled function and whenever someone opens their matches.
The same notes about polling, photo storage and free-plan terms apply as for Vercel below.

## Deploy on Vercel (free)

1. **Create a Postgres database.** Easiest: sign up at neon.tech, create a project, and copy the
   connection string (it ends in `?sslmode=require`). Or, in Vercel, open Storage and add Neon;
   it adds `DATABASE_URL` to your project for you.
2. **Put the code on GitHub.** Create a repo and push this folder to it.
3. **Import into Vercel.** vercel.com, Add New, Project, pick the repo. Framework Preset: Other.
   Leave build and output settings empty (`vercel.json` already sets them).
4. **Add environment variables** (Project Settings, Environment Variables):
   - `DATABASE_URL` the Postgres connection string
   - `ADMIN_PASSWORD` a long random password for the admin dashboard
   - `CRON_SECRET` any long random string (used by the daily cleanup job)
5. **Deploy.** Open your `.vercel.app` URL. Tables are created automatically on the first request.
6. **Test with two accounts** (one woman, one man) in two different browsers. They like each
   other, match, and can chat.

Or with the CLI: `npm i -g vercel`, then `vercel` and `vercel --prod` in this folder.

### Vercel notes and limits
- Chat checks for new messages every 3 seconds, so each open chat makes about 20 requests a minute.
  Free plans have usage limits. If you hit them, raise the interval in `public/app.js`
  (`setInterval(..., 3000)`).
- Request bodies are limited to 4.5 MB. The app shrinks photos in the browser before upload.
- Photos live in Postgres. Neon's free plan has about 0.5 GB, roughly a few hundred users.
- Vercel's free Hobby plan is for personal, non-commercial use. Check Vercel's current terms
  before running a public service on it.
- Expired chats are also deleted whenever someone opens their matches, plus a daily cron job.

## Run locally

    npm install
    export DATABASE_URL=postgres://...     # any Postgres, for example a free Neon database
    export ADMIN_PASSWORD=choose-something
    COOKIE_SECURE=false npm start          # http://localhost:3000

Tests: `npm test`. It starts a temporary embedded Postgres, or uses `TEST_DATABASE_URL`
if you set one (use an empty throwaway database). Embedded Postgres cannot run as root.

## Self-host with Docker

    ADMIN_PASSWORD='a-long-random-password' docker compose up -d

This starts the app and Postgres. Put HTTPS in front (Caddy, nginx, Cloudflare) and remove the
`COOKIE_SECURE: "false"` line. Without HTTPS, login cookies marked Secure will not work.

## Environment variables

| Name | Default | Purpose |
|---|---|---|
| DATABASE_URL | none | Postgres connection string (required) |
| ADMIN_PASSWORD | none | Admin login. Admin is disabled if unset |
| CRON_SECRET | none | Authorises the cleanup endpoint called by Vercel Cron |
| MSG_MAX | 100 | Messages allowed per match |
| CHAT_TTL_HOURS | 72 | Hours before a chat disappears |
| COOKIE_SECURE | true in production | Secure flag on cookies |
| PG_POOL_MAX | 5 | Max Postgres connections per instance |

## Before you open it to the public

- Age is self-declared (checkbox plus date of birth). It cannot prove age or identity. For stronger
  protection against minors and fake accounts, add email verification and a CAPTCHA, or ID or
  selfie verification.
- Add photo moderation and act quickly on reports. Admin can ban from the dashboard.
- Publish a privacy policy and terms. You store personal data and photos.
- Included protections: scrypt password hashing, httpOnly session cookies, database-backed
  rate limits (login, signup, swipes, messages), CSP headers, origin checks, JPEG-only size-limited uploads.
