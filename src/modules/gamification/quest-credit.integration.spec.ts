import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { GamificationService } from './gamification.service';
import { learnerWeek } from './weekly-quest.logic';

/**
 * Quests count DIFFERENT exercises (owner 2026-12-07) on a real database: the
 * credit row and the progress step are one transaction, a repeat adds nothing,
 * calls that arrive together count once, and a new day or week counts again.
 */
describeWithIsolatedDatabase('quest credits', () => {
  let prisma: PrismaService;
  let service: GamificationService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];
  let pronunciationQuest: {
    id: number;
    title: string;
    rewardXP: number;
    rewardBanh: number;
    targetValue: number;
  };

  // Friday 4/12 and Tuesday 8/12 are in two different weeks (Monday 00:01).
  const DAY = '2026-12-04';
  const NEXT_WEEK_DAY = '2026-12-08';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new GamificationService(
      prisma,
      { emit: jest.fn() } as never,
      {} as never,
    );
    // Its own row: the shared one may carry another target in an old database.
    pronunciationQuest = await prisma.dailyQuest.create({
      data: {
        type: `TEST_PRONUNCIATION_${suffix}`,
        title: 'Thực hành phát âm',
        description: 'test',
        targetValue: 3,
        rewardXP: 0,
        rewardBanh: 0,
        isActive: true,
      },
    });
  });

  afterAll(async () => {
    const owned = { userId: { in: userIds } };
    await prisma.banhTransaction.deleteMany({ where: owned });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.dailyQuest.deleteMany({
      where: { id: pronunciationQuest.id },
    });
    await prisma.$disconnect();
  });

  const newUser = async (name: string) => {
    const user = await prisma.user.create({
      data: { email: `credit_${name}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    return user.id;
  };
  const progress = async (userId: number, dateKey: string) =>
    (
      await prisma.userQuestProgress.findMany({
        where: { userId, dateKey },
        select: { currentValue: true },
      })
    ).reduce((sum, row) => sum + row.currentValue, 0);
  const credits = (userId: number) =>
    prisma.questCredit.count({ where: { userId } });

  it('the week counts one exercise once, however often it is done', async () => {
    const userId = await newUser('weekly_repeat');
    expect(await service.creditWeeklyExercise(userId, 'QUIZ:1', DAY)).toBe(
      true,
    );
    expect(await service.creditWeeklyExercise(userId, 'QUIZ:1', DAY)).toBe(
      false,
    );
    expect(
      await service.creditWeeklyExercise(userId, 'QUIZ:1', '2026-12-06'),
    ).toBe(false);
    expect(await progress(userId, learnerWeek(DAY).key)).toBe(1);
  });

  it('different exercises count separately: a quiz, its picture, a speaking exercise', async () => {
    const userId = await newUser('weekly_many');
    for (const scope of [
      'QUIZ:1',
      'QUIZ:2',
      'QUIZ:2:Q:7',
      'QUIZ:2:Q:8',
      'SPEAKING:1',
    ])
      expect(await service.creditWeeklyExercise(userId, scope, DAY)).toBe(true);
    expect(await progress(userId, learnerWeek(DAY).key)).toBe(5);
  });

  it('calls that arrive together count once', async () => {
    const userId = await newUser('weekly_race');
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        service.creditWeeklyExercise(userId, 'QUIZ:9', DAY),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await progress(userId, learnerWeek(DAY).key)).toBe(1);
    expect(await credits(userId)).toBe(1);
  });

  it('a new week counts the same exercise again', async () => {
    const userId = await newUser('weekly_next');
    await service.creditWeeklyExercise(userId, 'QUIZ:1', DAY);
    expect(
      await service.creditWeeklyExercise(userId, 'QUIZ:1', NEXT_WEEK_DAY),
    ).toBe(true);
    expect(await progress(userId, learnerWeek(DAY).key)).toBe(1);
    expect(await progress(userId, learnerWeek(NEXT_WEEK_DAY).key)).toBe(1);
  });

  it('reading one exercise three times is one toward "Thực hành phát âm"; three exercises complete it', async () => {
    const userId = await newUser('pron');
    for (let i = 0; i < 3; i++)
      await service.creditPronunciation(
        userId,
        'SPEAKING:1',
        pronunciationQuest,
        DAY,
      );
    expect(await progress(userId, DAY)).toBe(1);

    await service.creditPronunciation(
      userId,
      'SPEAKING:2',
      pronunciationQuest,
      DAY,
    );
    await service.creditPronunciation(
      userId,
      'SPEAKING:3',
      pronunciationQuest,
      DAY,
    );
    const row = await prisma.userQuestProgress.findFirst({
      where: { userId, dateKey: DAY },
    });
    expect(row?.currentValue).toBe(3);
    expect(row?.isCompleted).toBe(true);
  });

  it('a new day counts the same read-aloud exercise again', async () => {
    const userId = await newUser('pron_day');
    await service.creditPronunciation(
      userId,
      'SPEAKING:1',
      pronunciationQuest,
      DAY,
    );
    expect(
      await service.creditPronunciation(
        userId,
        'SPEAKING:1',
        pronunciationQuest,
        '2026-12-05',
      ),
    ).toBe(true);
  });

  it('the credit and the progress step are one transaction: a failed step leaves no credit', async () => {
    const userId = await newUser('atomic');
    const missingQuest = { ...pronunciationQuest, id: 2_000_000_000 };
    await expect(
      service.creditPronunciation(userId, 'SPEAKING:1', missingQuest, DAY),
    ).rejects.toBeDefined();
    expect(await credits(userId)).toBe(0);
    // The same exercise can still count once the step works.
    expect(
      await service.creditPronunciation(
        userId,
        'SPEAKING:1',
        pronunciationQuest,
        DAY,
      ),
    ).toBe(true);
  });

  it('deleting a learner removes the credits (progress only, never money)', async () => {
    const userId = await newUser('cascade');
    await service.creditWeeklyExercise(userId, 'QUIZ:5', DAY);
    expect(await credits(userId)).toBe(1);
    await prisma.user.delete({ where: { id: userId } });
    expect(await credits(userId)).toBe(0);
    userIds.splice(userIds.indexOf(userId), 1);
  });
});
