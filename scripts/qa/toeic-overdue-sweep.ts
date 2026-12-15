/**
 * The background sweep that closes TOEIC exams whose clock ran out while the
 * learner was gone (2026-12-15). Real HTTP on the disposable QA backend
 * (:3101, harness-pg, harness-redis) and the real five-minute cron: the
 * script builds the situations through the API, moves the clocks back in the
 * harness database, then waits for the next tick and reads the rows.
 *
 * Needs `finalization-harness.sh qa-backend <db>` running on a clone that
 * holds a published TOEIC S&W and 4-skill assessment. Takes up to ~6 min.
 *
 * Run: npx ts-node scripts/qa/toeic-overdue-sweep.ts
 */
import { harnessExec, harnessQuery } from './harness-db';
import {
  call,
  check,
  failureCount,
  fourSkillsAssessment,
  newProStudent,
} from './harness-api';

const sql = (text: string) => harnessQuery(text);
const one = (text: string) => sql(text)[0]?.[0] ?? '';

function swAssessmentId(): number {
  const id = one(
    `select id from "ToeicAssessment" where "productFamily" = 'TOEIC_SW' and "publicationStatus" = 'PUBLISHED' order by id desc limit 1`,
  );
  if (!id) throw new Error('no published TOEIC S&W assessment');
  return Number(id);
}

async function startSession(token: string, assessmentId: number) {
  const res = await call(
    'POST',
    `/toeic/assessments/${assessmentId}/attempts`,
    token,
    { idempotencyKey: `qa-${Date.now()}-${Math.random()}` },
  );
  if (res.status >= 300) throw new Error(`start session ${res.status}`);
  return res.data as { id: number; components: any[] };
}

const componentOf = (session: any, kind: string) =>
  session.components.find((c: any) => c.kind === kind);

async function startComponent(token: string, session: any, kind: string) {
  const component = componentOf(session, kind);
  const res = await call(
    'POST',
    `/toeic/assessments/attempts/${session.id}/components/${component.assessmentComponentId ?? component.componentId ?? component.id}/start`,
    token,
  );
  if (res.status >= 300)
    throw new Error(
      `start ${kind} ${res.status} ${JSON.stringify(res.message)}`,
    );
  return res.data;
}

const rowOf = (sessionId: number, kind: string) =>
  sql(
    `select ac.status, ac."submittedAt"::text, ac."startedAt"::text
       from "ToeicAssessmentAttemptComponent" ac
       join "ToeicAssessmentComponent" c on c.id = ac."assessmentComponentId"
      where ac."assessmentAttemptId" = ${sessionId} and c.kind = '${kind}'`,
  )[0] ?? [];
const parentOf = (sessionId: number) =>
  sql(
    `select status, "submittedAt"::text from "ToeicAssessmentAttempt" where id = ${sessionId}`,
  )[0] ?? [];

async function main() {
  const student = await newProStudent('sweep');
  const token = student.token;
  const lr4 = fourSkillsAssessment();
  const swId = swAssessmentId();
  const t0 = Date.now();
  console.log('\n== TOEIC overdue sweep (QA backend :3101)');

  // A. 4-skill: L&R begun, child deadline in the past.
  const four = await startSession(token, lr4.id);
  const fourState = await startComponent(token, four, 'LISTENING_READING');
  const child = Number(
    fourState.components.find((c: any) => c.kind === 'LISTENING_READING')
      .childAttemptId,
  );
  const begin = await call('POST', `/toeic/attempts/${child}/begin`, token);
  check(
    'A: child L&R attempt begun',
    begin.status < 300,
    `status ${begin.status}`,
  );
  harnessExec(
    `update "ToeicAttempt" set deadline = now() - interval '10 minutes', "startedAt" = now() - interval '130 minutes' where id = ${child}`,
  );

  // B. S&W: Speaking opened 25 min ago, Writing not opened.
  const swB = await startSession(token, swId);
  await startComponent(token, swB, 'SPEAKING');
  harnessExec(
    `update "ToeicAssessmentAttemptComponent" ac set "startedAt" = now() - interval '25 minutes'
       from "ToeicAssessmentComponent" c
      where c.id = ac."assessmentComponentId" and c.kind = 'SPEAKING' and ac."assessmentAttemptId" = ${swB.id}`,
  );

  // C. S&W: Speaking closed by the learner, Writing opened 70 min ago.
  const swC = await startSession(token, swId);
  await startComponent(token, swC, 'SPEAKING');
  const speakingC = componentOf(swC, 'SPEAKING');
  const closeSpeaking = await call(
    'POST',
    `/toeic/assessments/attempts/${swC.id}/components/${speakingC.assessmentComponentId ?? speakingC.componentId ?? speakingC.id}/complete`,
    token,
    {},
  );
  check(
    'C: learner closes Speaking',
    closeSpeaking.status < 300,
    `status ${closeSpeaking.status}`,
  );
  await startComponent(token, swC, 'WRITING');
  harnessExec(
    `update "ToeicAssessmentAttemptComponent" ac set "startedAt" = now() - interval '70 minutes'
       from "ToeicAssessmentComponent" c
      where c.id = ac."assessmentComponentId" and c.kind = 'WRITING' and ac."assessmentAttemptId" = ${swC.id}`,
  );

  // D. Standalone L&R, begun, deadline in the past.
  const lrStart = await call(
    'POST',
    `/toeic/exams/${lr4.lrExamId}/attempts`,
    token,
    {
      mode: 'FULL_TEST',
    },
  );
  const standalone = Number(lrStart.data?.id ?? lrStart.data?.attemptId);
  await call('POST', `/toeic/attempts/${standalone}/begin`, token);
  harnessExec(
    `update "ToeicAttempt" set deadline = now() - interval '15 minutes', "startedAt" = now() - interval '135 minutes' where id = ${standalone}`,
  );

  // E. Control: a Speaking section that is still inside its clock.
  const swE = await startSession(token, swId);
  await startComponent(token, swE, 'SPEAKING');

  console.log('   situations built; waiting for the next five-minute tick');
  const done = () =>
    one(`select status from "ToeicAttempt" where id = ${standalone}`) ===
      'SUBMITTED' &&
    rowOf(four.id, 'LISTENING_READING')[0] === 'COMPLETED' &&
    rowOf(swB.id, 'SPEAKING')[0] === 'COMPLETED' &&
    rowOf(swC.id, 'WRITING')[0] === 'COMPLETED';
  while (!done() && Date.now() - t0 < 8 * 60_000)
    await new Promise((r) => setTimeout(r, 15_000));

  const childRow = sql(
    `select status, "submittedAt"::text, deadline::text from "ToeicAttempt" where id = ${child}`,
  )[0];
  check(
    'A: child L&R attempt submitted',
    childRow?.[0] === 'SUBMITTED',
    childRow?.join(' | '),
  );
  check(
    'A: child submittedAt equals its deadline',
    childRow?.[1]?.slice(0, 19) === childRow?.[2]?.slice(0, 19),
  );
  check(
    'A: L&R section completed',
    rowOf(four.id, 'LISTENING_READING')[0] === 'COMPLETED',
  );
  check(
    'A: 4-skill session still open for Speaking and Writing',
    parentOf(four.id)[0] === 'IN_PROGRESS' &&
      rowOf(four.id, 'SPEAKING')[0] === 'NOT_STARTED',
  );

  const speakingB = rowOf(swB.id, 'SPEAKING');
  check(
    'B: Speaking section completed',
    speakingB[0] === 'COMPLETED',
    speakingB.join(' | '),
  );
  check(
    'B: Writing still not opened',
    rowOf(swB.id, 'WRITING')[0] === 'NOT_STARTED',
  );
  check('B: session still in progress', parentOf(swB.id)[0] === 'IN_PROGRESS');
  const minutesB = Number(
    one(
      `select extract(epoch from (ac."submittedAt" - ac."startedAt")) / 60 from "ToeicAssessmentAttemptComponent" ac join "ToeicAssessmentComponent" c on c.id = ac."assessmentComponentId" where c.kind = 'SPEAKING' and ac."assessmentAttemptId" = ${swB.id}`,
    ),
  );
  check(
    'B: Speaking closed at 20 minutes, not at sweep time',
    Math.abs(minutesB - 20) < 0.1,
    `${minutesB} min`,
  );

  check(
    'C: Writing section completed',
    rowOf(swC.id, 'WRITING')[0] === 'COMPLETED',
  );
  check(
    'C: session completed',
    parentOf(swC.id)[0] === 'COMPLETED',
    parentOf(swC.id).join(' | '),
  );

  const attemptD = sql(
    `select status, "submittedAt"::text, deadline::text from "ToeicAttempt" where id = ${standalone}`,
  )[0];
  check(
    'D: standalone L&R submitted at its deadline',
    attemptD?.[0] === 'SUBMITTED' &&
      attemptD[1]?.slice(0, 19) === attemptD[2]?.slice(0, 19),
    attemptD?.join(' | '),
  );

  check(
    'E: section inside its clock untouched',
    rowOf(swE.id, 'SPEAKING')[0] === 'IN_PROGRESS',
  );

  const failures = failureCount();
  console.log(
    failures === 0
      ? '\nTOEIC_OVERDUE_SWEEP=PASS'
      : `\nTOEIC_OVERDUE_SWEEP=FAIL (${failures})`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
