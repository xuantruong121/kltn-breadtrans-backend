import type { PracticeSkill } from '@prisma/client';

import { LearningPathService } from './learning-path.service';
import { loadCandidates, loadLearnerState } from './learning-path.catalog';
import type { Candidate } from './recommendation.logic';

jest.mock('./learning-path.catalog', () => ({
  loadCandidates: jest.fn(),
  loadLearnerState: jest.fn(),
}));

const item = (
  skill: PracticeSkill,
  id: number,
  type: Candidate['type'] = 'QUIZ',
): Candidate => ({
  type,
  id,
  skill,
  level: 'BASIC',
  title: `${skill} ${id}`,
  route: `/r/${id}`,
  difficulty: -0.5,
  tracks: [],
  kinds: [],
  planLocked: false,
  requiredPlan: 'FREE',
  minutes: skill === 'WRITING' ? 15 : 10,
});
const CANDIDATES = [
  item('LISTENING', 1),
  item('LISTENING', 2),
  item('READING', 3),
  item('READING', 6),
  { ...item('SPEAKING', 30, 'SPEAKING_SET'), route: '/speaking/30?set=s' },
  item('WRITING', 5),
];
// 10:00 on 26/11 in Vietnam; the learner day began at 00:01 Vietnam time.
const NOW = new Date('2026-11-26T03:00:00.000Z');
const DAY_START = new Date('2026-11-25T17:01:00.000Z');

function service(
  events: unknown[] = [],
  time: { skill: string; seconds: number }[] = [],
  partial: {
    recordings?: { exerciseId: number; overallScore: number }[];
    writingSubmissions?: { quizId: number }[];
    questions?: { id: number; quizId: number; content: unknown }[];
    results?: unknown[];
    latestSubmission?: unknown;
  } = {},
) {
  (loadCandidates as jest.Mock).mockResolvedValue({
    candidates: CANDIDATES,
    setKeyOfExercise: new Map([
      [30, 30],
      [31, 30],
    ]),
    setExercises: new Map([
      [
        30,
        [
          { id: 30, taskType: 'READ_ALOUD' },
          { id: 31, taskType: 'READ_ALOUD' },
        ],
      ],
    ]),
  });
  (loadLearnerState as jest.Mock).mockResolvedValue({
    track: 'GENERAL',
    trackName: 'Chung',
    goal: 'GENERAL',
    skills: {},
    history: new Map(),
    saved: new Set(),
    weakFocus: [],
    now: NOW,
    minutesPerDay: 15,
  });
  const db = {
    learnerProgressEvent: {
      findMany: jest.fn().mockResolvedValue(events),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    studyTime: { findMany: jest.fn().mockResolvedValue(time) },
    learnerProfile: { findUnique: jest.fn().mockResolvedValue(null) },
    grammarTopic: { findMany: jest.fn().mockResolvedValue([]) },
    grammarAttempt: { findMany: jest.fn().mockResolvedValue([]) },
    vocabTopic: { findMany: jest.fn().mockResolvedValue([]) },
    userVocabWordProgress: { findMany: jest.fn().mockResolvedValue([]) },
    speakingSubmission: {
      findMany: jest.fn().mockResolvedValue(partial.recordings ?? []),
    },
    submission: {
      findMany: jest.fn().mockResolvedValue(partial.writingSubmissions ?? []),
      findFirst: jest.fn().mockResolvedValue(partial.latestSubmission ?? null),
    },
    question: {
      findMany: jest.fn().mockResolvedValue(partial.questions ?? []),
    },
    result: { findMany: jest.fn().mockResolvedValue(partial.results ?? []) },
  };
  const svc = new LearningPathService(
    db as never,
    { effectivePlanCode: () => Promise.resolve(null) } as never,
    {
      unlockedLevels: () =>
        Promise.resolve({
          LISTENING: 'BASIC',
          READING: 'BASIC',
          SPEAKING: 'BASIC',
          WRITING: 'BASIC',
        }),
    } as never,
  );
  return { svc, db };
}

describe('LearningPathService.today: four skills a day (2026-11-26)', () => {
  it('gives one slot per skill and keeps a skill done today as done', async () => {
    const { svc, db } = service([
      {
        skill: 'LISTENING',
        contentType: 'QUIZ',
        contentId: 1,
        scorePercent: 80,
        createdAt: new Date('2026-11-26T02:00:00.000Z'),
      },
    ]);
    const today = await svc.today(7, NOW);

    expect(db.learnerProgressEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 7, createdAt: { gte: DAY_START } },
      }),
    );
    expect(db.studyTime.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 7, dayKey: '2026-11-26' } }),
    );
    expect(today.dayKey).toBe('2026-11-26');
    expect(today.slots.map((s) => [s.skill, s.state])).toEqual([
      ['LISTENING', 'DONE'],
      ['READING', 'TODO'],
      ['SPEAKING', 'TODO'],
      ['WRITING', 'TODO'],
    ]);
    expect(today.slots[0]).toMatchObject({
      item: { contentId: 1, skill: 'LISTENING' },
      done: { items: 1, scorePercent: 80 },
    });
    expect(today.balance).toBeNull();
    // The old list keeps the open picks still to do.
    expect(today.items.map((i) => i.skill)).toEqual([
      'READING',
      'SPEAKING',
      'WRITING',
    ]);
    // "Bài khác" repeats neither the picks nor today's item.
    const picked = today.slots
      .filter((s) => s.state === 'TODO')
      .map((s) => `${s.item!.contentType}:${s.item!.contentId}`);
    const more = today.more.map((m) => `${m.contentType}:${m.contentId}`);
    expect(more).not.toContain('QUIZ:1');
    for (const key of picked) expect(more).not.toContain(key);
  });

  it('25 minutes of listening today suggests the skills not touched yet', async () => {
    const { svc } = service([], [{ skill: 'LISTENING', seconds: 1500 }]);
    const today = await svc.today(7, NOW);
    expect(today.balance).toEqual({
      skill: 'LISTENING',
      minutes: 25,
      items: 0,
      suggest: ['READING', 'SPEAKING', 'WRITING'],
    });
    expect(today.slots.filter((s) => s.nudged).map((s) => s.skill)).toEqual([
      'READING',
      'SPEAKING',
      'WRITING',
    ]);
  });

  it('a speaking exercise done today marks its set as done', async () => {
    const { svc } = service([
      {
        skill: 'SPEAKING',
        contentType: 'SPEAKING_SET',
        contentId: 31,
        scorePercent: 65,
        createdAt: new Date('2026-11-26T01:00:00.000Z'),
      },
    ]);
    const today = await svc.today(7, NOW);
    const speaking = today.slots.find((s) => s.skill === 'SPEAKING')!;
    expect(speaking).toMatchObject({
      state: 'DONE',
      item: { contentType: 'SPEAKING_SET', contentId: 30 },
      done: { items: 1, scorePercent: 65 },
    });
  });
});

describe('LearningPathService.today: an exercise left half way (2026-12-14)', () => {
  const recording = {
    skill: 'SPEAKING',
    contentType: 'SPEAKING_SET',
    contentId: 30,
    scorePercent: 84,
    createdAt: new Date('2026-11-26T02:00:00.000Z'),
  };

  it('keeps a half recorded set to do and opens its next question', async () => {
    const { svc } = service([recording], [], {
      recordings: [{ exerciseId: 30, overallScore: 8.4 }],
    });
    const slot = (await svc.today(7, NOW)).slots[2];
    expect(slot).toMatchObject({
      skill: 'SPEAKING',
      state: 'TODO',
      done: null,
      doing: { answered: 1, total: 2 },
      item: { contentId: 30, route: '/speaking/31?set=s' },
    });
  });

  it('a fully recorded set is done, with the average of its questions', async () => {
    const { svc } = service([recording], [], {
      recordings: [
        { exerciseId: 30, overallScore: 8.4 },
        { exerciseId: 31, overallScore: 6 },
      ],
    });
    const slot = (await svc.today(7, NOW)).slots[2];
    expect(slot).toMatchObject({
      state: 'DONE',
      doing: null,
      done: { items: 1, scorePercent: 72 },
    });
  });

  it('shows a Writing exercise with some tasks graded today as half done', async () => {
    const { svc } = service([], [], {
      writingSubmissions: [{ quizId: 5 }],
      questions: [
        { id: 51, quizId: 5, content: {} },
        { id: 52, quizId: 5, content: {} },
      ],
      results: [
        {
          questionId: 51,
          score: 9,
          submission: {
            id: 1,
            submittedAt: NOW,
            aiFeedback: '{"maxScore":10}',
          },
        },
      ],
    });
    const today = await svc.today(7, NOW);
    expect(today.slots[3]).toMatchObject({
      skill: 'WRITING',
      state: 'TODO',
      doing: { answered: 1, total: 2 },
      item: { contentId: 5 },
    });
    expect(today.more.map((m) => m.contentId)).not.toContain(5);
  });

  it('leaves picture sets alone: each picture is its own exercise', async () => {
    const { svc } = service([], [], {
      writingSubmissions: [{ quizId: 5 }],
      questions: [
        { id: 51, quizId: 5, content: { taskType: 'PICTURE_SENTENCE' } },
        { id: 52, quizId: 5, content: { taskType: 'PICTURE_SENTENCE' } },
      ],
    });
    const slot = (await svc.today(7, NOW)).slots[3];
    expect(slot.doing).toBeNull();
  });
});

describe('LearningPathService.today: what a done slot got (2026-12-14)', () => {
  const done = (
    skill: PracticeSkill,
    contentId: number,
    scorePercent: number,
    contentType = 'QUIZ',
  ) => ({
    skill,
    contentType,
    contentId,
    scorePercent,
    createdAt: new Date('2026-11-26T02:00:00.000Z'),
  });
  const graded = (questionId: number, score: number, max: number, id = 1) => ({
    questionId,
    score,
    submission: {
      id,
      submittedAt: NOW,
      aiFeedback: JSON.stringify({ maxScore: max }),
    },
  });

  it('Listening: right answers out of the questions of the latest attempt', async () => {
    const { svc, db } = service([done('LISTENING', 1, 80)], [], {
      latestSubmission: {
        results: [true, true, true, true, false].map((isCorrect) => ({
          isCorrect,
        })),
      },
    });
    const slot = (await svc.today(7, NOW)).slots[0];
    expect(slot.done).toEqual({
      items: 1,
      scorePercent: 80,
      result: { kind: 'CORRECT', correct: 4, total: 5 },
    });
    expect(db.submission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 7, quizId: 1 },
        orderBy: { submittedAt: 'desc' },
      }),
    );
  });

  it('Writing with one task: the AI score on the scale of that task', async () => {
    const { svc } = service([done('WRITING', 5, 30)], [], {
      questions: [{ id: 51, quizId: 5, content: {} }],
      results: [graded(51, 3, 10)],
    });
    const slot = (await svc.today(7, NOW)).slots[3];
    expect(slot.done?.result).toEqual({ kind: 'AI', score: 3, max: 10 });
  });

  it('Writing with several tasks: how many, and their average out of 10', async () => {
    const { svc } = service([done('WRITING', 5, 70)], [], {
      questions: [
        { id: 51, quizId: 5, content: {} },
        { id: 52, quizId: 5, content: {} },
      ],
      results: [graded(51, 9, 10), graded(52, 2, 4)],
    });
    const slot = (await svc.today(7, NOW)).slots[3];
    expect(slot.done?.result).toEqual({
      kind: 'AVERAGE',
      tasks: 2,
      score: 7,
    });
  });

  it('pictures stand alone: the newest graded picture', async () => {
    const picture = { taskType: 'PICTURE_SENTENCE' };
    const { svc } = service([done('WRITING', 5, 67)], [], {
      questions: [
        { id: 51, quizId: 5, content: picture },
        { id: 52, quizId: 5, content: picture },
      ],
      results: [graded(52, 2, 3, 9), graded(51, 1, 3, 4)],
    });
    const slot = (await svc.today(7, NOW)).slots[3];
    expect(slot.done?.result).toEqual({ kind: 'AI', score: 2, max: 3 });
  });

  it('Speaking: a finished set shows the average of its questions', async () => {
    const { svc } = service([done('SPEAKING', 30, 84, 'SPEAKING_SET')], [], {
      recordings: [
        { exerciseId: 30, overallScore: 8.4 },
        { exerciseId: 31, overallScore: 6 },
      ],
    });
    const slot = (await svc.today(7, NOW)).slots[2];
    expect(slot.done?.result).toEqual({
      kind: 'AVERAGE',
      tasks: 2,
      score: 7.2,
    });
  });

  it('says nothing about a result it cannot find', async () => {
    const { svc } = service([done('READING', 3, 100)]);
    const slot = (await svc.today(7, NOW)).slots[1];
    expect(slot.done?.result).toBeNull();
  });
});
