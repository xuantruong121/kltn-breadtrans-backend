import type { RewardEligibilityService } from './reward-eligibility';
import { GamificationListener } from './gamification.listener';
import { GamificationService } from './gamification.service';
import { PrismaService } from '../../prisma/prisma.service';

describe('GamificationListener', () => {
  let prismaMock: {
    dailyQuest: { findMany: jest.Mock };
    badge: { findFirst: jest.Mock };
    userBadge: { createMany: jest.Mock };
    userStats: { findUnique: jest.Mock; update: jest.Mock; create: jest.Mock };
    pointHistory: { findFirst: jest.Mock };
    dailyBanhEarning: { findUnique: jest.Mock; upsert: jest.Mock };
    speakingRewardLedger: { createMany: jest.Mock };
    speakingExercise: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let gamificationServiceMock: {
    awardXp: jest.Mock;
    awardBanh: jest.Mock;
    awardVocabMasteryReward: jest.Mock;
    awardSpeakingReward: jest.Mock;
    awardBadgeIfEarned: jest.Mock;
    syncBadges: jest.Mock;
    advanceDailyQuestAndGrantRewardsTx: jest.Mock;
    advanceAssignedQuests: jest.Mock;
    assignedQuests: jest.Mock;
    advanceWeeklyExercises: jest.Mock;
    creditWeeklyExercise: jest.Mock;
    creditWeeklyHighScore: jest.Mock;
    creditPronunciation: jest.Mock;
    syncWeeklyStudyDays: jest.Mock;
    awardPetStudyExp: jest.Mock;
  };
  let eligibilityMock: { quiz: jest.Mock; speakingExercise: jest.Mock };
  let listener: GamificationListener;

  beforeEach(() => {
    prismaMock = {
      dailyQuest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 3,
            type: 'LEARN_VOCAB',
            targetValue: 10,
            rewardXP: 15,
            rewardBanh: 5,
            title: 'Học 10 từ vựng',
          },
        ]),
      },
      badge: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      userBadge: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      userStats: {
        findUnique: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      pointHistory: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      dailyBanhEarning: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      speakingRewardLedger: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      speakingExercise: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ taskType: 'RESPOND_TO_QUESTION' }),
      },
      $transaction: jest.fn((callback) => callback(prismaMock)),
    };

    gamificationServiceMock = {
      awardXp: jest.fn().mockResolvedValue({ totalPoints: 100 }),
      awardBanh: jest.fn().mockResolvedValue({ granted: 5, newBalance: 15 }),
      awardVocabMasteryReward: jest
        .fn()
        .mockResolvedValue({ granted: 1, firstMastery: true }),
      awardSpeakingReward: jest.fn().mockResolvedValue({ granted: 5 }),
      awardBadgeIfEarned: jest.fn().mockResolvedValue(true),
      syncBadges: jest.fn().mockResolvedValue([]),
      advanceDailyQuestAndGrantRewardsTx: jest.fn().mockResolvedValue({
        completedNow: true,
        currentValue: 10,
      }),
      advanceAssignedQuests: jest.fn().mockResolvedValue(undefined),
      advanceWeeklyExercises: jest.fn().mockResolvedValue(undefined),
      creditWeeklyExercise: jest.fn().mockResolvedValue(true),
      creditWeeklyHighScore: jest.fn().mockResolvedValue(true),
      creditPronunciation: jest.fn().mockResolvedValue(true),
      syncWeeklyStudyDays: jest.fn().mockResolvedValue(undefined),
      assignedQuests: jest.fn().mockResolvedValue([]),
      awardPetStudyExp: jest.fn().mockResolvedValue(10),
    };

    // These tests cover the rewarded activities (standalone practice);
    // eligibility itself is tested in reward-eligibility.spec.ts.
    eligibilityMock = {
      quiz: jest.fn().mockResolvedValue(true),
      speakingExercise: jest.fn().mockResolvedValue(true),
    };
    listener = new GamificationListener(
      prismaMock as unknown as PrismaService,
      gamificationServiceMock as unknown as GamificationService,
      undefined,
      eligibilityMock as unknown as RewardEligibilityService,
    );
  });

  describe('owner reward policy', () => {
    it('a quiz outside standalone practice (TOEIC writing, course, grammar...) earns nothing', async () => {
      eligibilityMock.quiz.mockResolvedValue(false);
      await listener.handleQuizSubmittedEvent({
        userId: 11,
        quizId: 34,
        score: 90,
        isFirstSubmission: true,
      });
      expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
      expect(gamificationServiceMock.awardBanh).not.toHaveBeenCalled();
      expect(
        gamificationServiceMock.advanceDailyQuestAndGrantRewardsTx,
      ).not.toHaveBeenCalled();
    });

    it('an exam or course recording earns nothing', async () => {
      eligibilityMock.speakingExercise.mockResolvedValue(false);
      await listener.handleSpeakingSubmittedEvent({
        userId: 11,
        submissionId: 9,
        exerciseId: 36,
        overallScore: 8,
      });
      expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
      expect(
        gamificationServiceMock.awardSpeakingReward,
      ).not.toHaveBeenCalled();
    });

    it('without an eligibility decision nothing is paid (fail closed)', async () => {
      const bare = new GamificationListener(
        prismaMock as unknown as PrismaService,
        gamificationServiceMock as unknown as GamificationService,
      );
      await bare.handleQuizSubmittedEvent({ userId: 1, quizId: 1, score: 100 });
      expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
    });
  });

  describe('handleVocabLearnedEvent', () => {
    it('flashcard and vocabulary learning earn no XP, Bánh mì or quest progress', async () => {
      await listener.handleVocabLearnedEvent({
        userId: 11,
        count: 10,
        wordIds: Array.from({ length: 10 }, (_, index) => 101 + index),
        source: 'vocabulary_review',
      });
      expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
      expect(
        gamificationServiceMock.awardVocabMasteryReward,
      ).not.toHaveBeenCalled();
      expect(
        gamificationServiceMock.advanceDailyQuestAndGrantRewardsTx,
      ).not.toHaveBeenCalled();
    });
  });

  describe('handleQuizCompletedEvent', () => {
    it('calculates score 70 as 28 Bánh Mì and delegates quest progression', async () => {
      prismaMock.dailyQuest.findMany.mockResolvedValueOnce([
        {
          id: 5,
          type: 'COMPLETE_QUIZ',
          targetValue: 1,
          rewardXP: 20,
          rewardBanh: 10,
          title: 'Hoàn thành bài kiểm tra',
        },
      ]);

      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 44,
        score: 70,
        isFirstSubmission: true,
      });

      expect(gamificationServiceMock.awardXp).toHaveBeenCalledWith(
        12,
        700,
        'Hoàn thành bài thi (Quiz)',
      );
      // Math.round(70 * 0.4) = 28 Bánh Mì, capped at 40.
      expect(gamificationServiceMock.awardBanh).toHaveBeenCalledWith(
        12,
        28,
        'QUIZ_FIRST_COMPLETION',
        'quiz:44',
        expect.objectContaining({ isCapped: true }),
      );
      expect(
        gamificationServiceMock.advanceAssignedQuests,
      ).toHaveBeenCalledWith(12, expect.any(Array), expect.any(String));
    });

    it.each([
      ['Listening 5/5', 5, 100, 50, 40],
      ['Listening 6/20', 6, 30, 60, 12],
    ])(
      '%s: XP per right answer, Bánh mì by the percent (owner 2026-11-18)',
      async (_label, score, scorePercent, xp, banh) => {
        prismaMock.dailyQuest.findMany.mockResolvedValueOnce([]);

        await listener.handleQuizSubmittedEvent({
          userId: 12,
          quizId: 45,
          score,
          scorePercent,
          isFirstSubmission: true,
        });

        expect(gamificationServiceMock.awardXp).toHaveBeenCalledWith(
          12,
          xp,
          'Hoàn thành bài thi (Quiz)',
        );
        expect(gamificationServiceMock.awardBanh).toHaveBeenCalledWith(
          12,
          banh,
          'QUIZ_FIRST_COMPLETION',
          'quiz:45',
          expect.objectContaining({ isCapped: true }),
        );
      },
    );

    it('a Writing exercise passes its XP explicitly; Bánh mì still comes from the score', async () => {
      prismaMock.dailyQuest.findMany.mockResolvedValueOnce([]);

      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 17,
        score: 92,
        xp: 92,
        isFirstSubmission: true,
      });

      expect(gamificationServiceMock.awardXp).toHaveBeenCalledWith(
        12,
        92,
        'Hoàn thành bài thi (Quiz)',
      );
      // Unchanged Bread rule: Math.round(92 * 0.4) = 37, capped at 40.
      expect(gamificationServiceMock.awardBanh).toHaveBeenCalledWith(
        12,
        37,
        'QUIZ_FIRST_COMPLETION',
        'quiz:17',
        expect.objectContaining({ isCapped: true }),
      );
    });

    it('a picture pays its own Bánh Mì under its own ledger reference (owner 2026-11-24)', async () => {
      prismaMock.dailyQuest.findMany.mockResolvedValueOnce([]);

      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 124,
        questionId: 470,
        score: 80,
        scorePercent: 80,
        xp: 16,
        banh: 6,
        rewardRef: 'quiz:124:q:470',
        quizType: 'WRITING_PICTURE',
        isFirstSubmission: true,
      });

      expect(gamificationServiceMock.awardXp).toHaveBeenCalledWith(
        12,
        16,
        'Hoàn thành bài thi (Quiz)',
      );
      expect(gamificationServiceMock.awardBanh).toHaveBeenCalledWith(
        12,
        6,
        'QUIZ_FIRST_COMPLETION',
        'quiz:124:q:470',
        expect.objectContaining({ isCapped: true }),
      );
    });

    it.each([
      ['zero', 0, 0],
      ['NaN', Number.NaN, 0],
      ['Infinity', Number.POSITIVE_INFINITY, 0],
      ['negative', -5, 0],
      ['above one exercise', 1_000_000, 100],
      ['fractional', 91.6, 92],
    ])(
      'an explicit xp that is %s pays %d and never falls back to score × 10',
      async (_label, xp, expected) => {
        prismaMock.dailyQuest.findMany.mockResolvedValueOnce([]);

        await listener.handleQuizSubmittedEvent({
          userId: 12,
          quizId: 17,
          score: 92,
          xp,
          isFirstSubmission: true,
        });

        if (expected === 0) {
          expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
        } else {
          expect(gamificationServiceMock.awardXp).toHaveBeenCalledWith(
            12,
            expected,
            'Hoàn thành bài thi (Quiz)',
          );
        }
      },
    );

    it('without an explicit xp the existing score × 10 rule applies', async () => {
      prismaMock.dailyQuest.findMany.mockResolvedValueOnce([]);

      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 9,
        score: 8,
        isFirstSubmission: true,
      });

      expect(gamificationServiceMock.awardXp).toHaveBeenCalledWith(
        12,
        80,
        'Hoàn thành bài thi (Quiz)',
      );
    });

    it('a repeated Writing completion earns no XP even with an explicit value', async () => {
      prismaMock.dailyQuest.findMany.mockResolvedValueOnce([]);

      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 17,
        score: 92,
        xp: 92,
        isFirstSubmission: false,
      });

      expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
      expect(gamificationServiceMock.awardBanh).not.toHaveBeenCalled();
    });

    const questTypesOf = () =>
      gamificationServiceMock.advanceAssignedQuests.mock.calls.at(-1)?.[1];

    it('a perfect Reading practice advances the reading and the perfect quests', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 44,
        score: 6,
        scorePercent: 100,
        quizType: 'BILINGUAL_READING',
        isFirstSubmission: false,
      });
      expect(questTypesOf()).toEqual(['DO_READING', 'PERFECT_QUIZ']);
    });

    // `score` counts correct answers; 100 of them is not 100 percent.
    it('the perfect quest reads the percent, not the count of correct answers', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 45,
        score: 100,
        scorePercent: 80,
        quizType: 'LISTENING_PRACTICE',
        isFirstSubmission: false,
      });
      expect(questTypesOf()).toEqual(['DO_LISTENING']);
    });

    it('a Writing practice advances the writing quest only', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 17,
        score: 100,
        scorePercent: 100,
        xp: 100,
        quizType: 'WRITING_EMAIL',
        isFirstSubmission: false,
      });
      expect(questTypesOf()).toEqual(['DO_WRITING']);
    });

    // The badges are checked after every rewarded practice; the rules
    // themselves (10 perfect practices for "Học Bá") are badge-rules.logic.ts.
    it('checks the badges after a rewarded practice, even on a retake', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 9,
        score: 8,
        scorePercent: 100,
        quizType: 'LISTENING_PRACTICE',
        isFirstSubmission: false,
      });
      expect(gamificationServiceMock.syncBadges).toHaveBeenCalledWith(12);
      expect(gamificationServiceMock.awardBadgeIfEarned).not.toHaveBeenCalled();
    });

    // Owner 2026-12-07: a quiz with every question skipped finished the quest.
    it('a practice under 50 percent advances no quest and not the week, but still pays XP', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 47,
        score: 1,
        scorePercent: 49,
        quizType: 'LISTENING_PRACTICE',
        isFirstSubmission: true,
      });
      expect(gamificationServiceMock.awardXp).toHaveBeenCalled();
      expect(questTypesOf()).toEqual([]);
      expect(
        gamificationServiceMock.creditWeeklyExercise,
      ).not.toHaveBeenCalled();
    });

    it('a practice of 50 percent counts for the week as its quiz; a picture as its own exercise', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 48,
        score: 5,
        scorePercent: 50,
        quizType: 'LISTENING_PRACTICE',
        isFirstSubmission: false,
      });
      expect(
        gamificationServiceMock.creditWeeklyExercise,
      ).toHaveBeenLastCalledWith(12, 'QUIZ:48', expect.any(String));
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 49,
        questionId: 301,
        score: 80,
        scorePercent: 80,
        quizType: 'WRITING_PICTURE',
        isFirstSubmission: false,
      });
      expect(
        gamificationServiceMock.creditWeeklyExercise,
      ).toHaveBeenLastCalledWith(12, 'QUIZ:49:Q:301', expect.any(String));
    });

    it('only a practice of 80 percent or more counts for the hard weekly quest', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 50,
        score: 79,
        scorePercent: 79,
        quizType: 'LISTENING_PRACTICE',
        isFirstSubmission: false,
      });
      expect(
        gamificationServiceMock.creditWeeklyHighScore,
      ).not.toHaveBeenCalled();
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 51,
        score: 80,
        scorePercent: 80,
        quizType: 'LISTENING_PRACTICE',
        isFirstSubmission: false,
      });
      expect(
        gamificationServiceMock.creditWeeklyHighScore,
      ).toHaveBeenCalledWith(12, 'QUIZ:51', expect.any(String));
    });

    it('does not assume an event without quiz type is Listening', async () => {
      await listener.handleQuizSubmittedEvent({
        userId: 12,
        quizId: 46,
        score: 100,
        scorePercent: 100,
        isFirstSubmission: false,
      });
      expect(questTypesOf()).toEqual([]);
    });
  });

  describe('handleSpeakingSubmittedEvent', () => {
    it('tells the learner once the speaking rewards are applied (owner 2026-11-17)', async () => {
      const events = { emit: jest.fn() };
      const told = new GamificationListener(
        prismaMock as unknown as PrismaService,
        gamificationServiceMock as unknown as GamificationService,
        events as never,
        eligibilityMock as unknown as RewardEligibilityService,
      );
      gamificationServiceMock.assignedQuests.mockResolvedValueOnce([]);
      await told.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 99,
        exerciseId: 1,
        overallScore: 85,
        isSilentOrNoSpeech: false,
      });
      expect(events.emit).toHaveBeenCalledWith('learning.effects_applied', {
        userId: 15,
      });
    });

    it('awards speaking Bánh Mì with submissionId and advances quest', async () => {
      gamificationServiceMock.assignedQuests.mockResolvedValueOnce([
        {
          id: 9,
          type: 'DO_SPEAKING',
          targetValue: 1,
          rewardXP: 25,
          rewardBanh: 10,
          title: 'Luyện Speaking',
        },
      ]);

      await listener.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 99,
        exerciseId: 1,
        overallScore: 85,
        isSilentOrNoSpeech: false,
      });

      expect(gamificationServiceMock.awardXp).toHaveBeenCalled();
      expect(gamificationServiceMock.awardSpeakingReward).toHaveBeenCalledWith(
        15,
        99,
        85,
        expect.objectContaining({ tx: expect.anything() }),
      );
      expect(
        gamificationServiceMock.advanceDailyQuestAndGrantRewardsTx,
      ).toHaveBeenCalledWith(
        15,
        expect.objectContaining({ id: 9 }),
        1,
        expect.any(String),
        expect.anything(),
      );
    });

    it('a read-aloud advances only the pronunciation quest', async () => {
      prismaMock.speakingExercise.findUnique.mockResolvedValueOnce({
        taskType: 'READ_ALOUD',
      });
      gamificationServiceMock.assignedQuests.mockResolvedValueOnce([
        { id: 9, type: 'DO_SPEAKING', targetValue: 1 },
        { id: 10, type: 'PRACTICE_SPEAKING', targetValue: 3 },
      ]);

      await listener.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 120,
        exerciseId: 1,
        overallScore: 85,
        isSilentOrNoSpeech: false,
      });

      // The pronunciation quest counts DIFFERENT exercises, so it goes through
      // the credit; the free-speech quest is not advanced at all.
      expect(gamificationServiceMock.creditPronunciation).toHaveBeenCalledWith(
        15,
        'SPEAKING:1',
        expect.objectContaining({ id: 10 }),
        expect.any(String),
        expect.anything(),
      );
      expect(
        gamificationServiceMock.advanceDailyQuestAndGrantRewardsTx,
      ).not.toHaveBeenCalled();
    });

    // Owner 2026-12-07: a quest advances only for a practice really done.
    it('a speaking answer under 5/10 still earns XP and Bánh Mì but advances no quest', async () => {
      prismaMock.speakingExercise.findUnique.mockResolvedValueOnce({
        taskType: 'RESPOND_TO_QUESTION',
      });
      gamificationServiceMock.assignedQuests.mockResolvedValueOnce([
        { id: 9, type: 'DO_SPEAKING', targetValue: 1 },
      ]);
      await listener.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 130,
        exerciseId: 5,
        overallScore: 4.9,
        isSilentOrNoSpeech: false,
      });
      expect(gamificationServiceMock.awardXp).toHaveBeenCalled();
      expect(gamificationServiceMock.awardSpeakingReward).toHaveBeenCalled();
      expect(
        gamificationServiceMock.advanceDailyQuestAndGrantRewardsTx,
      ).not.toHaveBeenCalled();
      expect(
        gamificationServiceMock.creditPronunciation,
      ).not.toHaveBeenCalled();
      expect(
        gamificationServiceMock.creditWeeklyExercise,
      ).not.toHaveBeenCalled();
    });

    it('a speaking answer of exactly 5/10 counts for the quest and the week, once per exercise', async () => {
      prismaMock.speakingExercise.findUnique.mockResolvedValueOnce({
        taskType: 'RESPOND_TO_QUESTION',
      });
      gamificationServiceMock.assignedQuests.mockResolvedValueOnce([
        { id: 9, type: 'DO_SPEAKING', targetValue: 1 },
      ]);
      await listener.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 131,
        exerciseId: 5,
        overallScore: 5,
        isSilentOrNoSpeech: false,
      });
      expect(
        gamificationServiceMock.advanceDailyQuestAndGrantRewardsTx,
      ).toHaveBeenCalledTimes(1);
      expect(gamificationServiceMock.creditWeeklyExercise).toHaveBeenCalledWith(
        15,
        'SPEAKING:5',
        expect.any(String),
        expect.anything(),
      );
    });

    it('a speaking answer counts for the hard weekly quest from 8/10, not below', async () => {
      prismaMock.speakingExercise.findUnique.mockResolvedValue({
        taskType: 'RESPOND_TO_QUESTION',
      });
      await listener.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 140,
        exerciseId: 6,
        overallScore: 7.9,
        isSilentOrNoSpeech: false,
      });
      expect(
        gamificationServiceMock.creditWeeklyHighScore,
      ).not.toHaveBeenCalled();
      await listener.handleSpeakingSubmittedEvent({
        userId: 15,
        submissionId: 141,
        exerciseId: 6,
        overallScore: 8,
        isSilentOrNoSpeech: false,
      });
      expect(
        gamificationServiceMock.creditWeeklyHighScore,
      ).toHaveBeenCalledWith(
        15,
        'SPEAKING:6',
        expect.any(String),
        expect.anything(),
      );
    });

    it('treats a repeated speaking settlement as a ledger NOOP without duplicate side effects', async () => {
      prismaMock.dailyQuest.findMany.mockResolvedValue([]);
      // First settlement records XP, Bánh mì, pet EXP, badge and week count;
      // the replay records none.
      prismaMock.speakingRewardLedger.createMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 });

      const payload = {
        userId: 15,
        submissionId: 101,
        exerciseId: 1,
        overallScore: 85,
        isSilentOrNoSpeech: false,
      };

      await listener.handleSpeakingSubmittedEvent(payload);
      await listener.handleSpeakingSubmittedEvent(payload);

      expect(prismaMock.speakingRewardLedger.createMany).toHaveBeenCalledTimes(
        12,
      );
      expect(gamificationServiceMock.awardXp).toHaveBeenCalledTimes(1);
      expect(gamificationServiceMock.syncBadges).toHaveBeenCalledTimes(1);
      expect(
        gamificationServiceMock.creditWeeklyExercise,
      ).toHaveBeenCalledTimes(1);
      expect(
        gamificationServiceMock.creditWeeklyHighScore,
      ).toHaveBeenCalledTimes(1);
      expect(gamificationServiceMock.awardPetStudyExp).toHaveBeenCalledTimes(1);
      expect(gamificationServiceMock.awardSpeakingReward).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe('handleToeicSubmittedEvent', () => {
    it('a TOEIC exam earns no XP or Bánh mì', async () => {
      await listener.handleToeicSubmittedEvent({
        userId: 18,
        examId: 2,
        mode: 'FULL_TEST',
        attemptId: 42,
      });
      expect(gamificationServiceMock.awardXp).not.toHaveBeenCalled();
      expect(gamificationServiceMock.awardBanh).not.toHaveBeenCalled();
    });
  });
});
