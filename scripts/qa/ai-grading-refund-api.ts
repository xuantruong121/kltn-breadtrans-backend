/**
 * Daily AI grading allowance over HTTP on the disposable harness only (:3101),
 * owner 2026-12-15. The harness AI is the deterministic provider; "[[fail]]"
 * in an answer makes the grader fail, and every real provider is blanked.
 * - a graded answer costs one grading;
 * - a grading that fails costs none;
 * - the same answer sent again costs none;
 * - the sample voice costs none. (A failed TOEIC explanation is covered by a
 *   unit test: the harness AI always answers it.)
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

/** Gradings taken today by one learner, from the harness Redis. */
function used(userId: number): number {
  const keys = redis('--scan', '--pattern', `ai_quota:${userId}:*`)
    .split(/\s+/)
    .filter(Boolean);
  return keys.length ? Number(redis('get', keys[0])) : 0;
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

  console.log(`\nai-grading-refund failures: ${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

void main();
