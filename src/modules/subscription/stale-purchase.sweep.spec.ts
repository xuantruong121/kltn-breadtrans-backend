import { ConflictException } from '@nestjs/common';
import {
  PayOSPaymentIntentStatus,
  PlanPaymentStatus,
  PlanPurchaseStatus,
} from '@prisma/client';
import { PlanPurchaseService } from './plan-purchase.service';
import { StalePurchaseScheduler } from './stale-purchase.scheduler';

/**
 * The five-minute sweep that closes purchases whose payment window passed.
 * Nothing changes on a PayOS order until PayOS has been asked; money that
 * cannot be applied waits for an admin instead of being dropped.
 */
describe('PlanPurchaseService.expireStalePurchases', () => {
  const now = new Date('2026-11-05T05:00:00.000Z');

  const stored = (
    status: PlanPurchaseStatus = PlanPurchaseStatus.PENDING_PAYMENT,
    paymentStatus: PlanPaymentStatus = PlanPaymentStatus.PENDING,
  ) => ({
    id: 31,
    userId: 7,
    status,
    payment: { id: 21, status: paymentStatus },
  });

  const setup = (options: {
    orderCode?: bigint | null;
    current?: ReturnType<typeof stored>;
    payosEnabled?: boolean;
    closeUnpaid?: jest.Mock;
    /** The payment once PayOS was synchronised (confirmed, or held). */
    afterSync?: PlanPaymentStatus;
  }) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      planPurchase: {
        findUnique: jest.fn().mockResolvedValue({ userId: 7 }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue(options.current ?? stored()),
        update: jest.fn(),
      },
      planPayment: { update: jest.fn() },
    };
    const prisma = {
      planPurchase: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 31,
            payment: {
              payosIntent:
                options.orderCode === null
                  ? null
                  : { orderCode: options.orderCode ?? BigInt(1762318800031) },
            },
          },
        ]),
        findUnique: jest.fn().mockResolvedValue({
          payment: {
            status: options.afterSync ?? PlanPaymentStatus.CONFIRMED,
          },
        }),
      },
      $transaction: jest.fn((callback: (value: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const payos = {
      isEnabled: jest.fn().mockReturnValue(options.payosEnabled ?? true),
      closeUnpaid: options.closeUnpaid ?? jest.fn().mockResolvedValue('CLOSED'),
    };
    const service = new PlanPurchaseService(
      prisma as never,
      {} as never,
      payos as never,
    );
    return { service, prisma, tx, payos };
  };

  const statusWrites = (tx: ReturnType<typeof setup>['tx']) => ({
    payment: tx.planPayment.update.mock.calls.map((c) => c[0].data.status),
    purchase: tx.planPurchase.update.mock.calls.map((c) => c[0].data.status),
  });

  it('selects only unpaid purchases ten minutes past their window, outside any auto-match window', async () => {
    const { service, prisma } = setup({});

    await service.expireStalePurchases(now);

    expect(prisma.planPurchase.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: PlanPurchaseStatus.PENDING_PAYMENT,
          payment: {
            status: PlanPaymentStatus.PENDING,
            paymentIntentExpiresAt: {
              lt: new Date('2026-11-05T04:50:00.000Z'),
            },
            OR: [{ autoMatchUntil: null }, { autoMatchUntil: { lt: now } }],
          },
        },
      }),
    );
  });

  it('expires a PayOS purchase only after PayOS says the link took no payment', async () => {
    const { service, tx, payos } = setup({});

    const result = await service.expireStalePurchases(now);

    expect(payos.closeUnpaid).toHaveBeenCalledWith(1762318800031);
    expect(result).toEqual({
      expired: 1,
      paid: 0,
      review: 0,
      open: 0,
      failed: 0,
    });
    expect(statusWrites(tx)).toEqual({
      payment: [PlanPaymentStatus.EXPIRED],
      purchase: [PlanPurchaseStatus.EXPIRED],
    });
  });

  it('leaves a purchase PayOS reports paid to the confirmation it already ran', async () => {
    const { service, tx } = setup({
      closeUnpaid: jest.fn().mockResolvedValue('PAID'),
    });

    const result = await service.expireStalePurchases(now);

    expect(result.paid).toBe(1);
    expect(tx.planPayment.update).not.toHaveBeenCalled();
    expect(tx.planPurchase.update).not.toHaveBeenCalled();
  });

  it('counts a paid order that synchronize held for an admin as review, not paid (audit R2 note)', async () => {
    // PayOS reports PAID; confirming it was not possible (the purchase had
    // been replaced meanwhile), so synchronize held the money for review.
    const { service } = setup({
      closeUnpaid: jest.fn().mockResolvedValue('PAID'),
      afterSync: PlanPaymentStatus.REVIEW_REQUIRED,
    });

    const result = await service.expireStalePurchases(now);

    expect(result).toEqual({
      expired: 0,
      paid: 0,
      review: 1,
      open: 0,
      failed: 0,
    });
  });

  it('does not touch a purchase whose link is still open or being processed', async () => {
    const { service, tx } = setup({
      closeUnpaid: jest.fn().mockResolvedValue('OPEN'),
    });

    const result = await service.expireStalePurchases(now);

    expect(result.open).toBe(1);
    expect(tx.planPayment.update).not.toHaveBeenCalled();
  });

  it('sends a part-paid order to admin review and closes the purchase', async () => {
    const { service, tx } = setup({
      closeUnpaid: jest.fn().mockResolvedValue('REVIEW'),
    });

    const result = await service.expireStalePurchases(now);

    expect(result.review).toBe(1);
    expect(statusWrites(tx)).toEqual({
      payment: [PlanPaymentStatus.REVIEW_REQUIRED],
      purchase: [PlanPurchaseStatus.EXPIRED],
    });
  });

  it('sends a paid order whose confirmation was refused to admin review', async () => {
    const { service, tx } = setup({
      closeUnpaid: jest
        .fn()
        .mockRejectedValue(
          new ConflictException(
            'An effective or scheduled paid Subscription already exists',
          ),
        ),
    });

    const result = await service.expireStalePurchases(now);

    expect(result.review).toBe(1);
    expect(statusWrites(tx).payment).toEqual([
      PlanPaymentStatus.REVIEW_REQUIRED,
    ]);
  });

  it('changes nothing when PayOS cannot be reached, so the next run retries', async () => {
    const { service, tx } = setup({
      closeUnpaid: jest.fn().mockRejectedValue(new Error('ECONNRESET')),
    });

    const result = await service.expireStalePurchases(now);

    expect(result.failed).toBe(1);
    expect(tx.planPayment.update).not.toHaveBeenCalled();
    expect(tx.planPurchase.update).not.toHaveBeenCalled();
  });

  it('never expires a PayOS order while PayOS is not configured', async () => {
    const { service, tx, payos } = setup({ payosEnabled: false });

    const result = await service.expireStalePurchases(now);

    expect(result.open).toBe(1);
    expect(payos.closeUnpaid).not.toHaveBeenCalled();
    expect(tx.planPayment.update).not.toHaveBeenCalled();
  });

  it('expires a purchase that never got a PayOS order without asking PayOS', async () => {
    const { service, tx, payos } = setup({ orderCode: null });

    const result = await service.expireStalePurchases(now);

    expect(result.expired).toBe(1);
    expect(payos.closeUnpaid).not.toHaveBeenCalled();
    expect(statusWrites(tx).purchase).toEqual([PlanPurchaseStatus.EXPIRED]);
  });

  it('skips a purchase that was paid between the query and the lock', async () => {
    const { service, tx } = setup({
      current: stored(
        PlanPurchaseStatus.COMPLETED,
        PlanPaymentStatus.CONFIRMED,
      ),
    });

    const result = await service.expireStalePurchases(now);

    expect(result.expired).toBe(0);
    expect(tx.planPayment.update).not.toHaveBeenCalled();
  });
});

/**
 * The same five-minute sweep also asks PayOS about orders still inside their
 * window, so a learner who paid and closed the page does not wait for the
 * window and its grace to pass when the webhook never arrived.
 */
describe('PlanPurchaseService.confirmPaidEarly', () => {
  const now = new Date('2026-11-05T05:00:00.000Z');

  const setup = (options: {
    synchronize?: jest.Mock;
    payosEnabled?: boolean;
    afterSync?: PlanPaymentStatus;
    orders?: bigint[];
  }) => {
    const prisma = {
      planPurchase: {
        findMany: jest.fn().mockResolvedValue(
          (options.orders ?? [BigInt(1762318800031)]).map((orderCode, i) => ({
            id: 31 + i,
            payment: { payosIntent: { orderCode } },
          })),
        ),
        findUnique: jest.fn().mockResolvedValue({
          payment: {
            status: options.afterSync ?? PlanPaymentStatus.CONFIRMED,
          },
        }),
      },
    };
    const payos = {
      isEnabled: jest.fn().mockReturnValue(options.payosEnabled ?? true),
      synchronize:
        options.synchronize ??
        jest.fn().mockResolvedValue({ status: PayOSPaymentIntentStatus.PAID }),
    };
    const service = new PlanPurchaseService(
      prisma as never,
      {} as never,
      payos as never,
    );
    return { service, prisma, payos };
  };

  it('selects open PayOS orders older than two minutes that nobody asked PayOS about in the last minute', async () => {
    const { service, prisma } = setup({});

    await service.confirmPaidEarly(now);

    expect(prisma.planPurchase.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: PlanPurchaseStatus.PENDING_PAYMENT,
          payment: {
            status: PlanPaymentStatus.PENDING,
            paymentIntentExpiresAt: {
              gte: new Date('2026-11-05T04:50:00.000Z'),
            },
            payosIntent: {
              status: {
                in: [
                  PayOSPaymentIntentStatus.PENDING,
                  PayOSPaymentIntentStatus.PROCESSING,
                ],
              },
              createdAt: { lt: new Date('2026-11-05T04:58:00.000Z') },
              OR: [
                { lastSyncedAt: null },
                { lastSyncedAt: { lt: new Date('2026-11-05T04:59:00.000Z') } },
              ],
            },
          },
        },
      }),
    );
  });

  it('counts an order PayOS reports paid, which synchronize has already confirmed', async () => {
    const { service, payos } = setup({});

    const result = await service.confirmPaidEarly(now);

    expect(payos.synchronize).toHaveBeenCalledWith(1762318800031);
    expect(result).toEqual({ paid: 1, review: 0, still: 0, failed: 0 });
  });

  it('counts a paid order that synchronize held for an admin as review', async () => {
    const { service } = setup({ afterSync: PlanPaymentStatus.REVIEW_REQUIRED });

    const result = await service.confirmPaidEarly(now);

    expect(result).toEqual({ paid: 0, review: 1, still: 0, failed: 0 });
  });

  it('leaves an order PayOS says is not paid yet exactly as it is', async () => {
    const { service, prisma } = setup({
      synchronize: jest
        .fn()
        .mockResolvedValue({ status: PayOSPaymentIntentStatus.PENDING }),
    });

    const result = await service.confirmPaidEarly(now);

    expect(result).toEqual({ paid: 0, review: 0, still: 1, failed: 0 });
    expect(prisma.planPurchase.findUnique).not.toHaveBeenCalled();
  });

  it('goes on with the next order when PayOS cannot be reached for one', async () => {
    const synchronize = jest
      .fn()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce({ status: PayOSPaymentIntentStatus.PAID });
    const { service } = setup({
      synchronize,
      orders: [BigInt(1), BigInt(2)],
    });

    const result = await service.confirmPaidEarly(now);

    expect(synchronize).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ paid: 1, review: 0, still: 0, failed: 1 });
  });

  it('asks nothing while PayOS is not configured', async () => {
    const { service, prisma, payos } = setup({ payosEnabled: false });

    const result = await service.confirmPaidEarly(now);

    expect(prisma.planPurchase.findMany).not.toHaveBeenCalled();
    expect(payos.synchronize).not.toHaveBeenCalled();
    expect(result).toEqual({ paid: 0, review: 0, still: 0, failed: 0 });
  });
});

describe('PlanPurchaseService.holdPaidPurchaseForReview', () => {
  const run = async (
    status: PlanPurchaseStatus,
    payment: PlanPaymentStatus,
  ) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
      planPurchase: {
        findUnique: jest.fn().mockResolvedValue({ userId: 7 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 31,
          status,
          payment: { id: 21, status: payment },
        }),
        update: jest.fn(),
      },
      planPayment: { update: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((callback: (value: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const service = new PlanPurchaseService(prisma as never, {} as never);
    return { held: await service.holdPaidPurchaseForReview(31), tx };
  };

  it('holds a payment that arrived after its purchase expired', async () => {
    const { held, tx } = await run(
      PlanPurchaseStatus.EXPIRED,
      PlanPaymentStatus.EXPIRED,
    );

    expect(held).toBe(true);
    expect(tx.planPayment.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: { status: PlanPaymentStatus.REVIEW_REQUIRED },
    });
    expect(tx.planPurchase.update).toHaveBeenCalledWith({
      where: { id: 31 },
      data: { status: PlanPurchaseStatus.EXPIRED },
    });
  });

  it('holds a payment made with a QR the learner had already replaced (audit R2)', async () => {
    const { held, tx } = await run(
      PlanPurchaseStatus.SUPERSEDED,
      PlanPaymentStatus.SUPERSEDED,
    );

    expect(held).toBe(true);
    expect(tx.planPayment.update).toHaveBeenCalledWith({
      where: { id: 21 },
      data: { status: PlanPaymentStatus.REVIEW_REQUIRED },
    });
    expect(tx.planPurchase.update).toHaveBeenCalledWith({
      where: { id: 31 },
      data: { status: PlanPurchaseStatus.EXPIRED },
    });
  });

  it('answers true again for a payment already held, writing nothing', async () => {
    const { held, tx } = await run(
      PlanPurchaseStatus.EXPIRED,
      PlanPaymentStatus.REVIEW_REQUIRED,
    );

    expect(held).toBe(true);
    expect(tx.planPayment.update).not.toHaveBeenCalled();
    expect(tx.planPurchase.update).not.toHaveBeenCalled();
  });

  it.each([
    [PlanPurchaseStatus.COMPLETED, PlanPaymentStatus.CONFIRMED],
    [PlanPurchaseStatus.REJECTED, PlanPaymentStatus.REJECTED],
  ])('leaves a %s purchase with a %s payment as it is', async (s, p) => {
    const { held, tx } = await run(s, p);

    expect(held).toBe(false);
    expect(tx.planPayment.update).not.toHaveBeenCalled();
  });
});

describe('StalePurchaseScheduler', () => {
  const noEarly = { paid: 0, review: 0, still: 0, failed: 0 };

  afterEach(() => {
    delete process.env.STALE_PURCHASE_SWEEP_ENABLED;
  });

  it('runs one sweep at a time', async () => {
    let release!: () => void;
    const purchases = {
      expireStalePurchases: jest.fn(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve({ expired: 0, paid: 0, review: 0, open: 0, failed: 0 });
          }),
      ),
      confirmPaidEarly: jest.fn().mockResolvedValue(noEarly),
    };
    const scheduler = new StalePurchaseScheduler(purchases as never);

    const first = scheduler.sweep();
    await scheduler.sweep();
    release();
    await first;

    expect(purchases.expireStalePurchases).toHaveBeenCalledTimes(1);
  });

  it('can be switched off', async () => {
    process.env.STALE_PURCHASE_SWEEP_ENABLED = 'false';
    const purchases = {
      expireStalePurchases: jest.fn(),
      confirmPaidEarly: jest.fn(),
    };

    await new StalePurchaseScheduler(purchases as never).sweep();

    expect(purchases.expireStalePurchases).not.toHaveBeenCalled();
    expect(purchases.confirmPaidEarly).not.toHaveBeenCalled();
  });

  it('asks PayOS about open orders in the same round, after closing the stale ones', async () => {
    const order: string[] = [];
    const purchases = {
      expireStalePurchases: jest.fn(() => {
        order.push('expire');
        return Promise.resolve({
          expired: 0,
          paid: 0,
          review: 0,
          open: 0,
          failed: 0,
        });
      }),
      confirmPaidEarly: jest.fn(() => {
        order.push('early');
        return Promise.resolve(noEarly);
      }),
    };

    await new StalePurchaseScheduler(purchases as never).sweep();

    expect(order).toEqual(['expire', 'early']);
  });
});
