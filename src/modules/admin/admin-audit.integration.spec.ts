import { Role } from '@prisma/client';
import { lastValueFrom, of } from 'rxjs';
import { Reflector } from '@nestjs/core';
import { ExecutionContext } from '@nestjs/common';

import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { AdminAuditInterceptor } from '../../common/interceptors/admin-audit.interceptor';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminAuditService } from './admin-audit.service';
import { AdminController } from './admin.controller';

/**
 * The audit log against a real schema: an admin write becomes one row with the
 * secret hidden, the list reads it back, and deleting the admin keeps the row
 * (actorId goes null, actorEmail stays).
 */
describeWithIsolatedDatabase('AdminAuditLog PostgreSQL', () => {
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const email = `audit_${suffix}@breadtrans.local`;
  let prisma: PrismaService;
  let service: AdminAuditService;
  let actorId: number;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new AdminAuditService(prisma);
    const user = await prisma.user.create({
      data: { email, role: Role.ADMIN },
    });
    actorId = user.id;
  });

  afterAll(async () => {
    await prisma.adminAuditLog.deleteMany({ where: { actorEmail: email } });
    await prisma.user.deleteMany({ where: { email } });
    await prisma.$disconnect();
  });

  it('writes a row for an admin POST and hides the password', async () => {
    const interceptor = new AdminAuditInterceptor(new Reflector(), service);
    const context = {
      getType: () => 'http',
      getClass: () => AdminController,
      getHandler: () => AdminController.prototype.createUser,
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          user: { id: actorId, email, role: Role.ADMIN },
          route: { path: '/api/admin/users' },
          params: {},
          query: {},
          body: { email: 'x@y.z', password: 'Abcdef1!', role: 'ADMIN' },
          ip: '127.0.0.1',
          headers: { 'user-agent': 'jest' },
        }),
      }),
    } as unknown as ExecutionContext;

    await lastValueFrom(
      interceptor.intercept(context, { handle: () => of({ ok: true }) }),
    );

    const rows = await prisma.adminAuditLog.findMany({
      where: { actorEmail: email },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId,
      method: 'POST',
      route: '/api/admin/users',
      status: 201,
      ip: '127.0.0.1',
    });
    expect(rows[0].body).toEqual({
      email: 'x@y.z',
      password: '[redacted]',
      role: 'ADMIN',
    });
  });

  it('lists the row back by actor and route', async () => {
    const out = await service.list({
      page: 1,
      limit: 10,
      actorId,
      route: 'ADMIN/users',
    });
    expect(out.total).toBe(1);
    expect(out.items[0].actorEmail).toBe(email);
  });

  it('keeps the row when the admin account is deleted', async () => {
    const other = await prisma.user.create({
      data: { email: `audit2_${suffix}@breadtrans.local`, role: Role.ADMIN },
    });
    await service.record({
      actorId: other.id,
      actorEmail: other.email,
      method: 'DELETE',
      route: '/api/admin/users/:id',
      params: { id: '1' },
      body: null,
      status: 200,
    });
    await prisma.user.delete({ where: { id: other.id } });

    const row = await prisma.adminAuditLog.findFirst({
      where: { actorEmail: other.email },
    });
    expect(row).not.toBeNull();
    expect(row?.actorId).toBeNull();
    await prisma.adminAuditLog.deleteMany({
      where: { actorEmail: other.email },
    });
  });
});
