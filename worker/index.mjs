import { Hono } from 'hono';

const app = new Hono();
const backend = 'https://smartpdf.phongdang.io.vn';

function sendToBackend(c) {
  const source = new URL(c.req.url);
  const upstream = new URL(backend);
  upstream.pathname = source.pathname;
  upstream.search = source.search;
  return fetch(new Request(upstream, c.req.raw), { redirect: 'manual' });
}

app.get('/_health', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ ok: true, service: 'ocr-pdf-frontend', runtime: 'cloudflare-workers' });
});

app.get('/api/auth/check', sendToBackend);
app.on('POST', ['/api/auth/login', '/api/auth/logout'], (c) => {
  const origin = c.req.header('Origin');
  if (origin && origin !== new URL(c.req.url).origin) {
    return c.json({ error: 'forbidden_origin' }, 403);
  }
  return sendToBackend(c);
});
app.on('GET', ['/api/health', '/api/quota/status', '/api/jobs', '/api/jobs/:job', '/api/download/:job', '/api/thumbnail/:job/:page', '/ws/:job'], sendToBackend);
app.on('POST', ['/api/upload', '/api/ocr/:job'], sendToBackend);
app.delete('/api/jobs/:job', sendToBackend);
app.on('ALL', ['/api', '/api/*', '/ws', '/ws/*'], (c) => c.json({ error: 'not_found' }, 404));

// Cloudflare serves matching static assets before invoking this fallback.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
