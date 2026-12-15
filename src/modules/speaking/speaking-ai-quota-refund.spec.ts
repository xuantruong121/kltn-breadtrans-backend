import {
  refundAiGradingForFailedSubmission,
  refundGradingsForFailedSubmission,
} from './speaking-ai-quota-refund';
import { refundTrialGradingForFailedSubmission } from './speaking-trial-refund';

jest.mock('./speaking-trial-refund', () => ({
  refundTrialGradingForFailedSubmission: jest.fn().mockResolvedValue(false),
}));

/**
 * A Speaking recording takes one AI grading from the learner's daily
 * allowance (10/30/60) when it is sent. One that ends FAILED was never graded,
 * so that grading is given back, once, to the day it was taken from (owner
 * 2026-12-15: a failure of the system is not the learner's).
 */
describe('refundAiGradingForFailedSubmission', () => {
  // 03:00 UTC = 10:00 in Vietnam on 15 Dec: learner day 2026-12-15.
  const submittedAt = new Date('2026-12-15T03:00:00Z');
  const key = 'ai_quota:5:2026-12-15';

  function setup(opts?: {
    role?: 'STUDENT' | 'ADMIN';
    count?: number | null;
    submission?: null;
  }) {
    const counts = new Map<string, number>();
    if (opts?.count !== null) counts.set(key, opts?.count ?? 4);
    const sets = new Map<string, Set<string>>();
    const redis = {
      sadd: jest.fn((k: string, member: string) => {
        const s = sets.get(k) ?? new Set<string>();
        sets.set(k, s);
        if (s.has(member)) return Promise.resolve(0);
        s.add(member);
        return Promise.resolve(1);
      }),
      srem: jest.fn((k: string, member: string) =>
        Promise.resolve(sets.get(k)?.delete(member) ? 1 : 0),
      ),
      expire: jest.fn(() => Promise.resolve(1)),
      // The refund's guarded DECR: never below zero, never creates a key.
      eval: jest.fn((_script: string, _n: number, k: string) => {
        const v = counts.get(k);
        if (v === undefined || v <= 0) return Promise.resolve(-1);
        counts.set(k, v - 1);
        return Promise.resolve(v - 1);
      }),
    };
    const db = {
      speakingSubmission: {
        findUnique: jest.fn().mockResolvedValue(
          opts?.submission === null
            ? null
            : {
                userId: 5,
                submittedAt,
                user: { role: opts?.role ?? 'STUDENT' },
              },
        ),
      },
    };
    return { db, redis, count: () => counts.get(key) };
  }

  it('gives one daily AI grading back to the day it was taken from', async () => {
    const { db, redis, count } = setup();

    const refunded = await refundAiGradingForFailedSubmission(db, redis, 9);

    expect(refunded).toBe(true);
    expect(count()).toBe(3);
    expect(redis.eval).toHaveBeenCalledWith(expect.any(String), 1, key);
  });

  it('gives it back once, however many places mark the recording FAILED', async () => {
    const { db, redis, count } = setup();

    const first = await refundAiGradingForFailedSubmission(db, redis, 9);
    const second = await refundAiGradingForFailedSubmission(db, redis, 9);

    expect([first, second]).toEqual([true, false]);
    expect(count()).toBe(3);
  });

  it('gives nothing back for an admin (admins are never counted)', async () => {
    const { db, redis, count } = setup({ role: 'ADMIN' });

    expect(
      await refundAiGradingForFailedSubmission(db as never, redis as never, 9),
    ).toBe(false);
    expect(count()).toBe(4);
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('never takes the count below zero or makes a key for a day that is gone', async () => {
    const gone = setup({ count: null });
    const zero = setup({ count: 0 });

    expect(
      await refundAiGradingForFailedSubmission(
        gone.db as never,
        gone.redis as never,
        9,
      ),
    ).toBe(false);
    expect(
      await refundAiGradingForFailedSubmission(
        zero.db as never,
        zero.redis as never,
        9,
      ),
    ).toBe(false);
    expect(zero.count()).toBe(0);
    // The "already refunded" mark is taken back, so a later try may still work.
    expect(gone.redis.srem).toHaveBeenCalled();
  });

  it('lets the failure stand when Redis cannot be reached', async () => {
    const { db, redis } = setup();
    redis.sadd.mockRejectedValue(new Error('redis down'));

    await expect(
      refundAiGradingForFailedSubmission(db as never, redis as never, 9),
    ).resolves.toBe(false);
  });

  it('does nothing for a recording that no longer exists', async () => {
    const { db, redis } = setup({ submission: null });

    expect(
      await refundAiGradingForFailedSubmission(db as never, redis as never, 9),
    ).toBe(false);
    expect(redis.sadd).not.toHaveBeenCalled();
  });
});

describe('refundGradingsForFailedSubmission', () => {
  it('gives back the daily grading and the trial grading, each on its own', async () => {
    (refundTrialGradingForFailedSubmission as jest.Mock).mockResolvedValue(
      true,
    );
    const db = {
      speakingSubmission: {
        findUnique: jest.fn().mockResolvedValue({
          userId: 5,
          submittedAt: new Date('2026-12-15T03:00:00Z'),
          user: { role: 'STUDENT' },
        }),
      },
    };
    const redis = {
      sadd: jest.fn().mockResolvedValue(1),
      srem: jest.fn(),
      expire: jest.fn(),
      eval: jest.fn().mockResolvedValue(2),
    };

    await refundGradingsForFailedSubmission(db as never, redis as never, 9);

    expect(redis.eval).toHaveBeenCalledTimes(1);
    expect(refundTrialGradingForFailedSubmission).toHaveBeenCalledWith(
      db,
      redis,
      9,
    );
  });

  it('still gives the trial grading back when the daily one fails', async () => {
    (refundTrialGradingForFailedSubmission as jest.Mock).mockClear();
    const db = {
      speakingSubmission: {
        findUnique: jest.fn().mockRejectedValue(new Error('db down')),
      },
    };

    await refundGradingsForFailedSubmission(db as never, {} as never, 9);

    expect(refundTrialGradingForFailedSubmission).toHaveBeenCalledTimes(1);
  });
});
