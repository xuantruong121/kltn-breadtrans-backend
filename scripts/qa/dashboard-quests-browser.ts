/**
 * "Nhiệm vụ hôm nay" on the disposable harness (FE :3100, BE :3101, a clone of
 * kltn_db), owner 2026-11-29: no icon tile, no uppercase tag, no colour per quest
 * type; one ruled list with a status ring, amber Bánh Mì, one blue action, green
 * only for done.
 *
 * GET /gamification/dashboard/today is answered with the real response but with
 * the quests set to three fixed states, so every state can be seen; nothing is
 * written.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/dashboard-quests-browser.ts
 */
import { mkdirSync } from 'node:fs';
import type { Page } from 'playwright';

import { call, check, failureCount, onboard } from './harness-api';
import { FE, studentPage } from './harness-browser';

const SHOTS =
  process.env.SHOTS ?? 'D:\\Study\\KLTN\\anh-chup\\2026-11-29-nhiem-vu-hom-nay';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const noSideScroll = (p: Page) =>
  p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

type Today = {
  quests: any[];
  summary: Record<string, number>;
  [k: string]: unknown;
};

/** The real "today" with each of the first three quests put in a given state. */
function scenario(
  real: Today,
  states: ('pending' | 'partial' | 'done')[],
): Today {
  const today: Today = JSON.parse(JSON.stringify(real));
  today.quests = today.quests.slice(0, states.length);
  today.quests.forEach((q, i) => {
    const state = states[i];
    // A quest under way needs a target above 1 (most are "0/1 bài"): 1 of 3.
    if (state === 'partial') {
      q.targetValue = 3;
      if (q.quest) q.quest.targetValue = 3;
    }
    const target = q.targetValue ?? q.quest?.targetValue ?? 1;
    q.isCompleted = state === 'done';
    q.currentValue = state === 'done' ? target : state === 'partial' ? 1 : 0;
    q.progressPercent = Math.round((q.currentValue / target) * 100);
  });
  const done = states.filter((s) => s === 'done').length;
  today.summary = {
    ...today.summary,
    completedCount: done,
    totalCount: states.length,
    progressPercent: Math.round((done / states.length) * 100),
  };
  return today;
}

async function show(page: Page, today: Today) {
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
  await page.goto(`${FE}/dashboard`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await sleep(2500);
  await page.locator('#today-quests-heading').scrollIntoViewIfNeeded();
}

/** Facts about the card the heading belongs to. */
const facts = (page: Page) =>
  page.evaluate(() => {
    const card = document
      .querySelector('#today-quests-heading')
      ?.closest('div.rounded-3xl') as HTMLElement | null;
    if (!card) return null;
    const rows = Array.from(card.querySelectorAll('ul > li'));
    const uppercase = Array.from(card.querySelectorAll('*')).filter(
      (el) => getComputedStyle(el).textTransform === 'uppercase',
    ).length;
    const tiles = Array.from(card.querySelectorAll('*')).filter((el) => {
      if (!el.querySelector('svg')) return false;
      const r = el.getBoundingClientRect();
      const bg = getComputedStyle(el).backgroundColor;
      const filled = bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
      return (
        filled &&
        Math.abs(r.width - r.height) <= 2 &&
        r.width >= 24 &&
        r.width <= 56
      );
    }).length;
    const links = Array.from(card.querySelectorAll('li a'));
    const linkColors = Array.from(
      new Set(links.map((a) => getComputedStyle(a).backgroundColor)),
    );
    const bars = Array.from(
      card.querySelectorAll('li [role="progressbar"]'),
    ).map((b) => ({
      now: Number(b.getAttribute('aria-valuenow')),
      fill: getComputedStyle(b.firstElementChild as HTMLElement)
        .backgroundColor,
    }));
    const dayBar = card.querySelector('[aria-label="Tiến độ nhiệm vụ ngày"]');
    return {
      rows: rows.length,
      firstRowRule: rows[0]
        ? getComputedStyle(rows[0]).borderBottomWidth
        : null,
      lastRowRule: rows.length
        ? getComputedStyle(rows[rows.length - 1]).borderBottomWidth
        : null,
      uppercase,
      tiles,
      links: links.length,
      linkColors,
      doneLabels: Array.from(card.querySelectorAll('li span')).filter(
        (s) => s.textContent?.trim() === 'Đã hoàn thành',
      ).length,
      bars,
      dayNow: dayBar ? Number(dayBar.getAttribute('aria-valuenow')) : -1,
      dayFill: dayBar
        ? getComputedStyle(dayBar.firstElementChild as HTMLElement)
            .backgroundColor
        : '',
      nestedCards: card.querySelectorAll('li.rounded-2xl, li.border-2').length,
      zapIcons: card.querySelectorAll('svg.lucide-zap').length,
      celebrate: Boolean(
        Array.from(card.querySelectorAll('p')).find((p) =>
          p.textContent?.includes('Xuất sắc'),
        ),
      ),
    };
  });

/** Where the level strip sits relative to the quests card, and how full the card is. */
const levelLayout = (page: Page) =>
  page.evaluate(() => {
    const card = document
      .querySelector('#today-quests-heading')
      ?.closest('div.rounded-3xl') as HTMLElement | null;
    if (!card) return null;
    const strip = document.querySelector('section[aria-label="Mức luyện tập"]');
    const big = document.querySelector('#level-choice-heading');
    const rows = Array.from(card.querySelectorAll('ul > li'));
    const c = card.getBoundingClientRect();
    const lastRow = rows.length
      ? rows[rows.length - 1].getBoundingClientRect()
      : null;
    const s = strip?.getBoundingClientRect();
    return {
      stripShown: Boolean(strip),
      bigShown: Boolean(big),
      bigAboveQuests: big ? big.getBoundingClientRect().top < c.top : null,
      sameColumn: strip ? strip.parentElement === card.parentElement : null,
      gapBelowCard: s ? Math.round(s.top - c.bottom) : null,
      stripBelowCard: s ? s.top >= c.bottom - 1 : null,
      blankInsideCard: lastRow ? Math.round(c.bottom - lastRow.bottom) : null,
    };
  });

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const { browser, page, account, issues } = await studentPage('quests', 1366);
  await onboard(account.token);
  const realToday = await call(
    'GET',
    '/gamification/dashboard/today',
    account.token,
  );
  const real = realToday.data as Today;
  check(
    'the harness learner has three daily quests',
    Array.isArray(real?.quests) && real.quests.length >= 3,
    `${realToday.status}, ${real?.quests?.length} quests`,
  );
  const card = () =>
    page
      .locator('#today-quests-heading')
      .locator('xpath=ancestor::div[contains(@class,"rounded-3xl")][1]');

  // ---- A. nothing done yet
  await show(page, scenario(real, ['pending', 'pending', 'pending']));
  let f = await facts(page);
  check(
    'A: three rows in one ruled list',
    f?.rows === 3 && f.firstRowRule === '1px' && f.lastRowRule === '0px',
    JSON.stringify([f?.rows, f?.firstRowRule, f?.lastRowRule]),
  );
  check(
    'A: no uppercase tag, no icon tile, no nested card, no lightning bolt',
    f?.uppercase === 0 &&
      f?.tiles === 0 &&
      f?.nestedCards === 0 &&
      f?.zapIcons === 0,
    JSON.stringify([f?.uppercase, f?.tiles, f?.nestedCards, f?.zapIcons]),
  );
  check(
    'A: three actions, all one colour',
    f?.links === 3 && f.linkColors.length === 1,
    JSON.stringify([f?.links, f?.linkColors]),
  );
  check(
    'A: no "Đã hoàn thành", day progress 0 %',
    f?.doneLabels === 0 && f?.dayNow === 0,
    JSON.stringify([f?.doneLabels, f?.dayNow]),
  );
  check(
    'A: every row bar is 0 and one colour',
    f?.bars.length === 3 &&
      f.bars.every((b) => b.now === 0) &&
      new Set(f.bars.map((b) => b.fill)).size === 1,
    JSON.stringify(f?.bars),
  );
  check(
    'A: the day bar, the row bars and the actions are all the same blue',
    f?.dayFill === f?.linkColors[0] && f?.bars[0]?.fill === f?.linkColors[0],
    `${f?.dayFill} / ${f?.bars[0]?.fill} / ${f?.linkColors[0]}`,
  );
  await card().screenshot({ path: `${SHOTS}/1-chua-lam-1366.png` });

  // ---- B. one done, one under way, one not started
  await show(page, scenario(real, ['done', 'partial', 'pending']));
  f = await facts(page);
  check(
    'B: one "Đã hoàn thành" and two actions',
    f?.doneLabels === 1 && f.links === 2,
    JSON.stringify([f?.doneLabels, f?.links]),
  );
  check(
    'B: the two actions are one colour',
    f?.linkColors.length === 1,
    JSON.stringify(f?.linkColors),
  );
  check(
    'B: the done bar is full and green, the under-way bar is 33 and blue, the last is 0 and blue',
    f?.bars[0]?.now === 100 &&
      f.bars[1].now === 33 &&
      f.bars[2].now === 0 &&
      f.bars[0].fill !== f.bars[1].fill &&
      f.bars[1].fill === f.bars[2].fill,
    JSON.stringify(f?.bars),
  );
  check(
    'B: day progress 33 %, still the blue (not green)',
    f?.dayNow === 33 && f.dayFill !== f.bars[0].fill,
    JSON.stringify([f?.dayNow, f?.dayFill]),
  );
  check(
    'B: no uppercase tag, no icon tile',
    f?.uppercase === 0 && f?.tiles === 0,
    JSON.stringify([f?.uppercase, f?.tiles]),
  );
  check('B: no celebration line yet', f?.celebrate === false);
  await card().screenshot({ path: `${SHOTS}/2-mot-phan-1366.png` });
  check('1366: no sideways scroll', await noSideScroll(page));

  // ---- C. all done
  await show(page, scenario(real, ['done', 'done', 'done']));
  f = await facts(page);
  check(
    'C: three "Đã hoàn thành", no action, day 100 % green',
    f?.doneLabels === 3 &&
      f.links === 0 &&
      f.dayNow === 100 &&
      f.dayFill === f.bars[0].fill,
    JSON.stringify([f?.doneLabels, f?.links, f?.dayNow]),
  );
  check('C: the celebration is one plain line', f?.celebrate === true);
  await card().screenshot({ path: `${SHOTS}/3-xong-het-1366.png` });

  // ---- D. the level: not chosen yet, then chosen (owner 2026-11-29: the thin strip goes under the quests)
  await show(page, scenario(real, ['done', 'partial', 'pending']));
  let lv = await levelLayout(page);
  check(
    'D: a learner who has not chosen a level sees the big card above the quests, and no strip',
    lv?.bigShown === true &&
      lv.bigAboveQuests === true &&
      lv.stripShown === false,
    JSON.stringify(lv),
  );
  const chosen = await call('PUT', '/learning-path/profile', account.token, {
    selfLevel: 'INTERMEDIATE',
  });
  check('D: the level is saved', chosen.status < 300, String(chosen.status));
  await show(page, scenario(real, ['done', 'partial', 'pending']));
  lv = await levelLayout(page);
  check(
    'D: after choosing, the strip is in the quests column, 16 px under the card, and the big card is gone',
    lv?.stripShown === true &&
      lv.sameColumn === true &&
      lv.stripBelowCard === true &&
      lv.gapBelowCard === 16 &&
      lv.bigShown === false,
    JSON.stringify(lv),
  );
  check(
    'D: the quests card ends right after its last quest (under 40 px blank inside)',
    lv?.blankInsideCard !== null && (lv?.blankInsideCard ?? 99) < 40,
    `blank=${lv?.blankInsideCard}`,
  );
  await page
    .locator('section[aria-labelledby="today-quests-heading"]')
    .screenshot({ path: `${SHOTS}/6-hang-nhiem-vu-thu-ao-1366.png` });

  // ---- dark
  await show(page, scenario(real, ['done', 'partial', 'pending']));
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await sleep(500);
  await card().screenshot({ path: `${SHOTS}/4-toi-1366.png` });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await browser.close();

  // ---- phone
  const phone = await studentPage('quests-phone', 390);
  await onboard(phone.account.token);
  await call('PUT', '/learning-path/profile', phone.account.token, {
    selfLevel: 'INTERMEDIATE',
  });
  await show(phone.page, scenario(real, ['done', 'partial', 'pending']));
  const pf = await facts(phone.page);
  check(
    '390: three rows, no uppercase, no tile',
    pf?.rows === 3 && pf.uppercase === 0 && pf.tiles === 0,
    JSON.stringify([pf?.rows, pf?.uppercase, pf?.tiles]),
  );
  check('390: no sideways scroll', await noSideScroll(phone.page));
  const plv = await levelLayout(phone.page);
  check(
    '390: the strip is under the quests card, 16 px apart',
    plv?.stripShown === true &&
      plv.stripBelowCard === true &&
      plv.gapBelowCard === 16,
    JSON.stringify(plv),
  );
  await phone.page
    .locator('section[aria-labelledby="today-quests-heading"]')
    .screenshot({ path: `${SHOTS}/5-mot-phan-390.png` });
  const pageErrors = [...issues, ...phone.issues].filter((i) =>
    i.startsWith('pageerror'),
  );
  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  await phone.browser.close();

  console.log(`DASHBOARD_QUESTS_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
