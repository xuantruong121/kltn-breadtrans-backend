import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { AdminAuditQueryDto } from './dto/admin-audit-query.dto';

export interface AdminAuditEntry {
  actorId: number;
  actorEmail: string;
  method: string;
  route: string;
  params: unknown;
  body: unknown;
  status: number;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export type AdminAuditFilter = Pick<AdminAuditQueryDto, 'page' | 'limit'> &
  Partial<Omit<AdminAuditQueryDto, 'page' | 'limit'>>;

const MAX_PAGE_SIZE = 100;

const cut = (value: string | null | undefined, max: number) =>
  value == null ? null : value.slice(0, max);

const toJson = (value: unknown) =>
  value == null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);

@Injectable()
export class AdminAuditService {
  private readonly logger = new Logger(AdminAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes one row. Never throws: a failed log must not undo an admin action
   * that already happened. The failure is logged and the row is lost.
   */
  async record(entry: AdminAuditEntry): Promise<void> {
    try {
      await this.prisma.adminAuditLog.create({
        data: {
          actorId: entry.actorId,
          actorEmail: entry.actorEmail.slice(0, 255),
          method: entry.method.slice(0, 8),
          route: entry.route.slice(0, 255),
          params: toJson(entry.params),
          body: toJson(entry.body),
          status: entry.status,
          ip: cut(entry.ip, 64),
          userAgent: cut(entry.userAgent, 255),
          requestId: cut(entry.requestId, 64),
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not write the admin audit log (${entry.method} ${entry.route}): ${String(error)}`,
      );
    }
  }

  async list(filter: AdminAuditFilter) {
    const limit = Math.min(Math.max(filter.limit || 20, 1), MAX_PAGE_SIZE);
    const page = Math.max(filter.page || 1, 1);

    const where: Prisma.AdminAuditLogWhereInput = {};
    if (filter.actorId) where.actorId = filter.actorId;
    if (filter.method) where.method = filter.method.toUpperCase();
    if (filter.route) {
      where.route = { contains: filter.route, mode: 'insensitive' };
    }
    if (filter.from || filter.to) {
      where.createdAt = {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      };
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.adminAuditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.adminAuditLog.count({ where }),
    ]);

    return { items, total, page, limit };
  }
}
