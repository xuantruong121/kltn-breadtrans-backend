/**
 * The open pet panel on the disposable harness (owner 2026-11-29): the yellow
 * "… · Nhiệm vụ hôm nay" box repeated the white "NHIỆM VỤ HÔM NAY" card below
 * it. The quest line now lives only in the speech bubble; the panel keeps the
 * white card, the hunger line, the streak reminder and the thank-you after a
 * feed (which is a spoken line, not a toast).
 *
 * GET /gamification/dashboard/today is answered with the real response but
 * with one quest marked done, so the pet has a quest line to say; nothing is
 * written. Feeding is real, on the harness database only.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/pet-panel-quest-duplicate-browser.ts
 */
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';

import { call, check, failureCount } from './harness-api';
import { FE, studentPage } from './harness-browser';
import { harnessExec, harnessQuery } from './harness-db';

const SHOTS =
  process.env.SHOTS ?? 'D:\\Study\\KLTN\\anh-chup\\2026-11-29-pet-exp-bang-pet';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const fund = (u: number, amount: number) =>
  harnessExec(
    `insert into "UserStats" ("userId","totalBanhRan") values (${u}, ${amount}) on conflict ("userId") do update set "totalBanhRan" = ${amount}`,
  );
const starve = (u: number, satiety: number) =>
  harnessExec(
    `update "UserPet" set roster = (select jsonb_object_agg(k, case when jsonb_typeof(v) = 'object' and v ? 'satiety' then v || jsonb_build_object('satiety', ${satiety}, 'stateUpdatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) else v end) from jsonb_each(roster::jsonb) as e(k, v)) where "userId" = ${u}`,
  );
void harnessQuery;

const petButton = (p: Page) =>
  p.locator('button[aria-label^="Thú ảo đồng hành"]');
const bubble = (p: Page) => p.locator('[role="dialog"][aria-live="polite"]');
const panelNudge = (p: Page, kind: string) =>
  p.locator(`section[data-pet-nudge="${kind}"]`);
/** The white card's own label, exact so the yellow box header does not match. */
const whiteCard = (p: Page) => p.getByText('Nhiệm vụ hôm nay', { exact: true });

async function open(page: Page, path: string) {
  await page.goto(`${FE}${path}`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await sleep(3000);
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const { browser, page, account, issues } = await studentPage(
    'pet-panel',
    1366,
  );
  await call('GET', '/gamification/pet', account.token);
  fund(account.userId, 200);
  // A new pet is full (80+) and cannot be fed; 60 is NORMAL, so no hunger line either.
  starve(account.userId, 60);

  // The real "today", with one quest marked done.
  const realToday = await call(
    'GET',
    '/gamification/dashboard/today',
    account.token,
  );
  const today = JSON.parse(JSON.stringify(realToday.data));
  check(
    'the harness learner has daily quests',
    Array.isArray(today?.quests) && today.quests.length >= 2,
    `${realToday.status}, ${today?.quests?.length} quests`,
  );
  today.quests[0].isCompleted = true;
  await page.route('**/gamification/dashboard/today', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 200,
        message: 'Success',
        data: today,
      }),
    }),
  );

  // 1. The bubble outside says the quest line.
  await open(page, '/listening');
  const bubbleShown = await bubble(page)
    .first()
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  const bubbleText = bubbleShown ? await bubble(page).first().innerText() : '';
  check(
    'the bubble outside speaks the quest line',
    bubbleShown && /nhiệm vụ hôm nay/i.test(bubbleText),
    bubbleText.replace(/\s+/g, ' '),
  );
  await page.screenshot({ path: `${SHOTS}/1-bong-bong-nhiem-vu.png` });

  // 2. The open panel has the white card and no yellow quest box.
  await petButton(page).click();
  await sleep(1200);
  check(
    'the panel opens',
    (await page.getByText('Tiến trình cấp').count()) > 0,
  );
  check(
    'the yellow quest box is not in the panel',
    (await panelNudge(page, 'QUESTS').count()) === 0,
  );
  check(
    'the white "Nhiệm vụ hôm nay" card is still there',
    (await whiteCard(page).count()) === 1,
  );
  check(
    'no other yellow box either, with nothing to say',
    (await page.locator('section[data-pet-nudge]').count()) === 0,
  );
  await page.screenshot({ path: `${SHOTS}/2-bang-pet-khong-o-vang.png` });

  // 3. Feed from the panel: the pet thanks the learner, no toast, +5 EXP.
  const before = (await call('GET', '/gamification/pet', account.token)).data;
  await page.locator('button[aria-label^="Cho thú ảo ăn"]').click();
  await sleep(2500);
  const fedBox = panelNudge(page, 'FED');
  check(
    'after a feed the panel shows the pet thanking the learner',
    (await fedBox.count()) === 1,
  );
  const fedText = (await fedBox.count()) ? await fedBox.innerText() : '';
  check(
    'the thank-you says "Cảm ơn"',
    /Cảm ơn/.test(fedText),
    fedText.replace(/\s+/g, ' '),
  );
  check(
    'the thank-you box carries no link or button (the next quest and the feed button are already in the panel)',
    (await fedBox.getByRole('link').count()) === 0 &&
      (await fedBox.getByRole('button').count()) === 0,
  );
  const toastText = await page
    .locator('[role="status"], .go3958317564')
    .allInnerTexts();
  check(
    'no "đã cho ăn" toast',
    !/đã cho (thú ảo )?ăn/i.test(
      toastText.join(' ') + (await page.locator('body').innerText()),
    ),
  );
  check(
    'the quest box still does not come back after a feed',
    (await panelNudge(page, 'QUESTS').count()) === 0,
  );
  await page.screenshot({ path: `${SHOTS}/3-loi-cam-on-sau-khi-cho-an.png` });
  const after = (await call('GET', '/gamification/pet', account.token)).data;
  check(
    'feeding gave +5 EXP',
    Number(after.exp) - Number(before.exp) === 5,
    `${before.exp} -> ${after.exp}`,
  );

  // 4. Close the panel: the bubble carries the thank-you.
  await page
    .getByRole('button', { name: 'Đóng bảng thông tin thú ảo' })
    .first()
    .click();
  await sleep(1000);
  const bubbleAfter = (await bubble(page).count())
    ? await bubble(page).first().innerText()
    : '';
  check(
    'with the panel closed the bubble holds the thank-you',
    /Cảm ơn/.test(bubbleAfter),
    bubbleAfter.replace(/\s+/g, ' '),
  );

  // 5. A hungry pet is still said in the panel.
  starve(account.userId, 30);
  await open(page, '/listening');
  await petButton(page).click();
  await sleep(1200);
  check(
    'a hungry pet is said in the panel',
    (await panelNudge(page, 'HUNGRY').count()) === 1,
  );
  check(
    'and the quest box is still absent',
    (await panelNudge(page, 'QUESTS').count()) === 0,
  );
  await page.screenshot({ path: `${SHOTS}/4-pet-doi-trong-bang.png` });
  await browser.close();

  // 6. A phone: the same panel, no yellow quest box, nothing sideways.
  const phone = await studentPage('pet-panel-phone', 390);
  await call('GET', '/gamification/pet', phone.account.token);
  const phoneToday = JSON.parse(JSON.stringify(today));
  await phone.page.route('**/gamification/dashboard/today', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 200,
        message: 'Success',
        data: phoneToday,
      }),
    }),
  );
  await open(phone.page, '/listening');
  await petButton(phone.page).click();
  await sleep(1200);
  check(
    '390px: no yellow quest box in the panel',
    (await panelNudge(phone.page, 'QUESTS').count()) === 0,
  );
  check(
    '390px: the white card is there',
    (await whiteCard(phone.page).count()) === 1,
  );
  check(
    '390px: no sideways scroll',
    await phone.page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await phone.page.screenshot({ path: `${SHOTS}/5-dien-thoai-390.png` });
  const pageErrors = [...issues, ...phone.issues].filter((i) =>
    i.startsWith('pageerror'),
  );
  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await phone.browser.close();

  console.log(`PET_PANEL_BROWSER_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

void main();
