import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { GamificationService } from './gamification.service';
import { RankingService } from './ranking.service';

/**
 * The best streak against a real database (owner 2026-11-29): the record
 * grows with the running streak, survives the streak breaking, and is what
 * the hall of fame and the learner's own row show.
 */
describeWithIsolatedDatabase('longest streak', () => {
  let prisma: PrismaService;
  let gamification: GamificationService;
  let ranking: RankingService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];
  const DAY = 86_400_000;

  const learner = async (tag: string) => {
    const user = await prisma.user.create({
      data: { email: `streak_rec_${tag}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    return user.id;
  };
  const stats = (userId: number) =>
    prisma.userStats.findUniqueOrThrow({
      where: { userId },
      select: { streakCount: true, longestStreak: true },
    });
  /** The learner studied `days` ago last, with no shield left. */
  const lastStudied = (userId: number, days: number, freezes = 0) =>
    prisma.userStats.update({
      where: { userId },
      data: {
        lastStreakUpdate: new Date(Date.now() - days * DAY),
        streakFreezes: freezes,
      },
    });

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    gamification = new GamificationService(
      prisma,
      { emit: jest.fn() } as never,
      {} as never,
    );
    ranking = new RankingService(prisma);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('the record follows the streak up, and survives it breaking', async () => {
    const id = await learner('run');
    await gamification.recordStreakActivity(id);
    expect(await stats(id)).toEqual({ streakCount: 1, longestStreak: 1 });

    await lastStudied(id, 1);
    await gamification.recordStreakActivity(id);
    await lastStudied(id, 1);
    await gamification.recordStreakActivity(id);
    expect(await stats(id)).toEqual({ streakCount: 3, longestStreak: 3 });

    // Three days away, no shield: the streak restarts, the record stays.
    await lastStudied(id, 3, 0);
    await gamification.recordStreakActivity(id);
    expect(await stats(id)).toEqual({ streakCount: 1, longestStreak: 3 });

    // A new run below the record leaves it; one past it raises it.
    await lastStudied(id, 1);
    await gamification.recordStreakActivity(id);
    expect(await stats(id)).toEqual({ streakCount: 2, longestStreak: 3 });
    await lastStudied(id, 1);
    await gamification.recordStreakActivity(id);
    await lastStudied(id, 1);
    await gamification.recordStreakActivity(id);
    expect(await stats(id)).toEqual({ streakCount: 4, longestStreak: 4 });
  });

  it('a shield keeps the streak and the record moves with it', async () => {
    const id = await learner('shield');
    await gamification.recordStreakActivity(id);
    await lastStudied(id, 3, 1);
    await gamification.recordStreakActivity(id);
    const after = await prisma.userStats.findUniqueOrThrow({
      where: { userId: id },
    });
    expect([
      after.streakCount,
      after.longestStreak,
      after.streakFreezes,
    ]).toEqual([2, 2, 0]);
  });

  it('the hall shows the record holder, not the streak running today', async () => {
    const record = await learner('hall-record');
    const running = await learner('hall-running');
    await prisma.userStats.create({
      data: { userId: record, streakCount: 0, longestStreak: 987_000 },
    });
    await prisma.userStats.create({
      data: { userId: running, streakCount: 986_999, longestStreak: 986_999 },
    });
    const hall = await ranking.getHallOfFame();
    expect(hall.streak).toMatchObject({ userId: record, value: 987_000 });
  });

  it('the streak board gives a learner their own record', async () => {
    const id = await learner('mine');
    await prisma.userStats.create({
      data: { userId: id, streakCount: 2, longestStreak: 8 },
    });
    const board = await ranking.getRanking('streak', 'all', id);
    expect(board.me).toMatchObject({ value: 2, record: 8 });
    const xp = await ranking.getRanking('xp', 'week', id);
    expect(xp.me).not.toHaveProperty('record');
  });
});
