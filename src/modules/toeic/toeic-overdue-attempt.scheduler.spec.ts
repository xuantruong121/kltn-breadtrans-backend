import { ToeicOverdueAttemptScheduler } from './toeic-overdue-attempt.scheduler';

describe('ToeicOverdueAttemptScheduler', () => {
  let toeic: { finalizeOverdueAttempts: jest.Mock };
  let assessments: { closeOverdueSections: jest.Mock };
  let scheduler: ToeicOverdueAttemptScheduler;

  beforeEach(() => {
    delete process.env.TOEIC_OVERDUE_SWEEP_ENABLED;
    toeic = {
      finalizeOverdueAttempts: jest
        .fn()
        .mockResolvedValue({ finalized: 0, skipped: 0, failed: 0 }),
    };
    assessments = {
      closeOverdueSections: jest
        .fn()
        .mockResolvedValue({ closed: 0, skipped: 0, failed: 0 }),
    };
    scheduler = new ToeicOverdueAttemptScheduler(
      toeic as any,
      assessments as any,
    );
  });

  afterEach(() => {
    delete process.env.TOEIC_OVERDUE_SWEEP_ENABLED;
  });

  it('finalizes attempts before closing sections', async () => {
    const order: string[] = [];
    toeic.finalizeOverdueAttempts.mockImplementation(() => {
      order.push('attempts');
      return Promise.resolve({ finalized: 1, skipped: 0, failed: 0 });
    });
    assessments.closeOverdueSections.mockImplementation(() => {
      order.push('sections');
      return Promise.resolve({ closed: 1, skipped: 0, failed: 0 });
    });

    await scheduler.sweep();

    expect(order).toEqual(['attempts', 'sections']);
  });

  it('does nothing when the kill switch is off', async () => {
    process.env.TOEIC_OVERDUE_SWEEP_ENABLED = 'false';
    await scheduler.sweep();
    expect(toeic.finalizeOverdueAttempts).not.toHaveBeenCalled();
    expect(assessments.closeOverdueSections).not.toHaveBeenCalled();
  });

  it('does not start a round while the previous one still runs', async () => {
    let release: () => void = () => undefined;
    toeic.finalizeOverdueAttempts.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ finalized: 0, skipped: 0, failed: 0 });
      }),
    );
    const first = scheduler.sweep();
    await scheduler.sweepAfterMidnight();
    expect(toeic.finalizeOverdueAttempts).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('swallows an error and runs again on the next tick', async () => {
    toeic.finalizeOverdueAttempts.mockRejectedValueOnce(new Error('db down'));
    await expect(scheduler.sweep()).resolves.toBeUndefined();
    await scheduler.sweep();
    expect(toeic.finalizeOverdueAttempts).toHaveBeenCalledTimes(2);
  });
});
