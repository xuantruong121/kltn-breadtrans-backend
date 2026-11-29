/**
 * The ranking podium and the streak record, in a browser on the disposable
 * harness (FE :3100, BE :3101, a clone of kltn_db taken after the
 * longestStreak migration).
 *
 * Podium (XP board): three places stand 2, 1, 3 from the left, the plinths
 * step down 1 > 2 > 3, each has a medal, only first place has a crown, and the
 * plinths carry the numbers 1, 2, 3. A phone does not scroll sideways.
 * Record: a learner with a record of 8 and a running streak of 2 sees
 * "Kỷ lục chuỗi: 8 ngày" under the streak board, and the hall of fame's
 * "Chuỗi dài nhất" is the highest record in the database.
 *
 * Usage: HARNESS_DB=<db> SHOTS=<dir> npx ts-node --transpile-only scripts/qa/podium-record-browser.ts
 */
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright';

import { check, failureCount } from './harness-api';
import { FE, studentPage } from './harness-browser';
import { harnessExec, harnessQuery } from './harness-db';

const SHOTS =
  process.env.SHOTS ?? 'D:\\Study\\KLTN\\anh-chup\\2026-11-29-podium-ky-luc';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const noSideScroll = (p: Page) =>
  p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

type Box = { x: number; y: number; width: number; height: number };
async function boxes(page: Page, attr: string): Promise<Record<number, Box>> {
  const out: Record<number, Box> = {};
  for (const place of [1, 2, 3]) {
    const box = await page
      .locator(`[${attr}="${place}"]`)
      .first()
      .boundingBox();
    if (box) out[place] = box;
  }
  return out;
}

async function podiumChecks(page: Page, label: string) {
  const places = await boxes(page, 'data-podium-place');
  const plinths = await boxes(page, 'data-podium-plinth');
  check(`${label}: three places`, Object.keys(places).length === 3);
  check(
    `${label}: they stand 2, 1, 3 from the left`,
    places[2]?.x < places[1]?.x && places[1]?.x < places[3]?.x,
  );
  check(
    `${label}: the plinths step down 1 > 2 > 3`,
    plinths[1]?.height > plinths[2]?.height &&
      plinths[2]?.height > plinths[3]?.height,
    [1, 2, 3].map((p) => Math.round(plinths[p]?.height ?? 0)).join(' > '),
  );
  check(
    `${label}: the plinths sit on one line`,
    Math.abs(
      (plinths[1]?.y ?? 0) +
        (plinths[1]?.height ?? 0) -
        ((plinths[3]?.y ?? 0) + (plinths[3]?.height ?? 0)),
    ) < 2,
  );
  check(
    `${label}: the plinths carry 1, 2, 3`,
    (
      await Promise.all(
        [1, 2, 3].map((p) =>
          page.locator(`[data-podium-plinth="${p}"]`).first().innerText(),
        ),
      )
    )
      .map((t) => t.trim())
      .join(',') === '1,2,3',
  );
  check(
    `${label}: one medal per place`,
    (await page.locator('[data-podium-medal]').count()) === 3,
  );
  check(
    `${label}: a crown on first place only`,
    (await page.locator('[data-podium-place="1"] svg.lucide-crown').count()) ===
      1 &&
      (await page
        .locator(
          '[data-podium-place="2"] svg.lucide-crown, [data-podium-place="3"] svg.lucide-crown',
        )
        .count()) === 0,
  );
  check(
    `${label}: the three medals are three colours`,
    (
      await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-podium-medal] path')).map(
          (p) => p.getAttribute('class'),
        ),
      )
    ).filter((v, i, a) => a.indexOf(v) === i).length === 3,
  );
  check(`${label}: no sideways scroll`, await noSideScroll(page));
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const { browser, page, account, issues } = await studentPage('podium', 1366);
  harnessExec(
    `insert into "UserStats" ("userId","streakCount","longestStreak") values (${account.userId}, 2, 8)
     on conflict ("userId") do update set "streakCount" = 2, "longestStreak" = 8`,
  );

  // ---- XP board: the podium
  await page.goto(`${FE}/ranking`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await page
    .locator('[data-podium-place="1"]')
    .first()
    .waitFor({ timeout: 60_000 });
  await sleep(2500);
  await podiumChecks(page, 'XP 1366px');
  await page.screenshot({
    path: `${SHOTS}/1-podium-xp-1366.png`,
    fullPage: true,
  });

  // ---- streak board: the record
  await page.getByRole('tab', { name: 'Chuỗi', exact: true }).click();
  await sleep(2000);
  const body = await page.locator('main, body').first().innerText();
  check(
    'streak board: "Kỷ lục chuỗi: 8 ngày" under the learner\'s own place',
    /Kỷ lục chuỗi: 8 ngày/.test(body),
  );
  const best = Number(
    harnessQuery(
      `select coalesce(max(us."longestStreak"),0) from "UserStats" us join "User" u on u.id = us."userId" where u.role = 'STUDENT'`,
    )[0][0],
  );
  const hallText = await page.locator('#hall-title + ul li').nth(1).innerText();
  check(
    `hall of fame: "Chuỗi dài nhất" shows the highest record (${best} ngày)`,
    /Chuỗi dài nhất/.test(hallText) &&
      hallText.includes(`${best.toLocaleString('vi-VN')} ngày`),
    hallText.replace(/\s+/g, ' '),
  );
  await page.screenshot({
    path: `${SHOTS}/2-chuoi-ky-luc.png`,
    fullPage: true,
  });
  await page.getByRole('tab', { name: 'XP', exact: true }).click();
  await sleep(1500);
  check(
    'the XP board has no record line',
    (await page.getByText('Kỷ lục chuỗi', { exact: false }).count()) === 0,
  );
  await browser.close();

  // ---- a phone, as a guest
  const guestBrowser = await chromium.launch();
  const phone = await guestBrowser.newPage({
    viewport: { width: 390, height: 844 },
  });
  phone.on('pageerror', (e) =>
    issues.push(`pageerror: ${e.message.slice(0, 120)}`),
  );
  await phone.goto(`${FE}/ranking`, {
    waitUntil: 'networkidle',
    timeout: 120_000,
  });
  await phone
    .locator('[data-podium-place="1"]')
    .first()
    .waitFor({ timeout: 60_000 });
  await sleep(2500);
  await podiumChecks(phone, 'XP 390px');
  await phone.screenshot({
    path: `${SHOTS}/3-podium-xp-390.png`,
    fullPage: true,
  });
  await guestBrowser.close();

  const pageErrors = issues.filter((i) => i.startsWith('pageerror'));
  check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  console.log(`PODIUM_RECORD_FAILURES=${failureCount()}`);
  process.exit(failureCount() === 0 ? 0 : 1);
}

void main();
