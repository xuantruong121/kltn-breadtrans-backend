import { RankingService } from './ranking.service';

describe('RankingService streak records', () => {
  const make = (
    overrides: {
      bestHolder?: { userId: number; longestStreak: number } | null;
      streakRows?: Array<{ userId: number; streakCount: number }>;
      leaderboardRows?: Array<{
        userId: number;
        weeklyExp: number;
        totalPoints: number;
      }>;
    } = {},
  ) => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      leaderboard: {
        findMany: jest.fn().mockResolvedValue(overrides.leaderboardRows ?? []),
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      userStats: {
        findFirst: jest.fn().mockResolvedValue(overrides.bestHolder ?? null),
        findMany: jest.fn().mockResolvedValue(overrides.streakRows ?? []),
        findUnique: jest.fn(
          ({ select }: { select?: { longestStreak?: boolean } }) =>
            Promise.resolve(
              select?.longestStreak ? { longestStreak: 8 } : { streakCount: 3 },
            ),
        ),
      },
      user: {
        findMany: jest.fn(({ where }: { where: { id: { in: number[] } } }) =>
          Promise.resolve(
            where.id.in.map((id) => ({
              id,
              profile: { fullName: `Learner ${id}`, avatar: null },
              leaderboard: { tier: 'Đồng', totalPoints: 100 },
            })),
          ),
        ),
      },
    };
    return { prisma, service: new RankingService(prisma as never) };
  };

  it('reads the longestStreak holder for getHallOfFame streak slot', async () => {
    const { prisma, service } = make({
      bestHolder: { userId: 1001, longestStreak: 254 },
    });
    const result = await service.getHallOfFame();
    expect(result.streak).toMatchObject({ userId: 1001, value: 254 });
    const arg = prisma.userStats.findFirst.mock.calls[0][0];
    expect(arg.where.longestStreak).toEqual({ gt: 0 });
    expect(arg.orderBy[0]).toEqual({ longestStreak: 'desc' });
  });

  it('returns null for hall of fame streak when nobody has a longestStreak', async () => {
    const { service } = make({ bestHolder: null });
    const result = await service.getHallOfFame();
    expect(result.streak).toBeNull();
  });

  it('includes me.record from longestStreak on the streak board', async () => {
    const { service } = make({
      streakRows: [{ userId: 1002, streakCount: 3 }],
    });
    const out = await service.getRanking('streak', 'all', 1002);
    expect(out.me).toMatchObject({ record: 8 });
  });

  it('leaves me.record out on non-streak boards', async () => {
    const { service } = make({
      leaderboardRows: [{ userId: 1002, weeklyExp: 120, totalPoints: 500 }],
    });
    const out = await service.getRanking('xp', 'week', 1002);
    expect(out.me).not.toHaveProperty('record');
  });
});
