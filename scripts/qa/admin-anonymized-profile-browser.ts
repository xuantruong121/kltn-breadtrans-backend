/**
 * Admin profile page of an anonymized account, on the disposable harness only
 * (frontend :3100 over backend :3101), owner 2026-12-15.
 *
 * The shell user an account purge leaves behind (orders, payments and the
 * ledger move to it) used to open as a learner profile titled with its fake
 * deleted-<id>@deleted.invalid e-mail, role "Học viên" and the purge date as
 * join date. Checks:
 * - the tracking API tells anonymizedAt for the shell and null for a learner;
 * - the shell page says "Tài khoản đã xoá" with its internal id, and shows
 *   neither the fake e-mail, nor the learner profile header, nor learning cards;
 * - a normal learner still opens the full profile.
 *
 * Usage (QA backend started with AUTH_COOKIE_PATH=/auth, frontend with
 * NEXT_PUBLIC_API_URL=http://localhost:3101): npx ts-node --transpile-only
 * scripts/qa/admin-anonymized-profile-browser.ts
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';
import { harnessExec } from './harness-db';

const WEB = process.env.QA_WEB ?? 'http://localhost:3100';
const SHOTS = 'D:\\Study\\KLTN\\anh-chup\\2026-12-15-admin-ho-so-an-danh';

async function login(page: Page, email: string, password: string) {
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  await page.click('button[aria-controls="email-login-panel"]');
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('#email-login-panel button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), {
    timeout: 60_000,
  });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const admin = await newAdmin('anon-profile');
  const learner = await newStudent('anon-profile-learner');
  const shellEmail = `deleted-31-${Date.now()}-${randomUUID().slice(0, 4)}@deleted.invalid`;
  const rows = harnessExec(
    `insert into "User" (email, "anonymizedAt", "updatedAt") values ('${shellEmail}', now(), now()) returning id`,
  ) as string[][];
  const shellId = Number(rows[0]?.[0]);
  check('the shell fixture exists', Number.isInteger(shellId) && shellId > 0, String(rows[0]));

  const shellApi = await call(
    'GET',
    `/admin/users/${shellId}/learning-tracking`,
    admin.token,
  );
  check(
    'the tracking API tells anonymizedAt for the shell',
    shellApi.status === 200 && !!shellApi.data?.learner?.anonymizedAt,
    JSON.stringify(shellApi.data?.learner),
  );
  const learnerRow = (
    harnessExec(
      `select id from "User" where email = '${learner.email}'`,
    ) as string[][]
  )[0];
  const learnerId = Number(learnerRow?.[0]);
  const learnerApi = await call(
    'GET',
    `/admin/users/${learnerId}/learning-tracking`,
    admin.token,
  );
  check(
    'the tracking API tells null for a learner',
    learnerApi.status === 200 && learnerApi.data?.learner?.anonymizedAt === null,
    JSON.stringify(learnerApi.data?.learner?.anonymizedAt),
  );

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await login(page, admin.email, admin.password);

  await page.goto(`${WEB}/admin/users/${shellId}`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Tài khoản đã xoá' }).waitFor({
    timeout: 30_000,
  });
  const body = (await page.locator('main, body').first().innerText()) ?? '';
  check('the shell page says it is a deleted account', body.includes('Tài khoản đã xoá'));
  check('it shows the internal id', body.includes(`Mã nội bộ #${shellId}`), body.slice(0, 120));
  check('it does not show the fake e-mail', !body.includes('deleted.invalid'));
  check('it does not show the learner profile header', !body.includes('Hồ sơ học viên'));
  check('it shows no learning card', !body.includes('Tổng quan học tập'));
  await page.screenshot({ path: `${SHOTS}\\ho-so-an-danh.png` });

  await page.goto(`${WEB}/admin/users/${learnerId}`, { waitUntil: 'networkidle' });
  await page.getByText('Hồ sơ học viên').first().waitFor({ timeout: 30_000 });
  const learnerBody = await page.locator('body').innerText();
  check('a normal learner still opens the full profile', learnerBody.includes('Tổng quan học tập'));
  check('and shows the learner e-mail', learnerBody.includes(learner.email));
  await page.screenshot({ path: `${SHOTS}\\ho-so-hoc-vien-thuong.png` });

  await browser.close();
  console.log(`\nADMIN_ANON_PROFILE_FAILURES=${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

main().catch((error) => {
  console.error('ERROR', error);
  process.exit(2);
});
