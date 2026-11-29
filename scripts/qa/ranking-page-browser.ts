/**
 * /ranking in a browser, on the disposable harness (FE :3100, BE :3101, a
 * clone of kltn_db): the page header, the hall of fame and the activity feed
 * carry no decorative icons, the feed shows the same full names as the board
 * (never "Họ X."), "Vị trí của bạn" is a plain label, nothing scrolls sideways.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/ranking-page-browser.ts
 */
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';

import { call, check, failureCount } from './harness-api';
import { FE, studentPage } from './harness-browser';

const SHOTS =
  process.env.SHOTS ?? 'D:\\Study\\KLTN\\anh-chup\\2026-11-29-bang-xep-hang';

/** SVGs inside a section that are not part of a learner's own badge. */
const decorativeSvgs = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return -1;
    return Array.from(root.querySelectorAll('svg')).filter(
      (svg) => !svg.closest('[title]'),
    ).length;
  }, selector);

const feedNames = (page: Page) =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll('#feed-title ~ ul li p span.font-bold'),
    ).map((el) => (el.textContent ?? '').trim()),
  );

const noSideScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

async function main() {
  mkdirSync(SHOTS, { recursive: true });

  // The API the page reads, straight from the harness backend.
  const apiFeed = await call('GET', '/gamification/ranking/activity');
  const apiNames = (apiFeed.data as Array<{ name: string }>).map((a) => a.name);
  check(
    'API feed answers 200 with rows',
    apiFeed.status === 200 && apiNames.length > 0,
    `${apiFeed.status}, ${apiNames.length} rows`,
  );
  const masked = /^\S+ \p{L}\.$/u;
  check(
    'API feed has no masked names like "Họ X."',
    apiNames.every((n) => !masked.test(n)),
    apiNames.filter((n) => masked.test(n)).join(', '),
  );

  const browser = await chromium.launch();

  // Guest at desktop width.
  const guest = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors: string[] = [];
  guest.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));
  await guest.goto(`${FE}/ranking`, {
    waitUntil: 'networkidle',
    timeout: 180_000,
  });
  await guest
    .getByRole('heading', { name: 'Bảng xếp hạng', level: 1 })
    .waitFor({ timeout: 60_000 });
  await guest.locator('#feed-title').waitFor({ timeout: 60_000 });
  await guest.waitForTimeout(1500);

  check(
    'guest: no "Vinh danh" pill above the title',
    (await guest.getByText('Vinh danh', { exact: true }).count()) === 0,
  );
  check(
    'guest: the page header holds no icon',
    (await guest.evaluate(() => {
      const h1 = document.querySelector('main h1, h1');
      return h1?.parentElement?.querySelectorAll('svg').length ?? -1;
    })) === 0,
  );
  check(
    'guest: "Đại sảnh danh vọng" section has no decorative icon',
    (await decorativeSvgs(guest, '#hall-title + ul')) === 0 &&
      (await guest.locator('#hall-title svg').count()) === 0,
  );
  check(
    'guest: the activity box has no icon, in its title or its rows',
    (await guest.locator('#feed-title svg').count()) === 0 &&
      (await decorativeSvgs(guest, '#feed-title ~ ul')) === 0,
  );
  check(
    'guest: hall labels are plain text (no uppercase tracking class)',
    (await guest.locator('#hall-title + ul p.uppercase').count()) === 0,
  );
  const names = await feedNames(guest);
  check(
    'guest: the feed lists learners',
    names.length > 0,
    `${names.length} rows`,
  );
  check(
    'guest: no feed name looks masked ("Họ X.")',
    names.every((n) => !masked.test(n)),
    names.filter((n) => masked.test(n)).join(', '),
  );
  check(
    'guest: feed names equal the API names, in order',
    JSON.stringify(names) === JSON.stringify(apiNames.slice(0, names.length)),
    `${names.slice(0, 3).join(' / ')}`,
  );
  const boardNames = await guest.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        'section[aria-label="Bảng xếp hạng"] p.truncate, section[aria-label="Bảng xếp hạng"] span.truncate',
      ),
    ).map((el) => (el.textContent ?? '').trim()),
  );
  const shared = names.filter((n) => boardNames.includes(n));
  check(
    'guest: a learner in both the feed and the board has one name',
    names.every((n) => !/^\S+ \p{L}\.$/u.test(n)) &&
      (shared.length > 0 || boardNames.length === 0),
    `shared=${shared.slice(0, 3).join(', ')}`,
  );
  check('guest 1366px: no sideways scroll', await noSideScroll(guest));
  await guest.screenshot({ path: `${SHOTS}/1-khach-1366.png`, fullPage: true });

  // A learner: desktop and phone.
  for (const width of [1366, 390]) {
    const {
      browser: b,
      page,
      issues,
    } = await studentPage(`rank-${width}`, width);
    await page.goto(`${FE}/ranking`, {
      waitUntil: 'networkidle',
      timeout: 180_000,
    });
    await page
      .getByRole('heading', { name: 'Bảng xếp hạng', level: 1 })
      .waitFor({ timeout: 60_000 });
    await page.waitForTimeout(2000);
    const label = page.getByText('Vị trí của bạn', { exact: true });
    check(
      `learner ${width}px: "Vị trí của bạn" is a plain label`,
      (await label.count()) === 1 &&
        !(await label.evaluate((el) => /uppercase/.test(el.className))),
    );
    check(`learner ${width}px: no sideways scroll`, await noSideScroll(page));
    check(
      `learner ${width}px: no page errors`,
      issues.filter((i) => i.startsWith('pageerror')).length === 0,
      issues.filter((i) => i.startsWith('pageerror')).join(' | '),
    );
    await page.screenshot({
      path: `${SHOTS}/2-hoc-vien-${width}.png`,
      fullPage: true,
    });
    await b.close();
  }

  check('guest: no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(`RANKING_PAGE_BROWSER_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

void main();
