import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { GamificationService, getTodayDateKey } from './gamification.service';

/**
 * Weekly quests (owner 2026-12-04) on a real database: progress counts to the
 * target, 30 Bánh Mì is paid once even when calls arrive together, and a
 * learner already at the daily cap still gets it.
 */
describeWithIsolatedDatabase('weekly quests', () => {
  let prisma: PrismaService;
  let service: GamificationService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new GamificationService(
      prisma,
      { emit: jest.fn() } as never,
      {} as never,
    );
  });

  afterAll(async () => {
    const owned = { userId: { in: userIds } };
    await prisma.banhTransaction.deleteMany({ where: owned });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  const newUser = async (name: string) => {
    const user = await prisma.user.create({
      data: { email: `weekly_${name}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    return user.id;
  };
  const paid = (userId: number) =>
    prisma.banhTransaction.findMany({
      where: { userId, source: 'WEEKLY_QUEST' },
      select: { amount: true },
    });
  const studiedOn = (
    userId: number,
    days: string[],
    reason = 'Hoàn thành bài thi (Quiz)',
  ) =>
    prisma.pointHistory.createMany({
      data: days.map((day) => ({
        userId,
        points: 10,
        reason,
        createdAt: new Date(`${day}T10:00:00+07:00`),
      })),
    });

  it('pays the study-days quest once, on the fifth day of that week', async () => {
    const userId = await newUser('days');
    // Sunday 29/11 belongs to the week before.
    await studiedOn(userId, [
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ]);
    await service.syncWeeklyStudyDays(userId, '2026-12-04');
    expect(await paid(userId)).toEqual([]);

    await studiedOn(userId, ['2026-12-04']);
    await Promise.all(
      [1, 2, 3].map(() => service.syncWeeklyStudyDays(userId, '2026-12-04')),
    );
    expect(await paid(userId)).toEqual([{ amount: 30 }]);
  });

  it('counts four-skill practice and the arena, not flashcards or quest XP', async () => {
    const userId = await newUser('kinds');
    await studiedOn(userId, ['2026-11-30'], 'Thuộc từ vựng #1');
    await studiedOn(userId, ['2026-12-01'], 'Hoàn thành nhiệm vụ: Học từ');
    await studiedOn(userId, ['2026-12-02'], 'Hoàn thành bài luyện nói #7');
    await studiedOn(userId, ['2026-12-03'], 'Đấu trường từ vựng');
    await studiedOn(userId, ['2026-12-04']);
    await service.syncWeeklyStudyDays(userId, '2026-12-04');

    const progress = await prisma.userQuestProgress.findFirst({
      where: { userId },
      select: { currentValue: true },
    });
    expect(progress?.currentValue).toBe(3);
  });

  it('pays ten exercises once, even past the daily cap', async () => {
    const userId = await newUser('count');
    const today = getTodayDateKey('Asia/Ho_Chi_Minh');
    await prisma.dailyBanhEarning.create({
      data: {
        userId,
        dateKey: today,
        earnedBanh: GamificationService.MAX_DAILY_EARNABLE_BANH,
      },
    });
    for (let i = 0; i < 9; i += 1)
      await service.advanceWeeklyExercises(userId, today);
    expect(await paid(userId)).toEqual([]);
    await Promise.all(
      [1, 2, 3].map(() => service.advanceWeeklyExercises(userId, today)),
    );
    expect(await paid(userId)).toEqual([{ amount: 30 }]);

    const { weeklyQuests } = await service.getDashboardToday(userId);
    expect(weeklyQuests.map((q) => [q.type, q.currentValue])).toEqual([
      ['WEEKLY_STUDY_DAYS', 0],
      ['WEEKLY_EXERCISES', 10],
      ['WEEKLY_HIGH_SCORES', 0],
    ]);
  });

  it('pays the 80 percent quest once, counting different exercises only', async () => {
    const userId = await newUser('high');
    const today = getTodayDateKey('Asia/Ho_Chi_Minh');
    for (let i = 1; i <= 4; i += 1)
      expect(
        await service.creditWeeklyHighScore(userId, `QUIZ:${i}`, today),
      ).toBe(true);
    // The same exercise again adds nothing.
    expect(await service.creditWeeklyHighScore(userId, 'QUIZ:1', today)).toBe(
      false,
    );
    expect(await paid(userId)).toEqual([]);

    await Promise.all(
      [5, 5, 5].map((i) =>
        service.creditWeeklyHighScore(userId, `SPEAKING:${i}`, today),
      ),
    );
    expect(await paid(userId)).toEqual([{ amount: 50 }]);
    const { weeklyQuests } = await service.getDashboardToday(userId);
    expect(
      weeklyQuests.find((q) => q.type === 'WEEKLY_HIGH_SCORES'),
    ).toMatchObject({ currentValue: 5, isCompleted: true, rewardBanh: 50 });
  });
});
