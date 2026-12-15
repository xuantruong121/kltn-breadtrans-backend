/**
 * Browser check of the admin audit-log page on the disposable harness only
 * (frontend :3100 over backend :3101), owner 2026-12-15:
 * - the sidebar lists "Nhật ký quản trị" and the page opens;
 * - rows show a created user (201) and a refused request (400) of the admin;
 * - the detail shows the body with the password hidden, never in clear;
 * - a filter that matches nothing shows the empty message;
 * - a learner does not get the page.
 * The harness frontend must run with NEXT_PUBLIC_API_URL=/api and
 * API_ORIGIN=http://localhost:3101 (see finalization-harness.sh notes).
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';

const WEB = process.env.QA_WEB ?? 'http://localhost:3100';
const SHOTS = 'D:\\Study\\KLTN\\anh-chup\\2026-12-15-admin-audit-log';

async function login(page: Page, email: string, password: string) {
  await page.goto(`${WEB}/login`, { waitUntil: 'networkidle' });
  if (
    !(await page
      .locator('#emailInput')
      .isVisible()
      .catch(() => false))
  ) {
    await page.getByRole('button', { name: /email/i }).first().click();
  }
  await page.waitForSelector('#emailInput', { timeout: 30_000 });
  await page.fill('#emailInput', email);
  await page.fill('#passwordInput', password);
  await page.click('#submitBtn');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), {
    timeout: 60_000,
  });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const admin = await newAdmin('audit-ui');
  const learner = await newStudent('audit-ui-learner');
  const secret = `Abcdef1!${randomUUID().slice(0, 6)}`;

  await call('POST', '/admin/users', admin.token, {
    email: `audit-ui-new-${randomUUID().slice(0, 6)}@harness.local`,
    password: secret,
    role: 'ADMIN',
    fullName: 'Audit UI New',
  });
  await call('POST', '/admin/users', admin.token, {
    email: 'not-an-email',
    password: 'x',
    role: 'ADMIN',
    fullName: 'x',
  });
  await call('GET', '/admin/users?role=STUDENT', admin.token);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 800 },
  });
  const page = await context.newPage();

  await login(page, admin.email, admin.password);
  await page.goto(`${WEB}/admin/audit-log`, { waitUntil: 'domcontentloaded' });
  await page
    .getByRole('heading', { name: 'Nhật ký quản trị' })
    .waitFor({ timeout: 90_000 });
  check('the page opens with its heading', true);

  await page.getByText('Tạo người dùng').first().waitFor({ timeout: 30_000 });
  const sidebar = await page
    .getByRole('link', { name: 'Nhật ký quản trị' })
    .count();
  check('the sidebar lists the page', sidebar >= 1, `links=${sidebar}`);

  const body = await page.locator('table').innerText();
  check('the created user is listed', body.includes('Tạo người dùng'));
  check('the 201 result is listed', /\b201\b/.test(body));
  check('the refused request (400) is listed', /\b400\b/.test(body));
  check(
    'the learner list read is listed',
    body.includes('Xem danh sách người dùng'),
  );
  check('the admin email is shown', body.includes(admin.email));
  check(
    'the password is not in the table',
    !(await page.content()).includes(secret),
  );
  await page.screenshot({ path: `${SHOTS}\\01-list.png`, fullPage: true });

  await page.getByRole('button', { name: 'Chi tiết' }).first().click();
  await page.getByText('Nội dung gửi lên').first().waitFor();
  const html = await page.content();
  check('the detail shows the password hidden', html.includes('[redacted]'));
  check('the password is not in the page', !html.includes(secret));
  await page.screenshot({ path: `${SHOTS}\\02-detail.png`, fullPage: true });

  await page.locator('select').selectOption('DELETE');
  await page.getByRole('button', { name: 'Lọc', exact: true }).click();
  await page
    .getByText('Chưa có thao tác nào khớp bộ lọc.')
    .waitFor({ timeout: 15_000 });
  check('a filter with no match shows the empty message', true);
  await page.screenshot({ path: `${SHOTS}\\03-empty-filter.png` });

  await page.getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await page.getByText('Tạo người dùng').first().waitFor({ timeout: 15_000 });
  check('clearing the filter brings the rows back', true);

  const other = await browser.newContext({
    viewport: { width: 1366, height: 800 },
  });
  const learnerPage = await other.newPage();
  await login(learnerPage, learner.email, learner.password);
  await learnerPage.goto(`${WEB}/admin/audit-log`, {
    waitUntil: 'domcontentloaded',
  });
  await learnerPage.waitForTimeout(4000);
  const shown = await learnerPage
    .getByRole('heading', { name: 'Nhật ký quản trị' })
    .isVisible()
    .catch(() => false);
  check('a learner does not get the page', !shown, learnerPage.url());
  await learnerPage.screenshot({ path: `${SHOTS}\\04-learner.png` });

  await browser.close();
  console.log(`\nFailures: ${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
