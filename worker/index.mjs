import { Hono } from 'hono';

const app = new Hono();

app.get('/_health', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ ok: true, service: 'ocr-pdf-frontend', runtime: 'cloudflare-workers' });
});

// Cloudflare serves matching static assets before invoking this fallback.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
