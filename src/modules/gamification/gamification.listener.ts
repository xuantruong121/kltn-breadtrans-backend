import { Injectable, Logger, Optional } from '@nestjs/common';
import { RewardEligibilityService } from './reward-eligibility';
import {
  meetsQuestThreshold,
  questTypeForSpeaking,
  questTypesForQuiz,
  speakingMeetsQuestThreshold,
} from './daily-quest-catalog';
import { quizCreditScope, speakingCreditScope } from './quest-credit.logic';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Prisma, QuizType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { GamificationService, getTodayDateKey } from './gamification.service';
import { quizBanhReward, rewardPercent } from './quiz-reward.logic';
import {
  highScoreMeetsThreshold,
  QUIZ_XP_REASON,
  SPEAKING_XP_REASON,
} from './weekly-quest.logic';

@Injectable()
export class GamificationListener {
  private readonly logger = new Logger(GamificationListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gamificationService: GamificationService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional() private readonly eligibility?: RewardEligibilityService,
  ) {}

  // Called by LearningEffectsQueueService for every quiz.submitted.
  async handleQuizSubmittedEvent(payload: {
    userId: number;
    quizId?: number;
    score: number;
    /** XP to award when the score is not a count of correct answers (Writing). */
    xp?: number;
    quizType?: QuizType | (string & {});
    /** Percent correct; `score` is a count of correct answers for quizzes. */
    scorePercent?: number | null;
    isFirstSubmission?: boolean;
    /** The day the learner submitted (Vietnam); the quests count on it. */
    dateKey?: string;
    /** One picture of "Viết câu theo tranh" (owner 2026-11-24). */
    questionId?: number;
    /** Bánh Mì to give instead of quizBanhReward (a picture pays a fifth). */
    banh?: number;
    /** Ledger reference of this reward; defaults to the quiz. */
    rewardRef?: string;
  }) {
    this.logger.log(
      `Handling quiz.submitted event for user ${payload.userId} with score ${payload.score} (firstSubmission: ${payload.isFirstSubmission})`,
    );
    // Only standalone Listening/Reading/Writing practice earns XP, Bánh mì,
    // quest progress or badges (reward-eligibility.ts). Fail closed.
    if (!(await this.eligibility?.quiz(payload.quizId))) {
      this.logger.log(
        `quiz.submitted for quiz ${payload.quizId}: not a rewarded activity, no reward`,
      );
      return;
    }

    try {
      // XP only for first submission
      // An explicit xp (Writing: one point per percent) replaces score × 10.
      // It is computed server-side; still, a present but invalid value pays
      // nothing rather than falling back to score × 10, and it never exceeds
      // one completed exercise (100).
      const baseXp =
        payload.xp === undefined
          ? payload.score * 10
          : Number.isFinite(payload.xp)
            ? Math.min(100, Math.max(0, Math.round(payload.xp)))
            : 0;
      const xpEarned = payload.isFirstSubmission === false ? 0 : baseXp;

      if (xpEarned > 0) {
        const leaderboard = await this.gamificationService.awardXp(
          payload.userId,
          xpEarned,
          QUIZ_XP_REASON,
        );
        // The pet grows with study, on the same first completion as the XP.
        await this.gamificationService.awardPetStudyExp(payload.userId);

        // Banh only for first submission (idempotent via quizId), 10 to 40
        // by the percent of the answer (quiz-reward.logic.ts, owner
        // 2026-11-18): Listening and Reading always paid 10 before.
        if (payload.quizId && payload.isFirstSubmission !== false) {
          const percent = rewardPercent(payload);
          const banhReward =
            payload.banh !== undefined && Number.isFinite(payload.banh)
              ? Math.max(0, Math.round(payload.banh))
              : quizBanhReward(percent);
          if (banhReward > 0) {
            await this.gamificationService.awardBanh(
              payload.userId,
              banhReward,
              'QUIZ_FIRST_COMPLETION',
              payload.rewardRef ?? `quiz:${payload.quizId}`,
              {
                isCapped: true,
                metadata: { score: payload.score, scorePercent: percent },
              },
            );
          }
        }

        // Badge: 100 points total
        const firstBadge = await this.prisma.badge.findFirst({
          where: { name: 'Thợ săn điểm số' },
        });
        if (firstBadge && leaderboard && leaderboard.totalPoints >= 100) {
          // ON CONFLICT DO NOTHING (audit C5): a badge given by another
          // path at the same moment no longer fails this whole handler.
          const { count } = await this.prisma.userBadge.createMany({
            data: [{ userId: payload.userId, badgeId: firstBadge.id }],
            skipDuplicates: true,
          });
          if (count === 1) {
            this.logger.log(
              `Awarded badge ${firstBadge.name} to user ${payload.userId}`,
            );
          }
        }
      }

      // Badges: the XP badges after the points above, and "Học Bá" after a
      // perfect practice (10 different ones are needed, badge-rules.logic.ts).
      // `score` counts correct answers, so the percent decides.
      await this.gamificationService.syncBadges(payload.userId);

      // Daily quest progress: only the quests assigned to this learner today
      // (daily-quest-catalog.ts), by the kind of practice and its percent.
      const today = payload.dateKey ?? getTodayDateKey('Asia/Ho_Chi_Minh');
      await this.gamificationService.advanceAssignedQuests(
        payload.userId,
        questTypesForQuiz(payload.quizType, Number(payload.scorePercent ?? 0)),
        today,
      );
      // The week's "10 bài": a different exercise each time, and only one
      // that was really done (owner 2026-12-07).
      if (
        payload.quizId &&
        meetsQuestThreshold(Number(payload.scorePercent ?? 0))
      ) {
        await this.gamificationService.creditWeeklyExercise(
          payload.userId,
          quizCreditScope(payload.quizId, payload.questionId),
          today,
        );
        // The hard one: the same exercise, but scored from 80 percent.
        if (highScoreMeetsThreshold(Number(payload.scorePercent ?? 0))) {
          await this.gamificationService.creditWeeklyHighScore(
            payload.userId,
            quizCreditScope(payload.quizId, payload.questionId),
            today,
          );
        }
      }
    } catch (error) {
      this.logger.error(
        `Failed to handle gamification for user ${payload.userId}`,
        error,
      );
    }
  }

  private isUniqueConstraint(err: unknown): boolean {
    const errorObj = err as { code?: string; message?: string } | null;
    return (
      errorObj?.code === 'P2002' ||
      (typeof errorObj?.message === 'string' &&
        errorObj.message.includes('Unique constraint'))
    );
  }

  private async executeRewardEffect(
    submissionId: number | undefined,
    userId: number,
    rewardType: string,
    reference: string,
    effectFn: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<boolean> {
    if (!submissionId) {
      await effectFn(this.prisma);
      return true;
    }

    const runWithTx = async (tx: Prisma.TransactionClient) => {
      const txWithLedger = tx as unknown as {
        speakingRewardLedger?: {
          createMany: (args: {
            data: {
              submissionId: number;
              userId: number;
              rewardType: string;
              reference: string;
            }[];
            skipDuplicates: boolean;
          }) => Promise<{ count: number }>;
        };
      };
      if (
        txWithLedger.speakingRewardLedger &&
        typeof txWithLedger.speakingRewardLedger.createMany === 'function'
      ) {
        // Reserve the effect before mutating XP/Bánh Mì. `createMany` maps to
        // INSERT ... ON CONFLICT DO NOTHING in PostgreSQL, so a retry becomes a
        // clean NOOP instead of deliberately producing a duplicate-key error.
        const reservation = await txWithLedger.speakingRewardLedger.createMany({
          data: [
            {
              submissionId,
              userId,
              rewardType,
              reference,
            },
          ],
          skipDuplicates: true,
        });
        if (reservation.count === 0) {
          this.logger.log(
            `Reward effect ${rewardType} already processed for submission #${submissionId} (${reference}). Skipping.`,
          );
          return false;
        }
      }
      await effectFn(tx);
      return true;
    };

    try {
      let applied: boolean;
      if (typeof this.prisma.$transaction === 'function') {
        applied = await this.prisma.$transaction(runWithTx);
      } else {
        applied = await runWithTx(this.prisma);
      }
      return applied;
    } catch (err: unknown) {
      if (this.isUniqueConstraint(err)) {
        this.logger.log(
          `Reward effect ${rewardType} already processed for submission #${submissionId} (${reference}). Skipping.`,
        );
        return false;
      }
      throw err;
    }
  }

  @OnEvent('speaking.submitted')
  async handleSpeakingSubmittedEvent(
    payload: {
      userId: number;
      submissionId?: number;
      exerciseId?: number;
      overallScore: number;
      isSilentOrNoSpeech?: boolean;
    },
    options: { rethrow?: boolean } = {},
  ) {
    this.logger.log(
      `Handling speaking.submitted event for user ${payload.userId} with score ${payload.overallScore} (submissionId: ${payload.submissionId})`,
    );

    // Exam recordings are graded but never rewarded.
    if (!(await this.eligibility?.speakingExercise(payload.exerciseId))) {
      this.logger.log(
        `speaking.submitted for exercise ${payload.exerciseId}: not a rewarded activity, no reward`,
      );
      return;
    }

    try {
      if (payload.isSilentOrNoSpeech) return;

      // 1. XP for speaking practice (min 10, max 50) - atomic per submission
      const xpEarned = Math.max(10, Math.round(payload.overallScore * 5));
      if (xpEarned > 0) {
        const xpReason = payload.submissionId
          ? `${SPEAKING_XP_REASON} #${payload.submissionId}`
          : SPEAKING_XP_REASON;
        const xpRef = payload.submissionId
          ? `xp:speaking:${payload.submissionId}`
          : xpReason;

        const awarded = await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'XP',
          xpRef,
          async (tx) => {
            const alreadyAwarded = payload.submissionId
              ? await tx.pointHistory.findFirst({
                  where: { userId: payload.userId, reason: xpReason },
                  select: { id: true },
                })
              : null;
            if (!alreadyAwarded) {
              await this.gamificationService.awardXp(
                payload.userId,
                xpEarned,
                xpReason,
                { tx },
              );
            }
          },
        );
        if (awarded && this.eventEmitter) {
          this.eventEmitter.emit('gamification.xp_earned', {
            userId: payload.userId,
            points: xpEarned,
          });
        }
      }

      // 2. Bánh Mì for speaking (atomic 3/day quota, idempotent per submissionId)
      if (payload.submissionId) {
        const banhRef = `banh:speaking:${payload.submissionId}`;
        await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'BANH',
          banhRef,
          async (tx) => {
            await this.gamificationService.awardSpeakingReward(
              payload.userId,
              payload.submissionId!,
              payload.overallScore,
              { tx },
            );
          },
        );
      }

      // 2b. Pet EXP for the practice, once per submission
      if (payload.submissionId) {
        await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'PET',
          `pet:speaking:${payload.submissionId}`,
          async (tx) => {
            await this.gamificationService.awardPetStudyExp(payload.userId, {
              tx,
            });
          },
        );
      }

      // 3. Badges: a high score may complete "Giọng Đọc Vàng" (10 different
      // exercises at 8/10, badge-rules.logic.ts). Inside the ledger, so a
      // crash here is retried and the badge is not granted twice.
      const isHighScore =
        payload.overallScore >= 80 ||
        (payload.overallScore <= 10 && payload.overallScore >= 8.0);
      if (isHighScore) {
        await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'BADGE',
          payload.submissionId
            ? `badge:speaking:${payload.submissionId}`
            : `badge:speaking:${payload.userId}:gold`,
          async (tx) => {
            await this.gamificationService.syncBadges(payload.userId, { tx });
          },
        );
      }

      // 4. Daily quest progress: free speech counts for DO_SPEAKING, read-aloud
      // and pronunciation drills for PRACTICE_SPEAKING, and only when that
      // quest is assigned to the learner today (daily-quest-catalog.ts).
      const today = getTodayDateKey('Asia/Ho_Chi_Minh');
      const exercise =
        this.prisma.speakingExercise &&
        typeof this.prisma.speakingExercise.findUnique === 'function'
          ? await this.prisma.speakingExercise.findUnique({
              where: { id: payload.exerciseId },
              select: { taskType: true },
            })
          : null;
      // Only a really done answer advances a quest (owner 2026-12-07).
      const questType = questTypeForSpeaking(
        exercise?.taskType,
        payload.overallScore,
      );
      const activeQuests = questType
        ? (
            await this.gamificationService.assignedQuests(payload.userId, today)
          ).filter((quest) => quest.type === questType)
        : [];

      for (const quest of activeQuests) {
        const existingProgress =
          this.prisma.userQuestProgress &&
          typeof this.prisma.userQuestProgress.findUnique === 'function'
            ? await this.prisma.userQuestProgress.findUnique({
                where: {
                  userId_questId_dateKey: {
                    userId: payload.userId,
                    questId: quest.id,
                    dateKey: today,
                  },
                },
              })
            : null;
        if (existingProgress?.isCompleted) {
          continue;
        }

        const questRef = payload.submissionId
          ? `quest:${quest.id}:speaking:${payload.submissionId}`
          : `quest:${quest.id}:user:${payload.userId}:${today}`;

        await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'QUEST',
          questRef,
          async (tx) => {
            // Read-aloud counts 3 DIFFERENT exercises a day; a repeat adds nothing.
            if (quest.type === 'PRACTICE_SPEAKING' && payload.exerciseId) {
              await this.gamificationService.creditPronunciation(
                payload.userId,
                speakingCreditScope(payload.exerciseId),
                quest,
                today,
                tx,
              );
              return;
            }
            await this.gamificationService.advanceDailyQuestAndGrantRewardsTx(
              payload.userId,
              quest,
              1,
              today,
              tx,
            );
          },
        );
      }
      // The week's exercise count, once per submission like the effects above:
      // a different exercise each time, and only one that was really done.
      if (
        payload.submissionId &&
        payload.exerciseId &&
        speakingMeetsQuestThreshold(payload.overallScore)
      ) {
        await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'QUEST',
          `weekly:speaking:${payload.submissionId}`,
          async (tx) => {
            await this.gamificationService.creditWeeklyExercise(
              payload.userId,
              speakingCreditScope(payload.exerciseId as number),
              today,
              tx,
            );
          },
        );
      }
      if (
        payload.submissionId &&
        payload.exerciseId &&
        highScoreMeetsThreshold(payload.overallScore, 'speaking')
      ) {
        await this.executeRewardEffect(
          payload.submissionId,
          payload.userId,
          'QUEST',
          `weekly-high:speaking:${payload.submissionId}`,
          async (tx) => {
            await this.gamificationService.creditWeeklyHighScore(
              payload.userId,
              speakingCreditScope(payload.exerciseId as number),
              today,
              tx,
            );
          },
        );
      }
      // Open pages refetch the streak, XP and Bánh Mì now (no reload needed).
      this.eventEmitter?.emit('learning.effects_applied', {
        userId: payload.userId,
      });
    } catch (error) {
      this.logger.error(
        `Failed to handle speaking gamification for user ${payload.userId}`,
        error,
      );
      if (options.rethrow) throw error;
    }
  }

  // Owner policy (reward-eligibility.ts): a flashcard word pays only XP,
  // awarded by VocabService (awardVocabWordXp, owner 2026-11-18); it earns no
  // Bánh mì or quest progress here. Mastery itself is stored by VocabService.
  @OnEvent('vocab.learned')
  // eslint-disable-next-line @typescript-eslint/require-await
  async handleVocabLearnedEvent(payload: {
    userId: number;
    count: number;
    wordId?: number;
    wordIds?: number[];
    source?: string;
  }): Promise<void> {
    this.logger.log(
      `vocab.learned for user ${payload.userId} (${payload.count}): XP only, awarded by VocabService; no Bánh mì or quest`,
    );
  }

  /** An arena win may complete "Đấu Sĩ Bất Bại" (5 wins in a row). */
  @OnEvent('arena.match_won')
  async handleArenaMatchWon(payload: { userId: number; matchId: string }) {
    try {
      await this.gamificationService.syncBadges(payload.userId);
    } catch (error) {
      this.logger.error(
        `Failed to award the arena badge to user ${payload.userId} (match ${payload.matchId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  @OnEvent('gamification.xp_earned')
  async handleXpEarnedEvent(payload: { userId: number; points: number }) {
    if (payload.points <= 0) return;
    this.logger.log(
      `Handling gamification.xp_earned event for user ${payload.userId}`,
    );
    try {
      const today = getTodayDateKey('Asia/Ho_Chi_Minh');
      await this.gamificationService.syncWeeklyStudyDays(payload.userId, today);
      const activeQuests = await this.prisma.dailyQuest.findMany({
        where: { isActive: true, type: 'EARN_XP' },
      });

      for (const quest of activeQuests) {
        await this.gamificationService.advanceDailyQuestAndGrantRewardsTx(
          payload.userId,
          quest,
          payload.points,
          today,
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to handle gamification.xp_earned for user ${payload.userId}`,
        error,
      );
    }
  }

  // Owner policy: TOEIC exams earn no XP or Bánh mì; results and history
  // are stored by ToeicService.
  @OnEvent('toeic.submitted')
  // eslint-disable-next-line @typescript-eslint/require-await
  async handleToeicSubmittedEvent(payload: {
    userId: number;
    examId: number;
    mode?: string;
    attemptId?: number;
  }): Promise<void> {
    this.logger.log(
      `toeic.submitted for user ${payload.userId} (exam ${payload.examId}): not a rewarded activity, no reward`,
    );
  }
}
