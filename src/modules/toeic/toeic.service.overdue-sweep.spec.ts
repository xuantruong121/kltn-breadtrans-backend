import { AttemptMode, AttemptStatus } from '@prisma/client';
import { ToeicService } from './toeic.service';

/**
 * A learner who closes the browser mid-exam never calls the API again, so
 * the attempt used to stay IN_PROGRESS for good. The sweep finalizes it at
 * its deadline, with the same rule a late request already applies.
 */
describe('ToeicService — finalizeOverdueAttempts', () => {
  let prisma: any;
  let events: { emitAsync: jest.Mock };
  let service: ToeicService;
  const now = new Date('2026-12-02T10:00:00Z');
  const deadline = new Date('2026-12-01T08:00:00Z');

  const row = (id: number, overrides: Record<string, unknown> = {}) => ({
    id,
    userId: 7,
    examId: 50,
    mode: AttemptMode.FULL_TEST,
    status: AttemptStatus.IN_PROGRESS,
    deadline,
    selectedParts: [],
    answers: [],
    ...overrides,
  });

  beforeEach(() => {
    events = { emitAsync: jest.fn().mockResolvedValue([]) };
    prisma = {
      $transaction: jest.fn((callback: (tx: any) => unknown) =>
        callback(prisma),
      ),
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      toeicAttempt: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn((args: any) =>
          Promise.resolve({ ...row(args.where.id), ...args.data }),
        ),
      },
    };
    service = new ToeicService(prisma, {} as any, events as any);
  });

  it('asks only for in-progress attempts whose deadline has passed, oldest first', async () => {
    prisma.toeicAttempt.findMany.mockResolvedValue([]);
    await service.finalizeOverdueAttempts(now, 25);
    expect(prisma.toeicAttempt.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: AttemptStatus.IN_PROGRESS,
          deadline: { lte: now },
        },
        orderBy: { deadline: 'asc' },
        take: 25,
      }),
    );
  });

  it('submits each overdue attempt at its deadline and announces it once', async () => {
    prisma.toeicAttempt.findMany.mockResolvedValue([
      { id: 1, userId: 7 },
      { id: 2, userId: 8 },
    ]);
    prisma.toeicAttempt.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve(row(where.id, { userId: where.id === 1 ? 7 : 8 })),
    );

    const result = await service.finalizeOverdueAttempts(now);

    expect(result).toEqual({ finalized: 2, skipped: 0, failed: 0 });
    const submitted = prisma.toeicAttempt.update.mock.calls.map(
      ([args]: any) => args.data,
    );
    expect(submitted).toHaveLength(2);
    for (const data of submitted) {
      expect(data.status).toBe(AttemptStatus.SUBMITTED);
      expect(data.submittedAt).toEqual(deadline);
    }
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
    expect(events.emitAsync).toHaveBeenCalledWith(
      'toeic.submitted',
      expect.objectContaining({ attemptId: 1, userId: 7 }),
    );
  });

  it('skips an attempt the learner submitted while the sweep was reading', async () => {
    prisma.toeicAttempt.findMany.mockResolvedValue([{ id: 1, userId: 7 }]);
    prisma.toeicAttempt.findUnique.mockResolvedValue(
      row(1, { status: AttemptStatus.SUBMITTED }),
    );

    const result = await service.finalizeOverdueAttempts(now);

    expect(result).toEqual({ finalized: 0, skipped: 1, failed: 0 });
    expect(prisma.toeicAttempt.update).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it('keeps going when one attempt fails', async () => {
    prisma.toeicAttempt.findMany.mockResolvedValue([
      { id: 1, userId: 7 },
      { id: 2, userId: 7 },
    ]);
    prisma.toeicAttempt.findUnique.mockImplementation(({ where }: any) =>
      where.id === 1
        ? Promise.reject(new Error('deadlock'))
        : Promise.resolve(row(2)),
    );

    const result = await service.finalizeOverdueAttempts(now);

    expect(result).toEqual({ finalized: 1, skipped: 0, failed: 1 });
    expect(prisma.toeicAttempt.update).toHaveBeenCalledTimes(1);
  });
});
