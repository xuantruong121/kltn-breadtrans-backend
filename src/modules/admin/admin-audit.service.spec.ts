import { Logger } from '@nestjs/common';

import { AdminAuditService } from './admin-audit.service';

function makeService() {
  const prisma = {
    adminAuditLog: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  return { prisma, service: new AdminAuditService(prisma as never) };
}

const entry = {
  actorId: 7,
  actorEmail: 'admin@example.com',
  method: 'POST',
  route: '/api/admin/users',
  params: null,
  body: { a: 1 },
  status: 201,
  ip: '10.0.0.8',
  userAgent: 'jest',
  requestId: 'req-1',
};

describe('AdminAuditService.record', () => {
  it('stores the entry', async () => {
    const { prisma, service } = makeService();
    await service.record(entry);
    expect(prisma.adminAuditLog.create).toHaveBeenCalledTimes(1);
    const data = prisma.adminAuditLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      actorId: 7,
      actorEmail: 'admin@example.com',
      method: 'POST',
      route: '/api/admin/users',
      status: 201,
    });
  });

  it('cuts text to the column sizes so the row is not lost', async () => {
    const { prisma, service } = makeService();
    await service.record({
      ...entry,
      route: 'r'.repeat(400),
      userAgent: 'u'.repeat(400),
      ip: '1'.repeat(100),
      actorEmail: 'e'.repeat(400),
      requestId: 'q'.repeat(100),
    });
    const data = prisma.adminAuditLog.create.mock.calls[0][0].data;
    expect(data.route).toHaveLength(255);
    expect(data.userAgent).toHaveLength(255);
    expect(data.actorEmail).toHaveLength(255);
    expect(data.ip).toHaveLength(64);
    expect(data.requestId).toHaveLength(64);
  });

  it('never throws, it logs the failure', async () => {
    const { prisma, service } = makeService();
    prisma.adminAuditLog.create.mockRejectedValue(new Error('db down'));
    const spy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    await expect(service.record(entry)).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('AdminAuditService.list', () => {
  it('pages newest first and returns the total', async () => {
    const { prisma, service } = makeService();
    prisma.adminAuditLog.findMany.mockResolvedValue([{ id: 1 }]);
    prisma.adminAuditLog.count.mockResolvedValue(41);

    const out = await service.list({ page: 2, limit: 20 });

    const args = prisma.adminAuditLog.findMany.mock.calls[0][0];
    expect(args.skip).toBe(20);
    expect(args.take).toBe(20);
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(out).toEqual({ items: [{ id: 1 }], total: 41, page: 2, limit: 20 });
  });

  it('never returns more than 100 rows a page', async () => {
    const { prisma, service } = makeService();
    await service.list({ page: 1, limit: 5000 });
    expect(prisma.adminAuditLog.findMany.mock.calls[0][0].take).toBe(100);
  });

  it('treats a bad page as the first page', async () => {
    const { prisma, service } = makeService();
    await service.list({ page: 0, limit: 10 });
    expect(prisma.adminAuditLog.findMany.mock.calls[0][0].skip).toBe(0);
  });

  it('filters by actor, method, route text and date range', async () => {
    const { prisma, service } = makeService();
    await service.list({
      page: 1,
      limit: 10,
      actorId: 7,
      method: 'delete',
      route: 'users',
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2026-12-02T00:00:00Z'),
    });
    const where = prisma.adminAuditLog.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      actorId: 7,
      method: 'DELETE',
      route: { contains: 'users', mode: 'insensitive' },
      createdAt: {
        gte: new Date('2026-12-01T00:00:00Z'),
        lte: new Date('2026-12-02T00:00:00Z'),
      },
    });
    expect(prisma.adminAuditLog.count).toHaveBeenCalledWith({ where });
  });

  it('has no filter when none is given', async () => {
    const { prisma, service } = makeService();
    await service.list({ page: 1, limit: 10 });
    expect(prisma.adminAuditLog.findMany.mock.calls[0][0].where).toEqual({});
  });
});
