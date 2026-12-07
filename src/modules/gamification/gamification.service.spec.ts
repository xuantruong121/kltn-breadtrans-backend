import { DAILY_QUEST_POOL, questsForDay } from './daily-quest-catalog';
import { WEEKLY_QUESTS } from './weekly-quest.logic';
import {
  GamificationService,
  PET_ARENA_EXP,
  PET_VOCAB_WORD_EXP,
  getTodayDateKey,
  getPetSatietyState,
  reconcilePetDecay,
  normalizeSpeciesPetState,
  normalizeDailyCounters,
  petLevelAfterExp,
  SATIETY_DECAY_INTERVAL_MINUTES,
  SATIETY_DECAY_AMOUNT,
  HAPPINESS_DECAY_INTERVAL_MINUTES,
  HAPPINESS_DECAY_AMOUNT,
  STARVATION_THRESHOLD,
  HEALTH_DECAY_INTERVAL_MINUTES,
  HEALTH_DECAY_AMOUNT,
} from './gamification.service';

describe('GamificationService weekly cron hardening', () => {
  it('a startup catch-up leaves a league already reset this week alone', async () => {
    const tx: any = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce([]),
      gameSettings: {
        // The last Sunday 00:00 reset under the old schedule.
        findUnique: jest.fn().mockResolvedValue({
          config: {
            lastProcessedWeek: '2026-W44',
            processedAt: '2026-10-31T17:00:00.193Z',
          },
        }),
        upsert: jest.fn(),
      },
      leaderboard: { findMany: jest.fn(), update: jest.fn() },
    };
    const prisma: any = {
      $transaction: jest.fn((callback: (client: any) => unknown) =>
        callback(tx),
      ),
    };
    const service = new GamificationService(
      prisma,
      {} as any,
      {
        set: jest.fn(),
      } as any,
    );
    jest.useFakeTimers().setSystemTime(new Date('2026-11-05T06:00:00.000Z'));

    const result = await service.triggerWeeklyCron(false, '2026-W45', true);
    jest.useRealTimers();

    expect(result.noop).toBe(true);
    expect(tx.leaderboard.update).not.toHaveBeenCalled();
    expect(tx.gameSettings.upsert).not.toHaveBeenCalled();
  });

  it('uses a fixed snapshot and records the processed week in GameSettings', async () => {
    const updates: any[] = [];
    const tx: any = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce([]),
      gameSettings: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(),
      },
      leaderboard: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, tier: 'Đồng', weeklyExp: 100 },
          { id: 2, tier: 'Đồng', weeklyExp: 50 },
          { id: 3, tier: 'Bạc', weeklyExp: 10 },
        ]),
        update: jest.fn().mockImplementation((args) => {
          updates.push(args);
          return args;
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((callback: (client: any) => unknown) =>
        callback(tx),
      ),
    };
    const redis = { set: jest.fn() };
    const service = new GamificationService(prisma, {} as any, redis as any);

    const result = await service.triggerWeeklyCron();

    expect(result.success).toBe(true);
    expect(updates.find((u) => u.where.id === 1).data.tier).toBe('Bạc');
    expect(updates.find((u) => u.where.id === 2).data.tier).toBe('Đồng');
    expect(updates.find((u) => u.where.id === 3).data.tier).toBe('Vàng');
    expect(tx.gameSettings.upsert).toHaveBeenCalled();
    expect(redis.set).toHaveBeenCalled();
    // the ranking page's order, so its promotion places are the real ones
    expect(tx.leaderboard.findMany.mock.calls[0][0].orderBy).toEqual([
      { weeklyExp: 'desc' },
      { totalPoints: 'desc' },
      { userId: 'asc' },
    ]);
  });

  it('moves lone learners by their week: up with XP, down with none (owner 2026-11-26)', async () => {
    const updates: any[] = [];
    const tx: any = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ locked: true }])
        .mockResolvedValueOnce([]),
      gameSettings: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(),
      },
      leaderboard: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, tier: 'Đồng', weeklyExp: 286 },
          { id: 2, tier: 'Vàng', weeklyExp: 0 },
          { id: 3, tier: 'Bạch Kim', weeklyExp: 0 },
        ]),
        update: jest.fn().mockImplementation((args) => {
          updates.push(args);
          return args;
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((callback: (client: any) => unknown) =>
        callback(tx),
      ),
    };
    const service = new GamificationService(
      prisma,
      {} as any,
      { set: jest.fn() } as any,
    );

    await service.triggerWeeklyCron();

    expect(updates.find((u) => u.where.id === 1).data.tier).toBe('Bạc');
    expect(updates.find((u) => u.where.id === 2).data.tier).toBe('Bạc');
    expect(updates.find((u) => u.where.id === 3).data.tier).toBe('Vàng');
    expect(updates.every((u) => u.data.weeklyExp === 0)).toBe(true);
  });

  it('returns no-op when the database advisory lock is unavailable', async () => {
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ locked: false }]),
    };
    const prisma: any = {
      $transaction: jest.fn((callback: (client: any) => unknown) =>
        callback(tx),
      ),
    };
    const service = new GamificationService(
      prisma,
      {} as any,
      { set: jest.fn() } as any,
    );

    const result = await service.triggerWeeklyCron();

    expect(result).toEqual({
      success: true,
      noop: true,
      message: 'Weekly cron đang được xử lý bởi tiến trình khác.',
    });
  });

  it('shows the three quests assigned today, from the catalog, with their progress', async () => {
    const today = getTodayDateKey('Asia/Ho_Chi_Minh');
    const assigned = questsForDay(1, today);
    // One anchor row per pool type; the stored title and reward are stale.
    const rows = DAILY_QUEST_POOL.map((quest, index) => ({
      id: index + 1,
      type: quest.type,
      title: 'old title',
      targetValue: 99,
      rewardXP: 1,
      rewardBanh: 1,
      isActive: true,
    }));
    rows.push(
      ...WEEKLY_QUESTS.map((quest, index) => ({
        ...rows[0],
        id: 90 + index,
        type: quest.type as never,
      })),
    );
    const firstRow = rows.find((row) => row.type === assigned[0].type)!;
    const prisma: any = {
      dailyQuest: {
        findMany: jest.fn(({ where }) =>
          rows.filter((row) => where.type.in.includes(row.type)),
        ),
        create: jest.fn(),
      },
      pointHistory: { findMany: jest.fn().mockResolvedValue([]) },
      userQuestProgress: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 101,
            questId: firstRow.id,
            currentValue: assigned[0].targetValue,
            isCompleted: true,
          },
        ]),
      },
      learningActivity: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new GamificationService(
      prisma,
      {} as any,
      { set: jest.fn() } as any,
    );

    const result = await service.getDashboardToday(1);

    expect(prisma.dailyQuest.create).not.toHaveBeenCalled();
    expect(result.quests.map((quest: any) => quest.type)).toEqual(
      assigned.map((quest) => quest.type),
    );
    expect(result.quests[0]).toEqual(
      expect.objectContaining({
        title: assigned[0].title,
        targetValue: assigned[0].targetValue,
        rewardBanh: assigned[0].rewardBanh,
        progressPercent: 100,
      }),
    );
    expect(result.weeklyQuests.map((quest: any) => quest.type)).toEqual(
      WEEKLY_QUESTS.map((quest) => quest.type),
    );
    // A skill-practice button never opens the exam list.
    for (const quest of result.quests as any[])
      expect(quest.actionUrl).not.toMatch(/^\/(exams|toeic)/);
    expect(result.summary).toEqual(
      expect.objectContaining({
        completedCount: 1,
        totalCount: 3,
        progressPercent: 33,
      }),
    );
  });

  it('creates the anchor row of a pool quest that has none yet', async () => {
    const today = getTodayDateKey('Asia/Ho_Chi_Minh');
    const assigned = questsForDay(2, today);
    let nextId = 50;
    const prisma: any = {
      dailyQuest: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(({ data }) => ({ id: nextId++, ...data })),
      },
    };
    const service = new GamificationService(
      prisma,
      {} as any,
      { set: jest.fn() } as any,
    );

    const quests = await service.assignedQuests(2, today);

    expect(prisma.dailyQuest.create).toHaveBeenCalledTimes(3);
    expect(quests.map((quest) => quest.type)).toEqual(
      assigned.map((quest) => quest.type),
    );
    expect(quests.map((quest) => quest.id)).toEqual([50, 51, 52]);
  });

  describe('awardBanh & daily cap & idempotency', () => {
    it('enforces 150 daily cap and returns remainingDaily', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([]) // INSERT DailyBanhEarning
          .mockResolvedValueOnce([{ id: 1, earnedBanh: 100 }]), // SELECT FOR UPDATE
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 99 }),
        },
        userStats: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ totalBanhRan: 100, doubleBanhUntil: null }),
          upsert: jest.fn().mockResolvedValue({ totalBanhRan: 150 }),
        },
        dailyBanhEarning: {
          update: jest.fn().mockResolvedValue({}),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      // Requests 80 Bánh Mì, but only 50 remaining until 150 daily cap
      const res = await service.awardBanh(1, 80, 'PRACTICE', 'test-ref-1', {
        isCapped: true,
      });

      expect(res.requested).toBe(80);
      expect(res.granted).toBe(50); // Capped at 150 - 100 = 50
      expect(res.rejected).toBe(30);
      expect(res.remainingDaily).toBe(0);
      expect(tx.dailyBanhEarning.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { earnedBanh: { increment: 50 } } }),
      );
    });

    it('returns granted: 0 without error when duplicate reference is supplied', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue({ id: 88, amount: 50 }),
        },
        userStats: {
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 100 }),
        },
        dailyBanhEarning: {
          findUnique: jest.fn().mockResolvedValue({ earnedBanh: 50 }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res = await service.awardBanh(
        1,
        50,
        'QUIZ_FIRST_COMPLETION',
        'quiz:42',
      );

      expect(res.granted).toBe(0);
      expect(res.rejected).toBe(50);
      expect(res.newBalance).toBe(100);
      expect(tx.banhTransaction.create).toBeUndefined();
    });
  });

  describe('awardBanh with the double-bread boost', () => {
    const boosted = () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: 1, earnedBanh: 0 }]),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 1 }),
        },
        userStats: {
          findUnique: jest.fn().mockResolvedValue({
            totalBanhRan: 0,
            doubleBanhUntil: new Date(Date.now() + 3_600_000),
          }),
          upsert: jest.fn().mockResolvedValue({ totalBanhRan: 999 }),
        },
        dailyBanhEarning: { update: jest.fn().mockResolvedValue({}) },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      return new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {
          publish: jest.fn(),
        } as any,
      );
    };

    it('doubles a study reward', async () => {
      const res = await boosted().awardBanh(
        1,
        20,
        'QUIZ_FIRST_COMPLETION',
        'quiz:1',
      );
      expect(res.granted).toBe(40);
    });

    it('returns a market refund or an admin adjustment as is', async () => {
      const refund = await boosted().awardBanh(
        1,
        2000,
        'MARKET_REFUND',
        'order:1',
        {
          isCapped: false,
        },
      );
      expect(refund.granted).toBe(2000);
      const admin = await boosted().awardBanh(
        1,
        50,
        'ADMIN_ADJUSTMENT',
        'adj:1',
        {
          isCapped: false,
        },
      );
      expect(admin.granted).toBe(50);
    });
  });

  describe('appendLegacyReconciliationEntry — ledger-only correction, never touches totalBanhRan', () => {
    it('appends one compensating BanhTransaction row, leaving UserStats untouched', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        // The gap measured again under the UserStats lock (audit R13).
        $queryRaw: jest.fn().mockResolvedValue([{ totalBanhRan: 101 }]),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 1 }),
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 66 } }),
        },
        userStats: {
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 101 }),
          update: jest.fn(),
          upsert: jest.fn(),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(prisma, {} as any, {} as any);

      const res = await service.appendLegacyReconciliationEntry(
        2,
        35,
        'Đối soát dữ liệu Bánh Mì từ dữ liệu khởi tạo cũ',
      );

      expect(res.applied).toBe(true);
      expect(res.balanceAfter).toBe(101);
      expect(tx.banhTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 2,
            amount: 35,
            source: 'LEGACY_RECONCILIATION',
            reference: 'legacy-reconciliation:2:v1',
            balanceAfter: 101,
          }),
        }),
      );
      // The whole point of this primitive: totalBanhRan is never written.
      expect(tx.userStats.update).not.toHaveBeenCalled();
      expect(tx.userStats.upsert).not.toHaveBeenCalled();
    });

    it('a gap that changed since the report was read is not written (audit R13)', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest.fn().mockResolvedValue([{ totalBanhRan: 101 }]),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn(),
          // A reward landed after the report: the gap is now 21, not 35.
          aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 80 } }),
        },
        userStats: { findUnique: jest.fn() },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(prisma, {} as any, {} as any);

      const res = await service.appendLegacyReconciliationEntry(2, 35, 'r');

      expect(res).toMatchObject({ applied: false, gapChanged: true });
      expect(tx.banhTransaction.create).not.toHaveBeenCalled();
    });

    it('is idempotent — a second call for the same user is a no-op, not a duplicate entry', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue({ id: 99, amount: 35 }),
          create: jest.fn(),
        },
        userStats: {
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 101 }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(prisma, {} as any, {} as any);

      const res = await service.appendLegacyReconciliationEntry(
        2,
        35,
        'reason',
      );

      expect(res.applied).toBe(false);
      expect(res.alreadyApplied).toBe(true);
      expect(tx.banhTransaction.create).not.toHaveBeenCalled();
    });

    it('no-ops without touching the DB when delta is 0', async () => {
      const prisma: any = {
        userStats: {
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 50 }),
        },
        $transaction: jest.fn(),
      };
      const service = new GamificationService(prisma, {} as any, {} as any);

      const res = await service.appendLegacyReconciliationEntry(2, 0, 'reason');

      expect(res.applied).toBe(false);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('deductBanh — CAS overdraft guard & idempotency', () => {
    it('blocks the deduction when balance is insufficient (CAS returns 0 rows)', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn(),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 10 }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res = await service.deductBanh(
        1,
        50,
        'Đổi quà',
        'MARKET_PURCHASE',
        'market:order:checkout:abc',
      );

      expect(res.success).toBe(false);
      expect(res.newBalance).toBe(10);
      expect(tx.banhTransaction.create).not.toHaveBeenCalled();
    });

    it('deducts atomically and writes a negative ledger entry on success', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 1 }),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 50 }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res = await service.deductBanh(
        1,
        50,
        'Đổi quà',
        'MARKET_PURCHASE',
        'market:order:checkout:xyz',
      );

      expect(res.success).toBe(true);
      expect(res.newBalance).toBe(50);
      expect(tx.banhTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amount: -50, isCapped: false }),
        }),
      );
    });

    it('is idempotent — replaying the same (userId, source, reference) never deducts twice', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue({ id: 5, amount: -50 }),
          create: jest.fn(),
        },
        userStats: {
          updateMany: jest.fn(),
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 50 }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res = await service.deductBanh(
        1,
        50,
        'Đổi quà',
        'MARKET_PURCHASE',
        'market:order:checkout:replay',
      );

      expect(res.success).toBe(true);
      expect(res.alreadyApplied).toBe(true);
      expect(res.newBalance).toBe(50);
      // The CAS update and a second ledger write must never run on replay.
      expect(tx.userStats.updateMany).not.toHaveBeenCalled();
      expect(tx.banhTransaction.create).not.toHaveBeenCalled();
    });

    it('joins a caller-supplied externalTx instead of opening a nested transaction', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 1 }),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 30 }),
        },
      };
      const prisma: any = { $transaction: jest.fn() };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res = await service.deductBanh(
        1,
        20,
        'Đổi quà',
        'MARKET_PURCHASE',
        'market:order:checkout:ext',
        {},
        tx,
      );

      expect(res.success).toBe(true);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('GRAMMAR_COMPLETION / CONTENT_COMPLETION / DIAGNOSTIC_COMPLETION now share the daily cap pool', () => {
    it.each([
      'GRAMMAR_COMPLETION',
      'CONTENT_COMPLETION',
      'DIAGNOSTIC_COMPLETION',
    ])(
      '%s is capped by the same MAX_DAILY_EARNABLE_BANH as other capped sources when routed through awardBanh',
      async (source) => {
        const tx: any = {
          $executeRaw: jest.fn().mockResolvedValue(1),
          $queryRaw: jest
            .fn()
            .mockResolvedValueOnce([]) // INSERT DailyBanhEarning
            .mockResolvedValueOnce([{ id: 1, earnedBanh: 140 }]), // already earned 140/150 today
          banhTransaction: {
            findUnique: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockResolvedValue({ id: 1 }),
          },
          userStats: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ totalBanhRan: 140, doubleBanhUntil: null }),
            upsert: jest.fn().mockResolvedValue({ totalBanhRan: 150 }),
          },
          dailyBanhEarning: { update: jest.fn().mockResolvedValue({}) },
        };
        const prisma: any = {
          $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
        };
        const service = new GamificationService(
          prisma,
          { emit: jest.fn() } as any,
          {} as any,
        );

        // Each of these sources previously bypassed awardBanh entirely and
        // wrote totalBanhRan/BanhTransaction directly with isCapped:false —
        // this proves the daily-cap fix routes them through the shared,
        // capped primitive instead.
        const res = await service.awardBanh(1, 50, source, `${source}:ref`, {
          isCapped: true,
        });

        expect(res.granted).toBe(10); // only 150-140=10 left in the shared pool
        expect(res.rejected).toBe(40);
        expect(res.remainingDaily).toBe(0);
      },
    );
  });

  describe('advanceDailyQuestAndGrantRewardsTx', () => {
    it('locks progress row, clamps progress and grants rewards on completion', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([
            { id: 10, currentValue: 8, isCompleted: false },
          ]) // UserQuestProgress lock
          .mockResolvedValueOnce([]) // UserStats row lock (streak, audit R4)
          .mockResolvedValueOnce([]) // INSERT DailyBanhEarning
          .mockResolvedValueOnce([{ id: 1, earnedBanh: 0 }]), // SELECT DailyBanhEarning lock
        userQuestProgress: {
          upsert: jest.fn().mockResolvedValue({ id: 10 }),
          update: jest.fn().mockResolvedValue({}),
        },
        leaderboard: {
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({}),
        },
        pointHistory: {
          create: jest.fn().mockResolvedValue({}),
        },
        userStats: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ totalBanhRan: 10, doubleBanhUntil: null }),
          upsert: jest.fn().mockResolvedValue({ totalBanhRan: 20 }),
          update: jest.fn().mockResolvedValue({}),
        },
        dailyBanhEarning: {
          update: jest.fn().mockResolvedValue({}),
        },
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({}),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const quest = {
        id: 7,
        title: 'Nhiệm vụ',
        rewardXP: 50,
        rewardBanh: 10,
        targetValue: 10,
      };
      const res = await service.advanceDailyQuestAndGrantRewardsTx(
        2,
        quest,
        5,
        '2026-09-15',
      );

      expect(res.completedNow).toBe(true);
      expect(res.currentValue).toBe(10); // Clamped from 8 + 5 = 13 down to targetValue 10
      expect(tx.userQuestProgress.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 10 },
          data: expect.objectContaining({
            currentValue: 10,
            isCompleted: true,
          }),
        }),
      );
      expect(tx.pointHistory.create).toHaveBeenCalled();
      expect(tx.banhTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            amount: 10,
            source: 'DAILY_QUEST',
            isCapped: true,
          }),
        }),
      );
    });
  });

  describe('pet domain logic & decay rules', () => {
    it('defines named domain decay constants', () => {
      expect(SATIETY_DECAY_INTERVAL_MINUTES).toBe(15);
      expect(SATIETY_DECAY_AMOUNT).toBe(1);
      expect(HAPPINESS_DECAY_INTERVAL_MINUTES).toBe(288);
      expect(HAPPINESS_DECAY_AMOUNT).toBe(1);
      expect(STARVATION_THRESHOLD).toBe(20);
      expect(HEALTH_DECAY_INTERVAL_MINUTES).toBe(72);
      expect(HEALTH_DECAY_AMOUNT).toBe(1);
    });

    it('keeps the old rates in finer steps: 8 per 2 h, 5 per 24 h, 5 per 6 h', () => {
      const perHour = (amount: number, minutes: number) =>
        (amount * 60) / minutes;
      expect(
        perHour(SATIETY_DECAY_AMOUNT, SATIETY_DECAY_INTERVAL_MINUTES) * 2,
      ).toBe(8);
      expect(
        perHour(HAPPINESS_DECAY_AMOUNT, HAPPINESS_DECAY_INTERVAL_MINUTES) * 24,
      ).toBe(5);
      expect(
        perHour(HEALTH_DECAY_AMOUNT, HEALTH_DECAY_INTERVAL_MINUTES) * 6,
      ).toBe(5);
    });

    it('moves one point at a time, never in a lump', () => {
      const t0 = new Date('2026-09-18T12:00:00.000Z');
      const initial = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: t0.toISOString(),
      });
      let prev = initial;
      for (let minutes = 15; minutes <= 24 * 60; minutes += 15) {
        const next = reconcilePetDecay(
          prev,
          new Date(t0.getTime() + minutes * 60 * 1000),
        ).state;
        expect(prev.satiety - next.satiety).toBe(1);
        expect(prev.happiness - next.happiness).toBeLessThanOrEqual(1);
        expect(prev.health - next.health).toBeLessThanOrEqual(1);
        prev = next;
      }
      // After a day: satiety 100 - 96, happiness 100 - 5, health from 20 h 15 min starving.
      expect(prev.satiety).toBe(4);
      expect(prev.happiness).toBe(95);
      expect(prev.health).toBe(97);
    });

    it('maps satiety levels to deterministic satiety states', () => {
      expect(getPetSatietyState(100)).toBe('FULL');
      expect(getPetSatietyState(80)).toBe('FULL');
      expect(getPetSatietyState(79)).toBe('NORMAL');
      expect(getPetSatietyState(50)).toBe('NORMAL');
      expect(getPetSatietyState(49)).toBe('HUNGRY');
      expect(getPetSatietyState(20)).toBe('HUNGRY');
      expect(getPetSatietyState(19)).toBe('VERY_HUNGRY');
      expect(getPetSatietyState(0)).toBe('VERY_HUNGRY');
    });

    it('reconciles decay idempotently: repeated calls do not re-decay without elapsed time', () => {
      const now = new Date('2026-09-18T10:00:00.000Z');
      const past = new Date('2026-09-18T04:50:00.000Z'); // 5 h 10 min ago
      const state = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: past.toISOString(),
      });

      // Call 1: 5 h 10 min elapsed -> 20 whole 15-minute steps -> satiety -20 -> 80; clock advances by 5h
      const firstRun = reconcilePetDecay(state, now);
      expect(firstRun.changed).toBe(true);
      expect(firstRun.state.satiety).toBe(80);
      expect(firstRun.state.stateUpdatedAt).toBe('2026-09-18T09:50:00.000Z');

      // Call 2 (immediate repeated call with same now timestamp): 10 min left (< 15) -> NO additional decay
      const secondRun = reconcilePetDecay(firstRun.state, now);
      expect(secondRun.changed).toBe(false);
      expect(secondRun.state.satiety).toBe(80);
      expect(secondRun.state.stateUpdatedAt).toBe('2026-09-18T09:50:00.000Z');
    });

    it('health does not decay merely from normal time, but decreases only during prolonged starvation (satiety < 20)', () => {
      const now = new Date('2026-09-18T12:00:00.000Z');
      // Case A: Satiety is 100, 20 hours passed.
      // Satiety decays: 80 steps of 15 min = 80 -> 20 (>= 20, never reached starvation).
      const wellFedState = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: new Date(
          now.getTime() - 20 * 3600 * 1000,
        ).toISOString(),
      });
      const wellFedResult = reconcilePetDecay(wellFedState, now);
      expect(wellFedResult.state.satiety).toBe(20);
      expect(wellFedResult.state.health).toBe(100); // Health MUST NOT decay!

      // Case B: Pet is already starving (satiety = 10 < 20). 12 hours pass.
      // 12 hours of starvation / 72 minutes = 10 steps * 1 = -10 health.
      const starvingState = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 90,
        happiness: 80,
        satiety: 10,
        stateUpdatedAt: new Date(
          now.getTime() - 12 * 3600 * 1000,
        ).toISOString(),
      });
      const starvingResult = reconcilePetDecay(starvingState, now);
      expect(starvingResult.state.health).toBe(80); // 90 - 10 = 80
      expect(starvingResult.state.satiety).toBe(0); // 10 - 48 -> floored at 0

      // Case C: Satiety 100, 24 hours passed -> drops below 20 after 81 steps (20 h 15 min); 3 h 45 min starving = 3 health steps.
      const anchor24 = new Date(now.getTime() - 24 * 3600 * 1000);
      const justStarvedState = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: anchor24.toISOString(),
      });
      const justStarvedResult = reconcilePetDecay(justStarvedState, now);
      expect(justStarvedResult.state.satiety).toBe(4); // 100 - 96 = 4
      expect(justStarvedResult.state.health).toBe(97);
      expect(justStarvedResult.state.healthUpdatedAt).toBe(
        new Date(anchor24.getTime() + (1215 + 216) * 60 * 1000).toISOString(),
      );

      // Case D: Satiety 100, 30 hours passed -> starving from 20 h 15 min to 30 h (585 min = 8 health steps).
      const anchor30 = new Date(now.getTime() - 30 * 3600 * 1000);
      const prolongedStarvedState = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: anchor30.toISOString(),
      });
      const prolongedStarvedResult = reconcilePetDecay(
        prolongedStarvedState,
        now,
      );
      expect(prolongedStarvedResult.state.health).toBe(92);
      expect(prolongedStarvedResult.state.healthUpdatedAt).toBe(
        new Date(anchor30.getTime() + (1215 + 576) * 60 * 1000).toISOString(),
      );
    });

    it('happiness decay is independent from feeding timestamp (5 points per 24 hours)', () => {
      const now = new Date('2026-09-18T12:00:00.000Z');
      const state = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 95,
        satiety: 100,
        lastFedAt: new Date(now.getTime() - 1 * 3600 * 1000).toISOString(), // fed 1h ago
        stateUpdatedAt: new Date(
          now.getTime() - 24 * 3600 * 1000,
        ).toISOString(), // state anchor 24h ago
      });
      const result = reconcilePetDecay(state, now);
      expect(result.state.happiness).toBe(90); // 95 - 5 = 90
    });

    it('a partial step is never lost: opening the pet every 3 hours decays like opening it once at 6', () => {
      const t0 = new Date('2026-09-18T12:00:00.000Z');
      const initial = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: t0.toISOString(),
      });

      const at3h = reconcilePetDecay(
        initial,
        new Date(t0.getTime() + 3 * 3600 * 1000),
      );
      const at6h = reconcilePetDecay(
        at3h.state,
        new Date(t0.getTime() + 6 * 3600 * 1000),
      );
      const onceAt6h = reconcilePetDecay(
        initial,
        new Date(t0.getTime() + 6 * 3600 * 1000),
      );

      expect(at6h.state.satiety).toBe(76);
      expect(at6h.state).toEqual(onceAt6h.state);
    });

    it('a starving pet opened every 3 hours still loses health every 6 hours', () => {
      const t0 = new Date('2026-09-18T12:00:00.000Z');
      const initial = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 10,
        stateUpdatedAt: t0.toISOString(),
      });

      let current = reconcilePetDecay(
        initial,
        new Date(t0.getTime() + 3 * 3600 * 1000),
      ).state;
      current = reconcilePetDecay(
        current,
        new Date(t0.getTime() + 6 * 3600 * 1000),
      ).state;
      expect(current.health).toBe(95);

      current = reconcilePetDecay(
        current,
        new Date(t0.getTime() + 9 * 3600 * 1000),
      ).state;
      current = reconcilePetDecay(
        current,
        new Date(t0.getTime() + 12 * 3600 * 1000),
      ).state;

      const onceAt12h = reconcilePetDecay(
        initial,
        new Date(t0.getTime() + 12 * 3600 * 1000),
      );
      expect(current.health).toBe(90);
      expect(current).toEqual(onceAt12h.state);
    });

    it('happiness decays once a day even when the pet is opened more often', () => {
      const t0 = new Date('2026-09-18T12:00:00.000Z');
      let state = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 100,
        happiness: 100,
        satiety: 100,
        stateUpdatedAt: t0.toISOString(),
      });

      for (const hours of [6, 12, 18, 24]) {
        state = reconcilePetDecay(
          state,
          new Date(t0.getTime() + hours * 3600 * 1000),
        ).state;
      }

      expect(state.happiness).toBe(95);
    });

    it('data from before the new clocks still decays correctly', () => {
      const now = new Date('2026-09-18T12:00:00.000Z');
      const state = normalizeSpeciesPetState({
        level: 1,
        exp: 0,
        health: 90,
        happiness: 95,
        satiety: 10,
        stateUpdatedAt: new Date(
          now.getTime() - 26 * 3600 * 1000,
        ).toISOString(),
      });
      expect(state.happinessUpdatedAt).toBeUndefined();
      expect(state.healthUpdatedAt).toBeUndefined();

      const result = reconcilePetDecay(state, now);
      expect(result.state.satiety).toBe(0);
      expect(result.state.health).toBe(69); // 90 - floor(1560/72) = 90 - 21
      expect(result.state.happiness).toBe(90); // 95 - floor(1560/288) = 95 - 5
      expect(typeof result.state.happinessUpdatedAt).toBe('string');
      expect(typeof result.state.healthUpdatedAt).toBe('string');
      expect(result.state.happinessUpdatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(result.state.healthUpdatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('daily counters reset only when date changes, without resetting pet stats', () => {
      const state = normalizeSpeciesPetState({
        level: 2,
        exp: 1500,
        health: 85,
        happiness: 75,
        satiety: 60,
        dailyFeedDateKey: '2026-09-17',
        dailyFeedCount: 4,
        dailyRewardedFeedCount: 3,
      });

      const norm = normalizeDailyCounters(state, '2026-09-18');
      expect(norm.reset).toBe(true);
      expect(norm.state.dailyFeedCount).toBe(0);
      expect(norm.state.dailyRewardedFeedCount).toBe(0);
      expect(norm.state.dailyFeedDateKey).toBe('2026-09-18');
      // Stats must remain completely untouched
      expect(norm.state.level).toBe(2);
      expect(norm.state.exp).toBe(1500);
      expect(norm.state.health).toBe(85);
      expect(norm.state.happiness).toBe(75);
      expect(norm.state.satiety).toBe(60);
    });
  });

  describe('feedPet atomic transaction', () => {
    it('uses satiety, escalates feed cost (10 -> 20 -> 30), and clamps increments', async () => {
      const now = new Date();
      const pastTime = new Date(now.getTime() - 10 * 60 * 1000); // 10 minutes ago (< 15 min step)
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        userPet: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1,
            userId: 5,
            name: 'Mèo Máy Bánh Mì',
            level: 1,
            exp: 100,
            health: 80,
            happiness: 70,
            lastFedAt: pastTime,
            roster: {
              meo: {
                level: 1,
                exp: 100,
                health: 80,
                happiness: 70,
                satiety: 40, // HUNGRY (< 80)
                lastFedAt: pastTime.toISOString(),
                stateUpdatedAt: pastTime.toISOString(),
                dailyFeedDateKey: getTodayDateKey('Asia/Ho_Chi_Minh'),
                dailyFeedCount: 0,
                dailyRewardedFeedCount: 0,
              },
            },
          }),
          update: jest
            .fn()
            .mockImplementation(({ data }) =>
              Promise.resolve({ ...data, id: 1, name: 'Mèo Máy Bánh Mì' }),
            ),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }), // CAS success
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 90 }),
        },
        banhTransaction: {
          create: jest.fn().mockResolvedValue({ id: 10 }),
        },
        badge: { findFirst: jest.fn().mockResolvedValue(null) },
        notification: { create: jest.fn().mockResolvedValue({}) },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const pet = await service.feedPet(5);

      // Cost for feed #1 is 10 Bánh Mì
      expect(tx.userStats.updateMany).toHaveBeenCalledWith({
        where: { userId: 5, totalBanhRan: { gte: 10 } },
        data: { totalBanhRan: { decrement: 10 } },
      });
      expect(tx.banhTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 5,
            amount: -10,
            source: 'PET_FEED',
            isCapped: false,
          }),
        }),
      );
      // Feeding benefits: Satiety +35, Health +10, Happiness +5, EXP +5 (first 3 feeds)
      expect(pet.health).toBe(90);
      expect(pet.happiness).toBe(75);
      expect(pet.satiety).toBe(75);
      expect(pet.exp).toBe(105);
      expect(pet.dailyFeedCount).toBe(1);
      expect(pet.dailyRewardedFeedCount).toBe(1);
      expect(
        tx.userPet.update.mock.calls[0][0].data.roster.mimi.healthUpdatedAt,
      ).toBeNull();
      // No level crossed, so no line in Thông báo.
      expect(tx.notification.create).not.toHaveBeenCalled();
    });

    it('a level reached by feeding leaves one line in Thông báo (owner 24/11)', async () => {
      const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const entry = {
        level: 1,
        exp: 998,
        health: 80,
        happiness: 70,
        satiety: 40,
        lastFedAt: past.toISOString(),
        stateUpdatedAt: past.toISOString(),
        dailyFeedDateKey: getTodayDateKey('Asia/Ho_Chi_Minh'),
        dailyFeedCount: 0,
        dailyRewardedFeedCount: 0,
      };
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        userPet: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1,
            userId: 5,
            name: 'Bready',
            level: 1,
            exp: 998,
            health: 80,
            happiness: 70,
            lastFedAt: past,
            roster: { bready: entry },
          }),
          update: jest
            .fn()
            .mockImplementation(({ data }) =>
              Promise.resolve({ ...data, id: 1, name: 'Bready' }),
            ),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 90 }),
        },
        banhTransaction: { create: jest.fn().mockResolvedValue({ id: 12 }) },
        badge: { findFirst: jest.fn().mockResolvedValue(null) },
        notification: { create: jest.fn().mockResolvedValue({}) },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const pet = await service.feedPet(5);

      expect(pet.level).toBe(2);
      expect(tx.notification.create).toHaveBeenCalledTimes(1);
      expect(tx.notification.create.mock.calls[0][0].data).toEqual({
        userId: 5,
        type: 'pet_level_up:2',
        title: 'Thú ảo đã lên Cấp 2',
        body: 'Thú ảo lớn lên nhờ bài luyện tập và bữa ăn mỗi ngày. Còn 997 EXP để lên Cấp 3.',
        url: '/pet',
      });
    });

    it('rejects feeding when satiety >= 80 (FULL)', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        userPet: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1,
            userId: 5,
            name: 'Mèo Máy Bánh Mì',
            roster: {
              meo: {
                level: 1,
                exp: 100,
                health: 40,
                happiness: 30,
                satiety: 85, // FULL
                stateUpdatedAt: new Date().toISOString(),
              },
            },
          }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      await expect(service.feedPet(5)).rejects.toThrow(
        'Thú ảo đang no, chưa cần ăn thêm. Hãy quay lại khi pet đói hơn.',
      );
    });

    it('feed 4+ awards 0 EXP and costs 30 Bánh Mì', async () => {
      const now = new Date();
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        userPet: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1,
            userId: 5,
            name: 'Bready',
            level: 1,
            exp: 100,
            health: 80,
            happiness: 70,
            roster: {
              bready: {
                level: 1,
                exp: 100,
                health: 80,
                happiness: 70,
                satiety: 30,
                stateUpdatedAt: now.toISOString(),
                dailyFeedDateKey: getTodayDateKey('Asia/Ho_Chi_Minh'),
                dailyFeedCount: 3, // 4th feed
                dailyRewardedFeedCount: 3, // reached reward limit
              },
            },
          }),
          update: jest
            .fn()
            .mockImplementation(({ data }) =>
              Promise.resolve({ ...data, id: 1, name: 'Bready' }),
            ),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 100 }),
        },
        banhTransaction: { create: jest.fn().mockResolvedValue({ id: 11 }) },
        badge: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const pet = await service.feedPet(5);

      // Cost is 30
      expect(tx.userStats.updateMany).toHaveBeenCalledWith({
        where: { userId: 5, totalBanhRan: { gte: 30 } },
        data: { totalBanhRan: { decrement: 30 } },
      });
      // Zero EXP awarded on 4th feed
      expect(pet.exp).toBe(100);
      expect(pet.dailyFeedCount).toBe(4);
      expect(pet.dailyRewardedFeedCount).toBe(3);
    });

    it('rejects feeding when user does not have enough Bánh Mì (CAS fails)', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        userPet: {
          findUnique: jest.fn().mockResolvedValue({
            id: 1,
            userId: 5,
            name: 'Bready',
            roster: {
              bready: {
                level: 1,
                exp: 0,
                health: 50,
                happiness: 50,
                satiety: 30,
                stateUpdatedAt: new Date().toISOString(),
                dailyFeedCount: 0,
                dailyRewardedFeedCount: 0,
              },
            },
          }),
        },
        userStats: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }), // CAS failure
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 5 }),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      await expect(service.feedPet(5)).rejects.toThrow(
        'Bạn không đủ 10 Bánh Mì để cho thú ảo ăn!',
      );
    });
  });

  describe('changePetType', () => {
    it('switches species and preserves each species state without +15 happiness bump', async () => {
      const currentPet = {
        id: 1,
        userId: 5,
        name: 'Bánh Mì Dũng Cảm', // bready
        level: 3,
        exp: 2500,
        health: 88,
        happiness: 72,
        satiety: 65,
        lastFedAt: new Date().toISOString(),
        stateUpdatedAt: new Date().toISOString(),
        roster: {
          bready: {
            level: 3,
            exp: 2500,
            health: 88,
            happiness: 72,
            satiety: 65,
            lastFedAt: new Date().toISOString(),
            stateUpdatedAt: new Date().toISOString(),
          },
          owly: {
            level: 1,
            exp: 100,
            health: 90,
            happiness: 80,
            satiety: 70,
            lastFedAt: null,
            stateUpdatedAt: new Date().toISOString(),
          },
        },
      };

      const prisma: any = {
        userPet: {
          findUnique: jest.fn().mockResolvedValue(currentPet),
          update: jest.fn().mockImplementation(({ data }) =>
            Promise.resolve({
              id: 1,
              userId: 5,
              name: data.name,
              level: data.level,
              exp: data.exp,
              health: data.health,
              happiness: data.happiness,
              roster: data.roster,
            }),
          ),
        },
        // The switch runs under the feed lock (audit R10).
        $executeRaw: jest.fn(),
        $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const switched = await service.changePetType(5, 'Cú Thông Thái'); // owly

      expect(switched.name).toBe('Cú Thông Thái');
      expect(switched.level).toBe(1);
      expect(switched.exp).toBe(100);
      expect(switched.health).toBe(90);
      // MUST NOT have arbitrary +15 happiness bonus
      expect(switched.happiness).toBe(80);
      expect(switched.satiety).toBe(70);
    });

    const breadyPet = () => ({
      id: 1,
      userId: 5,
      name: 'Bánh Mì Dũng Cảm',
      level: 2,
      exp: 300,
      health: 90,
      happiness: 90,
      satiety: 80,
      lastFedAt: null,
      stateUpdatedAt: new Date().toISOString(),
      roster: {},
    });
    const prismaWithOrders = (orders: Array<{ items: unknown }>) => {
      const prisma: any = {
        userPet: {
          findUnique: jest.fn().mockResolvedValue(breadyPet()),
          update: jest
            .fn()
            .mockImplementation(({ data }) =>
              Promise.resolve({ id: 1, userId: 5, ...data }),
            ),
        },
        marketOrder: { findMany: jest.fn().mockResolvedValue(orders) },
        $executeRaw: jest.fn(),
        $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
      };
      return prisma;
    };

    it('keeps Bun locked without a Pet Bun order', async () => {
      const prisma = prismaWithOrders([
        { items: [{ slug: 'streak-freeze', quantity: 1 }] },
      ]);
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );
      await expect(service.changePetType(5, 'petbun')).rejects.toThrow(
        /chưa sở hữu thú ảo Bun/,
      );
      // getMyPet may save due decay first; nothing may make the pet Bun.
      const names = prisma.userPet.update.mock.calls.map(
        ([arg]: [{ data: { name?: string } }]) => arg.data.name,
      );
      expect(names).not.toContain('petbun');
    });

    it('switches to Bun once a Pet Bun order exists', async () => {
      const prisma = prismaWithOrders([
        { items: [{ slug: 'pet-bun', quantity: 1 }] },
      ]);
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );
      const switched = await service.changePetType(5, 'petbun');
      expect(switched.name).toBe('petbun');
      expect(switched.level).toBe(1);
    });

    it('a pet named "Bun" by the seed is still Bready, not the bought Bun', async () => {
      const prisma = prismaWithOrders([]);
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );
      const switched = await service.changePetType(5, 'Bun');
      expect(prisma.marketOrder.findMany).not.toHaveBeenCalled();
      expect(switched.name).toBe('Bun');
    });
  });

  describe('awardVocabMasteryReward', () => {
    it('awards 1 Bánh Mì on first mastery and rejects subsequent duplicate masteries', async () => {
      let isMastered = false;
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([]) // INSERT
          .mockResolvedValueOnce([{ id: 1, vocabCount: 5 }]) // SELECT vocabCount
          .mockResolvedValueOnce([]) // INSERT awardBanh
          .mockResolvedValueOnce([{ id: 1, earnedBanh: 10 }]), // SELECT awardBanh
        userVocabMasteryReward: {
          findUnique: jest
            .fn()
            .mockImplementation(() =>
              Promise.resolve(
                isMastered
                  ? { id: 1, userId: 3, wordId: 99, banhGranted: 1 }
                  : null,
              ),
            ),
          create: jest.fn().mockImplementation(() => {
            isMastered = true;
            return Promise.resolve({ id: 1 });
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        dailyBanhEarning: {
          update: jest.fn().mockResolvedValue({}),
        },
        userStats: {
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 10 }),
          upsert: jest.fn().mockResolvedValue({ totalBanhRan: 11 }),
        },
        banhTransaction: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({}),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res1 = await service.awardVocabMasteryReward(3, 99);
      expect(res1.granted).toBe(1);

      // Second time for same word
      const res2 = await service.awardVocabMasteryReward(3, 99);
      expect(res2.granted).toBe(0);
      expect(res2.reason).toBe('ALREADY_MASTERED');
    });
  });

  describe('Streak management and rollover', () => {
    it('clears streakCount to 0 without overwriting lastStreakUpdate when freezes are 0', async () => {
      const updates: any[] = [];
      const tx: any = {
        userStats: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([
              {
                id: 10,
                streakCount: 5,
                streakFreezes: 0,
                lastStreakUpdate: new Date('2026-09-10T00:00:00Z'),
              },
            ])
            .mockResolvedValueOnce([]),
          // The rollover writes only while the row still misses a day (R4).
          updateMany: jest.fn().mockImplementation((args) => {
            updates.push(args);
            return Promise.resolve({ count: 1 });
          }),
        },
        gameSettings: {
          findUnique: jest.fn().mockResolvedValue(null),
          upsert: jest.fn().mockResolvedValue({}),
        },
        $executeRaw: jest.fn().mockResolvedValue(1),
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      const res = await service.triggerDailyCron('2026-09-16');
      expect(res.success).toBe(true);
      expect(updates[0]).toEqual({
        where: {
          id: 10,
          streakCount: { gt: 0 },
          lastStreakUpdate: { lt: expect.any(Date) },
          streakFreezes: { lte: 0 },
        },
        data: { streakCount: 0 },
      });
      // lastStreakUpdate should NOT be updated in the data payload
      expect(updates[0].data.lastStreakUpdate).toBeUndefined();
    });

    it('restores streak to 1 when user studies on same day if streakCount is 0', async () => {
      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $queryRaw: jest.fn().mockResolvedValue([]),
        userStats: {
          findUnique: jest.fn().mockResolvedValue({
            userId: 15,
            streakCount: 0,
            streakFreezes: 0,
            lastStreakUpdate: new Date(),
          }),
          update: jest.fn().mockResolvedValue({}),
        },
      };
      const prisma: any = {
        $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
      };
      const service = new GamificationService(
        prisma,
        { emit: jest.fn() } as any,
        {} as any,
      );

      await service.recordStreakActivity(15);

      expect(tx.userStats.update).toHaveBeenCalledWith({
        where: { userId: 15 },
        data: expect.objectContaining({
          streakCount: 1,
        }),
      });
    });
  });
});

describe('petLevelAfterExp', () => {
  it('gains a level every 1,000 EXP', () => {
    expect(petLevelAfterExp(1, 995)).toBe(1);
    expect(petLevelAfterExp(1, 1000)).toBe(2);
    expect(petLevelAfterExp(2, 2005)).toBe(3);
  });

  // Old demo pets were stored at Cấp 4 with 60 EXP; feeding them set Cấp 1.
  it('never takes a level away when the stored level ran ahead of EXP', () => {
    expect(petLevelAfterExp(4, 65)).toBe(4);
  });
});

describe('awardPetStudyExp', () => {
  const today = getTodayDateKey('Asia/Ho_Chi_Minh');
  const serviceWith = (pet: any) => {
    const update = jest.fn().mockResolvedValue({});
    const notify = jest.fn().mockResolvedValue({});
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      userPet: { findUnique: jest.fn().mockResolvedValue(pet), update },
      notification: { create: notify },
    };
    const prisma: any = { $transaction: jest.fn((run: any) => run(tx)) };
    const service = new GamificationService(prisma, {} as any, {} as any);
    jest.spyOn(service, 'awardBadgeIfEarned').mockResolvedValue(false);
    return { service, update, notify };
  };
  const pet = (entry: Record<string, unknown>) => ({
    userId: 7,
    name: 'Bread',
    level: 1,
    exp: 0,
    health: 100,
    happiness: 100,
    roster: { bready: { level: 1, exp: 0, ...entry } },
  });

  it('gives the active pet 20 EXP for a practice', async () => {
    const { service, update } = serviceWith(pet({ exp: 120 }));
    await expect(service.awardPetStudyExp(7)).resolves.toBe(20);
    const data = update.mock.calls[0][0].data;
    expect(data.exp).toBe(140);
    expect(data.roster.bready).toEqual(
      expect.objectContaining({
        dailyStudyExpDateKey: today,
        dailyStudyExp: 20,
      }),
    );
  });

  it('stops at 100 EXP a day and starts again the next day', async () => {
    const capped = serviceWith(
      pet({ dailyStudyExpDateKey: today, dailyStudyExp: 95 }),
    );
    await expect(capped.service.awardPetStudyExp(7)).resolves.toBe(5);
    const full = serviceWith(
      pet({ dailyStudyExpDateKey: today, dailyStudyExp: 100 }),
    );
    await expect(full.service.awardPetStudyExp(7)).resolves.toBe(0);
    expect(full.update).not.toHaveBeenCalled();
    const nextDay = serviceWith(
      pet({ dailyStudyExpDateKey: '2000-01-01', dailyStudyExp: 100 }),
    );
    await expect(nextDay.service.awardPetStudyExp(7)).resolves.toBe(20);
  });

  it('levels up at 1,000 EXP and never drops a level', async () => {
    const up = serviceWith(pet({ exp: 995 }));
    await up.service.awardPetStudyExp(7);
    expect(up.update.mock.calls[0][0].data.level).toBe(2);
    const ahead = serviceWith(pet({ level: 4, exp: 60 }));
    await ahead.service.awardPetStudyExp(7);
    expect(ahead.update.mock.calls[0][0].data.level).toBe(4);
  });

  it('a level reached through practice leaves one line in Thông báo (owner 24/11)', async () => {
    const up = serviceWith(pet({ exp: 995 }));
    await up.service.awardPetStudyExp(7);
    expect(up.notify).toHaveBeenCalledTimes(1);
    expect(up.notify.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        userId: 7,
        type: 'pet_level_up:2',
        title: 'Thú ảo đã lên Cấp 2',
        url: '/pet',
      }),
    );
    const same = serviceWith(pet({ exp: 120 }));
    await same.service.awardPetStudyExp(7);
    const ahead = serviceWith(pet({ level: 4, exp: 60 }));
    await ahead.service.awardPetStudyExp(7);
    expect(same.notify).not.toHaveBeenCalled();
    expect(ahead.notify).not.toHaveBeenCalled();
  });

  it('does nothing for a learner without a pet', async () => {
    const { service, update } = serviceWith(null);
    await expect(service.awardPetStudyExp(7)).resolves.toBe(0);
    expect(update).not.toHaveBeenCalled();
  });

  it('grants custom amounts for Arena games and flashcards', async () => {
    const arena = serviceWith(pet({ exp: 120 }));
    await expect(
      arena.service.awardPetStudyExp(7, { amount: PET_ARENA_EXP }),
    ).resolves.toBe(10);
    expect(arena.update.mock.calls[0][0].data.exp).toBe(130);
    expect(arena.update.mock.calls[0][0].data.roster.bready.dailyStudyExp).toBe(
      10,
    );

    const vocab = serviceWith(pet({ exp: 120 }));
    await expect(
      vocab.service.awardPetStudyExp(7, { amount: PET_VOCAB_WORD_EXP }),
    ).resolves.toBe(2);
  });

  it('shares the 100-EXP daily cap across custom amounts', async () => {
    const nearCap = serviceWith(
      pet({ dailyStudyExpDateKey: today, dailyStudyExp: 98 }),
    );
    await expect(
      nearCap.service.awardPetStudyExp(7, { amount: 10 }),
    ).resolves.toBe(2);

    const atCap = serviceWith(
      pet({ dailyStudyExpDateKey: today, dailyStudyExp: 100 }),
    );
    await expect(
      atCap.service.awardPetStudyExp(7, { amount: 10 }),
    ).resolves.toBe(0);
    expect(atCap.update).not.toHaveBeenCalled();
  });

  it('ignores non-positive amounts and floors fractional ones', async () => {
    for (const amount of [0, -5]) {
      const zero = serviceWith(pet({ exp: 120 }));
      await expect(zero.service.awardPetStudyExp(7, { amount })).resolves.toBe(
        0,
      );
      expect(zero.update).not.toHaveBeenCalled();
    }

    const floored = serviceWith(pet({ exp: 120 }));
    await expect(
      floored.service.awardPetStudyExp(7, { amount: 7.9 }),
    ).resolves.toBe(7);
  });
});

describe('pet EXP that goes with Arena and flashcard XP', () => {
  const makeService = (todayPoints = 0) => {
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      pointHistory: {
        aggregate: jest
          .fn()
          .mockResolvedValue({ _sum: { points: todayPoints } }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
    };
    const eventEmitter = { emit: jest.fn() };
    const service = new GamificationService(
      prisma,
      eventEmitter as any,
      {} as any,
    );
    jest.spyOn(service, 'awardXp').mockResolvedValue({} as never);
    const petSpy = jest.spyOn(service, 'awardPetStudyExp').mockResolvedValue(0);
    return { service, eventEmitter, petSpy };
  };

  it('awards 10 pet EXP when an Arena game pays XP', async () => {
    const { service, petSpy } = makeService();
    await expect(service.awardArenaXp(7, 'ARENA_WIN', () => 30)).resolves.toBe(
      30,
    );
    expect(petSpy).toHaveBeenCalledTimes(1);
    expect(petSpy).toHaveBeenCalledWith(7, { amount: 10 });
  });

  it('awards no pet EXP when an Arena game pays 0 XP', async () => {
    const { service, petSpy } = makeService();
    await expect(service.awardArenaXp(7, 'ARENA_WIN', () => 0)).resolves.toBe(
      0,
    );
    expect(petSpy).not.toHaveBeenCalled();
  });

  it('awards 2 pet EXP when flashcard vocabWordXp pays XP', async () => {
    const { service, petSpy } = makeService(0);
    await expect(service.awardVocabWordXp(7, 55)).resolves.toBe(2);
    expect(petSpy).toHaveBeenCalledWith(7, { amount: 2 });
  });

  it('keeps the Arena XP when pet EXP throws', async () => {
    const { service, petSpy } = makeService();
    petSpy.mockRejectedValue(new Error('boom'));
    await expect(service.awardArenaXp(7, 'ARENA_WIN', () => 30)).resolves.toBe(
      30,
    );
  });
});

describe('recordStreakActivity keeps the best streak', () => {
  const yesterday = new Date('2026-11-14T05:00:00Z');
  const threeDaysAgo = new Date('2026-11-12T05:00:00Z');

  const setup = (stats: any) => {
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([]),
      userStats: {
        findUnique: jest.fn().mockResolvedValue(stats),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({}),
      },
      notification: { create: jest.fn().mockResolvedValue({}) },
      learnerEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: (arg: any) => any) => cb(tx)),
    };
    const service = new GamificationService(
      prisma,
      { emit: jest.fn() } as any,
      {} as any,
    );
    return { tx, service };
  };

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-15T05:00:00Z') });
  });

  afterEach(() => jest.useRealTimers());

  it('starts both streakCount and longestStreak at 1 when no row exists', async () => {
    const { tx, service } = setup(null);
    await service.recordStreakActivity(7, tx);
    expect(tx.userStats.create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        streakCount: 1,
        longestStreak: 1,
      }),
    );
  });

  it('grows longestStreak on a consecutive day', async () => {
    const { tx, service } = setup({
      userId: 7,
      streakCount: 4,
      longestStreak: 4,
      streakFreezes: 0,
      lastStreakUpdate: yesterday,
    });
    await service.recordStreakActivity(7, tx);
    const data = tx.userStats.update.mock.calls[0][0].data;
    expect(data.streakCount).toEqual({ increment: 1 });
    expect(data.longestStreak).toBe(5);
  });

  it('keeps an earlier higher longestStreak on a consecutive day', async () => {
    const { tx, service } = setup({
      userId: 7,
      streakCount: 2,
      longestStreak: 9,
      streakFreezes: 0,
      lastStreakUpdate: yesterday,
    });
    await service.recordStreakActivity(7, tx);
    const data = tx.userStats.update.mock.calls[0][0].data;
    expect(data.streakCount).toEqual({ increment: 1 });
    expect(data.longestStreak).toBe(9);
  });

  it('keeps longestStreak when a missed day resets streakCount without shields', async () => {
    const { tx, service } = setup({
      userId: 7,
      streakCount: 8,
      longestStreak: 8,
      streakFreezes: 0,
      lastStreakUpdate: threeDaysAgo,
    });
    await service.recordStreakActivity(7, tx);
    const data = tx.userStats.update.mock.calls[0][0].data;
    expect(data.streakCount).toBe(1);
    expect(data.longestStreak).toBe(8);
  });

  it('grows longestStreak when a shield saves a missed day', async () => {
    const { tx, service } = setup({
      userId: 7,
      streakCount: 8,
      longestStreak: 8,
      streakFreezes: 1,
      lastStreakUpdate: threeDaysAgo,
    });
    await service.recordStreakActivity(7, tx);
    const data = tx.userStats.update.mock.calls[0][0].data;
    expect(data.streakCount).toEqual({ increment: 1 });
    expect(data.longestStreak).toBe(9);
  });
});

describe('getTodayDateKey', () => {
  afterEach(() => jest.useRealTimers());

  it('gives the learner day, which turns at 00:01 (owner 24/11)', () => {
    jest.useFakeTimers();
    // 00:00:30 on 25/11 in Vietnam: quests, streaks and caps are still on 24/11.
    jest.setSystemTime(new Date('2026-11-24T17:00:30Z'));
    expect(getTodayDateKey('Asia/Ho_Chi_Minh')).toBe('2026-11-24');
    jest.setSystemTime(new Date('2026-11-24T17:01:00Z'));
    expect(getTodayDateKey('Asia/Ho_Chi_Minh')).toBe('2026-11-25');
  });
});
