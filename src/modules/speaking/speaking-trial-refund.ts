import { Logger } from '@nestjs/common';
import { SubscriptionSource } from '@prisma/client';
import { isPremiumSpeaking } from './speaking-content-access.logic';

const logger = new Logger('SpeakingTrialRefund');

type RefundRedis = {
  sadd(key: string, member: string): Promise<number>;
  srem(key: string, member: string): Promise<number>;
  hincrby(key: string, field: string, by: number): Promise<number>;
  pexpireat(key: string, at: number): Promise<number>;
};

type RefundDb = {
  speakingSubmission: {
    findUnique(args: unknown): Promise<{
      userId: number;
      submittedAt: Date;
      exercise: {
        isPremiumContent: boolean;
        practiceSet: { scope: string | null; level: string | null } | null;
      };
    } | null>;
  };
  subscription: {
    findMany(args: unknown): Promise<
      Array<{
        id: number;
        source: SubscriptionSource;
        endsAt: Date;
      }>
    >;
  };
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A Speaking recording that ends FAILED was never graded, so the grading the
 * free PLUS trial counted for it (5 paid-level Speaking gradings, see
 * TrialService.takeGrading) is given back. Returns true when a count was
 * handed back.
 *
 * It mirrors what was counted at submit time: standalone practice on
 * paid-level content, sent while a trial ran with no bought plan beside it.
 * Several places can mark a recording FAILED (the worker, the reconciliation
 * sweep), so a per-trial set of recording ids makes the refund happen once.
 * A counter outage lets the failure stand, as the counting itself does.
 */
export async function refundTrialGradingForFailedSubmission(
  db: RefundDb,
  redis: RefundRedis,
  submissionId: number,
): Promise<boolean> {
  try {
    const submission = await db.speakingSubmission.findUnique({
      where: { id: submissionId },
      select: {
        userId: true,
        submittedAt: true,
        exercise: {
          select: {
            isPremiumContent: true,
            practiceSet: { select: { scope: true, level: true } },
          },
        },
      },
    });
    if (!submission) return false;
    const { practiceSet } = submission.exercise;
    if (practiceSet?.scope === 'EXAM_INTERNAL') return false;
    if (!isPremiumSpeaking(submission.exercise as never)) return false;

    const at = submission.submittedAt;
    const running = await db.subscription.findMany({
      where: {
        userId: submission.userId,
        startsAt: { lte: at },
        endsAt: { gt: at },
        planVersion: { plan: { code: { not: 'FREE' } } },
      },
      select: { id: true, source: true, endsAt: true },
    });
    if (running.some((s) => s.source !== SubscriptionSource.TRIAL))
      return false;
    const trial = running.find((s) => s.source === SubscriptionSource.TRIAL);
    if (!trial) return false;

    const countKey = `trial:gradings:${trial.id}`;
    const doneKey = `trial:refunded:${trial.id}`;
    const expiresAt = trial.endsAt.getTime() + DAY_MS;
    if ((await redis.sadd(doneKey, String(submissionId))) !== 1) return false;
    await redis.pexpireat(doneKey, expiresAt);

    const left = await redis.hincrby(countKey, 'SPEAKING', -1);
    if (left < 0) {
      // Nothing was counted (the counter was down at submit time).
      await redis.hincrby(countKey, 'SPEAKING', 1);
      await redis.srem(doneKey, String(submissionId));
      return false;
    }
    return true;
  } catch (error) {
    logger.warn(
      `trial_refund_failed submissionId=${submissionId}: ${String(error).slice(0, 160)}`,
    );
    return false;
  }
}
