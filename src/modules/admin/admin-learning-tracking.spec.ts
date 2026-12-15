import { NotFoundException } from '@nestjs/common';
import { AdminService } from './admin.service';

const table = () => ({
  findMany: jest.fn().mockResolvedValue([]),
  count: jest.fn().mockResolvedValue(0),
});

const emptyTrackingPrisma = () => ({
  user: { findUnique: jest.fn() },
  submission: table(),
  listeningPracticeAttempt: table(),
  speakingSubmission: table(),
  userVocabWordProgress: table(),
  grammarAttempt: table(),
  toeicAttempt: table(),
  learningActivity: table(),
  quiz: table(),
});

const createService = (prisma: any) =>
  new AdminService(prisma, {} as any, {} as any, {} as any, undefined);

const learner = (overrides: any = {}) => ({
  id: 7,
  email: 'learner@example.com',
  role: 'STUDENT',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  lastLoginAt: null,
  profile: { fullName: 'Learner', avatar: null, phone: null },
  stats: { totalBanhRan: 12, streakCount: 3 },
  leaderboard: { totalPoints: 80, weeklyExp: 20, tier: 'Đồng' },
  pet: { level: 2, exp: 15 },
  ...overrides,
});

describe('AdminService learner tracking composition', () => {
  it('rejects an unknown learner without querying tracking data', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      createService(prisma).getLearnerLearningTracking(999),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns safe empty states when a learner has no learning history', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(learner());

    const result = await createService(prisma).getLearnerLearningTracking(7);

    expect(result.overview).toMatchObject({
      recentActivityCount: 0,
    });
    expect(result.skills.speaking.recent).toEqual([]);
    expect(result.recentActivity).toEqual([]);
    expect(result.gamification).toMatchObject({
      streakCount: 3,
      totalPoints: 80,
    });
  });

  it('tells the page when the learner is an anonymized shell', async () => {
    const prisma = emptyTrackingPrisma();
    const at = new Date('2026-12-15T09:00:00.000Z');
    prisma.user.findUnique.mockResolvedValue(
      learner({ email: 'deleted-31-1@deleted.invalid', anonymizedAt: at }),
    );

    const shell = await createService(prisma).getLearnerLearningTracking(7);
    expect(shell.learner.anonymizedAt).toEqual(at);

    prisma.user.findUnique.mockResolvedValue(learner({ anonymizedAt: null }));
    const normal = await createService(prisma).getLearnerLearningTracking(7);
    expect(normal.learner.anonymizedAt).toBeNull();
  });

  it('keeps course completion semantics and maps Speaking dimensions without Prosody', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(
      learner({
        enrollments: [
          {
            class: {
              course: { id: 10, title: 'General English', level: 'B1' },
            },
          },
        ],
      }),
    );
    prisma.speakingSubmission.findMany.mockResolvedValue([
      {
        id: 501,
        status: 'COMPLETED',
        overallScore: 8.4,
        submittedAt: new Date('2026-02-02T00:00:00.000Z'),
        aiFeedback: {
          accuracyScore: 82,
          fluencyScore: 79,
          completenessScore: 91,
          PronScore: 84,
          prosodyScore: 99,
        },
        exercise: {
          id: 21,
          title: 'Read aloud',
          practiceSet: { title: 'Daily Speaking' },
        },
      },
    ]);

    const result = await createService(prisma).getLearnerLearningTracking(7);

    expect(result.skills.speaking.recent[0]).toMatchObject({
      accuracy: 82,
      fluency: 79,
      completeness: 91,
      pronScore: 84,
    });
    expect(result.skills.speaking.recent[0]).not.toHaveProperty('prosody');
  });

  it('names the quiz behind each result so the page can show its learner title', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(learner());
    prisma.submission.findMany.mockResolvedValue([
      {
        id: 1,
        score: 4,
        aiFeedback: null,
        submittedAt: new Date('2026-02-02T00:00:00.000Z'),
        quiz: { id: 49, title: 'Stored title', practiceTopic: null },
      },
    ]);

    const { skills } =
      await createService(prisma).getLearnerLearningTracking(7);

    for (const area of [skills.listening, skills.reading, skills.writing]) {
      expect(area.recent[0]).toMatchObject({ quizId: 49 });
    }
  });

  it('returns the ids and level the page needs to word each row', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(learner());
    prisma.submission.findMany.mockResolvedValue([
      {
        id: 1,
        score: 4,
        aiFeedback: null,
        submittedAt: new Date(),
        quiz: { id: 59, title: 'Stored', practiceLevel: 'BASIC' },
      },
    ]);
    prisma.speakingSubmission.findMany.mockResolvedValue([
      {
        id: 2,
        status: 'COMPLETED',
        overallScore: 5,
        aiFeedback: null,
        submittedAt: new Date(),
        exercise: {
          id: 21,
          title: 'Exercise 2',
          order: 2,
          practiceSet: { id: 'speaking-x', title: 'Library' },
        },
      },
    ]);
    prisma.grammarAttempt.findMany.mockResolvedValue([
      {
        id: 3,
        score: 8,
        createdAt: new Date(),
        topic: { id: 13, title: 'Present Simple', level: 'BASIC' },
      },
    ]);

    const result = await createService(prisma).getLearnerLearningTracking(7);

    expect(result.skills.reading.recent[0]).toMatchObject({
      practiceLevel: 'BASIC',
    });
    expect(result.skills.speaking.recent[0]).toMatchObject({
      setKey: 'speaking-x',
      practiceSetTitle: 'Library',
      order: 2,
    });
    expect(result.grammar.recent[0]).toMatchObject({ topicId: 13 });
  });

  it('names the quiz of a writing activity from its stored title', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(learner());
    prisma.learningActivity.findMany.mockResolvedValue([
      {
        id: 1,
        sourceType: 'WRITING_SUBMISSION',
        title: 'Writing A1 — Shopping — bản sửa 1',
      },
      { id: 2, sourceType: 'QUIZ', title: 'Reading A1 — Policy' },
    ]);
    prisma.quiz.findMany.mockResolvedValue([
      { id: 73, title: 'Writing A1 — Shopping' },
    ]);

    const { recentActivity } =
      await createService(prisma).getLearnerLearningTracking(7);

    expect(recentActivity[0]).toMatchObject({ quizId: 73 });
    expect(recentActivity[1]).toMatchObject({ quizId: null });
  });

  it('counts the whole history, not only the page it returns', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.user.findUnique.mockResolvedValue(learner());
    prisma.submission.count.mockResolvedValue(57);
    prisma.learningActivity.count.mockResolvedValue(143);

    const result = await createService(prisma).getLearnerLearningTracking(7);

    expect(result.skills.reading.attemptCount).toBe(57);
    expect(result.overview.recentActivityCount).toBe(143);
  });

  it('skips the earlier pages of one card', async () => {
    const prisma = emptyTrackingPrisma();
    prisma.learningActivity.count.mockResolvedValue(25);

    const page = await createService(prisma).getLearnerTrackingPage(
      7,
      'activity',
      3,
    );

    expect(page).toMatchObject({ total: 25, page: 3, pageSize: 10 });
    expect(prisma.learningActivity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 20, take: 10 }),
    );
  });

  it('refuses a section the record does not have', async () => {
    await expect(
      createService(emptyTrackingPrisma()).getLearnerTrackingPage(
        7,
        'toString',
        1,
      ),
    ).rejects.toThrow(NotFoundException);
  });
});
