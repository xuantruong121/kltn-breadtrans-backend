/**
 * Browser check of the writing submit screen on the disposable harness only
 * (frontend :3100 over backend :3101, fake AI), owner 2026-12-15:
 * 1. a graded answer opens its result and costs one grading;
 * 2. with none left, the notice shows and the learner's text stays;
 * 3. while the server answers "this attempt is being graded" (409
 *    ATTEMPT_IN_PROGRESS, fulfilled in the browser twice), the page waits and
 *    then shows the stored grade; the attempt costs one grading.
 * The harness frontend must run with NEXT_PUBLIC_API_URL=/api and
 * API_ORIGIN=http://localhost:3101 (see finalization-harness.sh notes).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';

const WEB = process.env.QA_WEB ?? 'http://localhost:3100';
const SHOTS = 'D:\\Study\\KLTN\\anh-chup\\2026-12-15-ai-quota-wait';
const redis = (...args: string[]) =>
  execFileSync('docker', ['exec', 'harness-redis', 'redis-cli', ...args], {
    encoding: 'utf8',
  }).trim();
const quotaKey = (userId: number) =>
  redis('--scan', '--pattern', `ai_quota:${userId}:*`)
    .split(/\s+/)
    .filter(Boolean)[0];
const used = (userId: number) => {
  const key = quotaKey(userId);
  return key ? Number(redis('get', key)) : 0;
};

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const admin = await newAdmin('wait-admin');
  const learner = await newStudent('wait-learner');

  const created = await call(
    'POST',
    '/admin/skill-content/writing',
    admin.token,
    {
      title: `QA wait ${Date.now()}`,
      description: '',
      level: 'BASIC',
      timeLimit: 15,
      passage: '',
      type: 'WRITING_EMAIL',
      writingKind: 'EMAIL',
    },
  );
  const quizId = created.data?.id as number;
  await call(
    'POST',
    `/admin/skill-content/writing/${quizId}/questions`,
    admin.token,
    {
      type: 'WRITING',
      level: 'BASIC',
      prompt: 'Write an email to your manager about tomorrow meeting.',
      taskType: 'EMAIL',
    },
  );
  const published = await call(
    'POST',
    `/admin/skill-content/writing/${quizId}/publish`,
    admin.token,
    { status: 'PUBLISHED' },
  );
  check('the exercise is published', published.status < 300);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 800 },
  });
  const page = await context.newPage();

  await page.goto(`${WEB}/login`);
  if (
    !(await page
      .locator('#emailInput')
      .isVisible()
      .catch(() => false))
  ) {
    await page.getByRole('button', { name: /email/i }).first().click();
  }
  await page.fill('#emailInput', learner.email);
  await page.fill('#passwordInput', learner.password);
  await page.click('#submitBtn');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), {
    timeout: 60_000,
  });

  const open = async () => {
    await page.goto(`${WEB}/writing/${quizId}`);
    await page.waitForSelector('#writing-answer', { timeout: 90_000 });
  };
  const send = async (text: string) => {
    await page.fill('#writing-answer', text);
    await page.getByRole('button', { name: /Gửi đánh giá bài viết/ }).click();
  };
  const resultUrl = /\/writing\/submissions\/\d+/;

  // 1. A graded answer costs one grading.
  await open();
  await send('Dear manager, I will join the meeting tomorrow at nine.');
  await page.waitForURL(resultUrl, { timeout: 90_000 });
  await page.screenshot({ path: `${SHOTS}\\1-graded.png` });
  check(
    '1. a graded answer opens its result',
    resultUrl.test(page.url()),
    page.url(),
  );
  check(
    '1. and costs one grading',
    used(learner.userId) === 1,
    `(used ${used(learner.userId)})`,
  );

  // 2. None left: notice, text kept, count unchanged.
  redis('set', quotaKey(learner.userId), '10');
  await open();
  const second = 'Dear manager, please move the meeting to ten.';
  await send(second);
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${SHOTS}\\2-none-left.png` });
  const kept = await page.inputValue('#writing-answer');
  check(
    '2. with none left the page stays on the exercise',
    !resultUrl.test(page.url()),
    page.url(),
  );
  check('2. and the learner text is kept', kept === second);
  check(
    '2. and the count stays at 10',
    used(learner.userId) === 10,
    `(used ${used(learner.userId)})`,
  );

  // 3. The server says the attempt is being graded: wait, then the grade.
  redis('set', quotaKey(learner.userId), '1');
  let attempts = 0;
  await page.route('**/writing/quizzes/*/submit', async (route) => {
    attempts += 1;
    if (attempts <= 2) {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 409,
          error: 'ATTEMPT_IN_PROGRESS',
          message: 'Bài này đang được chấm, hãy chờ giây lát',
        }),
      });
      return;
    }
    await route.continue();
  });
  await open();
  const startedAt = Date.now();
  await send('Dear manager, the meeting tomorrow is at nine in room two.');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}\\3-waiting.png` });
  const stillGrading = await page
    .getByText('Đang chấm bài...')
    .isVisible()
    .catch(() => false);
  check('3. while it waits the page shows it is grading', stillGrading);
  await page.waitForURL(resultUrl, { timeout: 60_000 });
  const waited = Math.round((Date.now() - startedAt) / 1000);
  await page.screenshot({ path: `${SHOTS}\\3-graded-after-wait.png` });
  check(
    '3. then the stored grade opens',
    resultUrl.test(page.url()),
    `(after ${waited} s, ${attempts} requests)`,
  );
  check(
    '3. after two waits of 3 s',
    attempts === 3 && waited >= 6,
    `(${attempts} requests, ${waited} s)`,
  );
  check(
    '3. and the attempt costs one grading',
    used(learner.userId) === 2,
    `(used ${used(learner.userId)})`,
  );

  await browser.close();
  console.log(`\nwriting-wait-browser failures: ${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
