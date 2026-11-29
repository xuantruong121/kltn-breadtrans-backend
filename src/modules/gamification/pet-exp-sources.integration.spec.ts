import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { ARENA_XP_REASON } from '../events/arena-questions.logic';
import {
  GamificationService,
  PET_STUDY_EXP_DAILY_CAP,
  PET_STUDY_EXP_PER_PRACTICE,
} from './gamification.service';

/**
 * Pet EXP from every source against a real database (owner 2026-11-29): a
 * practice, an Arena-style game that paid XP and a flashcard word first known
 * all feed the active pet, and they share one daily cap.
 */
describeWithIsolatedDatabase('pet EXP sources', () => {
  let prisma: PrismaService;
  let service: GamificationService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];
  let wordCounter = 900_000_000 + Math.floor(Math.random() * 1_000_000);

  const learner = async (tag: string, withPet = true) => {
    const user = await prisma.user.create({
      data: { email: `pet_exp_${tag}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    if (withPet) {
      await prisma.userPet.create({
        data: {
          userId: user.id,
          name: 'Mèo Máy Bánh Mì',
          health: 100,
          happiness: 100,
          level: 1,
          exp: 0,
        },
      });
    }
    return user.id;
  };
  const petExp = async (userId: number) =>
    (await prisma.userPet.findUniqueOrThrow({ where: { userId } })).exp;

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
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it('a practice gives 20 EXP', async () => {
    const id = await learner('practice');
    await expect(service.awardPetStudyExp(id)).resolves.toBe(
      PET_STUDY_EXP_PER_PRACTICE,
    );
    expect(await petExp(id)).toBe(20);
  });

  it('an Arena game that paid XP gives 10 EXP, one that paid nothing gives none', async () => {
    const id = await learner('arena');
    await expect(
      service.awardArenaXp(id, ARENA_XP_REASON, () => 30),
    ).resolves.toBe(30);
    expect(await petExp(id)).toBe(10);
    await expect(
      service.awardArenaXp(id, ARENA_XP_REASON, () => 0),
    ).resolves.toBe(0);
    expect(await petExp(id)).toBe(10);
  });

  it('a flashcard word known for the first time gives 2 EXP, the same word again none', async () => {
    const id = await learner('vocab');
    const wordId = (wordCounter += 1);
    const paid = await service.awardVocabWordXp(id, wordId);
    expect(paid).toBeGreaterThan(0);
    expect(await petExp(id)).toBe(2);
    await expect(service.awardVocabWordXp(id, wordId)).resolves.toBe(0);
    expect(await petExp(id)).toBe(2);
  });

  it('every source shares the daily cap, and the XP is still paid past it', async () => {
    const id = await learner('cap');
    for (
      let i = 0;
      i < PET_STUDY_EXP_DAILY_CAP / PET_STUDY_EXP_PER_PRACTICE;
      i += 1
    ) {
      await service.awardPetStudyExp(id);
    }
    expect(await petExp(id)).toBe(PET_STUDY_EXP_DAILY_CAP);

    await expect(service.awardPetStudyExp(id)).resolves.toBe(0);
    await expect(
      service.awardArenaXp(id, ARENA_XP_REASON, () => 30),
    ).resolves.toBe(30);
    expect(await petExp(id)).toBe(PET_STUDY_EXP_DAILY_CAP);
  });

  it('a learner without a pet still gets the XP and nothing breaks', async () => {
    const id = await learner('nopet', false);
    await expect(
      service.awardArenaXp(id, ARENA_XP_REASON, () => 30),
    ).resolves.toBe(30);
    expect(
      await prisma.userPet.findUnique({ where: { userId: id } }),
    ).toBeNull();
  });
});
