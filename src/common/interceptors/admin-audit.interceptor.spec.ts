import {
  BadRequestException,
  Logger,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  Post,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { lastValueFrom, Observable, of, throwError } from 'rxjs';

import { AuditView } from '../decorators/audit-view.decorator';
import { Roles } from '../decorators/roles.decorator';
import { AdminAuditInterceptor } from './admin-audit.interceptor';

@Roles(Role.ADMIN)
@Controller('admin/things')
class AdminOnlyController {
  @Post()
  create() {
    return {};
  }

  @Post('ok')
  @HttpCode(200)
  createWithOk() {
    return {};
  }

  @Get()
  list() {
    return [];
  }

  @AuditView()
  @Get('personal')
  personal() {
    return [];
  }
}

@Roles(Role.STUDENT, Role.ADMIN)
@Controller('shared')
class SharedController {
  @Post()
  submit() {
    return {};
  }
}

class NoRolesController {
  @Post()
  open() {
    return {};
  }
}

type Req = Record<string, unknown>;

function context(
  controller: new () => object,
  handler: string,
  request: Req,
): ExecutionContext {
  return {
    getType: () => 'http',
    getClass: () => controller,
    getHandler: () =>
      (controller.prototype as Record<string, () => void>)[handler],
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const admin = { id: 7, email: 'admin@example.com', role: Role.ADMIN };
const student = { id: 9, email: 'hs@example.com', role: Role.STUDENT };

function request(overrides: Req = {}): Req {
  return {
    method: 'POST',
    user: admin,
    route: { path: '/api/admin/things/:id' },
    params: { id: '5' },
    query: {},
    body: { name: 'a' },
    ip: '10.0.0.8',
    headers: { 'user-agent': 'jest', 'x-request-id': 'req-1' },
    ...overrides,
  };
}

describe('AdminAuditInterceptor', () => {
  let record: jest.Mock;
  let interceptor: AdminAuditInterceptor;

  beforeEach(() => {
    record = jest.fn().mockResolvedValue(undefined);
    interceptor = new AdminAuditInterceptor(new Reflector(), {
      record,
    } as never);
  });

  async function run(
    ctx: ExecutionContext,
    result: () => Observable<unknown> = () => of({ ok: true }),
  ) {
    return lastValueFrom(interceptor.intercept(ctx, { handle: result }));
  }

  it('logs an admin POST on an admin-only route with who, what and result', async () => {
    const out = await run(context(AdminOnlyController, 'create', request()));

    expect(out).toEqual({ ok: true });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      actorId: 7,
      actorEmail: 'admin@example.com',
      method: 'POST',
      route: '/api/admin/things/:id',
      params: { id: '5' },
      body: { name: 'a' },
      status: 201,
      ip: '10.0.0.8',
      userAgent: 'jest',
      requestId: 'req-1',
    });
  });

  it('uses the status set with @HttpCode on the handler', async () => {
    await run(context(AdminOnlyController, 'createWithOk', request()));
    expect(record.mock.calls[0][0].status).toBe(200);
  });

  it('does not log a student calling a student route', async () => {
    await run(context(SharedController, 'submit', request({ user: student })));
    expect(record).not.toHaveBeenCalled();
  });

  it('does not log an admin using a route learners share', async () => {
    await run(context(SharedController, 'submit', request()));
    expect(record).not.toHaveBeenCalled();
  });

  it('does not log a route without @Roles', async () => {
    await run(context(NoRolesController, 'open', request()));
    expect(record).not.toHaveBeenCalled();
  });

  it('does not log a plain admin GET', async () => {
    await run(context(AdminOnlyController, 'list', request({ method: 'GET' })));
    expect(record).not.toHaveBeenCalled();
  });

  it('logs an admin GET tagged with @AuditView, with the query', async () => {
    await run(
      context(
        AdminOnlyController,
        'personal',
        request({ method: 'GET', body: undefined, query: { role: 'STUDENT' } }),
      ),
    );
    expect(record).toHaveBeenCalledTimes(1);
    const entry = record.mock.calls[0][0];
    expect(entry.method).toBe('GET');
    expect(entry.status).toBe(200);
    expect(entry.params).toEqual({ id: '5', query: { role: 'STUDENT' } });
    expect(entry.body).toBeNull();
  });

  it('logs a failed request with the error status and rethrows', async () => {
    await expect(
      run(context(AdminOnlyController, 'create', request()), () =>
        throwError(() => new BadRequestException('x')),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0].status).toBe(400);
  });

  it('logs an unknown error as 500', async () => {
    await expect(
      run(context(AdminOnlyController, 'create', request()), () =>
        throwError(() => new Error('boom')),
      ),
    ).rejects.toThrow('boom');
    expect(record.mock.calls[0][0].status).toBe(500);
  });

  it('hides passwords and tokens in the stored body', async () => {
    await run(
      context(
        AdminOnlyController,
        'create',
        request({
          body: {
            email: 'new@example.com',
            password: 'Abcdef1!',
            role: 'ADMIN',
          },
        }),
      ),
    );
    expect(record.mock.calls[0][0].body).toEqual({
      email: 'new@example.com',
      password: '[redacted]',
      role: 'ADMIN',
    });
  });

  it('still answers when the log cannot be written', async () => {
    record.mockRejectedValue(new Error('db down'));
    const spy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const out = await run(context(AdminOnlyController, 'create', request()));
    expect(out).toEqual({ ok: true });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('hands the request id to the error filter through the request', async () => {
    const req = request();
    await run(context(AdminOnlyController, 'create', req));
    expect(record.mock.calls[0][0].requestId).toBe('req-1');
    expect(req.requestId).toBe('req-1');
  });

  it('makes a request id when the caller sent none or an odd one', async () => {
    for (const odd of [undefined, 'has spaces and <tags>', 'x'.repeat(80)]) {
      record.mockClear();
      const req = request({
        headers: { 'user-agent': 'jest', 'x-request-id': odd },
      });
      await run(context(AdminOnlyController, 'create', req));
      const id = record.mock.calls[0][0].requestId as string;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(req.requestId).toBe(id);
    }
  });

  it('falls back to the URL path when the route has no pattern', async () => {
    await run(
      context(
        AdminOnlyController,
        'create',
        request({ route: undefined, originalUrl: '/api/admin/things/5?x=1' }),
      ),
    );
    expect(record.mock.calls[0][0].route).toBe('/api/admin/things/5');
  });
});
