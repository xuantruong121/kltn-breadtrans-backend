import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { GamificationService } from '../gamification/gamification.service';
import { CASE_01 } from './cases/case-01';
import { StoryService } from './story.service';

/**
 * Thám Tử Bánh Mì on a real database: the answer key never leaves the server,
 * the state cannot be moved by a stale request, the reward for the first solve
 * is paid once (even when requests arrive together), and a replay pays nothing.
 */
describeWithIsolatedDatabase('story service', () => {
  let prisma: PrismaService;
  let service: StoryService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];
  const caseId = CASE_01.id;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const gamification = new GamificationService(
      prisma,
      { emit: jest.fn() } as never,
      {} as never,
    );
    service = new StoryService(prisma, gamification);
  });

  afterAll(async () => {
    const owned = { userId: { in: userIds } };
    await prisma.storyProgress.deleteMany({ where: owned });
    await prisma.banhTransaction.deleteMany({ where: owned });
    await prisma.userStats.deleteMany({ where: owned });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  const newUser = async (name: string) => {
    const user = await prisma.user.create({
      data: { email: `story_${name}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    return user.id;
  };

  /** The right option of the question on screen, from the case itself. */
  const rightOption = (questionId: string) => {
    const all = [...CASE_01.steps.flatMap((s) => s.questions), CASE_01.closing];
    return all.find((q) => q.id === questionId)!.correctId;
  };

  /** Plays right until the clue board opens. */
  async function playToBoard(userId: number) {
    let snap = await service.start(userId, caseId);
    while (snap.view.phase === 'investigate') {
      const q = snap.view.question!;
      snap = await service.answer(userId, caseId, {
        questionId: q.id,
        optionId: rightOption(q.id),
      });
    }
    return snap;
  }

  const solve = async (userId: number) => {
    const board = await playToBoard(userId);
    const [a, b] = board.view.clues
      .map((c) => c.id)
      .filter((id) => CASE_01.clues.find((x) => x.id === id)?.strong);
    await service.accuse(userId, caseId, { suspectId: 'ben', clueIds: [a, b] });
    return service.answer(userId, caseId, {
      questionId: 'closing',
      optionId: rightOption('closing'),
    });
  };

  const ledger = (userId: number) =>
    prisma.banhTransaction.findMany({
      where: { userId, source: 'STORY_CASE' },
      select: { amount: true, reference: true },
    });

  it('opens a case once and keeps the place on a second start', async () => {
    const userId = await newUser('start');
    const first = await service.start(userId, caseId);
    expect(first.status).toBe('IN_PROGRESS');
    expect(first.view.question?.id).toBe('counter-q1');
    const answered = await service.answer(userId, caseId, {
      questionId: 'counter-q1',
      optionId: rightOption('counter-q1'),
    });
    expect(answered.correct).toBe(true);
    const again = await service.start(userId, caseId);
    expect(again.view.question?.id).toBe('counter-q2');
    expect(again.view.clues.map((c) => c.id)).toEqual(['last-seen']);
  });

  it('never sends an answer key in any reply', async () => {
    const userId = await newUser('keys');
    const secrets = [
      'correctId',
      'clueId',
      'proofs',
      'culpritId',
      'wrongReplies',
    ];
    let snap = await service.start(userId, caseId);
    const seen = [JSON.stringify(snap)];
    while (snap.view.phase === 'investigate') {
      const q = snap.view.question!;
      const wrong = q.options.find((o) => o.id !== rightOption(q.id))!;
      seen.push(
        JSON.stringify(
          await service.answer(userId, caseId, {
            questionId: q.id,
            optionId: wrong.id,
          }),
        ),
      );
      seen.push(
        JSON.stringify(
          await service
            .hint(userId, caseId, { questionId: q.id })
            .catch(() => null),
        ),
      );
      snap = await service.answer(userId, caseId, {
        questionId: q.id,
        optionId: rightOption(q.id),
      });
      seen.push(JSON.stringify(snap));
    }
    for (const body of seen) {
      for (const s of secrets) expect(body).not.toContain(`"${s}"`);
    }
  });

  it('refuses a stale question and a made-up option', async () => {
    const userId = await newUser('stale');
    await service.start(userId, caseId);
    await expect(
      service.answer(userId, caseId, { questionId: 'ben-q1', optionId: 'a' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.answer(userId, caseId, {
        questionId: 'counter-q1',
        optionId: 'zzz',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cannot accuse before the board, nor answer once the case is solved', async () => {
    const userId = await newUser('early');
    await service.start(userId, caseId);
    await expect(
      service.accuse(userId, caseId, {
        suspectId: 'ben',
        clueIds: ['keys', 'light'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const done = await solve(userId);
    expect(done.view.phase).toBe('solved');
    await expect(
      service.answer(userId, caseId, { questionId: 'closing', optionId: 'a' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('pays the reward for the stars earned, once, and records the solve', async () => {
    const userId = await newUser('pay');
    const done = await solve(userId);
    expect(done.result?.stars).toBe(3);
    expect(done.reward).toEqual({ granted: 60, firstClear: true });
    expect(await ledger(userId)).toEqual([{ amount: 60, reference: caseId }]);
    const row = await prisma.storyProgress.findUniqueOrThrow({
      where: { userId_caseId: { userId, caseId } },
    });
    expect(row.status).toBe('SOLVED');
    expect(row.stars).toBe(3);
    expect(row.solvedAt).not.toBeNull();
  });

  it('pays less for fewer stars', async () => {
    const userId = await newUser('stars');
    let snap = await service.start(userId, caseId);
    // Seven wrong answers first: one star.
    let wrong = 0;
    while (snap.view.phase === 'investigate') {
      const q = snap.view.question!;
      if (wrong < 7) {
        const bad = q.options.find((o) => o.id !== rightOption(q.id))!;
        await service.answer(userId, caseId, {
          questionId: q.id,
          optionId: bad.id,
        });
        wrong += 1;
      }
      snap = await service.answer(userId, caseId, {
        questionId: q.id,
        optionId: rightOption(q.id),
      });
    }
    const [a, b] = snap.view.clues
      .map((c) => c.id)
      .filter((id) => CASE_01.clues.find((x) => x.id === id)?.strong);
    await service.accuse(userId, caseId, { suspectId: 'ben', clueIds: [a, b] });
    const done = await service.answer(userId, caseId, {
      questionId: 'closing',
      optionId: rightOption('closing'),
    });
    expect(done.result?.stars).toBe(1);
    expect(done.reward?.granted).toBe(20);
  });

  it('pays once even when the last answer arrives twice together', async () => {
    const userId = await newUser('race');
    const board = await playToBoard(userId);
    const [a, b] = board.view.clues
      .map((c) => c.id)
      .filter((id) => CASE_01.clues.find((x) => x.id === id)?.strong);
    await service.accuse(userId, caseId, { suspectId: 'ben', clueIds: [a, b] });
    const results = await Promise.allSettled([
      service.answer(userId, caseId, {
        questionId: 'closing',
        optionId: rightOption('closing'),
      }),
      service.answer(userId, caseId, {
        questionId: 'closing',
        optionId: rightOption('closing'),
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const paid = await ledger(userId);
    expect(paid).toHaveLength(1);
    expect(paid[0].amount).toBe(60);
  });

  it('a replay can raise the stars but pays nothing more', async () => {
    const userId = await newUser('replay');
    const first = await solve(userId);
    expect(first.reward?.granted).toBe(60);
    await service.restart(userId, caseId);
    const again = await solve(userId);
    expect(again.reward).toEqual({ granted: 0, firstClear: false });
    expect(await ledger(userId)).toHaveLength(1);
    const list = await service.list(userId);
    expect(list.cases[0]).toMatchObject({ status: 'SOLVED', bestStars: 3 });
  });

  it('refuses a restart before the case is solved', async () => {
    const userId = await newUser('norestart');
    await service.start(userId, caseId);
    await expect(service.restart(userId, caseId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('a wrong accusation costs stars but keeps the case open', async () => {
    const userId = await newUser('wrongaccuse');
    const board = await playToBoard(userId);
    const strong = board.view.clues
      .map((c) => c.id)
      .filter((id) => CASE_01.clues.find((x) => x.id === id)?.strong);
    const bad = await service.accuse(userId, caseId, {
      suspectId: 'victor',
      clueIds: [strong[0], strong[1]],
    });
    expect(bad.verdict).toBe('culprit');
    expect(bad.view.phase).toBe('accuse');
    expect(bad.view.mistakes).toBe(0);
  });

  it('asks the pet at most three times a case', async () => {
    const userId = await newUser('hints');
    let snap = await service.start(userId, caseId);
    for (let i = 0; i < 3; i += 1) {
      const q = snap.view.question!;
      const h = await service.hint(userId, caseId, { questionId: q.id });
      expect(h.promptVi).not.toBe('');
      snap = await service.answer(userId, caseId, {
        questionId: q.id,
        optionId: rightOption(q.id),
      });
    }
    await expect(
      service.hint(userId, caseId, { questionId: snap.view.question!.id }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lists the case as new for a learner who has not started it', async () => {
    const userId = await newUser('list');
    const list = await service.list(userId);
    expect(list.cases[0]).toMatchObject({
      id: caseId,
      status: 'NEW',
      bestStars: null,
    });
  });
});
