import { BadRequestException } from '@nestjs/common';
import { RankingService } from './ranking.service';

describe('RankingService time metric', () => {
  const rows = [
    { userId: 1001, value: 5400 },
    { userId: 1002, value: 600 },
  ];

  const make = () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(rows),
      studyTime: { aggregate: jest.fn() },
      leaderboard: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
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

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-09T05:00:00Z') });
  });

  afterEach(() => jest.useRealTimers());

  it('lists time entries and counts everyone without a logged-in user', async () => {
    const { prisma, service } = make();
    const out = await service.getRanking('time', 'week');
    expect(out.metric).toBe('time');
    expect(out.total).toBe(2);
    expect(out.entries).toHaveLength(2);
    expect(out.entries[0]).toMatchObject({
      rank: 1,
      userId: 1001,
      value: 5400,
    });
    expect(out.entries[1]).toMatchObject({
      rank: 2,
      userId: 1002,
      value: 600,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('reads logged-in learner study time for today in Vietnam time', async () => {
    const { prisma, service } = make();
    prisma.studyTime.aggregate.mockResolvedValue({ _sum: { seconds: 600 } });
    const out = await service.getRanking('time', 'today', 1002);
    expect(out.me).toMatchObject({ rank: 2, value: 600 });
    expect(prisma.studyTime.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 1002,
          dayKey: { gte: '2026-11-09' },
        }),
      }),
    );
  });

  it('starts the week on Monday for study time queries', async () => {
    jest.setSystemTime(new Date('2026-11-12T05:00:00Z'));
    const { prisma, service } = make();
    prisma.studyTime.aggregate.mockResolvedValue({ _sum: { seconds: 600 } });
    await service.getRanking('time', 'week', 1002);
    const arg = prisma.studyTime.aggregate.mock.calls[0][0];
    expect(arg.where.dayKey.gte).toBe('2026-11-09');
  });

  it('omits dayKey when querying all-time study time', async () => {
    const { prisma, service } = make();
    prisma.studyTime.aggregate.mockResolvedValue({ _sum: { seconds: 600 } });
    await service.getRanking('time', 'all', 1002);
    const arg = prisma.studyTime.aggregate.mock.calls[0][0];
    expect(arg.where).not.toHaveProperty('dayKey');
  });

  it('returns null rank and 0 value for a learner with no study time', async () => {
    const { prisma, service } = make();
    prisma.studyTime.aggregate.mockResolvedValue({ _sum: { seconds: null } });
    const out = await service.getRanking('time', 'week', 1005);
    expect(out.me).toMatchObject({ rank: null, value: 0 });
  });

  it('still refuses an unknown ranking metric', async () => {
    const { service } = make();
    await expect(service.getRanking('nope', 'week')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
