import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  PayOSPaymentIntentStatus,
  PlanPaymentStatus,
  PlanPurchaseStatus,
  PlanStatus,
  PlanVersionStatus,
  Prisma,
  SubscriptionEventType,
  SubscriptionSource,
  SubscriptionStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { buildVietQrUrl } from '../payment/vietqr';
import { getPaymentBankConfig } from '../../common/config/payment-bank.config';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PaginatedPlanPurchasesDto,
  PlanBankInstructionsDto,
  PlanPurchaseAdminDto,
  PlanPurchasePaymentDto,
  PlanPurchaseQueryDto,
  PlanPurchaseResponseDto,
  PromoPreviewDto,
  RenewalPreviewDto,
} from './dto/plan-purchase.dto';
import { SubscriptionService } from './subscription.service';
import { decideRenewal, type PaidTerm } from './renewal.logic';
import {
  evaluatePromo,
  frozenPriceHolds,
  normalizePromoCode,
} from './promo.logic';
import { PayosPaymentService } from '../payment/payos-payment.service';
import { ReferralService } from './referral.service';
import { grantPlanStreakFreezes } from './plan-streak-freezes';

type PurchaseWithDetails = Prisma.PlanPurchaseGetPayload<{
  include: {
    user: true;
    planVersion: { include: { plan: true; entitlements: true } };
    payment: { include: { payosIntent: true } };
    subscription: true;
    promoCode: true;
  };
}>;

export type StaleSweepResult = {
  expired: number;
  paid: number;
  review: number;
  open: number;
  failed: number;
};

export type EarlyCheckResult = {
  paid: number;
  review: number;
  still: number;
  failed: number;
};

@Injectable()
export class PlanPurchaseService {
  private readonly logger = new Logger(PlanPurchaseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionService: SubscriptionService,
    @Optional() private readonly payos?: PayosPaymentService,
    @Optional() private readonly referrals?: ReferralService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  // The learner's open pages refetch the plan, shields and gated content (owner 2026-11-17).
  private announce(userId: number) {
    this.events?.emit('subscription.changed', { userId });
  }

  async createPurchase(
    studentId: number,
    planVersionId: number,
    idempotencyKey: string,
    promoCode?: string | null,
  ): Promise<PlanPurchaseResponseDto> {
    const wantedCode = promoCode?.trim() ? normalizePromoCode(promoCode) : null;
    const key = idempotencyKey.trim();
    if (!key) {
      throw new BadRequestException('Thiếu mã chống trùng của yêu cầu.');
    }

    if (this.payos && !this.payos.isEnabled()) {
      throw new ConflictException('Cổng thanh toán PayOS chưa được cấu hình.');
    }

    await this.subscriptionService.assertPurchasablePlanVersion(planVersionId);

    // An open purchase of this plan with another code is about to be
    // replaced: its live PayOS QR is closed first, as replacePayment does, so
    // it cannot be paid after it expires here (audit R8, 2026-11-18).
    if (this.payos?.isEnabled()) {
      const others = await this.prisma.planPurchase.findMany({
        where: {
          userId: studentId,
          planVersionId,
          status: PlanPurchaseStatus.PENDING_PAYMENT,
          payment: { is: { payosIntent: { isNot: null } } },
        },
        select: { id: true, promoCode: { select: { code: true } } },
      });
      for (const other of others) {
        if ((other.promoCode?.code ?? null) === wantedCode) continue;
        const settled = await this.closeOldPayosLink(studentId, other.id);
        if (settled) return settled;
      }
    }

    const purchase = await this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, studentId);
      const existing = await tx.planPurchase.findUnique({
        where: {
          userId_idempotencyKey: { userId: studentId, idempotencyKey: key },
        },
        include: this.purchaseInclude,
      });
      if (existing) {
        if (existing.planVersionId !== planVersionId) {
          throw new ConflictException(
            'idempotencyKey was already used for another PlanVersion',
          );
        }
        return existing;
      }

      const openPurchases = await tx.planPurchase.findMany({
        where: {
          userId: studentId,
          planVersionId,
          status: PlanPurchaseStatus.PENDING_PAYMENT,
        },
        include: this.purchaseInclude,
        orderBy: { createdAt: 'desc' },
      });
      const activePurchase = openPurchases.find((candidate) =>
        this.isActivePaymentIntent(candidate),
      );
      // The open payment is reused only for the same code (or none): a learner
      // who adds or changes a code gets a new payment at the new price.
      if (
        activePurchase &&
        (activePurchase.promoCode?.code ?? null) === wantedCode
      ) {
        return activePurchase;
      }
      // Two Buy clicks with different keys: the first request's PayOS link is
      // still being made, so its purchase is not active yet. It is resumed,
      // not expired under the QR that request is about to return (audit R8).
      const linkInProgress = this.payos?.isEnabled()
        ? openPurchases.find(
            (candidate) =>
              (candidate.promoCode?.code ?? null) === wantedCode &&
              candidate.payment?.status === PlanPaymentStatus.PENDING &&
              !candidate.payment.payosIntent?.checkoutUrl &&
              (candidate.payment.paymentIntentExpiresAt?.getTime() ?? 0) >
                Date.now(),
          )
        : undefined;
      if (linkInProgress) return linkInProgress;
      for (const stalePurchase of openPurchases) {
        if (stalePurchase.payment) {
          await this.expirePaymentIntent(
            tx,
            stalePurchase.id,
            stalePurchase.payment.id,
          );
        }
      }

      const version = await tx.planVersion.findUnique({
        where: { id: planVersionId },
        include: { plan: true, entitlements: true },
      });
      if (!version) {
        throw new NotFoundException('Không tìm thấy phiên bản gói.');
      }
      this.assertPurchasableSnapshot(version);

      // A learner with a running plan may renew (queued after it) or move up
      // (PRO now, PLUS days converted); renewal.logic decides, and refuses a
      // downgrade or a second queued plan before any payment is asked for.
      const decision = decideRenewal({
        now: new Date(),
        purchase: {
          planCode: version.plan.code,
          priceVnd: version.priceVnd!,
          durationDays: version.durationDays!,
        },
        paid: await this.paidTerms(tx, studentId, new Date()),
      });
      if (decision.kind === 'REFUSED') {
        throw new ConflictException(decision.message);
      }

      const price = await this.priceFor(tx, {
        studentId,
        version,
        code: wantedCode,
      });
      if (price.refusal) {
        throw new BadRequestException(price.refusal);
      }

      const created = await tx.planPurchase.create({
        data: {
          userId: studentId,
          planVersionId: version.id,
          listPriceVnd: price.listPriceVnd,
          discountVnd: price.discountVnd,
          promoCodeId: price.promoCodeId,
          amountVnd: price.amountVnd,
          currency: version.currency,
          durationDays: version.durationDays!,
          idempotencyKey: key,
        },
      });
      const bank = this.payos ? null : getPaymentBankConfig();
      const createdAt = created.createdAt;
      const paymentIntentExpiresAt = new Date(
        createdAt.getTime() + this.paymentIntentTtlMs,
      );
      await tx.planPayment.create({
        data: {
          planPurchaseId: created.id,
          amountVnd: created.amountVnd,
          currency: created.currency,
          transferCode: `BTP${created.id.toString().padStart(8, '0')}`,
          bankBin: bank?.bin ?? null,
          bankName: bank?.bankName ?? null,
          bankAccountNumber: bank?.accountNumber ?? null,
          paymentIntentExpiresAt,
          // No bank feed matches a transfer by itself any more (SePay removed
          // 2026-12-15): PayOS confirms by webhook, an admin confirms by hand.
          autoMatchUntil: null,
        },
      });
      return tx.planPurchase.findUniqueOrThrow({
        where: { id: created.id },
        include: this.purchaseInclude,
      });
    });

    const response = this.toStudentDto(purchase);
    if (this.payos && purchase.payment) {
      response.payos = await this.payos.createForPlanPayment(
        studentId,
        purchase.payment.id,
        purchase.planVersion.displayName ??
          purchase.planVersion.plan.displayName,
      );
      response.bankInstructions = null;
    }
    return response;
  }

  async getMyPurchases(studentId: number): Promise<PlanPurchaseResponseDto[]> {
    const purchases = await this.prisma.planPurchase.findMany({
      where: { userId: studentId },
      include: this.purchaseInclude,
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(
      purchases.map((purchase) =>
        this.toStudentDtoWithPayos(purchase, studentId),
      ),
    );
  }

  async replacePayment(
    studentId: number,
    purchaseId: number,
  ): Promise<PlanPurchaseResponseDto> {
    if (this.payos && !this.payos.isEnabled()) {
      throw new ConflictException('Cổng thanh toán PayOS chưa được cấu hình.');
    }
    const settled = await this.closeOldPayosLink(studentId, purchaseId);
    if (settled) return settled;
    const result = await this.prisma.$transaction(async (tx) => {
      const owned = await tx.planPurchase.findFirst({
        where: { id: purchaseId, userId: studentId },
        select: { id: true },
      });
      if (!owned) {
        throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
      }

      await this.lockUser(tx, studentId);
      await this.lockPurchaseAndPayment(tx, purchaseId);
      const current = await tx.planPurchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: this.purchaseInclude,
      });
      if (!current.payment) {
        throw new UnprocessableEntityException(
          'Giao dịch thiếu thông tin thanh toán.',
        );
      }

      if (current.supersededByPurchaseId) {
        const replacement = await tx.planPurchase.findUnique({
          where: { id: current.supersededByPurchaseId },
          include: this.purchaseInclude,
        });
        if (replacement) return replacement;
      }
      if (
        current.status === PlanPurchaseStatus.COMPLETED ||
        current.payment.status === PlanPaymentStatus.CONFIRMED
      ) {
        throw new ConflictException(
          'Không thể thay thế giao dịch mua gói đã hoàn tất.',
        );
      }
      if (current.payment.status === PlanPaymentStatus.REVIEW_REQUIRED) {
        throw new ConflictException(
          'Khoản thanh toán đang được xem xét nên không thể thay thế.',
        );
      }
      if (
        current.status !== PlanPurchaseStatus.PENDING_PAYMENT ||
        !this.isActivePaymentIntent(current)
      ) {
        throw new ConflictException(
          'Chỉ thay thế được yêu cầu thanh toán còn hiệu lực.',
        );
      }

      const currentVersion = await tx.planVersion.findFirst({
        where: {
          planId: current.planVersion.planId,
          // A plan sells one current version per term: keep the same term.
          durationDays: current.planVersion.durationDays,
          isCurrent: true,
          status: PlanVersionStatus.PUBLISHED,
        },
        include: { plan: true, entitlements: true },
      });
      if (!currentVersion) {
        throw new ConflictException('Current PlanVersion is not purchasable');
      }
      this.subscriptionService.validatePurchasablePlanVersionRecord(
        currentVersion,
      );

      await tx.planPayment.update({
        where: { id: current.payment.id },
        data: {
          status: PlanPaymentStatus.SUPERSEDED,
          supersededAt: new Date(),
        },
      });
      await tx.planPurchase.update({
        where: { id: current.id },
        data: {
          status: PlanPurchaseStatus.SUPERSEDED,
          supersededAt: new Date(),
        },
      });

      // The code carries over while it is still valid for this learner;
      // otherwise the replacement is at the full current price.
      const price = await this.priceFor(tx, {
        studentId,
        version: currentVersion,
        promoCodeId: current.promoCodeId,
      });
      const created = await tx.planPurchase.create({
        data: {
          userId: studentId,
          planVersionId: currentVersion.id,
          listPriceVnd: price.listPriceVnd,
          discountVnd: price.discountVnd,
          promoCodeId: price.promoCodeId,
          amountVnd: price.amountVnd,
          currency: currentVersion.currency,
          durationDays: currentVersion.durationDays!,
          idempotencyKey: `replace:${purchaseId}:${randomUUID()}`,
        },
      });
      const bank = this.payos ? null : getPaymentBankConfig();
      const paymentIntentExpiresAt = new Date(
        created.createdAt.getTime() + this.paymentIntentTtlMs,
      );
      await tx.planPayment.create({
        data: {
          planPurchaseId: created.id,
          amountVnd: created.amountVnd,
          currency: created.currency,
          transferCode: `BTP${created.id.toString().padStart(8, '0')}`,
          bankBin: bank?.bin ?? null,
          bankName: bank?.bankName ?? null,
          bankAccountNumber: bank?.accountNumber ?? null,
          paymentIntentExpiresAt,
          // No bank feed matches a transfer by itself any more (SePay removed
          // 2026-12-15): PayOS confirms by webhook, an admin confirms by hand.
          autoMatchUntil: null,
        },
      });
      await tx.planPurchase.update({
        where: { id: current.id },
        data: { supersededByPurchaseId: created.id },
      });
      return tx.planPurchase.findUniqueOrThrow({
        where: { id: created.id },
        include: this.purchaseInclude,
      });
    });

    const response = this.toStudentDto(result);
    if (this.payos && result.payment) {
      response.payos = await this.payos.createForPlanPayment(
        studentId,
        result.payment.id,
        result.planVersion.displayName ?? result.planVersion.plan.displayName,
      );
      response.bankInstructions = null;
    }
    return response;
  }

  /**
   * Before a new QR replaces the old one, the old PayOS link is closed at
   * PayOS (audit R2, 2026-11-18). Otherwise a learner who scanned the old QR
   * could still pay it after the purchase was marked SUPERSEDED. CLOSED: go
   * on. PAID: the money just arrived and synchronize confirmed it, so that
   * purchase is returned. Part paid: held for an admin. Still open or being
   * processed: 409, try again.
   */
  private async closeOldPayosLink(
    studentId: number,
    purchaseId: number,
  ): Promise<PlanPurchaseResponseDto | null> {
    if (!this.payos?.isEnabled()) return null;
    const old = await this.prisma.planPurchase.findFirst({
      where: { id: purchaseId, userId: studentId },
      select: {
        status: true,
        supersededByPurchaseId: true,
        payment: {
          select: {
            status: true,
            payosIntent: { select: { orderCode: true } },
          },
        },
      },
    });
    const orderCode = old?.payment?.payosIntent?.orderCode;
    // Anything that is not a live PayOS payment is decided in the transaction.
    if (
      orderCode == null ||
      old?.supersededByPurchaseId ||
      old?.status !== PlanPurchaseStatus.PENDING_PAYMENT ||
      (old.payment?.status !== PlanPaymentStatus.PENDING &&
        old.payment?.status !== PlanPaymentStatus.REPORTED)
    )
      return null;
    let outcome: 'PAID' | 'REVIEW' | 'OPEN' | 'CLOSED';
    try {
      outcome = await this.payos.closeUnpaid(Number(orderCode));
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException(
        'Chưa kiểm tra được mã thanh toán cũ với PayOS. Vui lòng thử lại sau giây lát.',
      );
    }
    if (outcome === 'CLOSED') return null;
    if (outcome === 'PAID') return this.getMyPurchase(studentId, purchaseId);
    if (outcome === 'REVIEW') {
      await this.holdPaidPurchaseForReview(purchaseId);
      throw new ConflictException(
        'Khoản thanh toán đang được xem xét nên không thể thay thế.',
      );
    }
    throw new ConflictException(
      'Mã thanh toán cũ đang được xử lý. Vui lòng thử lại sau giây lát.',
    );
  }

  async getMyPurchase(
    studentId: number,
    purchaseId: number,
  ): Promise<PlanPurchaseResponseDto> {
    const purchase = await this.prisma.planPurchase.findFirst({
      where: { id: purchaseId, userId: studentId },
      include: this.purchaseInclude,
    });
    if (!purchase) {
      throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
    }
    return this.toStudentDtoWithPayos(purchase, studentId);
  }

  async reportTransfer(
    studentId: number,
    purchaseId: number,
  ): Promise<PlanPurchaseResponseDto> {
    const purchase = await this.prisma.$transaction(async (tx) => {
      const candidate = await tx.planPurchase.findFirst({
        where: { id: purchaseId, userId: studentId },
        select: { id: true },
      });
      if (!candidate) {
        throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
      }
      await this.lockPurchaseAndPayment(tx, purchaseId);
      const current = await tx.planPurchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: this.purchaseInclude,
      });
      if (!current.payment) {
        throw new UnprocessableEntityException(
          'Giao dịch thiếu thông tin thanh toán.',
        );
      }
      if (current.payment.status === PlanPaymentStatus.REPORTED) {
        return current;
      }
      if (current.payment.status !== PlanPaymentStatus.PENDING) {
        throw new ConflictException(
          `Cannot report transfer from ${current.payment.status} state`,
        );
      }
      if (current.status !== PlanPurchaseStatus.PENDING_PAYMENT) {
        throw new ConflictException(
          `Cannot report a ${current.status} purchase`,
        );
      }
      await tx.planPayment.update({
        where: { id: current.payment.id },
        data: { status: PlanPaymentStatus.REPORTED, reportedAt: new Date() },
      });
      return tx.planPurchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: this.purchaseInclude,
      });
    });
    return this.toStudentDto(purchase);
  }

  async listAdminPurchases(
    query: PlanPurchaseQueryDto,
  ): Promise<PaginatedPlanPurchasesDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();
    const where: Prisma.PlanPurchaseWhereInput = {
      status: query.status,
      ...(search
        ? {
            OR: [
              {
                payment: {
                  transferCode: { contains: search, mode: 'insensitive' },
                },
              },
              { user: { email: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [total, purchases] = await Promise.all([
      this.prisma.planPurchase.count({ where }),
      this.prisma.planPurchase.findMany({
        where,
        include: this.purchaseInclude,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      items: purchases.map((purchase) => this.toAdminDto(purchase)),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getAdminPurchase(purchaseId: number): Promise<PlanPurchaseAdminDto> {
    const purchase = await this.prisma.planPurchase.findUnique({
      where: { id: purchaseId },
      include: this.purchaseInclude,
    });
    if (!purchase) {
      throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
    }
    return this.toAdminDto(purchase);
  }

  async confirmPurchase(
    purchaseId: number,
    adminId: number,
  ): Promise<PlanPurchaseAdminDto> {
    const purchase = await this.prisma.$transaction(async (tx) => {
      return this.confirmPurchaseInTransaction(tx, purchaseId, {
        source: 'ADMIN',
        actorId: adminId,
      });
    });
    this.announce(purchase.userId);
    return this.toAdminDto(purchase);
  }

  /**
   * Money PayOS reports paid, from the webhook or from the learner's status
   * check: confirmed, or, when it cannot be applied automatically (the
   * purchase expired or was replaced, the plans changed), held for an admin.
   * Throws only when neither works, so PayOS retries (audit R2, 2026-11-18).
   */
  async confirmPaidOrHold(purchaseId: number): Promise<'CONFIRMED' | 'REVIEW'> {
    try {
      await this.confirmPurchaseFromWebhook(purchaseId);
      return 'CONFIRMED';
    } catch (error) {
      if (
        error instanceof ConflictException &&
        (await this.holdPaidPurchaseForReview(purchaseId))
      )
        return 'REVIEW';
      throw error;
    }
  }

  async confirmPurchaseFromWebhook(
    purchaseId: number,
    transaction?: Prisma.TransactionClient,
  ): Promise<PurchaseWithDetails> {
    if (transaction) {
      return this.confirmPurchaseInTransaction(transaction, purchaseId, {
        source: 'AUTO_WEBHOOK',
      });
    }
    // With the caller's transaction the commit is the caller's: no notice yet.
    const confirmed = await this.prisma.$transaction(async (tx) => {
      return this.confirmPurchaseInTransaction(tx, purchaseId, {
        source: 'AUTO_WEBHOOK',
      });
    });
    this.announce(confirmed.userId);
    return confirmed;
  }

  private async confirmPurchaseInTransaction(
    tx: Prisma.TransactionClient,
    purchaseId: number,
    options: {
      source: 'ADMIN' | 'AUTO_WEBHOOK';
      actorId?: number;
    },
  ): Promise<PurchaseWithDetails> {
    const hint = await tx.planPurchase.findUnique({
      where: { id: purchaseId },
      select: { userId: true },
    });
    if (!hint) {
      throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
    }
    await this.lockUser(tx, hint.userId);
    await this.lockPurchaseAndPayment(tx, purchaseId);
    const current = await tx.planPurchase.findUniqueOrThrow({
      where: { id: purchaseId },
      include: this.purchaseInclude,
    });
    if (!current.payment) {
      throw new UnprocessableEntityException(
        'Giao dịch thiếu thông tin thanh toán.',
      );
    }
    if (
      current.payment.planPurchaseId !== current.id ||
      current.payment.amountVnd !== current.amountVnd ||
      current.payment.currency !== current.currency
    ) {
      throw new ConflictException(
        'Số liệu thanh toán không khớp với giao dịch mua gói.',
      );
    }
    if (
      current.status === PlanPurchaseStatus.COMPLETED &&
      current.payment.status === PlanPaymentStatus.CONFIRMED &&
      current.subscription
    ) {
      return current;
    }
    const canAutoConfirm =
      options.source === 'AUTO_WEBHOOK' &&
      (current.payment.status === PlanPaymentStatus.PENDING ||
        current.payment.status === PlanPaymentStatus.REPORTED);
    const canAdminConfirm =
      options.source === 'ADMIN' &&
      (current.payment.status === PlanPaymentStatus.REPORTED ||
        current.payment.status === PlanPaymentStatus.REVIEW_REQUIRED);
    if (!canAutoConfirm && !canAdminConfirm) {
      throw new ConflictException(
        `Chỉ xác nhận được khoản đã báo chuyển khoản hoặc cần xem xét (hiện tại: ${current.payment.status}).`,
      );
    }
    // A payment that reached PayOS after its purchase had expired waits for an
    // admin with the purchase left EXPIRED (see holdPaidPurchaseForReview), so
    // that it never blocks the learner's next purchase of the same plan.
    const lateReview =
      canAdminConfirm &&
      current.status === PlanPurchaseStatus.EXPIRED &&
      current.payment.status === PlanPaymentStatus.REVIEW_REQUIRED;
    if (current.status !== PlanPurchaseStatus.PENDING_PAYMENT && !lateReview) {
      throw new ConflictException(
        `Không thể xác nhận giao dịch ở trạng thái ${current.status}.`,
      );
    }
    this.assertFrozenTerms(current);

    // Decided again at confirmation: the plans may have changed since the
    // purchase was created (another payment confirmed, a plan ended).
    const confirmedAt = new Date();
    const decision = decideRenewal({
      now: confirmedAt,
      purchase: {
        planCode: current.planVersion.plan.code,
        // List price, so a discount never changes the conversion rate.
        priceVnd: current.listPriceVnd,
        durationDays: current.durationDays,
      },
      paid: await this.paidTerms(tx, current.userId, confirmedAt),
    });
    if (decision.kind === 'REFUSED') {
      throw new ConflictException(decision.message);
    }
    if (decision.kind === 'UPGRADE') {
      // The lower plan ends now; its remaining days are already in endsAt.
      await tx.subscription.update({
        where: { id: decision.endSubscriptionId },
        data: { endsAt: confirmedAt },
      });
    }
    const { startsAt, endsAt } = decision;
    // A running free trial ends when a real plan is paid for.
    await tx.subscription.updateMany({
      where: {
        userId: current.userId,
        source: SubscriptionSource.TRIAL,
        status: SubscriptionStatus.ACTIVE,
        endsAt: { gt: confirmedAt },
      },
      data: { endsAt: confirmedAt },
    });
    const existingSubscription = await tx.subscription.findFirst({
      where: {
        userId: current.userId,
        status: SubscriptionStatus.ACTIVE,
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
        planVersion: { plan: { code: { not: 'FREE' } } },
      },
    });
    if (existingSubscription) {
      throw new ConflictException(
        'An effective or scheduled paid Subscription already exists',
      );
    }

    const subscription = await tx.subscription.create({
      data: {
        userId: current.userId,
        planVersionId: current.planVersionId,
        planPurchaseId: current.id,
        status: SubscriptionStatus.ACTIVE,
        startsAt,
        endsAt,
      },
    });
    // The streak freezes that come with the plan, once per purchase.
    await grantPlanStreakFreezes(tx, {
      userId: current.userId,
      planCode: current.planVersion.plan.code,
      durationDays: current.durationDays,
    });
    await this.referrals?.rewardOnFirstPayment(tx, current, confirmedAt);
    if (current.promoCodeId !== null && current.promoCodeId !== undefined) {
      // A paid purchase is honoured even if the code ran out meanwhile; the
      // redemption is what later counts toward the code's limits.
      await tx.promoRedemption.upsert({
        where: { planPurchaseId: current.id },
        create: {
          promoCodeId: current.promoCodeId,
          userId: current.userId,
          planPurchaseId: current.id,
          discountVnd: current.discountVnd,
        },
        update: {},
      });
    }
    if (tx.subscriptionEvent?.create) {
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: subscription.id,
          type: SubscriptionEventType.PAYMENT_ACTIVATED,
          actorUserId: options.actorId ?? null,
          reason:
            options.source === 'ADMIN'
              ? 'Xác nhận thanh toán thủ công bởi Quản trị viên'
              : 'Kích hoạt tự động qua cổng thanh toán',
          previousEndsAt: null,
          newEndsAt: endsAt,
          metadata: {
            planPurchaseId: current.id,
            paymentId: current.payment.id,
            source: options.source,
            placement: decision.kind,
            ...(decision.kind === 'RENEW'
              ? { queuedAfterSubscriptionId: decision.afterSubscriptionId }
              : {}),
            ...(decision.kind === 'UPGRADE'
              ? {
                  upgradedFromSubscriptionId: decision.endSubscriptionId,
                  upgradedFromPreviousEndsAt:
                    decision.previousEndsAt.toISOString(),
                  convertedDays:
                    Math.round((decision.convertedMs / 86_400_000) * 100) / 100,
                }
              : {}),
          },
        },
      });
    }
    await tx.planPayment.update({
      where: { id: current.payment.id },
      data: {
        status: PlanPaymentStatus.CONFIRMED,
        confirmedAt,
        confirmedById: options.actorId ?? null,
        confirmationSource: options.source,
      },
    });
    await tx.planPurchase.update({
      where: { id: current.id },
      data: {
        status: PlanPurchaseStatus.COMPLETED,
        completedAt: confirmedAt,
      },
    });
    return tx.planPurchase.findUniqueOrThrow({
      where: { id: current.id },
      include: this.purchaseInclude,
    });
  }

  async rejectPurchase(
    purchaseId: number,
    adminId: number,
    reason: string,
  ): Promise<PlanPurchaseAdminDto> {
    const rejectionReason = reason.trim();
    if (!rejectionReason) {
      throw new BadRequestException('Vui lòng nhập lý do từ chối.');
    }
    const purchase = await this.prisma.$transaction(async (tx) => {
      const hint = await tx.planPurchase.findUnique({
        where: { id: purchaseId },
        select: { userId: true },
      });
      if (!hint) {
        throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
      }
      await this.lockUser(tx, hint.userId);
      await this.lockPurchaseAndPayment(tx, purchaseId);
      const current = await tx.planPurchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: this.purchaseInclude,
      });
      if (!current.payment) {
        throw new UnprocessableEntityException(
          'Giao dịch thiếu thông tin thanh toán.',
        );
      }
      if (
        current.status === PlanPurchaseStatus.REJECTED &&
        current.payment.status === PlanPaymentStatus.REJECTED
      ) {
        return current;
      }
      if (current.payment.status === PlanPaymentStatus.CONFIRMED) {
        throw new ConflictException(
          'Không thể từ chối khoản thanh toán đã xác nhận.',
        );
      }
      // REVIEW_REQUIRED: money PayOS received that could not be applied
      // automatically; the admin refunds it outside the system and closes it.
      if (
        current.payment.status !== PlanPaymentStatus.REPORTED &&
        current.payment.status !== PlanPaymentStatus.REVIEW_REQUIRED
      ) {
        throw new ConflictException(
          `Chỉ từ chối được khoản đã báo chuyển khoản hoặc cần xử lý (hiện tại: ${current.payment.status}).`,
        );
      }
      await tx.planPayment.update({
        where: { id: current.payment.id },
        data: {
          status: PlanPaymentStatus.REJECTED,
          rejectedAt: new Date(),
          rejectedById: adminId,
          rejectionReason,
        },
      });
      await tx.planPurchase.update({
        where: { id: current.id },
        data: { status: PlanPurchaseStatus.REJECTED },
      });
      return tx.planPurchase.findUniqueOrThrow({
        where: { id: current.id },
        include: this.purchaseInclude,
      });
    });
    return this.toAdminDto(purchase);
  }

  private readonly purchaseInclude = {
    user: true,
    planVersion: { include: { plan: true, entitlements: true } },
    payment: { include: { payosIntent: true } },
    subscription: true,
    promoCode: true,
  } as const;

  private readonly paymentIntentTtlMs =
    Number(process.env.PAYMENT_INTENT_TTL_MINUTES || 15) * 60 * 1000;

  // Time after the payment window before a purchase is closed, so a webhook
  // that arrives a little late still finds the purchase open.
  private readonly staleGraceMs =
    Number(process.env.PAYMENT_STALE_GRACE_MINUTES || 10) * 60 * 1000;

  // An order is first asked about after this long: the webhook normally
  // arrives within seconds, so a younger order is not worth a PayOS call.
  private readonly earlyCheckAfterMs =
    Number(process.env.PAYMENT_EARLY_CHECK_AFTER_MINUTES || 2) * 60 * 1000;

  // The open payment page already asks PayOS every few seconds; an order it
  // asked about within this time is skipped.
  private readonly earlyCheckRecentMs = 60 * 1000;

  private isActivePaymentIntent(purchase: PurchaseWithDetails): boolean {
    const payment = purchase.payment;
    const now = Date.now();
    const commonValid = Boolean(
      purchase.status === PlanPurchaseStatus.PENDING_PAYMENT &&
      payment &&
      (payment.status === PlanPaymentStatus.PENDING ||
        payment.status === PlanPaymentStatus.REPORTED) &&
      /^BTP[0-9]{8}$/.test(payment.transferCode) &&
      payment.paymentIntentExpiresAt &&
      payment.paymentIntentExpiresAt.getTime() > now,
    );
    if (!commonValid) return false;
    if (this.payos?.isEnabled()) {
      const payosIntent = payment?.payosIntent;
      return Boolean(
        payosIntent &&
        (payosIntent.status === PayOSPaymentIntentStatus.PENDING ||
          payosIntent.status === PayOSPaymentIntentStatus.PROCESSING) &&
        (!payosIntent.expiresAt || payosIntent.expiresAt.getTime() > now) &&
        payosIntent.checkoutUrl &&
        payosIntent.qrCode &&
        payosIntent.bankBin &&
        payosIntent.bankAccountNumber &&
        payosIntent.bankAccountName,
      );
    }
    return Boolean(payment?.bankAccountNumber);
  }

  private async expirePaymentIntent(
    tx: Prisma.TransactionClient,
    purchaseId: number,
    paymentId: number,
  ): Promise<void> {
    await tx.planPayment.update({
      where: { id: paymentId },
      data: { status: PlanPaymentStatus.EXPIRED },
    });
    await tx.planPurchase.update({
      where: { id: purchaseId },
      data: { status: PlanPurchaseStatus.EXPIRED },
    });
  }

  /**
   * Closes purchases whose payment window passed without payment, so they stop
   * showing as "Chờ thanh toán". Runs every five minutes.
   *
   * A PayOS order is checked with PayOS before anything changes here: a paid
   * one is confirmed, a part-paid one waits for an admin, and a link still
   * open is cancelled first, so no payment can land on a purchase already
   * marked expired. When PayOS cannot be reached the purchase is left alone
   * and retried on the next run. A manual transfer (no PayOS order) expires
   * only after its auto-match window, since a late transfer can still match.
   */
  async expireStalePurchases(now = new Date()): Promise<StaleSweepResult> {
    const cutoff = new Date(now.getTime() - this.staleGraceMs);
    const stale = await this.prisma.planPurchase.findMany({
      where: {
        status: PlanPurchaseStatus.PENDING_PAYMENT,
        payment: {
          status: PlanPaymentStatus.PENDING,
          paymentIntentExpiresAt: { lt: cutoff },
          OR: [{ autoMatchUntil: null }, { autoMatchUntil: { lt: now } }],
        },
      },
      select: {
        id: true,
        payment: { select: { payosIntent: { select: { orderCode: true } } } },
      },
      orderBy: { id: 'asc' },
      take: 50,
    });
    const result: StaleSweepResult = {
      expired: 0,
      paid: 0,
      review: 0,
      open: 0,
      failed: 0,
    };
    for (const purchase of stale) {
      const orderCode = purchase.payment?.payosIntent?.orderCode;
      try {
        if (orderCode !== undefined && orderCode !== null) {
          if (!this.payos?.isEnabled()) {
            result.open += 1;
            continue;
          }
          const outcome = await this.payos.closeUnpaid(Number(orderCode));
          if (outcome === 'PAID') {
            // synchronize confirms a paid order, or holds the money for an
            // admin when it cannot be applied (audit R2 note, 2026-11-18):
            // count what the payment really became.
            if (await this.heldForReview(purchase.id)) result.review += 1;
            else result.paid += 1;
            continue;
          }
          if (outcome === 'OPEN') {
            result.open += 1;
            continue;
          }
          if (outcome === 'REVIEW') {
            if (await this.holdPaidPurchaseForReview(purchase.id))
              result.review += 1;
            continue;
          }
        }
        if (await this.expireIfStillPending(purchase.id)) result.expired += 1;
      } catch (caught) {
        let error = caught;
        // PayOS reported the order paid but confirming it failed (the plans
        // changed, a paid plan overlaps): the money waits for an admin.
        if (error instanceof ConflictException && orderCode != null) {
          try {
            if (await this.holdPaidPurchaseForReview(purchase.id))
              result.review += 1;
            continue;
          } catch (holdError) {
            error = holdError;
          }
        }
        result.failed += 1;
        this.logger.warn(
          `stale_purchase_sweep_failed purchaseId=${purchase.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
    return result;
  }

  /**
   * Asks PayOS about orders still inside their payment window, so a learner
   * who paid and closed the page gets the plan within one sweep even when the
   * webhook never arrived. Without this the order waited for the window and
   * its grace (about 25 minutes) before the sweep above looked at it.
   *
   * Read-only for an order that is not paid: nothing is cancelled or closed
   * here, that stays with expireStalePurchases. A paid order goes through the
   * same synchronize as the learner's status check (confirmed, or held for an
   * admin). An order checked in the last minute, by the open payment page, is
   * left out.
   */
  async confirmPaidEarly(now = new Date()): Promise<EarlyCheckResult> {
    const result: EarlyCheckResult = {
      paid: 0,
      review: 0,
      still: 0,
      failed: 0,
    };
    if (!this.payos?.isEnabled()) return result;
    const open = await this.prisma.planPurchase.findMany({
      where: {
        status: PlanPurchaseStatus.PENDING_PAYMENT,
        payment: {
          status: PlanPaymentStatus.PENDING,
          // Past the grace it is expireStalePurchases' to settle.
          paymentIntentExpiresAt: {
            gte: new Date(now.getTime() - this.staleGraceMs),
          },
          payosIntent: {
            status: {
              in: [
                PayOSPaymentIntentStatus.PENDING,
                PayOSPaymentIntentStatus.PROCESSING,
              ],
            },
            createdAt: {
              lt: new Date(now.getTime() - this.earlyCheckAfterMs),
            },
            OR: [
              { lastSyncedAt: null },
              {
                lastSyncedAt: {
                  lt: new Date(now.getTime() - this.earlyCheckRecentMs),
                },
              },
            ],
          },
        },
      },
      select: {
        id: true,
        payment: { select: { payosIntent: { select: { orderCode: true } } } },
      },
      orderBy: { id: 'asc' },
      take: 50,
    });
    for (const purchase of open) {
      const orderCode = purchase.payment?.payosIntent?.orderCode;
      if (orderCode === undefined || orderCode === null) continue;
      try {
        const synced = await this.payos.synchronize(Number(orderCode));
        if (synced.status === PayOSPaymentIntentStatus.PAID) {
          if (await this.heldForReview(purchase.id)) result.review += 1;
          else result.paid += 1;
        } else {
          result.still += 1;
        }
      } catch (error) {
        result.failed += 1;
        this.logger.warn(
          `early_paid_check_failed purchaseId=${purchase.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
    return result;
  }

  /**
   * Money PayOS received that cannot be applied automatically: the purchase
   * had already expired or been replaced by a new QR, the amount was short,
   * or confirming it failed. The payment becomes REVIEW_REQUIRED for an admin
   * to confirm or reject. The purchase is EXPIRED either way, so it never
   * blocks the learner's next purchase of the same plan (one open purchase
   * per plan version). A payment already held answers true again, so the
   * webhook and the status check can both report the same money.
   */
  async holdPaidPurchaseForReview(purchaseId: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const hint = await tx.planPurchase.findUnique({
        where: { id: purchaseId },
        select: { userId: true },
      });
      if (!hint) return false;
      await this.lockUser(tx, hint.userId);
      await this.lockPurchaseAndPayment(tx, purchaseId);
      const current = await tx.planPurchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: { payment: true },
      });
      const payment = current.payment;
      if (payment?.status === PlanPaymentStatus.REVIEW_REQUIRED) return true;
      if (
        !payment ||
        (current.status !== PlanPurchaseStatus.PENDING_PAYMENT &&
          current.status !== PlanPurchaseStatus.EXPIRED &&
          current.status !== PlanPurchaseStatus.SUPERSEDED) ||
        (payment.status !== PlanPaymentStatus.PENDING &&
          payment.status !== PlanPaymentStatus.REPORTED &&
          payment.status !== PlanPaymentStatus.EXPIRED &&
          payment.status !== PlanPaymentStatus.SUPERSEDED)
      ) {
        return false;
      }
      await tx.planPayment.update({
        where: { id: payment.id },
        data: { status: PlanPaymentStatus.REVIEW_REQUIRED },
      });
      await tx.planPurchase.update({
        where: { id: current.id },
        data: { status: PlanPurchaseStatus.EXPIRED },
      });
      this.logger.warn(
        `plan_payment_review_required purchaseId=${current.id} paymentId=${payment.id}`,
      );
      return true;
    });
  }

  private async heldForReview(purchaseId: number): Promise<boolean> {
    const purchase = await this.prisma.planPurchase.findUnique({
      where: { id: purchaseId },
      select: { payment: { select: { status: true } } },
    });
    return purchase?.payment?.status === PlanPaymentStatus.REVIEW_REQUIRED;
  }

  private async expireIfStillPending(purchaseId: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const hint = await tx.planPurchase.findUnique({
        where: { id: purchaseId },
        select: { userId: true },
      });
      if (!hint) return false;
      await this.lockUser(tx, hint.userId);
      await this.lockPurchaseAndPayment(tx, purchaseId);
      const current = await tx.planPurchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: { payment: true },
      });
      if (
        !current.payment ||
        current.status !== PlanPurchaseStatus.PENDING_PAYMENT ||
        current.payment.status !== PlanPaymentStatus.PENDING
      ) {
        return false;
      }
      await this.expirePaymentIntent(tx, current.id, current.payment.id);
      return true;
    });
  }

  /** What buying this plan version now would do, shown before payment. */
  async previewRenewal(
    studentId: number,
    planVersionId: number,
  ): Promise<RenewalPreviewDto> {
    const version = await this.prisma.planVersion.findUnique({
      where: { id: planVersionId },
      include: { plan: true, entitlements: true },
    });
    if (!version) {
      throw new NotFoundException('Không tìm thấy phiên bản gói.');
    }
    this.assertPurchasableSnapshot(version);
    const now = new Date();
    const decision = decideRenewal({
      now,
      purchase: {
        planCode: version.plan.code,
        priceVnd: version.priceVnd!,
        durationDays: version.durationDays!,
      },
      paid: await this.paidTerms(this.prisma, studentId, now),
    });
    if (decision.kind === 'REFUSED') {
      return {
        kind: 'REFUSED',
        startsAt: null,
        endsAt: null,
        convertedDays: 0,
        message: decision.message,
      };
    }
    return {
      kind: decision.kind,
      startsAt: decision.startsAt.toISOString(),
      endsAt: decision.endsAt.toISOString(),
      convertedDays:
        decision.kind === 'UPGRADE'
          ? Math.round((decision.convertedMs / 86_400_000) * 100) / 100
          : 0,
      message: null,
    };
  }

  /** Paid ACTIVE plans not yet ended (running and queued), for renewal.logic. */
  private async paidTerms(
    tx: Prisma.TransactionClient,
    userId: number,
    now: Date,
  ): Promise<PaidTerm[]> {
    const rows = await tx.subscription.findMany({
      where: {
        userId,
        status: SubscriptionStatus.ACTIVE,
        endsAt: { gt: now },
        // A free trial is not a paid plan: buying during it starts now.
        source: { not: SubscriptionSource.TRIAL },
        planVersion: { plan: { code: { not: 'FREE' } } },
      },
      include: { planVersion: { include: { plan: true } } },
      orderBy: { startsAt: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      planCode: row.planVersion.plan.code,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      priceVnd: row.planVersion.priceVnd,
      durationDays: row.planVersion.durationDays,
    }));
  }

  private async lockUser(
    tx: Prisma.TransactionClient,
    userId: number,
  ): Promise<void> {
    const rows = await tx.$queryRaw<{ id: number }[]>(
      Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`,
    );
    if (rows.length === 0) {
      throw new NotFoundException('Không tìm thấy tài khoản.');
    }
  }

  private async lockPurchaseAndPayment(
    tx: Prisma.TransactionClient,
    purchaseId: number,
  ): Promise<void> {
    const purchaseRows = await tx.$queryRaw<{ id: number }[]>(
      Prisma.sql`SELECT "id" FROM "PlanPurchase" WHERE "id" = ${purchaseId} FOR UPDATE`,
    );
    if (purchaseRows.length === 0) {
      throw new NotFoundException('Không tìm thấy giao dịch mua gói.');
    }
    const paymentRows = await tx.$queryRaw<{ id: number }[]>(
      Prisma.sql`SELECT "id" FROM "PlanPayment" WHERE "planPurchaseId" = ${purchaseId} FOR UPDATE`,
    );
    if (paymentRows.length === 0) {
      throw new UnprocessableEntityException(
        'Giao dịch thiếu thông tin thanh toán.',
      );
    }
  }

  private assertPurchasableSnapshot(
    version: Prisma.PlanVersionGetPayload<{
      include: { plan: true; entitlements: true };
    }>,
  ): void {
    if (
      version.plan.code === 'FREE' ||
      version.plan.status !== PlanStatus.ACTIVE ||
      version.status !== PlanVersionStatus.PUBLISHED ||
      !version.isCurrent ||
      version.currency !== 'VND' ||
      !version.priceVnd ||
      version.priceVnd <= 0 ||
      !version.durationDays ||
      version.durationDays <= 0
    ) {
      throw new ConflictException('PlanVersion is not purchasable');
    }
    this.subscriptionService.validatePlanVersionInput({
      version: version.version,
      durationDays: version.durationDays,
      priceVnd: version.priceVnd,
      currency: version.currency,
      status: version.status,
      isCurrent: version.isCurrent,
    });
    for (const entitlement of version.entitlements) {
      this.subscriptionService.validatePlanEntitlementInput(entitlement);
    }
  }

  /**
   * What the learner pays for `version`, with a promo code when given (by
   * code on a new purchase, by id on a replacement). The counts are taken
   * under a per-code lock, so the last use of a limited code is sold once.
   * A refused code leaves the full price and says why.
   */
  private async priceFor(
    tx: Prisma.TransactionClient,
    input: {
      studentId: number;
      version: { id: number; priceVnd: number | null; plan: { code: string } };
      code?: string | null;
      promoCodeId?: number | null;
    },
  ): Promise<{
    listPriceVnd: number;
    discountVnd: number;
    amountVnd: number;
    promoCodeId: number | null;
    percentOff: number | null;
    refusal: string | null;
  }> {
    const listPriceVnd = input.version.priceVnd!;
    const full = {
      listPriceVnd,
      discountVnd: 0,
      amountVnd: listPriceVnd,
      promoCodeId: null,
      percentOff: null,
      refusal: null,
    };
    if (!input.code && !input.promoCodeId) return full;
    const promo = input.code
      ? await tx.promoCode.findUnique({ where: { code: input.code } })
      : await tx.promoCode.findUnique({ where: { id: input.promoCodeId! } });
    let usedByUser = 0;
    let usedTotal = 0;
    if (promo) {
      const lockKey = `promo:${promo.id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const [mine, mineOpen, redeemed, openByOthers] = await Promise.all([
        tx.promoRedemption.count({
          where: { promoCodeId: promo.id, userId: input.studentId },
        }),
        // The learner's own open purchases of another plan version that hold
        // the code count as a use (audit R7, 2026-11-18): otherwise Plus and
        // Pro could both be opened, and paid, at the once-only discount. An
        // open purchase of this version is about to be replaced, so it is not
        // counted.
        tx.planPurchase.count({
          where: {
            promoCodeId: promo.id,
            status: PlanPurchaseStatus.PENDING_PAYMENT,
            userId: input.studentId,
            planVersionId: { not: input.version.id },
          },
        }),
        tx.promoRedemption.count({ where: { promoCodeId: promo.id } }),
        tx.planPurchase.count({
          where: {
            promoCodeId: promo.id,
            status: PlanPurchaseStatus.PENDING_PAYMENT,
            userId: { not: input.studentId },
          },
        }),
      ]);
      usedByUser = mine + mineOpen;
      usedTotal = redeemed + openByOthers;
    }
    const decision = evaluatePromo({
      promo,
      now: new Date(),
      planCode: input.version.plan.code,
      userId: input.studentId,
      listPriceVnd,
      usedByUser,
      usedTotal,
    });
    if (!decision.ok) return { ...full, refusal: decision.message };
    return {
      listPriceVnd,
      discountVnd: decision.discountVnd,
      amountVnd: decision.amountVnd,
      promoCodeId: decision.promoCodeId,
      percentOff: decision.percentOff,
      refusal: null,
    };
  }

  /** The price of a plan version with a code, without buying anything. */
  async previewPromo(
    studentId: number,
    planVersionId: number,
    code: string,
  ): Promise<PromoPreviewDto> {
    const version = await this.prisma.planVersion.findUnique({
      where: { id: planVersionId },
      include: { plan: true },
    });
    if (!version || !version.priceVnd) {
      throw new NotFoundException('Không tìm thấy phiên bản gói.');
    }
    const normalized = normalizePromoCode(code);
    const price = await this.prisma.$transaction((tx) =>
      this.priceFor(tx, {
        studentId,
        version,
        code: normalized || null,
      }),
    );
    return {
      valid: !price.refusal && price.promoCodeId !== null,
      message: price.refusal,
      code: normalized,
      percentOff: price.percentOff,
      listPriceVnd: price.listPriceVnd,
      discountVnd: price.discountVnd,
      amountVnd: price.amountVnd,
    };
  }

  private assertFrozenTerms(purchase: PurchaseWithDetails): void {
    const version = purchase.planVersion;
    if (
      version.plan.code === 'FREE' ||
      purchase.currency !== version.currency ||
      !frozenPriceHolds({
        versionPriceVnd: version.priceVnd,
        listPriceVnd: purchase.listPriceVnd,
        discountVnd: purchase.discountVnd,
        amountVnd: purchase.amountVnd,
        promoCodeId: purchase.promoCodeId ?? null,
      }) ||
      purchase.durationDays !== version.durationDays ||
      !version.priceVnd ||
      version.priceVnd <= 0 ||
      !version.durationDays ||
      version.durationDays <= 0 ||
      (version.status !== PlanVersionStatus.PUBLISHED &&
        version.status !== PlanVersionStatus.RETIRED)
    ) {
      throw new ConflictException(
        'Điều khoản đã chốt của giao dịch không còn khớp với phiên bản gói đã mua.',
      );
    }
  }

  private toStudentDto(purchase: PurchaseWithDetails): PlanPurchaseResponseDto {
    if (!purchase.payment) {
      throw new UnprocessableEntityException(
        'Giao dịch thiếu thông tin thanh toán.',
      );
    }
    return {
      id: purchase.id,
      planVersionId: purchase.planVersionId,
      planCode: purchase.planVersion.plan.code,
      planDisplayName:
        purchase.planVersion.displayName ??
        purchase.planVersion.plan.displayName,
      version: purchase.planVersion.version,
      status: purchase.status,
      amountVnd: purchase.amountVnd,
      listPriceVnd: purchase.listPriceVnd ?? purchase.amountVnd,
      discountVnd: purchase.discountVnd ?? 0,
      promoCode: purchase.promoCode?.code ?? null,
      currency: purchase.currency,
      durationDays: purchase.durationDays,
      createdAt: purchase.createdAt,
      completedAt: purchase.completedAt,
      payment: this.toPaymentDto(purchase.payment),
      // PayOS is the active provider. Legacy bank instructions are only
      // materialized when the PayOS provider is not configured.
      bankInstructions: this.payos?.isEnabled()
        ? null
        : this.toBankInstructions(purchase.payment),
      payos: null,
      isActivePaymentIntent: this.isActivePaymentIntent(purchase),
      canReplace: this.isActivePaymentIntent(purchase),
      supersededAt: purchase.supersededAt,
      supersededByPurchaseId: purchase.supersededByPurchaseId,
    };
  }

  private async toStudentDtoWithPayos(
    purchase: PurchaseWithDetails,
    studentId: number,
  ): Promise<PlanPurchaseResponseDto> {
    const dto = this.toStudentDto(purchase);
    if (this.payos && purchase.payment) {
      const intent = await this.prisma.payOSPaymentIntent.findUnique({
        where: { planPaymentId: purchase.payment.id },
        select: { id: true },
      });
      if (intent)
        dto.payos = await this.payos.getOwnedIntent(studentId, intent.id);
      if (intent) dto.bankInstructions = null;
    }
    return dto;
  }

  private toAdminDto(purchase: PurchaseWithDetails): PlanPurchaseAdminDto {
    const student = this.toStudentDto(purchase);
    return {
      ...student,
      userId: purchase.userId,
      userEmail: purchase.user.email,
      confirmedById: purchase.payment?.confirmedById ?? null,
      rejectedById: purchase.payment?.rejectedById ?? null,
    };
  }

  private toPaymentDto(
    payment: PurchaseWithDetails['payment'],
  ): PlanPurchasePaymentDto {
    if (!payment) {
      throw new UnprocessableEntityException(
        'Giao dịch thiếu thông tin thanh toán.',
      );
    }
    return {
      id: payment.id,
      transferCode: payment.transferCode,
      status: payment.status,
      amountVnd: payment.amountVnd,
      currency: payment.currency,
      reportedAt: payment.reportedAt,
      confirmedAt: payment.confirmedAt,
      rejectedAt: payment.rejectedAt,
      rejectionReason: payment.rejectionReason,
      paymentIntentExpiresAt: payment.paymentIntentExpiresAt,
      autoMatchUntil: payment.autoMatchUntil,
      supersededAt: payment.supersededAt,
    };
  }

  private toBankInstructions(
    payment: PurchaseWithDetails['payment'],
  ): PlanBankInstructionsDto | null {
    if (!payment) {
      throw new UnprocessableEntityException(
        'Giao dịch thiếu thông tin thanh toán.',
      );
    }
    let bank: ReturnType<typeof getPaymentBankConfig>;
    try {
      bank = getPaymentBankConfig();
    } catch (error) {
      // A completed or manually-created payment must remain readable even when
      // this runtime does not offer the legacy bank-transfer channel (for
      // example in PayOS-only deployments and CI). Creation still validates
      // this configuration before issuing a manual-transfer payment.
      if (
        error instanceof Error &&
        error.message.startsWith('[Payment Config] Missing required')
      ) {
        return null;
      }
      throw error;
    }
    return {
      bin: bank.bin,
      bankName: bank.bankName,
      accountNumber: bank.accountNumber,
      accountName: bank.accountName,
      amountVnd: payment.amountVnd,
      transferCode: payment.transferCode,
      vietQrUrl: buildVietQrUrl({
        bin: bank.bin,
        accountNumber: bank.accountNumber,
        amountVnd: payment.amountVnd,
        transferCode: payment.transferCode,
        accountName: bank.accountName,
      }),
    };
  }
}
