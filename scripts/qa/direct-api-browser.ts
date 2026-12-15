/**
 * The browser calls the API on its own origin instead of going through the
 * Next.js /api proxy (2026-12-15), on the disposable harness: web :3100, API
 * :3101 (same site, as breadtrans.com and api.breadtrans.com are).
 *
 * Why: behind the proxy the API saw Vercel's address, not the learner's, so
 * every per-IP limit was shared. Direct calls need the refresh cookie to
 * travel between the two origins, and need the CORS preflight to be cached.
 *
 * Checks: sign in with the remember box, every API call goes to :3101 and
 * none to :3100/api, the refresh cookie is HttpOnly + SameSite=Strict with
 * Path /auth, a reload renews the session from that cookie, and the CORS
 * options the production server uses answer a preflight with Max-Age 7200.
 *
 * Usage: npx ts-node --transpile-only scripts/qa/direct-api-browser.ts
 */
import cors from 'cors';
import express from 'express';
import type { Server } from 'node:http';
import { chromium } from 'playwright';

import { buildCorsOptions } from '../../src/common/http/cors';
import { check, failureCount, newStudent } from './harness-api';
import { FE } from './harness-browser';

const API = 'http://localhost:3101';

async function preflight(): Promise<void> {
  // The production CORS options on a throwaway server: a real OPTIONS answer.
  const app = express();
  app.use(
    cors(
      buildCorsOptions({
        NODE_ENV: 'production',
        CORS_ORIGIN: FE,
      }) as cors.CorsOptions,
    ),
  );
  app.get('/ping', (_req, res) => res.json({ ok: true }));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(3199, () => resolve(s));
  });
  try {
    const res = await fetch('http://localhost:3199/ping', {
      method: 'OPTIONS',
      headers: {
        Origin: FE,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization,x-requested-with',
      },
    });
    check('preflight answered 204', res.status === 204, `status ${res.status}`);
    check(
      'preflight may be reused for 7200 seconds',
      res.headers.get('access-control-max-age') === '7200',
      String(res.headers.get('access-control-max-age')),
    );
    check(
      'preflight allows the cookie (credentials) for the web origin',
      res.headers.get('access-control-allow-credentials') === 'true' &&
        res.headers.get('access-control-allow-origin') === FE,
    );
    const other = await fetch('http://localhost:3199/ping', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'GET',
      },
    });
    check(
      'an origin outside the list gets no allow header',
      !other.headers.get('access-control-allow-origin'),
    );
  } finally {
    server.close();
  }
}

async function main() {
  await preflight();

  const learner = await newStudent('direct-api');
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  const calls: { url: string; status: number }[] = [];
  // The owner's real servers (:3000, :3001) must never be reached from here.
  const strays: string[] = [];
  page.on('request', (r) => {
    if (/localhost:(3000|3001)\b/.test(r.url())) strays.push(r.url());
  });
  page.on('websocket', (w) => {
    if (/localhost:(3000|3001)\b/.test(w.url())) strays.push(w.url());
  });
  page.on('response', (r) => {
    const url = r.url();
    if (url.startsWith(API) || url.startsWith(`${FE}/api`))
      calls.push({ url, status: r.status() });
  });

  await page.goto(`${FE}/login`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await page.click('button[aria-controls="email-login-panel"]');
  await page.fill('input[name="email"]', learner.email);
  await page.fill('input[name="password"]', learner.password);
  await page.locator('#rememberMe').check();
  await page.click('#email-login-panel button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), {
    timeout: 60_000,
    waitUntil: 'commit',
  });
  await page.waitForTimeout(2500);

  check(
    'sign-in call went to the API origin',
    calls.some((c) => c.url === `${API}/auth/login` && c.status < 300),
    calls
      .map((c) => `${c.status} ${c.url.replace(API, '')}`)
      .slice(0, 4)
      .join(', '),
  );
  check(
    'no call went through the web origin /api proxy',
    calls.every((c) => !c.url.startsWith(`${FE}/api`)),
  );

  const cookie = (await context.cookies()).find((c) => c.name === 'bt_rt');
  check('the refresh cookie exists', Boolean(cookie));
  check(
    'refresh cookie: HttpOnly, SameSite=Strict, Path /auth',
    cookie?.httpOnly === true &&
      cookie?.sameSite === 'Strict' &&
      cookie?.path === '/auth',
    JSON.stringify({
      path: cookie?.path,
      sameSite: cookie?.sameSite,
      httpOnly: cookie?.httpOnly,
    }),
  );

  // A reload renews the access token from the cookie (memory is empty).
  calls.length = 0;
  await page.evaluate(() => window.sessionStorage.clear());
  await page.reload({ waitUntil: 'networkidle', timeout: 120_000 });
  await page.waitForTimeout(2500);
  const refresh = calls.find((c) => c.url === `${API}/auth/refresh`);
  check(
    'after a reload the session is renewed from the cookie',
    Boolean(refresh) && (refresh?.status ?? 500) < 300,
    refresh ? String(refresh.status) : 'no refresh call',
  );
  check(
    'the learner is still signed in after the reload',
    !new URL(page.url()).pathname.startsWith('/login'),
    page.url(),
  );

  check(
    'the page never reached the owner servers on :3000 or :3001',
    strays.length === 0,
    strays.slice(0, 2).join(', '),
  );

  await browser.close();
  const failures = failureCount();
  console.log(
    failures === 0 ? '\nDIRECT_API=PASS' : `\nDIRECT_API=FAIL (${failures})`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
