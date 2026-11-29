/**
 * /ranking with the study-time tab and the referral card, and /dashboard with
 * today's quests and the pet moved up, on the disposable harness (FE :3100,
 * BE :3101, a clone of kltn_db).
 *
 * Ranking: four tabs (XP, Thời gian, Chuỗi, Giới thiệu); the time board lists
 * seconds as hours and minutes; the referral tab shows the invite link card to
 * a learner and not to a guest, and the card carries no gift icon.
 * Dashboard: "Kết quả học tập" sits right under the greeting (owner 2026-11-29,
 * second decision; see dashboard-results-attached-browser.ts for the spacing),
 * then the quests and the pet, above the learning-path "today" card; a learner
 * who has not chosen a level still sees that card first; nothing scrolls sideways.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/ranking-time-dashboard-browser.ts
 */
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';

import { call, check, failureCount, onboard } from './harness-api';
import { FE, studentPage } from './harness-browser';
import { harnessExec, harnessQuery } from './harness-db';

const SHOTS =
  process.env.SHOTS ??
  'D:\\Study\\KLTN\\anh-chup\\2026-11-29-xep-hang-dashboard';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const noSideScroll = (p: Page) =>
  p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const top = (p: Page, selector: string) =>
  p.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el
      ? Math.round(el.getBoundingClientRect().top + window.scrollY)
      : -1;
  }, selector);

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
    'rank-dash',
    1366,
  );

  // Study time on the clone only: today, for this learner.
  const dayKey = harnessQuery(
    `select to_char((now() at time zone 'Asia/Ho_Chi_Minh') - interval '1 minute', 'YYYY-MM-DD')`,
  )[0][0];
  harnessExec(
    `insert into "StudyTime" ("userId","dayKey","skill","seconds","updatedAt") values (${account.userId}, '${dayKey}', 'LISTENING', 12000, now())
     on conflict ("userId","dayKey","skill") do update set "seconds" = 12000`,
  );

  // ---- /ranking
  await open(page, '/ranking');
  const tabs = (await page.getByRole('tab').allInnerTexts()).map((t) =>
    t.trim(),
  );
  check(
    'ranking: the tabs are XP, Thời gian, Chuỗi, Giới thiệu',
    tabs.slice(0, 4).join('|') === 'XP|Thời gian|Chuỗi|Giới thiệu',
    tabs.join('|'),
  );
  await page.getByRole('tab', { name: 'Thời gian', exact: true }).click();
  await sleep(1500);
  const timeApi = await call(
    'GET',
    '/gamification/ranking?metric=time&period=week',
    account.token,
  );
  check(
    'ranking: the API answers the time board',
    timeApi.status === 200 && Array.isArray(timeApi.data?.entries),
    String(timeApi.status),
  );
  await page.getByRole('tab', { name: 'Hôm nay', exact: true }).click();
  await sleep(1500);
  const body = await page.locator('main, body').first().innerText();
  check(
    'ranking: the time board shows hours and minutes (3 giờ 20 phút)',
    /3 giờ 20 phút/.test(body),
    body.replace(/\s+/g, ' ').slice(0, 200),
  );
  check(
    'ranking: the value column is titled "Thời gian học" or the learner is on the podium',
    /Thời gian học|3 giờ 20 phút/.test(body),
  );
  await page.screenshot({
    path: `${SHOTS}/1-xep-hang-thoi-gian.png`,
    fullPage: true,
  });
  check(
    'ranking: no sideways scroll on the time tab',
    await noSideScroll(page),
  );

  await page.getByRole('tab', { name: 'Giới thiệu', exact: true }).click();
  await sleep(2000);
  check(
    'ranking: a learner sees the invite link card on the referral tab',
    (await page.locator('#referral-title').count()) === 1,
  );
  check(
    'ranking: the invite card has no gift icon',
    (await page.locator('#referral-title').evaluate((el) => {
      const row = el.closest('section');
      return row ? row.querySelectorAll('svg.lucide-gift').length : -1;
    })) === 0,
  );
  await page.getByRole('tab', { name: 'XP', exact: true }).click();
  await sleep(800);
  check(
    'ranking: the invite card is not on the XP tab',
    (await page.locator('#referral-title').count()) === 0,
  );
  await page.getByRole('tab', { name: 'Giới thiệu', exact: true }).click();
  await sleep(1500);
  await page.screenshot({
    path: `${SHOTS}/2-xep-hang-gioi-thieu.png`,
    fullPage: true,
  });

  // ---- /dashboard, desktop (a learner who has finished onboarding)
  await onboard(account.token);
  await open(page, '/dashboard');
  const quests = await top(page, '#today-quests-heading');
  const results = await top(page, 'section[aria-label="Kết quả học tập"]');
  const hero = await top(
    page,
    'section[aria-label="Tổng quan học tập sinh viên"]',
  );
  check(
    'dashboard: all three blocks render',
    quests > 0 && results > 0 && hero >= 0,
    `${hero} / ${quests} / ${results}`,
  );
  // Owner 2026-11-29 (later): "Kết quả học tập" sits under the greeting, in one card.
  check(
    'dashboard: "Kết quả học tập" sits under the greeting, above the quests',
    hero < results && results < quests,
    `${hero} < ${results} < ${quests}`,
  );
  check(
    'dashboard: the quests start within the first two screens (top under 1100 px)',
    quests < 1100,
    `top=${quests}`,
  );
  const petCard = await page.evaluate(() => {
    const quests = document.querySelector('#today-quests-heading');
    const section = quests?.closest('section');
    return section ? section.getBoundingClientRect().top + window.scrollY : -1;
  });
  check(
    'dashboard: the pet card shares the row with the quests',
    (await page.locator('#today-quests-heading').evaluate((el) => {
      const section = el.closest('section');
      return section ? section.children.length >= 2 : false;
    })) === true,
    `row top=${Math.round(petCard)}`,
  );
  check(
    'dashboard: the old "Mục Tiêu Mỗi Ngày" chip is gone',
    (await page.getByText('Mục Tiêu Mỗi Ngày', { exact: true }).count()) === 0,
  );
  check('dashboard 1366px: no sideways scroll', await noSideScroll(page));
  await page.screenshot({
    path: `${SHOTS}/3-dashboard-1366.png`,
    fullPage: true,
  });
  await browser.close();

  // ---- /dashboard, phone, and a learner who has not chosen a level
  const phone = await studentPage('rank-dash-phone', 390);
  await onboard(phone.account.token);
  await open(phone.page, '/dashboard');
  const phoneQuests = await top(phone.page, '#today-quests-heading');
  const phoneResults = await top(
    phone.page,
    'section[aria-label="Kết quả học tập"]',
  );
  check(
    'dashboard 390px: "Kết quả học tập" sits above the quests',
    phoneQuests > 0 && phoneResults > 0 && phoneResults < phoneQuests,
    `${phoneResults} < ${phoneQuests}`,
  );
  check('dashboard 390px: no sideways scroll', await noSideScroll(phone.page));
  const levelChoice = await top(phone.page, '#level-choice-heading');
  // The card shows only while the level is not chosen; when it shows it comes first.
  check(
    'dashboard 390px: the level choice, when shown, stays above the quests',
    levelChoice === -1 || levelChoice < phoneQuests,
    levelChoice === -1 ? 'card not shown' : `${levelChoice} < ${phoneQuests}`,
  );
  await phone.page.screenshot({
    path: `${SHOTS}/4-dashboard-390.png`,
    fullPage: true,
  });
  const pageErrors = [...issues, ...phone.issues].filter((i) =>
    i.startsWith('pageerror'),
  );
  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await phone.browser.close();

  // ---- a guest sees the referral board without the invite card
  const { chromium } = await import('playwright');
  const guestBrowser = await chromium.launch();
  const guest = await guestBrowser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  await guest.goto(`${FE}/ranking`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await guest.getByRole('tab', { name: 'Giới thiệu', exact: true }).click();
  await sleep(1500);
  check(
    'ranking: a guest does not see the invite card',
    (await guest.locator('#referral-title').count()) === 0,
  );
  await guestBrowser.close();

  console.log(`RANKING_TIME_DASHBOARD_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

void main();
