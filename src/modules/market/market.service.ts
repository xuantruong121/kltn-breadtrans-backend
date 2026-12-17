import { SubscriptionEventType, SubscriptionSource } from '@prisma/client';
import { givePlusDays } from '../subscription/plus-days';
import {
  PLUS_CARD_DAYS,
  PLUS_CARD_SLUG,
  extendDoubleBanhUntil,
  OWNING_ORDER_STATUSES,
  ordersHoldSlug,
  PET_BUN_SLUG,
  SHOP_BADGE_NAMES,
} from './market-effects';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { isStreakShieldProduct } from '../gamification/streak-shield.logic';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { CreateMarketOrderDto } from './dto/create-order.dto';
import { AdjustCurrencyDto } from './dto/adjust-currency.dto';
import { MarketProductDto } from './dto/market-product.dto';
import {
  CreateMarketProductDto,
  UpdateMarketProductDto,
  AdminMarketProductQueryDto,
} from './dto/admin-market-product.dto';
import { isValidVietnamPhone } from '../../common/utils/vietnam-phone.util';
import { randomUUID } from 'crypto';
import { GamificationService } from '../gamification/gamification.service';
import { NotificationsService } from '../notifications/notifications.service';

function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

@Injectable()
export class MarketService {
  private readonly logger = new Logger(MarketService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventsGateway: EventsGateway,
    private readonly gamificationService: GamificationService,
    private readonly notifications: NotificationsService,
  ) {}

  async getProducts(): Promise<MarketProductDto[]> {
    const products = await this.prisma.marketProduct.findMany({
      where: { isActive: true },
      orderBy: { order: 'asc' },
    });

    return products.map((product) => ({
      id: product.id,
      slug: product.slug,
      name: product.name,
      description: product.description || '',
      category: product.category,
      rarity: product.rarity,
      price: product.price,
      imageUrl:
        product.imageUrl?.startsWith('/') ||
        product.imageUrl?.startsWith('http')
          ? product.imageUrl
          : `/images/market/${product.imageUrl || product.slug}.svg`,
      stock: product.stock,
      available: product.stock > 0 && product.isActive,
      purchaseCount: product.purchaseCount,
      isActive: product.isActive,
      fulfillmentType: product.fulfillmentType,
      requiresShippingAddress: product.fulfillmentType === 'PHYSICAL',
    }));
  }

  async getCurrencyBalance(userId: number) {
    const stats = await this.prisma.userStats.findUnique({
      where: { userId },
    });
    const leaderboard = await this.prisma.leaderboard.findUnique({
      where: { userId },
    });

    return {
      totalBanh: stats?.totalBanhRan || 0,
      streakCount: stats?.streakCount || 0,
      streakFreezes: stats?.streakFreezes || 0,
      totalPoints: leaderboard?.totalPoints || 0,
      weeklyExp: leaderboard?.weeklyExp || 0,
      tier: leaderboard?.tier || 'Đồng',
    };
  }

  async getCurrencyHistory(userId: number) {
    return this.prisma.banhTransaction.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async createOrder(
    userId: number,
    dto: CreateMarketOrderDto,
    idempotencyKey?: string,
  ) {
    const checkoutKey = idempotencyKey?.trim() || randomUUID();
    const existingOrder = await this.prisma.marketOrder.findUnique({
      where: { idempotencyKey: checkoutKey },
    });
    if (existingOrder) {
      if (existingOrder.userId !== userId) {
        throw new BadRequestException('Mã xác nhận đổi quà không hợp lệ');
      }
      return {
        success: true,
        status: existingOrder.status,
        message: 'Yêu cầu đổi quà này đã được ghi nhận.',
        orderId: existingOrder.id,
        totalBanh: existingOrder.totalBanh,
        remainingBanh: existingOrder.balanceAtCheckout ?? 0,
      };
    }
    const rawItems = dto.items || [];
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw new BadRequestException('Giỏ hàng đổi quà trống');
    }

    // 1. Server truy vấn giá niêm yết và kiểm tra tồn kho từ database (Read-only, không tự tạo dữ liệu)
    const freshDbProducts = await this.prisma.marketProduct.findMany({
      where: { isActive: true },
    });

    interface ResolvedItem {
      product: (typeof freshDbProducts)[0];
      quantity: number;
    }

    const resolvedItems: ResolvedItem[] = [];
    let calculatedTotalBanh = 0;

    for (const item of rawItems) {
      const qty = Math.max(1, Math.floor(Number(item.quantity) || 1));
      let matchedProduct = freshDbProducts.find(
        (p) => p.id === Number(item.id) || p.slug === String(item.id),
      );

      if (!matchedProduct && item.name) {
        matchedProduct = freshDbProducts.find(
          (p) =>
            p.name.toLowerCase().trim() === item.name?.toLowerCase().trim() ||
            p.slug.toLowerCase().trim() === item.name?.toLowerCase().trim(),
        );
      }

      if (!matchedProduct) {
        throw new BadRequestException(
          `Vật phẩm không tồn tại hoặc đã ngừng cung cấp: ${item.name || item.id}`,
        );
      }

      if (matchedProduct.stock < qty) {
        throw new BadRequestException(
          `Sản phẩm "${matchedProduct.name}" không đủ tồn kho (cần ${qty}, còn ${matchedProduct.stock})`,
        );
      }

      resolvedItems.push({
        product: matchedProduct,
        quantity: qty,
      });

      calculatedTotalBanh += matchedProduct.price * qty;
    }

    if (calculatedTotalBanh <= 0) {
      throw new BadRequestException('Tổng giá trị Bánh Mì không hợp lệ');
    }

    const profile = await this.prisma.profile.findUnique({
      where: { userId },
    });

    const physicalItems = resolvedItems.filter(
      ({ product }) => product.fulfillmentType === 'PHYSICAL',
    );

    let validatedShippingProfile: any = null;

    if (physicalItems.length > 0) {
      const shippingProfile = await this.prisma.userShippingProfile.findUnique({
        where: { userId },
      });

      const missingFields: string[] = [];
      if (!shippingProfile?.recipientName?.trim())
        missingFields.push('recipientName');
      if (
        !shippingProfile?.phone?.trim() ||
        !isValidVietnamPhone(shippingProfile.phone)
      ) {
        missingFields.push('phone');
      }
      if (!shippingProfile?.provinceCode?.trim())
        missingFields.push('province');
      if (!shippingProfile?.wardCode?.trim()) missingFields.push('ward');
      if (!shippingProfile?.addressLine?.trim())
        missingFields.push('addressLine');

      if (!shippingProfile || missingFields.length > 0) {
        throw new UnprocessableEntityException({
          code: 'SHIPPING_PROFILE_REQUIRED',
          message:
            'Vui lòng hoàn thiện thông tin nhận quà trước khi đổi quà vật lý.',
          missingFields,
        });
      }

      validatedShippingProfile = shippingProfile;
    }

    const hasRealGift = physicalItems.length > 0;
    const initialStatus = hasRealGift ? 'pending' : 'approved';
    const itemNames = resolvedItems
      .map(({ product, quantity }) => `${product.name} (x${quantity})`)
      .join(', ');

    // 2. Bọc toàn bộ luồng trong 1 prisma.$transaction nguyên tử
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`market_order:${checkoutKey}`}))`;
      // A Plus card writes the learner's plan (givePlusDays locks the User
      // row). That lock is taken here, before deductBanh locks UserStats, so
      // the order is User then UserStats as in a purchase confirmation and the
      // two cannot deadlock (audit R3, 2026-11-18).
      if (resolvedItems.some(({ product }) => product.slug === PLUS_CARD_SLUG))
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;

      const duplicate = await tx.marketOrder.findUnique({
        where: { idempotencyKey: checkoutKey },
      });
      if (duplicate) {
        if (duplicate.userId !== userId) {
          throw new BadRequestException('Mã xác nhận đổi quà không hợp lệ');
        }
        return {
          order: duplicate,
          remainingBanh: duplicate.balanceAtCheckout ?? 0,
        };
      }

      // Pet Bun is bought once: it unlocks a pet, a second one adds nothing.
      // Checked before stock and Bánh Mì move, under a per-learner lock so two
      // checkouts in parallel cannot both pass.
      const petBun = resolvedItems.find(
        ({ product }) => product.slug === PET_BUN_SLUG,
      );
      if (petBun) {
        if (petBun.quantity > 1) {
          throw new BadRequestException(
            'Thú ảo Bun chỉ cần đổi một lần cho mỗi tài khoản.',
          );
        }
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pet_bun:${userId}`}))`;
        const owning = await tx.marketOrder.findMany({
          where: { userId, status: { in: OWNING_ORDER_STATUSES } },
          select: { items: true },
        });
        if (ordersHoldSlug(owning, PET_BUN_SLUG)) {
          throw new BadRequestException(
            'Bạn đã sở hữu thú ảo Bun. Vào trang Thú ảo để đổi sang Bun.',
          );
        }
      }

      // 2a. Trừ tồn kho Stock theo CAS nguyên tử. The price and the on-sale
      // flag are part of it (audit R12, 2026-11-18): a gift repriced or taken
      // off sale after the catalog read above was sold at the old price.
      for (const { product, quantity } of resolvedItems) {
        const stockResult = await tx.marketProduct.updateMany({
          where: {
            id: product.id,
            stock: { gte: quantity },
            isActive: true,
            price: product.price,
          },
          data: {
            stock: { decrement: quantity },
            purchaseCount: { increment: quantity },
          },
        });

        if (stockResult.count === 0) {
          throw new BadRequestException(
            `Quà "${product.name}" vừa đổi giá, ngừng bán hoặc không đủ tồn kho (cần ${quantity}). Tải lại trang rồi thử lại.`,
          );
        }
      }

      // 2b. Trừ số dư Bánh Mì qua primitive dùng chung (CAS + ghi ledger
      // MARKET_PURCHASE trong cùng transaction). Reference gắn với checkoutKey
      // (biết trước khi MarketOrder tồn tại) nên cũng là lớp idempotency thứ 2
      // độc lập với unique constraint của MarketOrder.idempotencyKey.
      const deductResult = await this.gamificationService.deductBanh(
        userId,
        calculatedTotalBanh,
        'Đổi quà trong Cửa hàng Bánh Mì',
        'MARKET_PURCHASE',
        `market:order:checkout:${checkoutKey}`,
        { metadata: { itemNames, checkoutKey } },
        tx,
      );

      if (!deductResult.success) {
        throw new BadRequestException(
          `Bạn không đủ Bánh Mì để đổi thưởng (Cần ${calculatedTotalBanh} Bánh Mì, hiện có ${deductResult.newBalance})`,
        );
      }

      const updatedStats = { totalBanhRan: deductResult.newBalance };

      // 2d. Kích hoạt hiệu ứng vật phẩm nếu là vật phẩm tức thì (khiên giữ chuỗi)
      for (const { product, quantity } of resolvedItems) {
        if (isStreakShieldProduct(product)) {
          await tx.userStats.update({
            where: { userId },
            data: { streakFreezes: { increment: quantity } },
          });
        }

        // Double-bread boost: 24 hours per card, as the product is sold
        // ("Thẻ nhân đôi Bánh Mì (24 giờ)"). It used to grant 7 days per
        // card and reset a running boost.
        if (
          product.slug.includes('double-bread') ||
          product.name.toLowerCase().includes('double bread') ||
          product.name.toLowerCase().includes('bánh x2')
        ) {
          const stats = await tx.userStats.findUnique({
            where: { userId },
            select: { doubleBanhUntil: true },
          });
          await tx.userStats.update({
            where: { userId },
            data: {
              doubleBanhUntil: extendDoubleBanhUntil(
                stats?.doubleBanhUntil ?? null,
                quantity,
              ),
            },
          });
        }

        // 7-day Plus card: the days go on the learner's plan in this same
        // transaction, so a refusal also gives the Bánh Mì back.
        if (product.slug === PLUS_CARD_SLUG) {
          const days = PLUS_CARD_DAYS * quantity;
          const given = await givePlusDays(tx, {
            userId,
            days,
            now: new Date(),
            source: SubscriptionSource.MARKET,
            eventType: SubscriptionEventType.MARKET_REWARD,
            reason: `Đổi ${quantity} Thẻ ${PLUS_CARD_DAYS} ngày Plus trong Cửa hàng Bánh Mì: +${days} ngày`,
            metadata: { checkoutKey, productId: product.id, quantity },
          });
          if (!given) {
            throw new BadRequestException(
              'Gói Plus đang tạm ngừng nên chưa đổi được thẻ này. Bánh Mì của bạn chưa bị trừ.',
            );
          }
          await tx.notification.create({
            data: {
              userId,
              type: `market_plus:${checkoutKey}`,
              title: `Bạn được thêm ${days} ngày học`,
              body:
                given.placement === 'EXTEND'
                  ? `Gói của bạn được cộng thêm ${days} ngày.`
                  : given.trialCarried
                    ? `Bạn được dùng Plus ${days} ngày, cộng với thời gian dùng thử còn lại.`
                    : `Bạn được dùng Plus ${days} ngày từ hôm nay.`,
              url: '/plans',
            },
          });
        }

        // A shop badge grants its own Badge (owner 2026-11-19). The old check
        // matched names ("Huy Hiệu" with a capital H never matched, and the
        // Bậc Thầy badge did not exist), so neither purchase granted anything.
        const badgeName = SHOP_BADGE_NAMES[product.slug];
        if (badgeName) {
          // The Badge row is created on first sale; the lock keeps two
          // checkouts from creating it twice (Badge.name is not unique).
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`shop_badge:${badgeName}`}))`;
          const exists = await tx.badge.findFirst({
            where: { name: badgeName },
            select: { id: true },
          });
          if (!exists) {
            await tx.badge.create({
              data: {
                name: badgeName,
                description: 'Đổi trong Cửa hàng Bánh Mì.',
                criteria: { source: 'shop', slug: product.slug },
              },
            });
          }
          await this.gamificationService.awardBadgeIfEarned(userId, badgeName, {
            tx,
          });
        }
      }

      // 2e. Tạo bản ghi đơn hàng MarketOrder
      const orderItems = resolvedItems.map(({ product, quantity }) => ({
        productId: product.id,
        slug: product.slug,
        name: product.name,
        price: product.price,
        quantity,
      }));

      const order = await tx.marketOrder.create({
        data: {
          userId,
          studentName: dto.studentName || profile?.fullName || 'Học viên',
          items: orderItems as any,
          totalK: dto.totalK || 0,
          totalBanh: calculatedTotalBanh,
          status: initialStatus,
          paidAtCheckout: true,
          balanceAtCheckout: updatedStats?.totalBanhRan ?? 0,
          idempotencyKey: checkoutKey,
        },
      });

      // 2f. Tạo bản ghi MarketPhysicalRedemption (snapshot) cho các món quà vật lý
      if (physicalItems.length > 0 && validatedShippingProfile) {
        const currentShipping =
          (await tx.userShippingProfile.findUnique({
            where: { userId },
          })) || validatedShippingProfile;

        const formattedAddress = `${currentShipping.addressLine}, ${currentShipping.wardName}, ${currentShipping.provinceName}, Việt Nam`;

        for (const { product, quantity } of physicalItems) {
          await tx.marketPhysicalRedemption.create({
            data: {
              userId,
              orderId: order.id,
              productId: product.id,
              productName: product.name,
              quantity,
              status: 'PENDING',
              recipientName: currentShipping.recipientName,
              phone: currentShipping.phone,
              countryCode: currentShipping.countryCode || 'VN',
              provinceCode: currentShipping.provinceCode,
              provinceName: currentShipping.provinceName,
              wardCode: currentShipping.wardCode,
              wardName: currentShipping.wardName,
              addressLine: currentShipping.addressLine,
              formattedAddress,
            },
          });
        }
      }

      return {
        order,
        remainingBanh: updatedStats?.totalBanhRan ?? 0,
      };
    });

    return {
      success: true,
      status: initialStatus,
      message: hasRealGift
        ? 'Yêu cầu đổi quà đã được gửi tới quản trị viên. Vui lòng chờ phê duyệt.'
        : 'Đổi vật phẩm thành công!',
      orderId: result.order.id,
      totalBanh: calculatedTotalBanh,
      remainingBanh: result.remainingBanh,
    };
  }

  async getMyOrders(userId: number) {
    return this.prisma.marketOrder.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        physicalRedemptions: true,
      },
    });
  }

  async getInventory(userId: number) {
    const orders = await this.prisma.marketOrder.findMany({
      where: {
        userId,
        status: { in: ['approved', 'completed'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    const ownedProductIds: number[] = [];
    const ownedSlugs: string[] = [];
    const ownedItemNames: string[] = [];

    for (const order of orders) {
      const items = Array.isArray(order.items) ? (order.items as any[]) : [];
      for (const item of items) {
        if (
          item.productId &&
          !ownedProductIds.includes(Number(item.productId))
        ) {
          ownedProductIds.push(Number(item.productId));
        }
        if (item.slug && !ownedSlugs.includes(String(item.slug))) {
          ownedSlugs.push(String(item.slug));
        }
        if (item.name && !ownedItemNames.includes(item.name)) {
          ownedItemNames.push(item.name);
        }
      }
    }

    return {
      ownedProductIds,
      ownedSlugs,
      ownedItemNames,
      orders,
    };
  }

  // Admin APIs
  async getAllOrders(filter?: {
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const where: any = {};
    if (filter?.status && filter.status !== 'all') {
      where.status = filter.status;
    }
    if (filter?.search?.trim()) {
      const term = filter.search.trim();
      const maybeId = parseInt(term, 10);
      where.OR = [
        { studentName: { contains: term, mode: 'insensitive' } },
        { user: { email: { contains: term, mode: 'insensitive' } } },
        ...(isNaN(maybeId) ? [] : [{ id: maybeId }]),
      ];
    }

    const page = Math.max(1, Math.floor(Number(filter?.page)) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Math.floor(Number(filter?.limit)) || 20),
    );

    // The counts ignore the status and search filters: they feed the page's
    // summary cards and tab badge, which must not move when a filter changes.
    const [total, orders, byStatus] = await Promise.all([
      this.prisma.marketOrder.count({ where }),
      this.prisma.marketOrder.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              profile: true,
            },
          },
          physicalRedemptions: true,
        },
      }),
      this.prisma.marketOrder.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const counts: Record<string, number> = {
      all: 0,
      pending: 0,
      approved: 0,
      completed: 0,
      rejected: 0,
      refunded: 0,
    };
    for (const row of byStatus) {
      counts[row.status] = row._count._all;
      counts.all += row._count._all;
    }

    return {
      data: orders.map((ord) => ({
        ...ord,
        reason: (ord.bankSnapshot as any)?.reason || null,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
        counts,
      },
    };
  }

  async reviewOrder(
    orderId: number,
    status: string,
    reviewerName: string,
    reason?: string,
  ) {
    const order = await this.prisma.marketOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng #${orderId}.`);
    }

    if (status === 'rejected' && !reason?.trim()) {
      throw new BadRequestException('Vui lòng nhập lý do từ chối đơn hàng');
    }
    // Only a pending order can be reviewed. Rejecting any other order would
    // change its status without the refund, so stop it here.
    if (order.status !== 'pending') {
      throw new ConflictException(
        'Đơn đổi quà đã được xử lý, vui lòng tải lại trang.',
      );
    }

    let updatedOrder = order;

    // Nếu Admin Từ Chối -> Hoàn lại Bánh Mì và Tồn kho Stock trong cùng 1 transaction nguyên tử
    if (status === 'rejected' && order.status === 'pending') {
      updatedOrder = await this.prisma.$transaction(async (tx) => {
        const rejectionReason = reason?.trim() || 'Admin từ chối đơn đổi quà';
        // Atomic CAS đổi trạng thái đơn hàng
        const casResult = await tx.marketOrder.updateMany({
          where: { id: orderId, status: 'pending' },
          data: {
            status: 'rejected',
            reviewedBy: reviewerName,
            reviewedAt: new Date(),
            bankSnapshot: {
              reason: rejectionReason,
              action: 'rejected',
              reviewerName,
            },
          },
        });

        if (casResult.count === 0) {
          throw new BadRequestException(
            'Đơn hàng đã được duyệt hoặc xử lý bởi người khác',
          );
        }

        // Hoàn lại Bánh Mì cho học sinh qua primitive dùng chung — reference cố
        // định theo orderId nên refund không thể áp dụng 2 lần (idempotent),
        // độc lập với CAS status ở trên.
        const refundResult = await this.gamificationService.awardBanh(
          order.userId,
          order.totalBanh,
          'MARKET_REFUND',
          `refund:order:${orderId}`,
          {
            isCapped: false,
            metadata: { orderId, reviewerName, reason: rejectionReason },
          },
          tx,
        );
        const updatedStats = { totalBanhRan: refundResult.newBalance };

        // Hoàn lại tồn kho stock cho các sản phẩm trong đơn hàng
        const orderItems = (order.items as any[]) || [];
        for (const item of orderItems) {
          const qty = Number(item.quantity) || 1;
          const targetId = Number(item.productId || item.id);
          if (Number.isInteger(targetId)) {
            await tx.marketProduct.updateMany({
              where: { id: targetId },
              data: {
                stock: { increment: qty },
                purchaseCount: { decrement: qty },
              },
            });
          }
        }

        // Cập nhật trạng thái physical redemption sang CANCELLED nếu có
        await tx.marketPhysicalRedemption.updateMany({
          where: { orderId },
          data: { status: 'CANCELLED' },
        });

        // Bắn sự kiện cập nhật số dư Bánh Mì hoàn tiền cho học sinh
        this.eventsGateway.sendCurrencyUpdate(order.userId, {
          amount: order.totalBanh,
          newBalance: updatedStats.totalBanhRan,
          reason: `Hoàn tiền đơn đổi quà #${orderId}: ${rejectionReason}`,
          studentName: order.studentName,
        });

        return (await tx.marketOrder.findUnique({ where: { id: orderId } }))!;
      });
    } else {
      // Same guard as the reject branch: only a still-pending order changes.
      // Without it a reject that committed first (refund, stock back) was
      // overwritten with "approved" (audit R1, 2026-11-18).
      updatedOrder = await this.prisma.$transaction(async (tx) => {
        const casResult = await tx.marketOrder.updateMany({
          where: { id: orderId, status: 'pending' },
          data: {
            status,
            reviewedBy: reviewerName,
            reviewedAt: new Date(),
            ...(reason?.trim()
              ? {
                  bankSnapshot: {
                    reason: reason.trim(),
                    action: status,
                    reviewerName,
                  },
                }
              : {}),
          },
        });
        if (casResult.count === 0) {
          throw new ConflictException(
            'Đơn đổi quà đã được xử lý, vui lòng tải lại trang.',
          );
        }

        if (status === 'approved' || status === 'completed') {
          await tx.marketPhysicalRedemption.updateMany({
            where: { orderId, status: 'PENDING' },
            data: {
              status: status === 'completed' ? 'DELIVERED' : 'PROCESSING',
            },
          });
        }
        return (await tx.marketOrder.findUnique({ where: { id: orderId } }))!;
      });
    }

    // Bắn sự kiện Real-time thông báo kết quả duyệt đơn cho học sinh
    this.eventsGateway.sendOrderReviewUpdate(order.userId, {
      orderId: order.id,
      status,
      totalBanh: order.totalBanh,
      reviewerName,
    });
    await this.notifyLearner(
      order.userId,
      status === 'rejected'
        ? {
            title: 'Yêu cầu đổi quà bị từ chối',
            body: `Đã hoàn ${order.totalBanh} Bánh Mì. Lý do: ${reason?.trim() ?? ''}`,
          }
        : {
            title: 'Yêu cầu đổi quà đã được duyệt',
            body: 'Quản trị viên đã duyệt yêu cầu đổi quà của bạn.',
          },
    );

    return {
      ...updatedOrder,
      reason: (updatedOrder.bankSnapshot as any)?.reason || null,
    };
  }

  /**
   * Compensating action for a redemption that already moved past 'pending'
   * (approved/completed) but whose real-world fulfillment later failed
   * (lost/damaged shipment, discontinued item, etc). Distinct from
   * `reviewOrder`'s pending→rejected path because the semantics differ: this
   * is a post-approval correction, not an initial review decision. CAS-guards
   * the status transition and the Bread refund is idempotent via a stable
   * per-order reference, so retrying this action never double-refunds.
   */
  async markFulfillmentFailed(
    orderId: number,
    reason: string,
    adminName: string,
  ) {
    const order = await this.prisma.marketOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng #${orderId}.`);
    }
    if (order.status !== 'approved' && order.status !== 'completed') {
      throw new BadRequestException(
        `Chỉ có thể đánh dấu thất bại cho đơn đã duyệt/hoàn tất (trạng thái hiện tại: ${order.status})`,
      );
    }

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const casResult = await tx.marketOrder.updateMany({
        where: { id: orderId, status: order.status },
        data: {
          status: 'refunded',
          reviewedBy: adminName,
          reviewedAt: new Date(),
          bankSnapshot: {
            reason: reason.trim(),
            action: 'fulfillment-failed',
            adminName,
          },
        },
      });
      if (casResult.count === 0) {
        throw new BadRequestException(
          'Đơn hàng đã được xử lý bởi người khác, vui lòng tải lại',
        );
      }

      const refundResult = await this.gamificationService.awardBanh(
        order.userId,
        order.totalBanh,
        'MARKET_REFUND',
        `market:order:${orderId}:fulfillment-failed`,
        {
          isCapped: false,
          metadata: {
            orderId,
            adminName,
            reason,
            reasonType: 'FULFILLMENT_FAILED',
          },
        },
        tx,
      );

      const orderItems = (order.items as any[]) || [];
      for (const item of orderItems) {
        const qty = Number(item.quantity) || 1;
        const targetId = Number(item.productId || item.id);
        if (Number.isInteger(targetId)) {
          await tx.marketProduct.updateMany({
            where: { id: targetId },
            data: {
              stock: { increment: qty },
              purchaseCount: { decrement: qty },
            },
          });
        }
      }

      await tx.marketPhysicalRedemption.updateMany({
        where: { orderId },
        data: { status: 'CANCELLED' },
      });

      this.eventsGateway.sendCurrencyUpdate(order.userId, {
        amount: order.totalBanh,
        newBalance: refundResult.newBalance,
        reason: `Hoàn tiền do giao/thực hiện thất bại — đơn #${orderId}: ${reason}`,
        studentName: order.studentName,
      });

      return tx.marketOrder.findUnique({ where: { id: orderId } });
    });

    this.eventsGateway.sendOrderReviewUpdate(order.userId, {
      orderId: order.id,
      status: 'refunded',
      totalBanh: order.totalBanh,
      reviewerName: adminName,
    });
    await this.notifyLearner(order.userId, {
      title: 'Không giao được quà của bạn',
      body: `Đã hoàn ${order.totalBanh} Bánh Mì. Lý do: ${reason.trim()}`,
    });

    return {
      ...updatedOrder!,
      reason: (updatedOrder?.bankSnapshot as any)?.reason || reason,
    };
  }

  /**
   * The happy end of an approved order: the gift reached the learner. Only an
   * 'approved' order can be closed this way, and the CAS makes a double click
   * a no-op. 'completed' can still be turned into 'refunded' afterwards by
   * markFulfillmentFailed (a gift reported lost after delivery).
   */
  async markDelivered(orderId: number, adminName: string) {
    const order = await this.prisma.marketOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng #${orderId}.`);
    }
    if (order.status !== 'approved') {
      throw new BadRequestException(
        `Chỉ có thể chốt giao xong cho đơn đã duyệt (trạng thái hiện tại: ${order.status})`,
      );
    }

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const casResult = await tx.marketOrder.updateMany({
        where: { id: orderId, status: 'approved' },
        data: { status: 'completed' },
      });
      if (casResult.count === 0) {
        throw new ConflictException(
          'Đơn đổi quà đã được xử lý, vui lòng tải lại trang.',
        );
      }
      await tx.marketPhysicalRedemption.updateMany({
        where: {
          orderId,
          status: { in: ['PENDING', 'PROCESSING', 'SHIPPED'] },
        },
        data: { status: 'DELIVERED' },
      });
      return (await tx.marketOrder.findUnique({ where: { id: orderId } }))!;
    });

    this.eventsGateway.sendOrderReviewUpdate(order.userId, {
      orderId: order.id,
      status: 'completed',
      totalBanh: order.totalBanh,
      reviewerName: adminName,
    });
    await this.notifyLearner(order.userId, {
      title: 'Quà của bạn đã được giao',
      body: 'Đơn đổi quà của bạn đã hoàn tất.',
    });

    return {
      ...updatedOrder,
      reason: (updatedOrder.bankSnapshot as any)?.reason || null,
    };
  }

  /** The order is already settled, so a failed notification only gets logged. */
  private async notifyLearner(
    userId: number,
    notice: { title: string; body: string },
  ) {
    try {
      await this.notifications.createNotification({
        userId,
        type: 'MARKET_ORDER_RESULT',
        title: notice.title,
        body: notice.body.slice(0, 200),
        url: '/market',
      });
    } catch (error) {
      this.logger.warn(`Could not notify learner ${userId}: ${String(error)}`);
    }
  }

  // --- Admin Catalog Management ---

  async adminGetProducts(query: AdminMarketProductQueryDto) {
    const where: any = {};

    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { slug: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
      ];
    }

    if (query.isActive !== undefined && query.isActive !== 'all') {
      where.isActive = query.isActive === 'true';
    }

    if (query.category?.trim() && query.category !== 'all') {
      where.category = query.category.trim();
    }

    if (query.fulfillmentType) {
      where.fulfillmentType = query.fulfillmentType;
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    // catalogTotal and catalogActive ignore the filters: they feed the page's
    // summary card and tab badge, which must not move when a filter changes.
    const [total, products, catalogTotal, catalogActive] = await Promise.all([
      this.prisma.marketProduct.count({ where }),
      this.prisma.marketProduct.findMany({
        where,
        orderBy: [{ order: 'asc' }, { id: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.marketProduct.count(),
      this.prisma.marketProduct.count({ where: { isActive: true } }),
    ]);

    return {
      data: products.map((product) => ({
        ...product,
        available: product.stock > 0 && product.isActive,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
        catalogTotal,
        catalogActive,
      },
    };
  }

  async adminGetProductById(id: number) {
    const product = await this.prisma.marketProduct.findUnique({
      where: { id },
    });
    if (!product) {
      throw new NotFoundException(`Không tìm thấy quà tặng với mã #${id}`);
    }

    const physicalRedemptionCount =
      await this.prisma.marketPhysicalRedemption.count({
        where: { productId: id },
      });

    return {
      ...product,
      hasHistory: product.purchaseCount > 0 || physicalRedemptionCount > 0,
      redemptionCount: Math.max(product.purchaseCount, physicalRedemptionCount),
    };
  }

  async adminCreateProduct(dto: CreateMarketProductDto) {
    if (dto.price <= 0) {
      throw new BadRequestException('Giá Bánh Mì phải lớn hơn 0');
    }
    if (dto.stock < 0) {
      throw new BadRequestException('Số lượng tồn kho không được âm');
    }

    let finalSlug = dto.slug?.trim()
      ? slugify(dto.slug.trim())
      : slugify(dto.name);
    if (!finalSlug) {
      finalSlug = `product-${Date.now()}`;
    }

    const existingSlug = await this.prisma.marketProduct.findUnique({
      where: { slug: finalSlug },
    });
    if (existingSlug) {
      if (dto.slug?.trim()) {
        throw new ConflictException(
          `Mã slug "${finalSlug}" đã được sử dụng bởi vật phẩm khác`,
        );
      }
      finalSlug = `${finalSlug}-${Math.floor(1000 + Math.random() * 9000)}`;
    }

    return this.prisma.marketProduct.create({
      data: {
        name: dto.name.trim(),
        slug: finalSlug,
        description: dto.description?.trim() || null,
        category: dto.category?.trim() || 'GENERAL',
        rarity: dto.rarity?.trim() || 'COMMON',
        price: dto.price,
        stock: dto.stock,
        imageUrl: dto.imageUrl?.trim() || null,
        order: dto.order ?? 0,
        isActive: dto.isActive ?? true,
        fulfillmentType: dto.fulfillmentType ?? 'DIGITAL',
      },
    });
  }

  async adminUpdateProduct(id: number, dto: UpdateMarketProductDto) {
    const existing = await this.prisma.marketProduct.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy quà tặng với mã #${id}`);
    }

    if (dto.price !== undefined && dto.price <= 0) {
      throw new BadRequestException('Giá Bánh Mì phải lớn hơn 0');
    }
    if (dto.stock !== undefined && dto.stock < 0) {
      throw new BadRequestException('Số lượng tồn kho không được âm');
    }
    // A new stock is written only while the stock is still the one the form
    // loaded (audit R9, 2026-11-18): a sale or a refund since then would be
    // overwritten, and a physical gift sold beyond what exists.
    if (dto.stock !== undefined && dto.expectedStock === undefined) {
      throw new BadRequestException(
        'Thiếu số tồn kho lúc mở form (expectedStock).',
      );
    }

    let updateSlug = existing.slug;
    if (dto.slug?.trim()) {
      const cleanSlug = slugify(dto.slug.trim());
      if (cleanSlug !== existing.slug) {
        const slugConflict = await this.prisma.marketProduct.findUnique({
          where: { slug: cleanSlug },
        });
        if (slugConflict && slugConflict.id !== id) {
          throw new ConflictException(
            `Mã slug "${cleanSlug}" đã được sử dụng bởi vật phẩm khác`,
          );
        }
        updateSlug = cleanSlug;
      }
    }

    const data = {
      name: dto.name !== undefined ? dto.name.trim() : undefined,
      slug: updateSlug,
      description:
        dto.description !== undefined
          ? dto.description?.trim() || null
          : undefined,
      category: dto.category !== undefined ? dto.category.trim() : undefined,
      rarity: dto.rarity !== undefined ? dto.rarity.trim() : undefined,
      price: dto.price !== undefined ? dto.price : undefined,
      stock: dto.stock !== undefined ? dto.stock : undefined,
      imageUrl:
        dto.imageUrl !== undefined ? dto.imageUrl?.trim() || null : undefined,
      order: dto.order !== undefined ? dto.order : undefined,
      isActive: dto.isActive !== undefined ? dto.isActive : undefined,
      fulfillmentType:
        dto.fulfillmentType !== undefined ? dto.fulfillmentType : undefined,
    };
    if (dto.stock === undefined)
      return this.prisma.marketProduct.update({ where: { id }, data });
    const { count } = await this.prisma.marketProduct.updateMany({
      where: { id, stock: dto.expectedStock },
      data,
    });
    if (count === 0)
      throw new ConflictException(
        'Tồn kho vừa thay đổi (có người đổi quà hoặc được hoàn). Tải lại trang rồi nhập lại số tồn kho.',
      );
    return (await this.prisma.marketProduct.findUnique({ where: { id } }))!;
  }

  async adminToggleProductActive(id: number, isActive?: boolean) {
    const existing = await this.prisma.marketProduct.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy quà tặng với mã #${id}`);
    }

    const nextState =
      typeof isActive === 'boolean' ? isActive : !existing.isActive;

    return this.prisma.marketProduct.update({
      where: { id },
      data: { isActive: nextState },
    });
  }

  async adminDeleteProduct(id: number) {
    const existing = await this.prisma.marketProduct.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy quà tặng với mã #${id}`);
    }

    // Kiểm tra lịch sử đổi quà: nếu đã có lượt đổi thì cấm tuyệt đối xóa vĩnh viễn
    const physicalCount = await this.prisma.marketPhysicalRedemption.count({
      where: { productId: id },
    });

    if (existing.purchaseCount > 0 || physicalCount > 0) {
      throw new BadRequestException(
        'Không thể xóa vĩnh viễn quà tặng đã có lịch sử đổi quà. Vui lòng sử dụng tính năng "Ngừng hiển thị" (ẩn khỏi cửa hàng).',
      );
    }

    // Tuân thủ REWARD_CATALOG_HARD_DELETE_ALLOWED=false: Deactivate thay vì xóa cứng
    await this.prisma.marketProduct.update({
      where: { id },
      data: { isActive: false },
    });

    return {
      success: true,
      message: 'Đã ngừng hiển thị quà tặng (vật phẩm được lưu trữ an toàn)',
      productId: id,
      isActive: false,
    };
  }

  /**
   * Read-only reconciliation: compares the runtime balance
   * (UserStats.totalBanhRan) against the append-only ledger's sum
   * (SUM(BanhTransaction.amount)) for every user that has either. Never
   * mutates anything — detecting drift is a prerequisite for deciding any
   * remediation, not a repair action.
   */
  async getReconciliationReport() {
    // One snapshot for the four reads (audit R13, 2026-11-18): read apart, a
    // reward between the balances and the ledger sums showed a false drift.
    const [allStats, ledgerSums, lastTx, users] =
      await this.prisma.$transaction(
        (tx) =>
          Promise.all([
            tx.userStats.findMany({
              select: { userId: true, totalBanhRan: true },
            }),
            tx.banhTransaction.groupBy({
              by: ['userId'],
              _sum: { amount: true },
            }),
            tx.banhTransaction.groupBy({
              by: ['userId'],
              _max: { createdAt: true },
            }),
            tx.user.findMany({
              select: { id: true, profile: { select: { fullName: true } } },
            }),
          ]),
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );

    const ledgerByUser = new Map(
      ledgerSums.map((row) => [row.userId, row._sum.amount ?? 0]),
    );
    const lastTxByUser = new Map(
      lastTx.map((row) => [row.userId, row._max.createdAt]),
    );
    const nameByUser = new Map(
      users.map((u) => [u.id, u.profile?.fullName ?? `Học viên #${u.id}`]),
    );
    const userIds = new Set<number>([
      ...allStats.map((s) => s.userId),
      ...ledgerByUser.keys(),
    ]);

    const rows = Array.from(userIds).map((userId) => {
      const storedBalance =
        allStats.find((s) => s.userId === userId)?.totalBanhRan ?? 0;
      const ledgerBalance = ledgerByUser.get(userId) ?? 0;
      const delta = storedBalance - ledgerBalance;
      const status =
        delta === 0
          ? 'CONSISTENT'
          : delta > 0
            ? 'DRIFT_POSITIVE'
            : 'DRIFT_NEGATIVE';
      return {
        userId,
        displayName: nameByUser.get(userId) ?? `Học viên #${userId}`,
        storedBalance,
        ledgerBalance,
        delta,
        status,
        lastTransactionAt: lastTxByUser.get(userId) ?? null,
      };
    });

    return {
      generatedAt: new Date().toISOString(),
      totalUsers: rows.length,
      driftCount: rows.filter((r) => r.status !== 'CONSISTENT').length,
      rows,
    };
  }

  /**
   * One-time, explicitly-scoped correction — never applied to "every drifted
   * user" blindly (rule: only reconcile CONFIRMED legacy drift). The caller
   * (Admin, via a reviewed list) passes exactly which userIds to correct.
   * Never touches UserStats.totalBanhRan — only appends the compensating
   * ledger row via GamificationService.appendLegacyReconciliationEntry.
   */
  async runLegacyReconciliation(userIds: number[]) {
    const report = await this.getReconciliationReport();
    const byUserId = new Map(report.rows.map((r) => [r.userId, r]));

    const results = [] as Array<{
      userId: number;
      delta: number;
      applied: boolean;
      alreadyApplied: boolean;
      skippedReason?: string;
    }>;

    for (const userId of userIds) {
      const row = byUserId.get(userId);
      if (!row || row.delta === 0) {
        results.push({
          userId,
          delta: 0,
          applied: false,
          alreadyApplied: false,
          skippedReason: 'Không có chênh lệch tại thời điểm chạy',
        });
        continue;
      }
      const outcome =
        await this.gamificationService.appendLegacyReconciliationEntry(
          userId,
          row.delta,
          'Đối soát dữ liệu Bánh Mì từ dữ liệu khởi tạo cũ',
        );
      results.push({
        userId,
        delta: row.delta,
        applied: outcome.applied,
        alreadyApplied: outcome.alreadyApplied,
        ...(outcome.gapChanged
          ? {
              skippedReason:
                'Chênh lệch vừa thay đổi trong lúc chạy; hãy xem lại báo cáo rồi chạy lại.',
            }
          : {}),
      });
    }

    return { results };
  }

  /**
   * Tổng quan cho "Sổ Bánh Mì" — chỉ các con số suy ra thẳng từ ngữ nghĩa
   * ledger (không bịa "doanh thu"): tổng số dư đang lưu hành (UserStats),
   * tổng đã phát hành (tổng các dòng dương), tổng đã sử dụng (trị tuyệt đối
   * tổng các dòng âm).
   */
  async getLedgerSummary() {
    const [balanceSum, issuedSum, spentSum] = await Promise.all([
      this.prisma.userStats.aggregate({ _sum: { totalBanhRan: true } }),
      this.prisma.banhTransaction.aggregate({
        where: { amount: { gt: 0 } },
        _sum: { amount: true },
      }),
      this.prisma.banhTransaction.aggregate({
        where: { amount: { lt: 0 } },
        _sum: { amount: true },
      }),
    ]);
    return {
      totalCurrentBalance: balanceSum._sum.totalBanhRan ?? 0,
      totalIssued: issuedSum._sum.amount ?? 0,
      totalSpent: Math.abs(spentSum._sum.amount ?? 0),
    };
  }

  /**
   * Danh sách giao dịch Bánh Mì thật (BanhTransaction) có filter — nguồn dữ
   * liệu duy nhất cho "Sổ Bánh Mì", không phải CurrencyTransaction (sổ cũ).
   */
  async listLedgerTransactions(filters: {
    userId?: number;
    direction?: 'earning' | 'spending';
    source?: string;
    dateFrom?: string;
    dateTo?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));

    const where: any = {};
    if (filters.userId) where.userId = filters.userId;
    if (filters.source) where.source = filters.source;
    if (filters.direction === 'earning') where.amount = { gt: 0 };
    if (filters.direction === 'spending') where.amount = { lt: 0 };
    if (filters.dateFrom || filters.dateTo) {
      where.dateKey = {
        ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
        ...(filters.dateTo ? { lte: filters.dateTo } : {}),
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.banhTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: {
            select: { id: true, profile: { select: { fullName: true } } },
          },
        },
      }),
      this.prisma.banhTransaction.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /**
   * Lịch sử Bánh Mì đầy đủ của 1 học viên — luôn đọc từ BanhTransaction
   * (sổ thật), không bao giờ tính từ CurrencyTransaction (sổ cũ).
   */
  async getUserLedgerHistory(userId: number) {
    const [stats, transactions, report] = await Promise.all([
      this.prisma.userStats.findUnique({
        where: { userId },
        select: { totalBanhRan: true },
      }),
      this.prisma.banhTransaction.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      this.getReconciliationReport(),
    ]);
    const reconciliation = report.rows.find((r) => r.userId === userId) ?? {
      storedBalance: stats?.totalBanhRan ?? 0,
      ledgerBalance: 0,
      delta: 0,
      status: 'CONSISTENT',
    };

    return {
      userId,
      currentBalance: stats?.totalBanhRan ?? 0,
      reconciliation,
      transactions,
    };
  }

  async adjustCurrency(dto: AdjustCurrencyDto, adminName: string) {
    if (!Number.isInteger(dto.amount) || dto.amount === 0) {
      throw new BadRequestException(
        'Số lượng điều chỉnh phải là số nguyên khác 0',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      include: { profile: true },
    });
    if (!user) {
      throw new NotFoundException(`Không tìm thấy người dùng #${dto.userId}.`);
    }

    const studentName =
      user.profile?.fullName ||
      user.email?.split('@')[0] ||
      `Học viên #${dto.userId}`;

    // Reference cố định theo idempotencyKey do client sinh — một thao tác
    // Admin (một lần bấm) chỉ áp dụng đúng 1 lần dù bị double-click/retry.
    // Hai điều chỉnh hợp lệ khác nhau (kể cả cùng amount/reason) phải dùng
    // idempotencyKey khác nhau nên không bao giờ bị gộp nhầm.
    const reference = `admin:adjust:${dto.idempotencyKey}`;

    const { newBalance, alreadyApplied } = await this.prisma.$transaction(
      async (tx) => {
        if (dto.amount > 0) {
          const result = await this.gamificationService.awardBanh(
            dto.userId,
            dto.amount,
            'ADMIN_ADJUSTMENT',
            reference,
            { isCapped: false, metadata: { adminName, reason: dto.reason } },
            tx,
          );
          if (result.granted === 0) {
            const stats = await tx.userStats.findUnique({
              where: { userId: dto.userId },
            });
            return {
              newBalance: stats?.totalBanhRan ?? 0,
              alreadyApplied: true,
            };
          }
          return { newBalance: result.newBalance, alreadyApplied: false };
        }

        const result = await this.gamificationService.deductBanh(
          dto.userId,
          Math.abs(dto.amount),
          dto.reason,
          'ADMIN_ADJUSTMENT',
          reference,
          { metadata: { adminName, reason: dto.reason } },
          tx,
        );
        if (!result.success) {
          throw new BadRequestException(
            `Không thể trừ ${Math.abs(dto.amount)} Bánh Mì; số dư hiện tại là ${result.newBalance}`,
          );
        }
        if (result.alreadyApplied) {
          return { newBalance: result.newBalance, alreadyApplied: true };
        }
        return { newBalance: result.newBalance, alreadyApplied: false };
      },
    );

    if (alreadyApplied) {
      return {
        success: true,
        alreadyApplied: true,
        message: `Thao tác điều chỉnh này đã được áp dụng trước đó, không thực hiện lại.`,
        currentBanh: newBalance,
        studentName,
      };
    }

    // CurrencyTransaction (sổ cũ) chỉ ghi khi điều chỉnh thực sự áp dụng lần
    // đầu — tránh double-write trên retry (dọn bảng này là việc tương lai).
    // Đây là điều chỉnh Bánh Mì: không ghi PointHistory (sổ XP) và không đổi
    // XP / bảng xếp hạng.
    await this.prisma.$transaction(async (tx) => {
      await tx.currencyTransaction.create({
        data: {
          studentId: dto.userId,
          studentName,
          userId: dto.userId,
          userName: adminName,
          userRole: 'ADMIN',
          amount: dto.amount,
          reason: dto.reason,
          type: dto.amount >= 0 ? 'add' : 'subtract',
        },
      });
    });

    // Bắn sự kiện Real-time cập nhật số dư Bánh Mì ngay lập tức cho học sinh
    this.eventsGateway.sendCurrencyUpdate(dto.userId, {
      amount: dto.amount,
      newBalance,
      reason: dto.reason,
      studentName,
    });

    return {
      success: true,
      alreadyApplied: false,
      message: `Đã ${dto.amount >= 0 ? 'cộng' : 'trừ'} ${Math.abs(dto.amount)} Bánh Mì cho học viên ${studentName} thành công!`,
      currentBanh: newBalance,
      studentName,
    };
  }
}
