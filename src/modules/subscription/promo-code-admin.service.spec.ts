import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PromoCodeAdminService } from './promo-code-admin.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  code: 'TET',
  percentOff: 20,
  validFrom: null,
  validTo: null,
  planCodes: [],
  maxRedemptions: null,
  perUserOnce: true,
  source: 'ADMIN',
  user: null,
  active: true,
  note: null,
  redemptions: [],
  purchases: [],
  _count: { purchases: 0 },
  createdAt: new Date(),
  ...over,
});

describe('PromoCodeAdminService.create', () => {
  const make = () => {
    const prisma = {
      promoCode: {
        create: jest.fn().mockResolvedValue(row()),
      },
    };
    return { prisma, service: new PromoCodeAdminService(prisma as never) };
  };

  it('refuses an expiry date that has already passed', async () => {
    const { prisma, service } = make();
    await expect(
      service.create(
        {
          code: 'OLD1',
          percentOff: 10,
          validTo: new Date(Date.now() - 60_000).toISOString(),
        },
        7,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.promoCode.create).not.toHaveBeenCalled();
  });

  it('accepts an expiry date later today', async () => {
    const { prisma, service } = make();
    await service.create(
      {
        code: 'TODAY1',
        percentOff: 10,
        validTo: new Date(Date.now() + 60 * 60_000).toISOString(),
      },
      7,
    );
    expect(prisma.promoCode.create).toHaveBeenCalledTimes(1);
  });
});

describe('PromoCodeAdminService.list', () => {
  const make = (total: number) => {
    const prisma = {
      promoCode: {
        count: jest.fn().mockResolvedValue(total),
        findMany: jest.fn().mockResolvedValue([row()]),
      },
    };
    return { prisma, service: new PromoCodeAdminService(prisma as never) };
  };

  it('pages 20 at a time, newest first with id as tie-break, and reports the totals', async () => {
    const { prisma, service } = make(45);
    const result = await service.list('WINBACK', 3);
    expect(prisma.promoCode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { source: 'WINBACK' },
        skip: 40,
        take: 20,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(prisma.promoCode.count).toHaveBeenCalledWith({
      where: { source: 'WINBACK' },
    });
    expect(result.meta).toEqual({
      total: 45,
      page: 3,
      limit: 20,
      totalPages: 3,
    });
    expect(result.data).toHaveLength(1);
  });

  it('lists every source when none is asked for', async () => {
    const { prisma, service } = make(1);
    await service.list();
    expect(prisma.promoCode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {}, skip: 0, take: 20 }),
    );
  });

  it('clamps a hostile page and limit, and an empty list is one page', async () => {
    const { prisma, service } = make(0);
    const result = await service.list(undefined, -3, 100000);
    expect(prisma.promoCode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: 100 }),
    );
    expect(result.meta.totalPages).toBe(1);
  });
});

/** A transaction that hands its callback a client with one stored code. */
const makeTx = (stored: ReturnType<typeof row> | null) => {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    promoCode: {
      findUnique: jest.fn().mockResolvedValue(stored),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...stored, ...data }),
        ),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const prisma = {
    $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) =>
      cb(tx),
    ),
  };
  return { tx, service: new PromoCodeAdminService(prisma as never) };
};

describe('PromoCodeAdminService.update', () => {
  it('takes the per-code lock before it counts', async () => {
    const { tx, service } = makeTx(row());
    await service.update(1, { note: 'Tết' });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.promoCode.findUnique.mock.invocationCallOrder[0],
    );
  });

  it('keeps the old { active } body working', async () => {
    const { tx, service } = makeTx(row());
    const saved = await service.update(1, { active: false });
    expect(tx.promoCode.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { active: false } }),
    );
    expect(saved.active).toBe(false);
  });

  it('writes only the fields that were sent', async () => {
    const { tx, service } = makeTx(row());
    await service.update(1, { percentOff: 30, maxRedemptions: null });
    expect(tx.promoCode.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { percentOff: 30, maxRedemptions: null },
      }),
    );
  });

  it('does not write at all when nothing was sent', async () => {
    const { tx, service } = makeTx(row());
    await service.update(1, {});
    expect(tx.promoCode.update).not.toHaveBeenCalled();
  });

  it('is 404 for a code that does not exist', async () => {
    const { service } = makeTx(null);
    await expect(service.update(9, { active: false })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('locks the discount once the code is on a purchase', async () => {
    const { tx, service } = makeTx(row({ _count: { purchases: 1 } }));
    await expect(service.update(1, { percentOff: 30 })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.promoCode.update).not.toHaveBeenCalled();
  });

  it('counts a payment still waiting as a use of the limit', async () => {
    const stored = row({
      redemptions: [{ discountVnd: 1000 }, { discountVnd: 1000 }],
      purchases: [{ id: 5 }],
      _count: { purchases: 3 },
    });
    const { service } = makeTx(stored);
    await expect(
      service.update(1, { maxRedemptions: 2 }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.update(1, { maxRedemptions: 3 })).resolves.toEqual(
      expect.objectContaining({ maxRedemptions: 3 }),
    );
  });

  it('is 400 for an expiry date in the past', async () => {
    const { service } = makeTx(row());
    await expect(
      service.update(1, {
        validTo: new Date(Date.now() - 60_000).toISOString(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets a used code switch off and extend its expiry', async () => {
    const { tx, service } = makeTx(row({ _count: { purchases: 4 } }));
    await service.update(1, {
      active: false,
      validTo: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(tx.promoCode.update).toHaveBeenCalledTimes(1);
  });

  it('lets a win-back code switch off and nothing else', async () => {
    const stored = row({ source: 'WINBACK' });
    const { service } = makeTx(stored);
    await expect(service.update(1, { active: false })).resolves.toBeDefined();
    await expect(service.update(1, { note: 'x' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('PromoCodeAdminService.remove', () => {
  it('deletes a code nobody used', async () => {
    const { tx, service } = makeTx(row());
    await expect(service.remove(1)).resolves.toEqual({ id: 1 });
    expect(tx.promoCode.delete).toHaveBeenCalledWith({ where: { id: 1 } });
  });

  it('refuses a code that is on any purchase, in any status', async () => {
    const { tx, service } = makeTx(row({ _count: { purchases: 1 } }));
    await expect(service.remove(1)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.promoCode.delete).not.toHaveBeenCalled();
  });

  it('refuses a win-back code', async () => {
    const { tx, service } = makeTx(row({ source: 'WINBACK' }));
    await expect(service.remove(1)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.promoCode.delete).not.toHaveBeenCalled();
  });

  it('is 404 for a code that does not exist', async () => {
    const { service } = makeTx(null);
    await expect(service.remove(9)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 409 when the foreign key refuses the delete', async () => {
    const { tx, service } = makeTx(row());
    tx.promoCode.delete.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: 'test',
      }),
    );
    await expect(service.remove(1)).rejects.toBeInstanceOf(ConflictException);
  });
});
