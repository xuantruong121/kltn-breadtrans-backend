/**
 * /admin/promo-codes: edit and delete in a browser, on the disposable harness
 * (FE :3100, BE :3101, database promo_edit_qa, a clone of kltn_db).
 *
 * Checks which buttons each row offers, the edit form (read-only code, locked
 * discount and plan once the code is on a purchase, the limit's minimum), the
 * delete dialog, and the server's 409 sentence when a code is bought between
 * the page loading and the click on "Xoá".
 *
 * Usage: HARNESS_DB=promo_edit_qa SHOTS=<dir> npx ts-node --transpile-only scripts/qa/promo-edit-delete-browser.ts
 */
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';

import { call, check, failureCount, newAdmin, newStudent } from './harness-api';
import { FE } from './harness-browser';
import { harnessExec, harnessQuery } from './harness-db';

const SHOTS =
  process.env.SHOTS ??
  'D:\\Study\\KLTN\\anh-chup\\2026-11-29-sua-xoa-ma-giam-gia';
const PREFIX = `QAUI${Date.now().toString(36).toUpperCase()}`;

const versionId = () =>
  Number(
    harnessQuery(
      `select pv.id from "PlanVersion" pv join "Plan" p on p.id = pv."planId" where p.code = 'PLUS' and pv."isCurrent" order by pv.id desc limit 1`,
    )[0][0],
  );

async function buy(code: string, label: string) {
  const buyer = await newStudent(label);
  const login = await call('POST', '/auth/login', undefined, {
    email: buyer.email,
    password: buyer.password,
  });
  const token = login.data.accessToken ?? login.data.access_token;
  return call('POST', '/plan-purchases', token, {
    planVersionId: versionId(),
    promoCode: code,
    idempotencyKey: `${code}-${label}-${Date.now()}`,
  });
}

const row = (page: Page, code: string) =>
  page.locator('tbody tr', { hasText: code });
const buttons = async (page: Page, code: string) =>
  (await row(page, code).getByRole('button').allInnerTexts()).map((t) =>
    t.trim(),
  );

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const admin = await newAdmin('promo-ui');
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));

  await page.goto(`${FE}/login`, {
    waitUntil: 'networkidle',
    timeout: 180_000,
  });
  await page.click('button[aria-controls="email-login-panel"]');
  await page.fill('input[name="email"]', admin.email);
  await page.fill('input[name="password"]', admin.password);
  await page.click('#email-login-panel button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), {
    timeout: 60_000,
    waitUntil: 'commit',
  });
  await page.goto(`${FE}/admin/promo-codes`, {
    waitUntil: 'networkidle',
    timeout: 180_000,
  });
  await page
    .getByRole('heading', { name: 'Tạo mã mới' })
    .waitFor({ timeout: 120_000 })
    .catch(async (error) => {
      console.log('URL', page.url());
      console.log((await page.locator('body').innerText()).slice(0, 400));
      await page.screenshot({ path: `${SHOTS}/debug-load.png` });
      throw error;
    });

  // 1. A fresh code: Sửa, Tắt and Xoá.
  await page.getByLabel('Mã', { exact: true }).fill(`${PREFIX}A`);
  await page.getByLabel('Giảm (%)').fill('20');
  await page.getByRole('button', { name: 'Tạo mã', exact: true }).click();
  await row(page, `${PREFIX}A`).waitFor({ timeout: 30_000 });
  check(
    'a fresh code offers Sửa, Tắt and Xoá',
    (await buttons(page, `${PREFIX}A`)).join('|') === 'Sửa|Tắt|Xoá',
    (await buttons(page, `${PREFIX}A`)).join('|'),
  );
  const lastButton = await row(page, `${PREFIX}A`)
    .getByRole('button', { name: 'Xoá' })
    .boundingBox();
  check(
    '1366px: the Xoá button is fully inside the window, no sideways scroll needed',
    lastButton !== null && lastButton.x + lastButton.width <= 1366,
    lastButton
      ? `right=${Math.round(lastButton.x + lastButton.width)}`
      : 'none',
  );
  await page.screenshot({ path: `${SHOTS}/1-danh-sach-ma-moi.png` });

  // 2. Edit it in place.
  await row(page, `${PREFIX}A`).getByRole('button', { name: 'Sửa' }).click();
  await page
    .getByRole('heading', { name: `Sửa mã ${PREFIX}A` })
    .waitFor({ timeout: 10_000 });
  const codeInput = page.getByLabel('Mã', { exact: true });
  check(
    'edit: the code box is read-only',
    await codeInput.evaluate((el: HTMLInputElement) => el.readOnly),
  );
  check(
    'edit: discount and plan stay editable on an unused code',
    !(await page
      .getByLabel('Giảm (%)')
      .evaluate((el: HTMLInputElement) => el.readOnly)) &&
      !(await page.getByLabel('Gói áp dụng').isDisabled()),
  );
  check(
    'edit: the form says "Lưu thay đổi" and offers "Huỷ"',
    (await page.getByRole('button', { name: 'Lưu thay đổi' }).count()) === 1 &&
      (await page.getByRole('button', { name: 'Huỷ', exact: true }).count()) ===
        1,
  );
  await page.screenshot({ path: `${SHOTS}/2-sua-ma-chua-dung.png` });
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await page
    .getByText('Chưa có thay đổi nào.')
    .waitFor({ timeout: 10_000 })
    .then(() =>
      check('saving with no change says "Chưa có thay đổi nào."', true),
    )
    .catch(() =>
      check('saving with no change says "Chưa có thay đổi nào."', false),
    );
  await page.getByLabel('Giảm (%)').fill('35');
  await page.getByLabel('Mô tả').fill('Đợt thử');
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await row(page, `${PREFIX}A`).getByText('35%').waitFor({ timeout: 15_000 });
  check(
    'edit: the row shows 35% and the new description',
    (await row(page, `${PREFIX}A`).innerText()).includes('Đợt thử'),
  );
  check(
    'edit: the form went back to "Tạo mã mới"',
    (await page.getByRole('heading', { name: 'Tạo mã mới' }).count()) === 1,
  );

  // 3. A code that is on a purchase: locked terms, minimum limit, no Xoá.
  await page.getByLabel('Mã', { exact: true }).fill(`${PREFIX}B`);
  await page.getByLabel('Lượt tối đa').fill('10');
  await page.getByRole('button', { name: 'Tạo mã', exact: true }).click();
  await row(page, `${PREFIX}B`).waitFor({ timeout: 30_000 });
  const bought = [
    await buy(`${PREFIX}B`, 'ui-b1'),
    await buy(`${PREFIX}B`, 'ui-b2'),
  ];
  check(
    'two learners hold the code in open payments',
    bought.every((b) => b.status === 201),
    bought.map((b) => b.status).join(','),
  );
  await page.reload({ waitUntil: 'networkidle' });
  await row(page, `${PREFIX}B`).waitFor({ timeout: 30_000 });
  check(
    'a used code offers Sửa and Tắt, no Xoá',
    (await buttons(page, `${PREFIX}B`)).join('|') === 'Sửa|Tắt',
    (await buttons(page, `${PREFIX}B`)).join('|'),
  );
  await row(page, `${PREFIX}B`).getByRole('button', { name: 'Sửa' }).click();
  await page.getByRole('heading', { name: `Sửa mã ${PREFIX}B` }).waitFor();
  check(
    'used code: discount is read-only and plan is disabled',
    (await page
      .getByLabel('Giảm (%)')
      .evaluate((el: HTMLInputElement) => el.readOnly)) &&
      (await page.getByLabel('Gói áp dụng').isDisabled()),
  );
  check(
    'used code: the form explains the lock',
    (await page
      .getByText('Mã đã có lượt mua nên không đổi mức giảm và gói.')
      .count()) === 1,
  );
  check(
    'used code: the form names the minimum limit (2)',
    (await page.getByText(/Lượt tối đa không thấp hơn 2/).count()) === 1,
  );
  await page.screenshot({ path: `${SHOTS}/3-sua-ma-da-co-don.png` });
  await page.getByLabel('Lượt tối đa').fill('1');
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  check(
    'a limit below the minimum is refused before any request',
    (await page.locator('form p[role="alert"]').innerText()).includes(
      'không thể thấp hơn 2',
    ),
  );
  await page.getByLabel('Lượt tối đa').fill('2');
  await page.getByLabel('Mô tả').fill('Gia hạn');
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await row(page, `${PREFIX}B`)
    .getByText('Gia hạn')
    .waitFor({ timeout: 15_000 });
  check('a limit equal to the minimum saves', true);

  // 4. Delete dialog, then the server's 409 when the code gets bought first.
  await page.getByLabel('Mã', { exact: true }).fill(`${PREFIX}C`);
  await page.getByRole('button', { name: 'Tạo mã', exact: true }).click();
  await row(page, `${PREFIX}C`).waitFor({ timeout: 30_000 });
  await row(page, `${PREFIX}C`).getByRole('button', { name: 'Xoá' }).click();
  await page.getByText(`Xoá mã ${PREFIX}C?`).waitFor({ timeout: 10_000 });
  check(
    'delete dialog says the code is unused and cannot be restored',
    (await page
      .getByText('Mã chưa ai dùng nên xoá hẳn, không khôi phục được.')
      .count()) === 1,
  );
  await page.screenshot({ path: `${SHOTS}/4-hop-xac-nhan-xoa.png` });
  await page.getByRole('button', { name: 'Huỷ', exact: true }).click();
  check('cancel keeps the row', (await row(page, `${PREFIX}C`).count()) === 1);

  // Bought between the page loading and the click: the server refuses.
  const late = await buy(`${PREFIX}C`, 'ui-late');
  check('the code was bought behind the page', late.status === 201);
  await row(page, `${PREFIX}C`).getByRole('button', { name: 'Xoá' }).click();
  await page.getByRole('button', { name: 'Xoá', exact: true }).last().click();
  await page
    .getByText('Mã đã có lượt mua nên không xoá được.')
    .waitFor({ timeout: 15_000 })
    .then(() => check('the server 409 sentence shows in a toast', true))
    .catch(() => check('the server 409 sentence shows in a toast', false));
  await page.screenshot({ path: `${SHOTS}/5-loi-409-khi-xoa.png` });
  check('...and the row stays', (await row(page, `${PREFIX}C`).count()) === 1);

  // 5. A code nobody used goes.
  await page.reload({ waitUntil: 'networkidle' });
  await row(page, `${PREFIX}A`).waitFor();
  await row(page, `${PREFIX}A`).getByRole('button', { name: 'Xoá' }).click();
  await page.getByRole('button', { name: 'Xoá', exact: true }).last().click();
  await row(page, `${PREFIX}A`).waitFor({ state: 'detached', timeout: 15_000 });
  check('an unused code is deleted and its row goes', true);

  // 6. Win-back rows keep Tắt/Bật only.
  await page.getByRole('button', { name: 'Kéo quay lại' }).click();
  await page.waitForTimeout(1500);
  const wb = page.locator('tbody tr');
  const wbCount = await wb.count();
  let wbOk = true;
  for (let i = 0; i < Math.min(wbCount, 5); i += 1) {
    const names = (await wb.nth(i).getByRole('button').allInnerTexts()).map(
      (t) => t.trim(),
    );
    if (names.length && !(names.length === 1 && /^(Tắt|Bật)$/.test(names[0])))
      wbOk = false;
  }
  check('win-back rows offer only Tắt/Bật', wbOk, `${wbCount} rows`);
  await page.screenshot({ path: `${SHOTS}/6-keo-quay-lai.png` });

  // 7. Phone width.
  await page.getByRole('button', { name: 'Do admin tạo' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await row(page, `${PREFIX}B`).getByRole('button', { name: 'Sửa' }).click();
  await page.getByRole('heading', { name: `Sửa mã ${PREFIX}B` }).waitFor();
  check(
    '390px: no horizontal page scroll in edit mode',
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await page.screenshot({ path: `${SHOTS}/7-dien-thoai-390.png` });

  check('no page errors', errors.length === 0, errors.join(' | '));

  // Clean up what this run made.
  const ids = harnessQuery(
    `select id from "PromoCode" where code like '${PREFIX}%'`,
  ).map((r) => r[0]);
  if (ids.length) {
    const list = ids.join(',');
    const purchases = `select id from "PlanPurchase" where "promoCodeId" in (${list})`;
    harnessExec(
      `delete from "PayOSPaymentIntent" where "planPaymentId" in (select id from "PlanPayment" where "planPurchaseId" in (${purchases}))`,
    );
    harnessExec(
      `delete from "PlanPayment" where "planPurchaseId" in (${purchases})`,
    );
    harnessExec(`delete from "PlanPurchase" where "promoCodeId" in (${list})`);
    harnessExec(`delete from "PromoCode" where id in (${list})`);
  }
  await browser.close();
  console.log(`PROMO_EDIT_DELETE_BROWSER_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

void main();
