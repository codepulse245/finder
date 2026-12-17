// Daily cleanup of expired chats on Netlify (scheduled function).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

export default async () => {
  const app = require('../../src/app');
  const { ready } = require('../../src/db');
  await ready();
  await app.locals.expire(true);
  return new Response('ok');
};
export const config = { schedule: '@daily' };
