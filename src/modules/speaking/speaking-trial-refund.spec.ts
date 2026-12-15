import { SubscriptionSource } from '@prisma/client';
import { refundTrialGradingForFailedSubmission } from './speaking-trial-refund';

/**
 * A recording that ends FAILED was never graded, so the free PLUS trial gives
 * its paid-level Speaking grading back (owner 2026-12-15). The count is only
 * given back when the recording was counted: paid-level content, standalone
 * practice, sent during the trial, and once per recording.
 */
describe('refundTrialGradingForFailedSubmission', () => {
  const submittedAt = new Date('2026-12-15T03:00:00Z');
  const trial = {
    id: 77,
    source: SubscriptionSource.TRIAL,
    startsAt: new Date('2026-12-14T00:00:00Z'),
    endsAt: new Date('2026-12-17T00:00:00Z'),
  };

  function setup(opts?: {
    level?: 'STARTER' | 'BASIC' | 'INTERMEDIATE' | 'ADVANCED';
    scope?: string;
    subscriptions?: Array<{ id: number; source: SubscriptionSource }>;
    submission?: null;
    used?: number;
  }) {
    const store = new Map<string, Map<string, number>>();
    const sets = new Map<string, Set<string>>();
    store.set('trial:gradings:77', new Map([['SPEAKING', opts?.used ?? 3]]));
    const redis = {
      sadd: jest.fn((key: string, member: string) => {
        const s = sets.get(key) ?? new Set<string>();
        sets.set(key, s);
        if (s.has(member)) return Promise.resolve(0);
        s.add(member);
        return Promise.resolve(1);
      }),
      srem: jest.fn((key: string, member: string) =>
        Promise.resolve(sets.get(key)?.delete(member) ? 1 : 0),
      ),
      hincrby: jest.fn((key: string, field: string, by: number) => {
        const h = store.get(key) ?? new Map<string, number>();
        store.set(key, h);
        const next = (h.get(field) ?? 0) + by;
        h.set(field, next);
        return Promise.resolve(next);
      }),
      pexpireat: jest.fn(() => Promise.resolve(1)),
    };
    const db = {
      speakingSubmission: {
        findUnique: jest.fn().mockResolvedValue(
          opts?.submission === null
            ? null
            : {
                userId: 5,
                submittedAt,
                exercise: {
                  isPremiumContent: false,
                  practiceSet: {
                    scope: opts?.scope ?? 'SKILL_PRACTICE',
                    level: opts?.level ?? 'INTERMEDIATE',
                  },
                },
              },
        ),
      },
      subscription: {
        findMany: jest
          .fn()
          .mockResolvedValue(opts?.subscriptions ?? [{ ...trial }]),
      },
    };
    const used = () => store.get('trial:gradings:77')?.get('SPEAKING');
    return { db, redis, used };
  }

  it('gives one paid-level Speaking grading back to the trial', async () => {
    const { db, redis, used } = setup();

    const refunded = await refundTrialGradingForFailedSubmission(db, redis, 9);

    expect(refunded).toBe(true);
    expect(used()).toBe(2);
  });

  it('gives it back once, however many places mark the recording FAILED', async () => {
    const { db, redis, used } = setup();

    const first = await refundTrialGradingForFailedSubmission(db, redis, 9);
    const second = await refundTrialGradingForFailedSubmission(db, redis, 9);

    expect([first, second]).toEqual([true, false]);
    expect(used()).toBe(2);
  });

  it('gives nothing back for a recording on free-level content (it was never counted)', async () => {
    const { db, redis, used } = setup({ level: 'BASIC' });

    expect(
      await refundTrialGradingForFailedSubmission(
        db as never,
        redis as never,
        9,
      ),
    ).toBe(false);
    expect(used()).toBe(3);
  });

  it('gives nothing back for a TOEIC exam task', async () => {
    const { db, redis, used } = setup({ scope: 'EXAM_INTERNAL' });

    expect(
      await refundTrialGradingForFailedSubmission(
        db as never,
        redis as never,
        9,
      ),
    ).toBe(false);
    expect(used()).toBe(3);
  });

  it('gives nothing back when the learner had no trial then', async () => {
    const { db, redis, used } = setup({ subscriptions: [] });

    expect(
      await refundTrialGradingForFailedSubmission(
        db as never,
        redis as never,
        9,
      ),
    ).toBe(false);
    expect(used()).toBe(3);
  });

  it('gives nothing back when a bought plan ran next to the trial', async () => {
    const { db, redis, used } = setup({
      subscriptions: [
        { ...trial },
        { id: 78, source: SubscriptionSource.PURCHASE },
      ],
    });

    expect(
      await refundTrialGradingForFailedSubmission(
        db as never,
        redis as never,
        9,
      ),
    ).toBe(false);
    expect(used()).toBe(3);
  });

  it('never takes the count below zero', async () => {
    const { db, redis, used } = setup({ used: 0 });

    expect(
      await refundTrialGradingForFailedSubmission(
        db as never,
        redis as never,
        9,
      ),
    ).toBe(false);
    expect(used()).toBe(0);
  });

  it('lets the failure stand when the counter cannot be reached', async () => {
    const { db, redis } = setup();
    redis.sadd.mockRejectedValue(new Error('redis down'));

    await expect(
      refundTrialGradingForFailedSubmission(db as never, redis as never, 9),
    ).resolves.toBe(false);
  });

  it('does nothing for a recording that no longer exists', async () => {
    const { db, redis } = setup({ submission: null });

    expect(
      await refundTrialGradingForFailedSubmission(
        db as never,
        redis as never,
        9,
      ),
    ).toBe(false);
    expect(redis.sadd).not.toHaveBeenCalled();
  });
});
