import { Logger } from '@nestjs/common';
import { aiQuotaKey } from '../../common/guards/ai-rate-limit.guard';
import { getLearnerDayKey } from '../../common/time/business-time.util';
import { refundTrialGradingForFailedSubmission } from './speaking-trial-refund';

const logger = new Logger('SpeakingAiQuotaRefund');

type QuotaRedis = {
  sadd(key: string, member: string): Promise<number>;
  srem(key: string, member: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  eval(script: string, keys: number, ...args: string[]): Promise<unknown>;
};

type QuotaDb = {
  speakingSubmission: {
    findUnique(args: unknown): Promise<{
      userId: number;
      submittedAt: Date;
      user: { role: string };
    } | null>;
  };
};

/** Takes one off the day's count only when it is there and above zero. */
const GUARDED_DECR = `
local v = tonumber(redis.call('get', KEYS[1]) or '0')
if v > 0 then return redis.call('decr', KEYS[1]) end
return -1
`;

const TWO_DAYS_SECONDS = 2 * 86400;

/**
 * A Speaking recording takes one AI grading from the learner's daily
 * allowance (10/30/60) when it is sent (SpeakingService.withAiGrading). One
 * that ends FAILED was never graded, so the grading is given back, to the
 * learner day it was taken from (not today's). Returns true when a grading
 * was handed back.
 *
 * Admins are never counted, so nothing is given back for them. Several places
 * can mark a recording FAILED (the worker, the reconciliation sweep), so a
 * per-day set of recording ids makes the refund happen once. The count is
 * never taken below zero and a day whose key is gone is left alone. A Redis
 * outage lets the failure stand, as the counting does.
 */
export async function refundAiGradingForFailedSubmission(
  db: QuotaDb,
  redis: QuotaRedis,
  submissionId: number,
): Promise<boolean> {
  try {
    const submission = await db.speakingSubmission.findUnique({
      where: { id: submissionId },
      select: {
        userId: true,
        submittedAt: true,
        user: { select: { role: true } },
      },
    });
    if (!submission || submission.user.role === 'ADMIN') return false;

    const dayKey = getLearnerDayKey(submission.submittedAt);
    const countKey = aiQuotaKey(submission.userId, dayKey);
    const doneKey = `ai_quota_refunded:${submission.userId}:${dayKey}`;
    if ((await redis.sadd(doneKey, String(submissionId))) !== 1) return false;
    await redis.expire(doneKey, TWO_DAYS_SECONDS);

    const left = Number(await redis.eval(GUARDED_DECR, 1, countKey));
    if (left < 0) {
      // Nothing to give back: the day's count is gone or already at zero.
      await redis.srem(doneKey, String(submissionId));
      return false;
    }
    return true;
  } catch (error) {
    logger.warn(
      `ai_quota_refund_failed submissionId=${submissionId}: ${String(error).slice(0, 160)}`,
    );
    return false;
  }
}

/**
 * Everything a FAILED Speaking recording was charged is given back: the daily
 * AI grading and, during the free PLUS trial, the paid-level Speaking
 * grading. Each is independent: one failing does not stop the other.
 */
export async function refundGradingsForFailedSubmission(
  db: Parameters<typeof refundTrialGradingForFailedSubmission>[0] & QuotaDb,
  redis: Parameters<typeof refundTrialGradingForFailedSubmission>[1] &
    QuotaRedis,
  submissionId: number,
): Promise<void> {
  await refundAiGradingForFailedSubmission(db, redis, submissionId);
  await refundTrialGradingForFailedSubmission(db, redis, submissionId);
}
