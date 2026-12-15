/**
 * Writing AI full draft over HTTP on the disposable harness only (:3101),
 * owner 2026-11-19/20. The harness AI is the deterministic provider in
 * writing-deterministic-server.ts: its last task is broken on purpose.
 * - a draft of each of the four forms returns checked tasks and drops the bad
 *   one; an unknown form, a missing topic and a learner are refused;
 * - a drafted e-mail and "Viết câu" exercise is saved, published and graded on
 *   its own scale.
 * The photo search (POST task-image) needs real providers: only its access
 * rules are checked here.
 */
import { randomUUID } from 'node:crypto';
import { call, check, failureCount, newAdmin, newStudent } from './harness-api';
import { harnessQuery } from './harness-db';

const DB = process.env.HARNESS_DB ?? 'dev_qa';

type DraftTask = {
  taskType: string;
  prompt: string;
  keywords?: string[];
  imageBrief?: string;
  wordRange?: number[];
};

async function main() {
  console.log('\n== Writing AI full draft');
  const admin = await newAdmin('wdraft');
  const learner = await newStudent('wdraft-learner');
  const draft = (token: string, body: object) =>
    call('POST', '/admin/writing/ai/full-draft', token, body);

  const email = await draft(admin.token, {
    topic: 'Văn phòng',
    level: 'INTERMEDIATE',
    kind: 'EMAIL',
    count: 3,
  });
  const emailTasks = (email.data?.tasks ?? []) as Array<{ taskType: string }>;
  check(
    'an email draft answers',
    email.status < 300,
    `(status ${email.status})`,
  );
  check(
    'it keeps the valid email tasks and drops the essay',
    emailTasks.length === 2 &&
      emailTasks.every((t) => t.taskType === 'REQUEST') &&
      email.data?.dropped === 1,
    `(${emailTasks.length} tasks, dropped ${email.data?.dropped})`,
  );

  const translation = await draft(admin.token, {
    topic: 'Đồ vật',
    level: 'BASIC',
    kind: 'TRANSLATION',
    count: 4,
  });
  const translationTasks = (translation.data?.tasks ?? []) as Array<{
    taskType: string;
    acceptedAnswers: string[];
  }>;
  check(
    'a translation draft keeps sentences with 2+ answers and drops the one without diacritics',
    translationTasks.length === 3 &&
      translationTasks.every(
        (t) =>
          t.taskType === 'SENTENCE_TRANSLATION' &&
          t.acceptedAnswers.length >= 2,
      ) &&
      translation.data?.dropped === 1,
    `(${translationTasks.length} tasks, dropped ${translation.data?.dropped})`,
  );

  const sentence = await draft(admin.token, {
    topic: 'Họp',
    level: 'BASIC',
    kind: 'SENTENCE',
    count: 3,
  });
  const sentenceTasks = (sentence.data?.tasks ?? []) as DraftTask[];
  check(
    'a "Viết câu" draft keeps tasks with two cue words',
    sentenceTasks.length === 2 &&
      sentenceTasks.every(
        (t) => t.taskType === 'SENTENCE' && t.keywords?.length === 2,
      ),
    `(status ${sentence.status}, ${sentenceTasks.length} tasks)`,
  );
  const picture = await draft(admin.token, {
    topic: 'Họp',
    level: 'BASIC',
    kind: 'PICTURE',
    count: 3,
  });
  const pictureTasks = (picture.data?.tasks ?? []) as DraftTask[];
  check(
    'a picture draft says what each photo must show',
    pictureTasks.length === 2 &&
      pictureTasks.every(
        (t) => t.taskType === 'PICTURE_SENTENCE' && !!t.imageBrief,
      ),
    `(status ${picture.status}, ${pictureTasks.length} tasks)`,
  );

  const unknown = await draft(admin.token, {
    topic: 'x',
    level: 'BASIC',
    kind: 'ESSAY',
  });
  check(
    'an unknown form is refused',
    unknown.status === 400,
    `(status ${unknown.status})`,
  );
  const noTopic = await draft(admin.token, { level: 'BASIC', kind: 'EMAIL' });
  check(
    'a missing topic is refused',
    noTopic.status === 400,
    `(status ${noTopic.status})`,
  );
  const asLearner = await draft(learner.token, {
    topic: 'x',
    level: 'BASIC',
    kind: 'EMAIL',
  });
  check(
    'a learner is refused',
    asLearner.status === 403,
    `(status ${asLearner.status})`,
  );
  const image = (token: string, body: object) =>
    call('POST', '/admin/writing/ai/task-image', token, body);
  const noBrief = await image(admin.token, {});
  const learnerImage = await image(learner.token, { brief: 'x' });
  check(
    'the photo search needs a brief and an admin',
    noBrief.status === 400 && learnerImage.status === 403,
    `(status ${noBrief.status}, ${learnerImage.status})`,
  );

  console.log('\n== A drafted exercise, from the CMS to the grade');
  const publishAndSubmit = async (
    writingKind: 'EMAIL' | 'SENTENCE',
    tasks: DraftTask[],
    answer: string,
    scale: number,
  ) => {
    const created = await call(
      'POST',
      '/admin/skill-content/writing',
      admin.token,
      {
        title: `QA ${writingKind} ${Date.now()}`,
        description: '',
        level: 'BASIC',
        timeLimit: 15,
        passage: '',
        type: writingKind === 'EMAIL' ? 'WRITING_EMAIL' : 'WRITING_PICTURE',
        writingKind,
      },
    );
    const quizId = created.data?.id as number;
    for (const task of tasks) {
      // The body writingDraftQuestion sends from the admin frontend.
      const saved = await call(
        'POST',
        `/admin/skill-content/writing/${quizId}/questions`,
        admin.token,
        {
          type: 'WRITING',
          level: 'BASIC',
          prompt: task.prompt,
          taskType: task.taskType,
          ...(task.keywords ? { keywords: task.keywords } : {}),
          ...(task.wordRange ? { wordRange: task.wordRange } : {}),
        },
      );
      check(`${writingKind}: task saved`, saved.status < 300);
    }
    const published = await call(
      'POST',
      `/admin/skill-content/writing/${quizId}/publish`,
      admin.token,
      { status: 'PUBLISHED' },
    );
    check(
      `${writingKind}: published`,
      published.status < 300,
      `(status ${published.status})`,
    );
    const [questionId] = harnessQuery(
      `select id from "Question" where "quizId" = ${quizId} order by "order", id limit 1`,
      DB,
    )[0];
    const graded = await call(
      'POST',
      `/writing/quizzes/${quizId}/submit`,
      learner.token,
      { answer, clientAttemptId: randomUUID(), questionId: Number(questionId) },
    );
    check(
      `${writingKind}: graded on a scale of ${scale}`,
      graded.status < 300 && graded.data?.maxScore === scale,
      `(status ${graded.status} ${String(graded.message ?? '')}, ${String(graded.data?.score)}/${String(graded.data?.maxScore)})`,
    );
  };
  await publishAndSubmit(
    'EMAIL',
    (email.data?.tasks ?? []) as DraftTask[],
    'Dear Ms. Lan, I would like to ask for one day off next Friday. Thank you.',
    4,
  );
  await publishAndSubmit(
    'SENTENCE',
    sentenceTasks,
    'We have a meeting tomorrow morning.',
    10,
  );

  console.log(`\nwriting-full-draft failures: ${failureCount()}`);
  process.exit(failureCount() ? 1 : 0);
}

void main();
