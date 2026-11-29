/**
 * /dashboard on the disposable harness (FE :3100, BE :3101, a clone of kltn_db),
 * owner 2026-11-29: once a level is chosen, the thin "Mức luyện tập bạn chọn"
 * strip sits right above the "Lộ trình mức …" card, under the quests and the pet.
 * A learner who has not chosen a level still sees the big choice card first.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/dashboard-level-strip-browser.ts
 */
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';

import { call, check, failureCount, onboard } from './harness-api';
import { FE, studentPage } from './harness-browser';

const SHOTS =
  process.env.SHOTS ??
  'D:\\Study\\KLTN\\anh-chup\\2026-11-29-thanh-muc-tren-lo-trinh';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const noSideScroll = (p: Page) =>
  p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function open(page: Page) {
  await page.goto(`${FE}/dashboard`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await sleep(3000);
}

const layout = (page: Page) =>
  page.evaluate(() => {
    const top = (el: Element | null) =>
      el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null;
    const bottom = (el: Element | null) =>
      el
        ? Math.round(el.getBoundingClientRect().bottom + window.scrollY)
        : null;
    const strip = document.querySelector('section[aria-label="Mức luyện tập"]');
    const big = document.querySelector('#level-choice-heading');
    const questsRow = document
      .querySelector('#today-quests-heading')
      ?.closest('section') as HTMLElement | null;
    const roadmap = document.querySelector(
      'section[aria-labelledby="starter-roadmap-heading"]',
    );
    const next = strip?.nextElementSibling ?? null;
    return {
      stripShown: Boolean(strip),
      bigShown: Boolean(big),
      bigAboveQuests:
        big && questsRow ? (top(big) ?? 0) < (top(questsRow) ?? 0) : null,
      roadmapShown: Boolean(roadmap),
      stripTop: top(strip),
      stripBottom: bottom(strip),
      questsRowBottom: bottom(questsRow),
      gapFromQuestsRow:
        strip && questsRow
          ? (top(strip) ?? 0) - (bottom(questsRow) ?? 0)
          : null,
      nextIsRoadmap: next ? next === roadmap : null,
      gapToNext: strip && next ? (top(next) ?? 0) - (bottom(strip) ?? 0) : null,
    };
  });

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const { browser, page, account, issues } = await studentPage(
    'level-strip',
    1366,
  );
  await onboard(account.token);

  // ---- not chosen: the big card is first, no strip
  await open(page);
  let l = await layout(page);
  check(
    'not chosen: the big choice card is above the quests and there is no strip',
    l.bigShown && l.bigAboveQuests === true && !l.stripShown,
    JSON.stringify(l),
  );

  // ---- chosen: the strip above the roadmap card
  const saved = await call('PUT', '/learning-path/profile', account.token, {
    selfLevel: 'INTERMEDIATE',
  });
  check('the level is saved', saved.status < 300, String(saved.status));
  await open(page);
  l = await layout(page);
  console.log('chosen layout:', JSON.stringify(l));
  check(
    'chosen: the big card is gone, the strip shows',
    !l.bigShown && l.stripShown,
  );
  check(
    'chosen: the strip is under the quests and pet row',
    l.stripTop !== null &&
      l.questsRowBottom !== null &&
      l.stripTop >= l.questsRowBottom,
    `${l.stripTop} >= ${l.questsRowBottom}`,
  );
  check(
    'chosen: 24 px between the quests row and the strip (16 + the group padding)',
    l.gapFromQuestsRow === 24,
    `gap=${l.gapFromQuestsRow}`,
  );
  check('chosen: the "Lộ trình mức" card shows', l.roadmapShown);
  check(
    'chosen: the strip is right above the "Lộ trình mức" card, 16 px apart',
    l.nextIsRoadmap === true && l.gapToNext === 16,
    `next=${l.nextIsRoadmap} gap=${l.gapToNext}`,
  );
  check('1366: no sideways scroll', await noSideScroll(page));
  if (l.questsRowBottom !== null) {
    await page.screenshot({
      path: `${SHOTS}/1-thanh-muc-tren-lo-trinh-1366.png`,
      fullPage: true,
      clip: {
        x: 0,
        y: Math.max(0, l.questsRowBottom - 160),
        width: 1366,
        height: 520,
      },
    });
  }
  await page.screenshot({
    path: `${SHOTS}/2-toan-trang-1366.png`,
    fullPage: true,
  });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await sleep(400);
  if (l.questsRowBottom !== null) {
    await page.screenshot({
      path: `${SHOTS}/3-toi-1366.png`,
      fullPage: true,
      clip: {
        x: 0,
        y: Math.max(0, l.questsRowBottom - 160),
        width: 1366,
        height: 520,
      },
    });
  }
  await browser.close();

  // ---- phone
  const phone = await studentPage('level-strip-phone', 390);
  await onboard(phone.account.token);
  await call('PUT', '/learning-path/profile', phone.account.token, {
    selfLevel: 'INTERMEDIATE',
  });
  await open(phone.page);
  const pl = await layout(phone.page);
  check(
    '390: the strip is under the quests and pet, right above the roadmap card',
    pl.stripShown &&
      pl.stripTop !== null &&
      pl.questsRowBottom !== null &&
      pl.stripTop >= pl.questsRowBottom &&
      pl.nextIsRoadmap === true &&
      pl.gapToNext === 16,
    JSON.stringify(pl),
  );
  check('390: no sideways scroll', await noSideScroll(phone.page));
  if (pl.questsRowBottom !== null) {
    await phone.page.screenshot({
      path: `${SHOTS}/4-thanh-muc-390.png`,
      fullPage: true,
      clip: {
        x: 0,
        y: Math.max(0, pl.questsRowBottom - 120),
        width: 390,
        height: 420,
      },
    });
  }
  const pageErrors = [...issues, ...phone.issues].filter((i) =>
    i.startsWith('pageerror'),
  );
  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await phone.browser.close();

  console.log(`DASHBOARD_LEVEL_STRIP_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
