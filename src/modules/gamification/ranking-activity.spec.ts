import { RankingService } from './ranking.service';

describe('RankingService activity feed names', () => {
  const make = (overrides: {
    studies?: unknown[];
    badges?: unknown[];
    wins?: unknown[];
    events?: unknown[];
    winners?: unknown[];
  }) => {
    const prisma = {
      learningActivity: {
        findMany: jest.fn().mockResolvedValue(overrides.studies ?? []),
      },
      userBadge: {
        findMany: jest.fn().mockResolvedValue(overrides.badges ?? []),
      },
      gameBattle: {
        findMany: jest.fn().mockResolvedValue(overrides.wins ?? []),
      },
      learnerEvent: {
        findMany: jest.fn().mockResolvedValue(overrides.events ?? []),
      },
      user: {
        findMany: jest.fn().mockResolvedValue(overrides.winners ?? []),
      },
    };
    return { prisma, service: new RankingService(prisma as never) };
  };

  it('shows full learner names matching the ranking board instead of masked names', async () => {
    const { service } = make({
      studies: [
        {
          id: 1,
          type: 'LISTENING_PRACTICE_COMPLETED',
          occurredAt: new Date('2026-11-29T01:00:00Z'),
          user: {
            id: 3,
            role: 'STUDENT',
            profile: { fullName: 'Học viên BreadTrans 3', avatar: null },
          },
        },
      ],
      events: [
        {
          id: 2,
          type: 'LEVEL_UP',
          value: 5,
          createdAt: new Date('2026-11-29T02:00:00Z'),
          user: {
            id: 9,
            role: 'STUDENT',
            profile: { fullName: 'Trường Nguyễn', avatar: null },
          },
        },
      ],
    });

    const items = await service.getActivity();
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      name: 'Trường Nguyễn',
      text: 'vừa lên Cấp 5',
    });
    expect(items[1]).toMatchObject({
      name: 'Học viên BreadTrans 3',
      text: 'vừa hoàn thành 1 bài luyện nghe',
    });
    expect(items.map((item) => item.name)).not.toContain('Học 3.');
    expect(items.map((item) => item.name)).not.toContain('Trường N.');
  });

  it('falls back to Học viên #<userId> when fullName is null', async () => {
    const { service } = make({
      studies: [
        {
          id: 10,
          type: 'READING_PRACTICE_COMPLETED',
          occurredAt: new Date('2026-11-29T01:00:00Z'),
          user: {
            id: 12,
            role: 'STUDENT',
            profile: { fullName: null, avatar: null },
          },
        },
      ],
    });

    const items = await service.getActivity();
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('Học viên #12');
  });

  it('falls back to Học viên #<userId> when profile is null', async () => {
    const { service } = make({
      studies: [
        {
          id: 11,
          type: 'WRITING_PRACTICE_COMPLETED',
          occurredAt: new Date('2026-11-29T01:00:00Z'),
          user: {
            id: 15,
            role: 'STUDENT',
            profile: null,
          },
        },
      ],
    });

    const items = await service.getActivity();
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('Học viên #15');
  });
});
