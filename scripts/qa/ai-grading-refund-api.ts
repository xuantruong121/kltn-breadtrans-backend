/**
 * Daily AI grading allowance over HTTP on the disposable harness only (:3101),
 * owner 2026-12-15. The harness AI is the deterministic provider; "[[fail]]"
 * in an answer makes the grader fail, and every real provider is blanked.
 * - a graded answer costs one grading;
 * - a grading that fails costs none;
 * - the same answer sent again costs none;
 * - the sample voice costs none;
 * - with none left, an earlier answer sent again still returns its grade and a
 *   new answer is refused (429), and the count stays where it was;
 * - five requests at once for one attempt cost one grading and grade once;
 * - a request the guard refuses (a route that still uses it) leaves the count
 *   where it was.
 *   (A failed TOEIC explanation is covered by a unit test: the harness AI
 *   always answers it.)
 * The count is read from the harness Redis (container harness-redis).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';
import { harnessQuery } from './harness-db';

const DB = process.env.HARNESS_DB ?? 'dev_qa';
const redis = (...args: string[]) =>
  execFileSync('docker', ['exec', 'harness-redis', 'redis-cli', ...args], {
    encoding: 'utf8',
  }).trim();

/** The Redis key of one learner's gradings today, if any was taken. */
function quotaKey(userId: number): string | undefined {
  return redis('--scan', '--pattern', `ai_quota:${userId}:*`)
    .split(/\s+/)
    .filter(Boolean)[0];
}

/** Gradings taken today by one learner, from the harness Redis. */
function used(userId: number): number {
  const key = quotaKey(userId);
  return key ? Number(redis('get', key)) : 0;
}

/** Puts the learner's count of the day at `count` (harness Redis only). */
function setUsed(userId: number, count: number) {
  const key = quotaKey(userId);
  if (!key) throw new Error('no quota key to set');
  redis('set', key, String(count));
}

async function main() {
  console.log('\n== AI grading allowance');
  const admin = await newAdmin('refund');
  const learner = await newStudent('refund-learner');

  const created = await call(
    'POST',
    '/admin/skill-content/writing',
    admin.token,
    {
      title: `QA refund ${Date.now()}`,
      description: '',
      level: 'BASIC',
      timeLimit: 15,
      passage: '',
      type: 'WRITING_PICTURE',
      writingKind: 'SENTENCE',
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
      prompt: 'Write a sentence about a meeting.',
      taskType: 'SENTENCE',
      keywords: ['meeting', 'tomorrow'],
    },
  );
  const published = await call(
    'POST',
    `/admin/skill-content/writing/${quizId}/publish`,
    admin.token,
    { status: 'PUBLISHED' },
  );
  check('the exercise is published', published.status < 300);
  const [questionId] = harnessQuery(
    `select id from "Question" where "quizId" = ${quizId} order by "order", id limit 1`,
    DB,
  )[0];
  const submit = (answer: string, clientAttemptId: string) =>
    call('POST', `/writing/quizzes/${quizId}/submit`, learner.token, {
      answer,
      clientAttemptId,
      questionId: Number(questionId),
    });

  check('a new learner has used none', used(learner.userId) === 0);

  const first = randomUUID();
  const graded = await submit('We have a meeting tomorrow morning.', first);
  check(
    'a graded answer costs one grading',
    graded.status < 300 && used(learner.userId) === 1,
    `(status ${graded.status}, used ${used(learner.userId)})`,
  );

  const failed = await submit('[[fail]] We have a meeting.', randomUUID());
  check(
    'a failed grading is reported',
    failed.status === 503,
    `(status ${failed.status})`,
  );
  check(
    'and costs nothing',
    used(learner.userId) === 1,
    `(used ${used(learner.userId)})`,
  );

  const again = await submit('We have a meeting tomorrow morning.', first);
  check(
    'the same answer sent again returns the first grade',
    again.status < 300 &&
      again.data?.submissionId === graded.data?.submissionId,
    `(status ${again.status})`,
  );
  check(
    'and costs nothing',
    used(learner.userId) === 1,
    `(used ${used(learner.userId)})`,
  );

  const invalid = await call(
    'POST',
    `/writing/quizzes/${quizId}/submit`,
    learner.token,
    { answer: '   ', clientAttemptId: randomUUID() },
  );
  check(
    'a refused answer costs nothing',
    invalid.status >= 400 && used(learner.userId) === 1,
    `(status ${invalid.status}, used ${used(learner.userId)})`,
  );

  const voice = await call('POST', '/speaking/tts', learner.token, {
    text: 'Hello there.',
    accent: 'US',
    rate: 1,
  });
  check(
    'the sample voice costs no grading',
    used(learner.userId) === 1,
    `(status ${voice.status}, used ${used(learner.userId)})`,
  );

  // None left (Free: 10). The earlier answer is still returned; a new one is
  // refused; neither moves the count.
  setUsed(learner.userId, 10);
  const replay = await submit('We have a meeting tomorrow morning.', first);
  check(
    'with none left, the earlier answer sent again returns its grade',
    replay.status < 300 &&
      replay.data?.submissionId === graded.data?.submissionId,
    `(status ${replay.status})`,
  );
  check(
    'and the count stays at 10',
    used(learner.userId) === 10,
    `(used ${used(learner.userId)})`,
  );
  const refused = await submit('Another meeting is on Friday.', randomUUID());
  check(
    'with none left, a new answer is refused with 429',
    refused.status === 429,
    `(status ${refused.status})`,
  );
  check(
    'and the count stays at 10',
    used(learner.userId) === 10,
    `(used ${used(learner.userId)})`,
  );

  // Five requests at once for one attempt: one grading, one stored answer.
  setUsed(learner.userId, 1);
  const shared = randomUUID();
  const burst = await Promise.all(
    Array.from({ length: 5 }, () =>
      submit('The meeting is tomorrow at nine.', shared),
    ),
  );
  const statuses = burst.map((response) => response.status).sort();
  check(
    'five requests of one attempt: each is answered 201 or 409',
    burst.every(
      (response) => response.status === 201 || response.status === 409,
    ),
    `(statuses ${statuses.join(',')})`,
  );
  check(
    'and at least one is graded',
    burst.some((response) => response.status === 201),
    `(statuses ${statuses.join(',')})`,
  );
  check(
    'and the attempt costs exactly one grading',
    used(learner.userId) === 2,
    `(used ${used(learner.userId)})`,
  );
  const stored = harnessQuery(
    `select count(*) from "Submission" where "userId" = ${learner.userId} and "clientAttemptId" = '${shared}'`,
    DB,
  )[0][0];
  check('and stores one answer', Number(stored) === 1, `(stored ${stored})`);

  // A route that still goes through the guard: refused at 10/10, count stays.
  setUsed(learner.userId, 10);
  for (let i = 0; i < 3; i += 1) {
    const explained = await call(
      'POST',
      '/ai/explain-toeic-error/1',
      learner.token,
      { questionContent: {}, userAnswer: 'A', correctAnswer: 'B' },
    );
    check(
      `a refused explanation #${i + 1} gets 429`,
      explained.status === 429,
      `(status ${explained.status})`,
    );
  }
  check(
    'and three refusals leave the count at 10',
    used(learner.userId) === 10,
    `(used ${used(learner.userId)})`,
  );

  console.log(`\nai-grading-refund failures: ${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

void main();
