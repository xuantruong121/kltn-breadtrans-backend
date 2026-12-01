import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PlanPurchaseStatus, Prisma, PromoCodeSource } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreatePromoCodeDto,
  PromoCodeAdminDto,
  UpdatePromoCodeDto,
} from './dto/promo-code-admin.dto';
import {
  PROMO_DELETE_USED_MESSAGE,
  normalizePromoCode,
  promoDeleteRefusal,
  promoEditRefusal,
  promoExpiryRefusal,
  type PromoAdminRefusal,
  type PromoEditPatch,
  type PromoUsage,
} from './promo.logic';

const withUsage = {
  user: { select: { email: true } },
  redemptions: { select: { discountVnd: true } },
  // Purchases waiting for payment are few and hold a use; the rest are only
  // counted.
  purchases: {
    where: { status: PlanPurchaseStatus.PENDING_PAYMENT },
    select: { id: true },
  },
  _count: { select: { purchases: true } },
} as const;

type PromoWithUsage = Prisma.PromoCodeGetPayload<{
  include: typeof withUsage;
}>;

function usageOf(row: PromoWithUsage): PromoUsage {
  return {
    purchases: row._count.purchases,
    redemptions: row.redemptions.length,
    openPurchases: row.purchases.length,
  };
}

function refuse(refusal: PromoAdminRefusal): never {
  if (refusal.kind === 'INVALID')
    throw new BadRequestException(refusal.message);
  throw new ConflictException(refusal.message);
}

function toPatch(dto: UpdatePromoCodeDto): PromoEditPatch {
  return {
    active: dto.active,
    percentOff: dto.percentOff,
    planCodes:
      dto.planCodes === undefined ? undefined : [...new Set(dto.planCodes)],
    validTo:
      dto.validTo === undefined
        ? undefined
        : dto.validTo === null
          ? null
          : new Date(dto.validTo),
    maxRedemptions: dto.maxRedemptions,
    note:
      dto.note === undefined
        ? undefined
        : dto.note === null
          ? null
          : dto.note.trim() || null,
  };
}

/** Admin side of promo codes: create, list with usage, edit, delete. */
@Injectable()
export class PromoCodeAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    dto: CreatePromoCodeDto,
    adminUserId: number,
  ): Promise<PromoCodeAdminDto> {
    const code = normalizePromoCode(dto.code);
    const validFrom = dto.validFrom ? new Date(dto.validFrom) : null;
    const validTo = dto.validTo ? new Date(dto.validTo) : null;
    const refusal = promoExpiryRefusal({
      validFrom,
      validTo,
      now: new Date(),
    });
    if (refusal) refuse(refusal);
    try {
      const row = await this.prisma.promoCode.create({
        data: {
          code,
          percentOff: dto.percentOff,
          validFrom,
          validTo,
          planCodes: [...new Set(dto.planCodes ?? [])],
          maxRedemptions: dto.maxRedemptions ?? null,
          perUserOnce: dto.perUserOnce ?? true,
          source: PromoCodeSource.ADMIN,
          note: dto.note?.trim() || null,
          createdById: adminUserId,
        },
        include: withUsage,
      });
      return this.toDto(row);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(`Mã ${code} đã tồn tại.`);
      }
      throw error;
    }
  }

  async list(
    source?: 'ADMIN' | 'WINBACK',
    pageNumber?: number,
    pageSize?: number,
  ): Promise<{
    data: PromoCodeAdminDto[];
    meta: { total: number; page: number; limit: number; totalPages: number };
  }> {
    const where = source ? { source } : {};
    const page = Math.max(1, Math.floor(Number(pageNumber)) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Math.floor(Number(pageSize)) || 20),
    );
    const [total, rows] = await Promise.all([
      this.prisma.promoCode.count({ where }),
      this.prisma.promoCode.findMany({
        where,
        include: withUsage,
        // id breaks ties, so a page never repeats or skips a row.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      data: rows.map((row) => this.toDto(row)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  /**
   * Changes the fields sent. The counts and the write share one transaction
   * under the same per-code lock `priceFor` takes, so a learner cannot open a
   * purchase between the check and the save.
   */
  async update(
    id: number,
    dto: UpdatePromoCodeDto,
  ): Promise<PromoCodeAdminDto> {
    const patch = toPatch(dto);
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const row = await tx.promoCode.findUnique({
        where: { id },
        include: withUsage,
      });
      if (!row) throw new NotFoundException('Không tìm thấy mã giảm giá.');
      const refusal = promoEditRefusal({
        source: row.source,
        patch,
        usage: usageOf(row),
        current: row,
        now: new Date(),
      });
      if (refusal) refuse(refusal);

      const data: Prisma.PromoCodeUpdateInput = {};
      if (patch.active !== undefined) data.active = patch.active;
      if (patch.percentOff !== undefined) data.percentOff = patch.percentOff;
      if (patch.planCodes !== undefined) data.planCodes = patch.planCodes;
      if (patch.validTo !== undefined) data.validTo = patch.validTo;
      if (patch.maxRedemptions !== undefined) {
        data.maxRedemptions = patch.maxRedemptions;
      }
      if (patch.note !== undefined) data.note = patch.note;
      if (Object.keys(data).length === 0) return this.toDto(row);

      const saved = await tx.promoCode.update({
        where: { id },
        data,
        include: withUsage,
      });
      return this.toDto(saved);
    });
  }

  /**
   * Hard delete, for a code nobody has used. A code on any purchase stays:
   * the refusal says so, and the foreign keys (onDelete: Restrict) are the
   * last net.
   */
  async remove(id: number): Promise<{ id: number }> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, id);
        const row = await tx.promoCode.findUnique({
          where: { id },
          include: withUsage,
        });
        if (!row) throw new NotFoundException('Không tìm thấy mã giảm giá.');
        const refusal = promoDeleteRefusal({
          source: row.source,
          usage: usageOf(row),
        });
        if (refusal) refuse(refusal);
        await tx.promoCode.delete({ where: { id } });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new ConflictException(PROMO_DELETE_USED_MESSAGE);
      }
      throw error;
    }
    return { id };
  }

  private async lock(tx: Prisma.TransactionClient, id: number) {
    const lockKey = `promo:${id}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
  }

  private toDto(row: PromoWithUsage): PromoCodeAdminDto {
    return {
      id: row.id,
      code: row.code,
      percentOff: row.percentOff,
      validFrom: row.validFrom,
      validTo: row.validTo,
      planCodes: row.planCodes,
      maxRedemptions: row.maxRedemptions,
      perUserOnce: row.perUserOnce,
      source: row.source,
      ownerEmail: row.user?.email ?? null,
      active: row.active,
      note: row.note,
      redemptions: row.redemptions.length,
      discountGivenVnd: row.redemptions.reduce(
        (sum, r) => sum + r.discountVnd,
        0,
      ),
      purchaseCount: row._count.purchases,
      openPurchaseCount: row.purchases.length,
      createdAt: row.createdAt,
    };
  }
}
