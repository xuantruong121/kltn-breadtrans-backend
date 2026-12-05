import { QuizType } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { feedbackSummary } from './feedback-summary';

/** Rows per page of each card on the admin learner record. */
export const TRACKING_PAGE_SIZE = {
  listening: 4,
  speaking: 4,
  reading: 4,
  writing: 4,
  vocabulary: 5,
  grammar: 6,
  exams: 6,
  activity: 10,
};

export type TrackingSection = keyof typeof TRACKING_PAGE_SIZE;

export const isTrackingSection = (value: string): value is TrackingSection =>
  Object.prototype.hasOwnProperty.call(TRACKING_PAGE_SIZE, value);

const asFiniteScore = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const feedbackScore = (feedback: unknown, keys: string[]) => {
  if (!feedback || typeof feedback !== 'object' || Array.isArray(feedback)) {
    return null;
  }
  const record = feedback as Record<string, unknown>;
  for (const key of keys) {
    const score = asFiniteScore(record[key]);
    if (score !== null) return score;
  }
  return null;
};

const pageArgs = (section: TrackingSection, page: number) => ({
  skip: (page - 1) * TRACKING_PAGE_SIZE[section],
  take: TRACKING_PAGE_SIZE[section],
});

// Every list sorts by id as well: rows with the same time must not move
// between two pages.

async function quizResults(
  prisma: PrismaService,
  userId: number,
  section: 'listening' | 'reading' | 'writing',
  types: QuizType[],
  page: number,
) {
  const where = { userId, quiz: { type: { in: types } } };
  const [rows, total] = await Promise.all([
    prisma.submission.findMany({
      where,
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      ...pageArgs(section, page),
      select: {
        id: true,
        score: true,
        aiFeedback: true,
        submittedAt: true,
        quiz: {
          select: { id: true, title: true, type: true, practiceLevel: true },
        },
      },
    }),
    prisma.submission.count({ where }),
  ]);
  return { rows, total };
}

export const learnerTracking = {
  async listening(prisma: PrismaService, userId: number, page: number) {
    const { rows, total } = await quizResults(
      prisma,
      userId,
      'listening',
      [QuizType.LISTENING_PRACTICE],
      page,
    );
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        quizId: item.quiz.id,
        title: item.quiz.title,
        score: item.score,
        submittedAt: item.submittedAt,
      })),
    };
  },

  async reading(prisma: PrismaService, userId: number, page: number) {
    const { rows, total } = await quizResults(
      prisma,
      userId,
      'reading',
      [QuizType.BILINGUAL_READING],
      page,
    );
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        quizId: item.quiz.id,
        title: item.quiz.title,
        practiceLevel: item.quiz.practiceLevel,
        score: item.score,
        submittedAt: item.submittedAt,
      })),
    };
  },

  async writing(prisma: PrismaService, userId: number, page: number) {
    const { rows, total } = await quizResults(
      prisma,
      userId,
      'writing',
      [QuizType.WRITING_PICTURE, QuizType.WRITING_EMAIL],
      page,
    );
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        quizId: item.quiz.id,
        title: item.quiz.title,
        type: item.quiz.type,
        score: item.score,
        feedbackSummary: feedbackSummary(item.aiFeedback),
        submittedAt: item.submittedAt,
      })),
    };
  },

  async speaking(prisma: PrismaService, userId: number, page: number) {
    const where = { userId };
    const [rows, total] = await Promise.all([
      prisma.speakingSubmission.findMany({
        where,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        ...pageArgs('speaking', page),
        select: {
          id: true,
          status: true,
          overallScore: true,
          aiFeedback: true,
          submittedAt: true,
          exercise: {
            select: {
              id: true,
              title: true,
              order: true,
              practiceSet: { select: { id: true, title: true } },
            },
          },
        },
      }),
      prisma.speakingSubmission.count({ where }),
    ]);
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        exerciseId: item.exercise.id,
        exerciseTitle: item.exercise.title,
        practiceSetTitle: item.exercise.practiceSet?.title ?? null,
        setKey: item.exercise.practiceSet?.id ?? null,
        order: item.exercise.order,
        status: item.status,
        submittedAt: item.submittedAt,
        overallScore: item.overallScore,
        accuracy: feedbackScore(item.aiFeedback, ['accuracyScore']),
        fluency: feedbackScore(item.aiFeedback, ['fluencyScore']),
        completeness: feedbackScore(item.aiFeedback, ['completenessScore']),
        pronScore: feedbackScore(item.aiFeedback, [
          'PronScore',
          'pronScore',
          'pronunciationScore',
        ]),
      })),
    };
  },

  async vocabulary(prisma: PrismaService, userId: number, page: number) {
    const where = { userId };
    const [rows, total] = await Promise.all([
      prisma.userVocabWordProgress.findMany({
        where,
        // Postgres puts never-reviewed words first on a plain "desc".
        orderBy: [
          { lastReviewedAt: { sort: 'desc', nulls: 'last' } },
          { id: 'desc' },
        ],
        ...pageArgs('vocabulary', page),
        select: {
          id: true,
          isMastered: true,
          reviewCount: true,
          nextReviewAt: true,
          lastReviewedAt: true,
          word: {
            select: {
              entry: { select: { displayWord: true, meaningVi: true } },
            },
          },
        },
      }),
      prisma.userVocabWordProgress.count({ where }),
    ]);
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        word: item.word.entry.displayWord,
        meaning: item.word.entry.meaningVi,
        isMastered: item.isMastered,
        reviewCount: item.reviewCount,
        nextReviewAt: item.nextReviewAt,
        lastReviewedAt: item.lastReviewedAt,
      })),
    };
  },

  async grammar(prisma: PrismaService, userId: number, page: number) {
    const where = { userId };
    const [rows, total] = await Promise.all([
      prisma.grammarAttempt.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...pageArgs('grammar', page),
        select: {
          id: true,
          score: true,
          createdAt: true,
          topic: { select: { id: true, title: true, level: true } },
        },
      }),
      prisma.grammarAttempt.count({ where }),
    ]);
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        topicId: item.topic.id,
        topic: item.topic.title,
        level: item.topic.level,
        score: item.score,
        attemptedAt: item.createdAt,
      })),
    };
  },

  async exams(prisma: PrismaService, userId: number, page: number) {
    const where = { userId };
    const [rows, total] = await Promise.all([
      prisma.toeicAttempt.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...pageArgs('exams', page),
        select: {
          id: true,
          mode: true,
          status: true,
          createdAt: true,
          submittedAt: true,
          listeningScore: true,
          readingScore: true,
          totalScore: true,
          totalCorrect: true,
          exam: { select: { id: true, title: true, type: true } },
        },
      }),
      prisma.toeicAttempt.count({ where }),
    ]);
    return {
      total,
      items: rows.map((item) => ({
        id: item.id,
        exam: item.exam.title,
        mode: item.mode,
        status: item.status,
        attemptedAt: item.createdAt,
        submittedAt: item.submittedAt,
        listeningScore: item.listeningScore,
        readingScore: item.readingScore,
        totalScore: item.totalScore,
        totalCorrect: item.totalCorrect,
      })),
    };
  },

  async activity(prisma: PrismaService, userId: number, page: number) {
    const where = { userId };
    const [rows, total] = await Promise.all([
      prisma.learningActivity.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        ...pageArgs('activity', page),
        select: {
          id: true,
          type: true,
          title: true,
          detail: true,
          score: true,
          durationSec: true,
          sourceType: true,
          sourceId: true,
          occurredAt: true,
        },
      }),
      prisma.learningActivity.count({ where }),
    ]);

    // A writing activity stores the quiz title of the day plus its question or
    // revision number, and the id of a submission rather than of the quiz.
    const writingTitle = (title: string) =>
      title.replace(/ — (?:Câu \d+\/\d+|bản sửa \d+)$/, '');
    const writingTitles = rows
      .filter((item) => item.sourceType === 'WRITING_SUBMISSION')
      .map((item) => writingTitle(item.title));
    const quizzes = writingTitles.length
      ? await prisma.quiz.findMany({
          where: {
            title: { in: writingTitles },
            type: { in: [QuizType.WRITING_PICTURE, QuizType.WRITING_EMAIL] },
          },
          select: { id: true, title: true },
        })
      : [];
    const quizIds = new Map(quizzes.map((quiz) => [quiz.title, quiz.id]));

    return {
      total,
      items: rows.map((item) => ({
        ...item,
        quizId:
          item.sourceType === 'WRITING_SUBMISSION'
            ? (quizIds.get(writingTitle(item.title)) ?? null)
            : null,
      })),
    };
  },
};
