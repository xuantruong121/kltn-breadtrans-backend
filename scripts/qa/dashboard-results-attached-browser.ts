/**
 * /dashboard on the disposable harness (FE :3100, BE :3101, a clone of kltn_db),
 * owner 2026-11-29: "Kết quả học tập" is one card with the greeting (no gap
 * between them), and the cards below sit 16 px apart (24 px between the two
 * groups) instead of 32 px.
 *
 * Measures the page, then walks the results: a period locked behind a plan opens
 * the upgrade dialog and Escape closes it, a skill tile opens its detail and
 * closes it. Nothing is written except what opening the pages already does.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/dashboard-results-attached-browser.ts
 */
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';

import { check, failureCount, onboard } from './harness-api';
import { FE, studentPage } from './harness-browser';
import { harnessExec } from './harness-db';

const SHOTS =
  process.env.SHOTS ??
  'D:\\Study\\KLTN\\anh-chup\\2026-11-29-dashboard-ket-qua-dinh-khoi-chao';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const noSideScroll = (p: Page) =>
  p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function open(page: Page, path: string) {
  await page.goto(`${FE}${path}`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await sleep(3000);
}

/** The vertical boxes of the page's direct blocks, in order: [label, top, bottom]. */
const blocks = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('#dashboard');
    const out: [string, number, number][] = [];
    for (const el of Array.from(root?.children ?? [])) {
      const r = el.getBoundingClientRect();
      if (r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.position === 'fixed') continue;
      const label =
        el.getAttribute('aria-label') ??
        el.getAttribute('aria-labelledby') ??
        el.querySelector('[aria-label]')?.getAttribute('aria-label') ??
        el.tagName;
      out.push([
        label,
        Math.round(r.top + window.scrollY),
        Math.round(r.bottom + window.scrollY),
      ]);
    }
    return out;
  });

async function measure(page: Page, tag: string) {
  const list = await blocks(page);
  console.log(`${tag} blocks:`, JSON.stringify(list));
  const overview = await page.evaluate(() => {
    const hero = document.querySelector(
      'section[aria-label="Tổng quan học tập sinh viên"]',
    );
    const results = document.querySelector(
      'section[aria-label="Kết quả học tập"]',
    );
    if (!hero || !results) return null;
    const h = hero.getBoundingClientRect();
    const r = results.getBoundingClientRect();
    return {
      sameCard: hero.parentElement === results.parentElement,
      gap: Math.round(r.top - h.bottom),
      heroBottom: Math.round(h.bottom + window.scrollY),
      resultsTop: Math.round(r.top + window.scrollY),
      resultsHeight: Math.round(r.height),
    };
  });
  check(
    `${tag}: greeting and "Kết quả học tập" are in one card, no gap`,
    overview !== null && overview.sameCard && Math.abs(overview.gap) <= 1,
    JSON.stringify(overview),
  );
  // Gaps between the top-level blocks that sit one under another (modal excluded).
  const gaps: number[] = [];
  for (let i = 1; i < list.length; i++) gaps.push(list[i][1] - list[i - 1][2]);
  console.log(`${tag} gaps between blocks:`, JSON.stringify(gaps));
  check(
    `${tag}: no gap between blocks is more than 24 px`,
    gaps.length > 0 && gaps.every((g) => g >= 0 && g <= 24),
    JSON.stringify(gaps),
  );
  return { list, gaps, overview };
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const { browser, page, account, issues } = await studentPage(
    'dash-results',
    1366,
  );
  await onboard(account.token);
  // Some activity today so the totals are not all zero (harness database only).
  harnessExec(
    `insert into "StudyTime" ("userId","dayKey","skill","seconds","updatedAt") values (${account.userId}, to_char((now() at time zone 'Asia/Ho_Chi_Minh') - interval '1 minute', 'YYYY-MM-DD'), 'LISTENING', 1500, now())
     on conflict ("userId","dayKey","skill") do update set "seconds" = 1500`,
  );

  // ---- desktop
  await open(page, '/dashboard');
  const desktop = await measure(page, 'dashboard 1366');
  const heroBox = desktop.overview;
  const questsTop = await page.evaluate(() =>
    Math.round(
      (document.querySelector('#today-quests-heading')?.getBoundingClientRect()
        .top ?? -1) + window.scrollY,
    ),
  );
  check(
    'dashboard 1366: Nhiệm vụ hôm nay sits below "Kết quả học tập"',
    heroBox !== null && questsTop > heroBox.resultsTop + heroBox.resultsHeight,
    `quests=${questsTop} results=${heroBox?.resultsTop}+${heroBox?.resultsHeight}`,
  );
  // Under 260 px with the plain totals row (232 px measured); the owner then asked for
  // cards with an icon like the old design (2026-11-29), which cost 28 px: 260 measured.
  check(
    'dashboard 1366: "Kết quả học tập" stays compact (under 290 px)',
    heroBox !== null && heroBox.resultsHeight < 290,
    `height=${heroBox?.resultsHeight}`,
  );
  check(
    'dashboard 1366: the old uppercase "KẾT QUẢ HỌC TẬP" label is gone',
    (await page.getByText('KẾT QUẢ HỌC TẬP', { exact: true }).count()) === 0,
  );
  // The words total went on 2026-11-29: the Flashcard tile counts the same words.
  const totalLabels = await page
    .locator('section[aria-label="Kết quả học tập"] dl dt')
    .allInnerTexts();
  check(
    'dashboard 1366: three totals (time, questions, XP) and no words total',
    totalLabels.join('|') === 'Thời gian học|Câu đã luyện|XP nhận được',
    totalLabels.join('|'),
  );
  check(
    'dashboard 1366: the quests row to the pet is 16 px apart',
    await page.evaluate(() => {
      const section = document
        .querySelector('#today-quests-heading')
        ?.closest('section');
      if (!section || section.children.length < 2) return false;
      const a = section.children[0].getBoundingClientRect();
      const b = section.children[1].getBoundingClientRect();
      return Math.abs(b.left - a.right - 16) <= 1;
    }),
  );
  check('dashboard 1366: no sideways scroll', await noSideScroll(page));
  await page.screenshot({
    path: `${SHOTS}/1-dashboard-1366.png`,
    fullPage: true,
  });
  await page.screenshot({
    path: `${SHOTS}/1b-dashboard-1366-first-screen.png`,
  });

  // A tile opens its detail and closes it.
  const tile = page.locator('button[aria-controls^="skill-detail-"]').first();
  await tile.click();
  await sleep(500);
  check(
    'results: a skill tile opens its detail',
    (await page.locator('[id^="skill-detail-"]').count()) === 1,
  );
  await page.screenshot({
    path: `${SHOTS}/2-dashboard-1366-chi-tiet.png`,
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Đóng', exact: true }).first().click();
  await sleep(300);
  check(
    'results: Đóng closes the detail',
    (await page.locator('[id^="skill-detail-"]').count()) === 0,
  );

  // A locked period opens the upgrade dialog; Escape closes it.
  await page.getByRole('button', { name: /^Tuần/ }).click();
  await sleep(500);
  const dialog = page.getByRole('dialog');
  check(
    'results: a locked period opens the upgrade dialog',
    (await dialog.count()) === 1,
  );
  check(
    'results: the dialog covers the whole viewport',
    await dialog.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.top === 0 &&
        r.left === 0 &&
        r.width >= window.innerWidth - 1 &&
        r.height >= window.innerHeight - 1
      );
    }),
  );
  await page.screenshot({ path: `${SHOTS}/3-dashboard-1366-nang-cap.png` });
  await page.keyboard.press('Escape');
  await sleep(300);
  check(
    'results: Escape closes the dialog',
    (await page.getByRole('dialog').count()) === 0,
  );

  // Dark mode.
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await sleep(500);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/4-dashboard-1366-toi.png` });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await browser.close();

  // ---- phone
  const phone = await studentPage('dash-results-phone', 390);
  await onboard(phone.account.token);
  await open(phone.page, '/dashboard');
  await measure(phone.page, 'dashboard 390');
  check('dashboard 390: no sideways scroll', await noSideScroll(phone.page));
  await phone.page.screenshot({
    path: `${SHOTS}/5-dashboard-390.png`,
    fullPage: true,
  });
  // The full page is too tall to read at 390 px: the first screens as well.
  await phone.page.screenshot({
    path: `${SHOTS}/5b-dashboard-390-dau-trang.png`,
    fullPage: true,
    clip: { x: 0, y: 0, width: 390, height: 1560 },
  });
  const pageErrors = [...issues, ...phone.issues].filter((i) =>
    i.startsWith('pageerror'),
  );
  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await phone.browser.close();

  console.log(`DASHBOARD_RESULTS_ATTACHED_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
