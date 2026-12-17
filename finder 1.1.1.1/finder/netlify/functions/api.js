// Netlify entrypoint: /api/* is redirected here (see netlify.toml).
const serverless = require('serverless-http');
const app = require('../../src/app');
const run = serverless(app, { binary: ['image/*'] }); // photos are returned as binary

exports.handler = (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false; // do not wait for pooled DB connections
  event.path = event.path.replace(/^\/\.netlify\/functions\/api/, '/api');
  return run(event, context);
};
