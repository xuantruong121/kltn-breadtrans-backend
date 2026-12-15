import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { from, Observable, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';

import { AdminAuditService } from '../../modules/admin/admin-audit.service';
import { redactForAudit } from '../audit/redact';
import { AUDIT_VIEW_KEY } from '../decorators/audit-view.decorator';
import { ROLES_KEY } from '../decorators/roles.decorator';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface AuditedRequest {
  method?: string;
  user?: { id: number; email: string; role: Role };
  route?: { path?: string };
  originalUrl?: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  ip?: string;
  requestId?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const header = (req: AuditedRequest, name: string) => {
  const value = req.headers?.[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * Records what an admin did on admin-only routes: every POST/PUT/PATCH/DELETE,
 * plus reads tagged @AuditView(). Nothing else is logged, so a learner (or an
 * admin using a route learners share) leaves no row. The row is written before
 * the response goes out, but a failed write never fails the request.
 */
@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AdminAuditInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AdminAuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest<AuditedRequest>();
    const user = request.user;
    if (!user || user.role !== Role.ADMIN) return next.handle();
    if (!this.isAdminOnly(context)) return next.handle();

    const method = (request.method ?? '').toUpperCase();
    const isView = this.reflector.getAllAndOverride<boolean>(AUDIT_VIEW_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!WRITE_METHODS.has(method) && !isView) return next.handle();

    // Kept on the request so the error filter answers with the same id.
    const requestId = this.requestIdFor(request);
    request.requestId = requestId;

    const successStatus =
      (Reflect.getMetadata(HTTP_CODE_METADATA, context.getHandler()) as
        number | undefined) ?? (method === 'POST' ? 201 : 200);

    return next.handle().pipe(
      mergeMap((value) =>
        from(this.write(request, user, method, successStatus, requestId)).pipe(
          mergeMap(() => [value]),
        ),
      ),
      catchError((error: unknown) => {
        const status = error instanceof HttpException ? error.getStatus() : 500;
        return from(this.write(request, user, method, status, requestId)).pipe(
          mergeMap(() => throwError(() => error)),
        );
      }),
    );
  }

  /** The caller's id when it is a short plain token, else a new one. */
  private requestIdFor(request: AuditedRequest) {
    const sent = header(request, 'x-request-id');
    return sent && /^[\w.-]{1,64}$/.test(sent) ? sent : randomUUID();
  }

  /** Roles metadata holds ADMIN and not STUDENT: the same data RolesGuard reads. */
  private isAdminOnly(context: ExecutionContext) {
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    return (
      !!roles && roles.includes(Role.ADMIN) && !roles.includes(Role.STUDENT)
    );
  }

  private async write(
    request: AuditedRequest,
    user: NonNullable<AuditedRequest['user']>,
    method: string,
    status: number,
    requestId: string,
  ) {
    try {
      const query = request.query ?? {};
      const hasQuery = Object.keys(query).length > 0;
      const params = {
        ...(request.params ?? {}),
        ...(hasQuery ? { query } : {}),
      };
      await this.audit.record({
        actorId: user.id,
        actorEmail: user.email,
        method,
        route: request.route?.path ?? (request.originalUrl ?? '').split('?')[0],
        params: redactForAudit(Object.keys(params).length ? params : null),
        body: redactForAudit(request.body),
        status,
        ip: request.ip,
        userAgent: header(request, 'user-agent'),
        requestId,
      });
    } catch (error) {
      this.logger.error(
        `Could not write the admin audit log: ${String(error)}`,
      );
    }
  }
}
