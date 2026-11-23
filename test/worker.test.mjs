import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.mjs';

const origin = 'https://ocr.phongdang.io.vn';

test('the edge health endpoint and unknown API routes are handled locally', async () => {
  const edge = await worker.request(origin + '/_health');
  assert.equal((await edge.json()).service, 'ocr-pdf-frontend');

  const missing = await worker.request(origin + '/api/admin');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'not_found' });
});

test('OCR forwards allowed methods, paths and query parameters to the fixed backend', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok' }));
  const result = await worker.request(origin + '/api/ocr/test-job?pages=1', {
    method: 'POST',
    headers: { 'X-Device-Id': 'synthetic-test-device' },
  });

  assert.equal(result.status, 200);
  assert.equal(fetch.mock.callCount(), 1);
  const [request, options] = fetch.mock.calls[0].arguments;
  assert.equal(request.url, 'https://smartpdf.phongdang.io.vn/api/ocr/test-job?pages=1');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.get('X-Device-Id'), 'synthetic-test-device');
  assert.equal(options.redirect, 'manual');
});

test('session requests forward cookies and reject login from another origin', async (t) => {
  const cookie = 'session=synthetic; Path=/; Secure; HttpOnly';
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    return Response.json({ status: 'ok' }, { headers: { 'Set-Cookie': cookie } });
  });
  const blocked = await worker.request(origin + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: 'https://unrelated.example' },
  });
  assert.equal(blocked.status, 403);
  assert.equal(fetch.mock.callCount(), 0);

  const login = await worker.request(origin + '/api/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'synthetic', password: 'synthetic' }),
  });
  assert.equal(login.headers.get('Set-Cookie'), cookie);
  const [loginRequest] = fetch.mock.calls[0].arguments;
  assert.equal(loginRequest.url, 'https://smartpdf.phongdang.io.vn/api/auth/login');
  assert.equal((await loginRequest.json()).username, 'synthetic');

  await worker.request(origin + '/api/auth/check', { headers: { Cookie: 'session=synthetic' } });
  const [checkRequest] = fetch.mock.calls[1].arguments;
  assert.equal(checkRequest.headers.get('Cookie'), 'session=synthetic');
});
