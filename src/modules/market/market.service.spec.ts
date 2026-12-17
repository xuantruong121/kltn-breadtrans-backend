import { Test, TestingModule } from '@nestjs/testing';
import { MarketService } from './market.service';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsGateway } from '../events/events.gateway';
import { GamificationService } from '../gamification/gamification.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';

const mockNotificationsService = {
  createNotification: jest.fn().mockResolvedValue({}),
};

const mockPrismaService = {
  marketProduct: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  userShippingProfile: {
    findUnique: jest.fn(),
  },
  profile: {
    findUnique: jest.fn(),
  },
  userStats: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    updateMany: jest.fn(),
    update: jest.fn(),
    upsert: jest.fn(),
    aggregate: jest.fn(),
  },
  leaderboard: {
    findUnique: jest.fn(),
  },
  pointHistory: {
    findMany: jest.fn(),
    create: jest.fn(),
  },
  marketOrder: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    groupBy: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  marketPhysicalRedemption: {
    create: jest.fn(),
    updateMany: jest.fn(),
    count: jest.fn(),
  },
  banhTransaction: {
    create: jest.fn(),
    groupBy: jest.fn(),
    aggregate: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
  },
  user: {
    findUnique: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
  },
  currencyTransaction: {
    create: jest.fn(),
  },
  $transaction: jest.fn(),
};

const mockEventsGateway = {
  sendCurrencyUpdate: jest.fn(),
  sendOrderReviewUpdate: jest.fn(),
};

const mockGamificationService = {
  deductBanh: jest
    .fn()
    .mockResolvedValue({ success: true, newBalance: 0, alreadyApplied: false }),
  awardBanh: jest.fn().mockResolvedValue({
    requested: 0,
    granted: 0,
    rejected: 0,
    remainingDaily: 0,
    newBalance: 0,
    isCapped: false,
  }),
  appendLegacyReconciliationEntry: jest.fn().mockResolvedValue({
    applied: false,
    alreadyApplied: false,
    balanceAfter: 0,
  }),
};

describe('MarketService', () => {
  let service: MarketService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MarketService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
        {
          provide: EventsGateway,
          useValue: mockEventsGateway,
        },
        {
          provide: GamificationService,
          useValue: mockGamificationService,
        },
        {
          provide: NotificationsService,
          useValue: mockNotificationsService,
        },
      ],
    }).compile();

    service = module.get<MarketService>(MarketService);
  });

  describe('getProducts', () => {
    it('maps fulfillmentType and requiresShippingAddress correctly', async () => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([
        {
          id: 1,
          slug: 'badge-star',
          name: 'Huy hiệu Ngôi sao',
          description: 'Huy hiệu danh dự',
          category: 'BADGE',
          rarity: 'COMMON',
          price: 10,
          imageUrl: '/images/market/badge-star.svg',
          stock: 100,
          purchaseCount: 5,
          isActive: true,
          fulfillmentType: 'DIGITAL',
        },
        {
          id: 2,
          slug: 'gift-notebook',
          name: 'Sổ tay BreadTrans',
          description: 'Sổ tay từ vựng gửi tận nhà',
          category: 'PHYSICAL',
          rarity: 'RARE',
          price: 50,
          imageUrl: '/images/market/gift-notebook.svg',
          stock: 20,
          purchaseCount: 2,
          isActive: true,
          fulfillmentType: 'PHYSICAL',
        },
      ]);

      const products = await service.getProducts();

      expect(products).toHaveLength(2);
      expect(products[0].fulfillmentType).toBe('DIGITAL');
      expect(products[0].requiresShippingAddress).toBe(false);

      expect(products[1].fulfillmentType).toBe('PHYSICAL');
      expect(products[1].requiresShippingAddress).toBe(true);
    });
  });

  describe('createOrder - shop badges grant a real badge', () => {
    const star = {
      id: 1,
      slug: 'badge-star',
      name: 'Huy hiệu Ngôi Sao',
      price: 300,
      stock: 100,
      isActive: true,
      fulfillmentType: 'DIGITAL',
      category: 'BADGE',
    };
    const txWith = (existingBadge: { id: number } | null) => ({
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
      marketOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest
          .fn()
          .mockResolvedValue({ id: 71, status: 'approved', totalBanh: 300 }),
      },
      marketProduct: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      userStats: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 1000 }),
        update: jest.fn(),
      },
      banhTransaction: { create: jest.fn().mockResolvedValue({ id: 1 }) },
      marketPhysicalRedemption: { create: jest.fn() },
      notification: { create: jest.fn() },
      badge: {
        findFirst: jest.fn().mockResolvedValue(existingBadge),
        create: jest.fn().mockResolvedValue({ id: 99 }),
      },
      userBadge: { createMany: jest.fn() },
    });

    beforeEach(() => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([star]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Badge Learner',
      });
      (mockGamificationService as any).awardBadgeIfEarned = jest
        .fn()
        .mockResolvedValue(true);
    });

    it('creates the Ngôi Sao badge on first sale and grants it in the order transaction', async () => {
      const tx = txWith(null);
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );
      await service.createOrder(
        3,
        { items: [{ id: 'badge-star', quantity: 1 }] },
        'star-1',
      );
      expect(tx.badge.create.mock.calls[0][0].data).toMatchObject({
        name: 'Ngôi Sao',
      });
      expect(
        (mockGamificationService as any).awardBadgeIfEarned,
      ).toHaveBeenCalledWith(3, 'Ngôi Sao', { tx });
    });

    it('reuses an existing badge row', async () => {
      const tx = txWith({ id: 12 });
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );
      await service.createOrder(
        3,
        { items: [{ id: 'badge-star', quantity: 1 }] },
        'star-2',
      );
      expect(tx.badge.create).not.toHaveBeenCalled();
      expect(
        (mockGamificationService as any).awardBadgeIfEarned,
      ).toHaveBeenCalled();
    });
  });

  describe('createOrder - Pet Bun is bought once', () => {
    const petBun = {
      id: 4,
      slug: 'pet-bun',
      name: 'Pet Bun đồng hành',
      price: 500,
      stock: 100,
      isActive: true,
      fulfillmentType: 'DIGITAL',
      category: 'BOOST',
    };
    const txWithOrders = (owning: Array<{ items: unknown }>) => ({
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn(),
      marketOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue(owning),
        create: jest
          .fn()
          .mockResolvedValue({ id: 61, status: 'approved', totalBanh: 500 }),
      },
      marketProduct: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      userStats: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 1000 }),
        update: jest.fn(),
      },
      banhTransaction: { create: jest.fn().mockResolvedValue({ id: 1 }) },
      marketPhysicalRedemption: { create: jest.fn() },
      notification: { create: jest.fn() },
    });

    beforeEach(() => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([petBun]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Bun Learner',
      });
    });

    it('refuses a second Pet Bun before any stock or Bánh Mì moves', async () => {
      const tx = txWithOrders([{ items: [{ slug: 'pet-bun', quantity: 1 }] }]);
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );
      mockGamificationService.deductBanh.mockClear();

      await expect(
        service.createOrder(
          3,
          { items: [{ id: 'pet-bun', quantity: 1 }] },
          'bun-2',
        ),
      ).rejects.toThrow(/đã sở hữu thú ảo Bun/);
      expect(tx.marketProduct.updateMany).not.toHaveBeenCalled();
      expect(mockGamificationService.deductBanh).not.toHaveBeenCalled();
      expect(tx.marketOrder.create).not.toHaveBeenCalled();
    });

    it('refuses two Pet Bun in one order', async () => {
      const tx = txWithOrders([]);
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );
      mockGamificationService.deductBanh.mockClear();

      await expect(
        service.createOrder(
          3,
          { items: [{ id: 'pet-bun', quantity: 2 }] },
          'bun-x2',
        ),
      ).rejects.toThrow(/chỉ cần đổi một lần/);
      expect(mockGamificationService.deductBanh).not.toHaveBeenCalled();
    });

    it('the first Pet Bun goes through, under a per-learner lock', async () => {
      const tx = txWithOrders([
        { items: [{ slug: 'streak-freeze', quantity: 1 }] },
      ]);
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );
      mockGamificationService.deductBanh.mockClear();

      const result = await service.createOrder(
        3,
        { items: [{ id: 'pet-bun', quantity: 1 }] },
        'bun-1',
      );
      expect(result.success).toBe(true);
      expect(mockGamificationService.deductBanh).toHaveBeenCalled();
      const locks = tx.$executeRaw.mock.calls.map((call: unknown[]) =>
        call.slice(1).join(','),
      );
      expect(locks.some((args: string) => args.includes('pet_bun:3'))).toBe(
        true,
      );
    });
  });

  describe('createOrder - 7-day Plus card', () => {
    const plusCard = {
      id: 10,
      slug: 'plus-7d',
      name: 'Thẻ 7 ngày Plus',
      price: 2000,
      stock: 100,
      isActive: true,
      fulfillmentType: 'DIGITAL',
      category: 'BOOST',
    };
    const txFor = (plusVersion: { id: number } | null) => ({
      $executeRaw: jest.fn(),
      // The learner's row lock (audit R3): taken before deductBanh.
      $queryRaw: jest.fn().mockResolvedValue([{ id: 7 }]),
      marketOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockResolvedValue({ id: 51, status: 'approved', totalBanh: 4000 }),
      },
      marketProduct: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      userStats: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 500 }),
        update: jest.fn(),
      },
      banhTransaction: { create: jest.fn().mockResolvedValue({ id: 1 }) },
      marketPhysicalRedemption: { create: jest.fn() },
      subscription: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 77 }),
      },
      planVersion: { findFirst: jest.fn().mockResolvedValue(plusVersion) },
      subscriptionEvent: { create: jest.fn() },
      notification: { create: jest.fn() },
    });

    beforeEach(() => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([plusCard]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Plus Learner',
      });
    });

    it('two cards with no paid plan start 14 days of Plus from the shop', async () => {
      const tx = txFor({ id: 5 });
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );

      const result = await service.createOrder(
        3,
        { items: [{ id: 'plus-7d', quantity: 2 }] },
        'plus-key',
      );

      expect(result.success).toBe(true);
      // User row locked before the Bánh Mì debit (UserStats), the order a
      // purchase confirmation uses (audit R3).
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        mockGamificationService.deductBanh.mock.invocationCallOrder[0],
      );
      const created = tx.subscription.create.mock.calls[0][0].data;
      expect(created).toMatchObject({
        userId: 3,
        planVersionId: 5,
        source: 'MARKET',
        status: 'ACTIVE',
      });
      expect(created.endsAt.getTime() - created.startsAt.getTime()).toBe(
        14 * 24 * 60 * 60 * 1000,
      );
      // A running trial ends when the Plus days start.
      expect(tx.subscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 3, source: 'TRIAL' }),
        }),
      );
      expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subscriptionId: 77,
          type: 'MARKET_REWARD',
          metadata: expect.objectContaining({
            checkoutKey: 'plus-key',
            quantity: 2,
            placement: 'GRANT',
          }),
        }),
      });
      expect(tx.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 3,
          title: 'Bạn được thêm 14 ngày học',
        }),
      });
    });

    it('a card taken during a trial says the rest of the trial is kept', async () => {
      const tx = txFor({ id: 5 });
      tx.subscription.findMany.mockResolvedValue([
        {
          id: 9,
          endsAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
          source: 'TRIAL',
        },
      ] as never);
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );

      await service.createOrder(
        3,
        { items: [{ id: 'plus-7d', quantity: 1 }] },
        'plus-trial-key',
      );

      expect(tx.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          body: 'Bạn được dùng Plus 7 ngày, cộng với thời gian dùng thử còn lại.',
        }),
      });
    });

    it('refuses inside the transaction when no Plus version is published, so no Bread is kept', async () => {
      const tx = txFor(null);
      mockPrismaService.$transaction.mockImplementation(
        (callback: (client: unknown) => Promise<unknown>) => callback(tx),
      );

      await expect(
        service.createOrder(3, { items: [{ id: 'plus-7d', quantity: 1 }] }),
      ).rejects.toThrow('Gói Plus đang tạm ngừng');
      expect(tx.subscription.create).not.toHaveBeenCalled();
      expect(tx.subscription.updateMany).not.toHaveBeenCalled();
      expect(tx.marketOrder.create).not.toHaveBeenCalled();
    });
  });

  describe('createOrder - Physical reward fulfillment gate', () => {
    const mockDigitalProduct = {
      id: 1,
      slug: 'streak-freeze',
      name: 'Khiên chuỗi',
      price: 20,
      stock: 50,
      isActive: true,
      fulfillmentType: 'DIGITAL',
      category: 'ITEM',
    };

    const mockPhysicalProduct = {
      id: 2,
      slug: 'gift-bottle',
      name: 'Bình giữ nhiệt BreadTrans',
      price: 100,
      stock: 10,
      isActive: true,
      fulfillmentType: 'PHYSICAL',
      category: 'PHYSICAL',
    };

    it('allows digital item redemption without any shipping profile', async () => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([
        mockDigitalProduct,
      ]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Digital Learner',
      });

      mockPrismaService.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) => {
          const tx = {
            $executeRaw: jest.fn(),
            marketOrder: {
              findUnique: jest.fn().mockResolvedValue(null),
              create: jest.fn().mockResolvedValue({
                id: 99,
                status: 'approved',
                totalBanh: 20,
              }),
            },
            marketProduct: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            userStats: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 80 }),
              update: jest.fn(),
            },
            banhTransaction: {
              create: jest.fn().mockResolvedValue({ id: 1 }),
            },
            marketPhysicalRedemption: {
              create: jest.fn(),
            },
          };
          return await callback(tx);
        },
      );

      const result = await service.createOrder(1, {
        items: [{ id: 'streak-freeze', quantity: 1 }],
      });

      expect(result.success).toBe(true);
      expect(result.status).toBe('approved');
      // No userShippingProfile query required for digital items
      expect(
        mockPrismaService.userShippingProfile.findUnique,
      ).not.toHaveBeenCalled();
    });

    it('a gift repriced or taken off sale after the catalog read is refused and charges nothing (audit R12)', async () => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([
        mockDigitalProduct,
      ]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Digital Learner',
      });
      const stock = jest.fn().mockResolvedValue({ count: 0 });
      mockPrismaService.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            $executeRaw: jest.fn(),
            marketOrder: { findUnique: jest.fn().mockResolvedValue(null) },
            marketProduct: { updateMany: stock },
          }),
      );

      await expect(
        service.createOrder(1, {
          items: [{ id: 'streak-freeze', quantity: 1 }],
        }),
      ).rejects.toThrow('đổi giá');
      expect(stock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1, stock: { gte: 1 }, isActive: true, price: 20 },
        }),
      );
      expect(mockGamificationService.deductBanh).not.toHaveBeenCalled();
    });

    it('blocks physical item redemption when user has no shipping profile, with 0 balance deduction', async () => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([
        mockPhysicalProduct,
      ]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Learner Without Address',
      });
      mockPrismaService.userShippingProfile.findUnique.mockResolvedValue(null);

      await expect(
        service.createOrder(2, {
          items: [{ id: 'gift-bottle', quantity: 1 }],
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      // Verify transaction was never entered -> zero balance deduction, zero order created
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(mockPrismaService.userStats.updateMany).not.toHaveBeenCalled();
    });

    it('blocks physical item redemption when shipping profile is incomplete (missing phone)', async () => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([
        mockPhysicalProduct,
      ]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Learner QA',
      });
      mockPrismaService.userShippingProfile.findUnique.mockResolvedValue({
        recipientName: 'Nguyễn Văn QA',
        phone: '', // missing
        provinceCode: '79',
        wardCode: '26734',
        addressLine: '12 Nguyễn Văn Bảo',
      });

      try {
        await service.createOrder(2, {
          items: [{ id: 'gift-bottle', quantity: 1 }],
        });
        fail('Expected UnprocessableEntityException');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(UnprocessableEntityException);
        const exception = err as UnprocessableEntityException;
        const response = exception.getResponse() as {
          code: string;
          missingFields: string[];
        };
        expect(response.code).toBe('SHIPPING_PROFILE_REQUIRED');
        expect(response.missingFields).toContain('phone');
      }

      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it('creates order and snapshots shipping information immutably when shipping profile is complete', async () => {
      mockPrismaService.marketProduct.findMany.mockResolvedValue([
        mockPhysicalProduct,
      ]);
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(null);
      mockPrismaService.profile.findUnique.mockResolvedValue({
        fullName: 'Learner QA',
      });

      const mockShipping = {
        id: 5,
        userId: 2,
        recipientName: 'Nguyễn Văn QA',
        phone: '+84987654321',
        countryCode: 'VN',
        provinceCode: '79',
        provinceName: 'Thành phố Hồ Chí Minh',
        wardCode: '26734',
        wardName: 'Phường 1',
        addressLine: '12 Nguyễn Văn Bảo',
      };
      mockPrismaService.userShippingProfile.findUnique.mockResolvedValue(
        mockShipping,
      );

      let createdRedemption: Record<string, unknown> | null = null;

      mockPrismaService.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) => {
          const tx = {
            $executeRaw: jest.fn(),
            marketOrder: {
              findUnique: jest.fn().mockResolvedValue(null),
              create: jest.fn().mockResolvedValue({
                id: 101,
                status: 'pending',
                totalBanh: 100,
              }),
            },
            marketProduct: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            userStats: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 150 }),
              update: jest.fn(),
            },
            banhTransaction: {
              create: jest.fn().mockResolvedValue({ id: 10 }),
            },
            userShippingProfile: {
              findUnique: jest.fn().mockResolvedValue(mockShipping),
            },
            marketPhysicalRedemption: {
              create: jest
                .fn()
                .mockImplementation(
                  ({ data }: { data: Record<string, unknown> }) => {
                    createdRedemption = data;
                    return { id: 1, ...data };
                  },
                ),
            },
          };
          return await callback(tx);
        },
      );

      const result = await service.createOrder(2, {
        items: [{ id: 'gift-bottle', quantity: 1 }],
      });

      expect(result.success).toBe(true);
      expect(result.status).toBe('pending');
      expect(createdRedemption).toBeDefined();
      const redemption = createdRedemption as Record<string, unknown> | null;
      if (!redemption) {
        throw new Error('Expected a physical redemption to be created');
      }
      expect(redemption.recipientName).toBe('Nguyễn Văn QA');
      expect(redemption.phone).toBe('+84987654321');
      expect(redemption.provinceCode).toBe('79');
      expect(redemption.provinceName).toBe('Thành phố Hồ Chí Minh');
      expect(redemption.wardCode).toBe('26734');
      expect(redemption.wardName).toBe('Phường 1');
      expect(redemption.addressLine).toBe('12 Nguyễn Văn Bảo');
      expect(redemption.formattedAddress).toBe(
        '12 Nguyễn Văn Bảo, Phường 1, Thành phố Hồ Chí Minh, Việt Nam',
      );
      expect(redemption.status).toBe('PENDING');
    });
  });

  describe('reviewOrder — approve races a reject (audit R1, 2026-11-18)', () => {
    const pendingOrder = {
      id: 51,
      userId: 7,
      status: 'pending',
      totalBanh: 100,
      items: [{ productId: 1, quantity: 1 }],
      studentName: 'Học viên',
    };

    it('approves only a still-pending order: a reject that committed first wins and nothing is written', async () => {
      // Both admins read "pending"; the reject commits first.
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(pendingOrder);
      const tx: any = {
        marketOrder: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          update: jest.fn(),
          findUnique: jest.fn(),
        },
        marketPhysicalRedemption: { updateMany: jest.fn() },
      };
      mockPrismaService.$transaction.mockImplementation((cb: any) => cb(tx));

      await expect(
        service.reviewOrder(51, 'approved', 'admin@x.com'),
      ).rejects.toThrow('đã được xử lý');
      expect(tx.marketOrder.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 51, status: 'pending' } }),
      );
      expect(tx.marketPhysicalRedemption.updateMany).not.toHaveBeenCalled();
      expect(mockPrismaService.marketOrder.update).not.toHaveBeenCalled();
    });

    it('a pending order is approved and its physical redemption moves on, in one transaction', async () => {
      mockPrismaService.marketOrder.findUnique.mockResolvedValue(pendingOrder);
      const tx: any = {
        marketOrder: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest
            .fn()
            .mockResolvedValue({ ...pendingOrder, status: 'approved' }),
        },
        marketPhysicalRedemption: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };
      mockPrismaService.$transaction.mockImplementation((cb: any) => cb(tx));

      const result = await service.reviewOrder(51, 'approved', 'admin@x.com');

      expect(result).toMatchObject({ status: 'approved' });
      expect(tx.marketPhysicalRedemption.updateMany).toHaveBeenCalledWith({
        where: { orderId: 51, status: 'PENDING' },
        data: { status: 'PROCESSING' },
      });
    });
  });

  describe('markFulfillmentFailed — approved-order refund, double-apply blocked', () => {
    const approvedOrder = {
      id: 42,
      userId: 7,
      status: 'approved',
      totalBanh: 80,
      items: [{ productId: 1, quantity: 1 }],
      studentName: 'Học viên',
    };

    it('rejects an order that is still pending (wrong state for this action)', async () => {
      mockPrismaService.marketOrder.findUnique.mockResolvedValue({
        ...approvedOrder,
        status: 'pending',
      });

      await expect(
        service.markFulfillmentFailed(42, 'Hàng bị thất lạc', 'admin@x.com'),
      ).rejects.toThrow();
    });

    it('refunds Bread via awardBanh, restores stock, cancels physical redemption, and is CAS-guarded against double apply', async () => {
      mockPrismaService.marketOrder.findUnique
        .mockResolvedValueOnce(approvedOrder) // initial state check
        .mockResolvedValueOnce({ ...approvedOrder, status: 'refunded' }); // post-tx re-read

      mockGamificationService.awardBanh.mockResolvedValueOnce({
        requested: 80,
        granted: 80,
        rejected: 0,
        remainingDaily: 150,
        newBalance: 180,
        isCapped: false,
      });

      const tx: any = {
        marketOrder: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest
            .fn()
            .mockResolvedValue({ ...approvedOrder, status: 'refunded' }),
        },
        marketProduct: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        marketPhysicalRedemption: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      };
      mockPrismaService.$transaction.mockImplementation((cb: any) => cb(tx));

      const result = await service.markFulfillmentFailed(
        42,
        'Hàng bị thất lạc',
        'admin@x.com',
      );

      expect(mockGamificationService.awardBanh).toHaveBeenCalledWith(
        7,
        80,
        'MARKET_REFUND',
        'market:order:42:fulfillment-failed',
        expect.objectContaining({ isCapped: false }),
        tx,
      );
      expect(tx.marketOrder.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 42, status: 'approved' },
          data: expect.objectContaining({ status: 'refunded' }),
        }),
      );
      expect(result?.status).toBe('refunded');
    });

    it('refund is idempotent — a second call after the status has already moved is rejected by the CAS, never double-refunding', async () => {
      // After the first successful call the order is 'refunded', so a retry's
      // initial state check already fails the 'approved'/'completed' guard.
      mockPrismaService.marketOrder.findUnique.mockResolvedValue({
        ...approvedOrder,
        status: 'refunded',
      });

      await expect(
        service.markFulfillmentFailed(42, 'Hàng bị thất lạc', 'admin@x.com'),
      ).rejects.toThrow();
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('markDelivered — approved order closes as completed', () => {
    const approvedOrder = {
      id: 43,
      userId: 7,
      status: 'approved',
      totalBanh: 80,
      items: [{ productId: 1, quantity: 1 }],
      studentName: 'Học viên',
    };

    it.each(['pending', 'rejected', 'refunded', 'completed'])(
      'refuses an order that is %s',
      async (status) => {
        mockPrismaService.marketOrder.findUnique.mockResolvedValue({
          ...approvedOrder,
          status,
        });
        mockPrismaService.$transaction.mockClear();

        await expect(
          service.markDelivered(43, 'admin@x.com'),
        ).rejects.toThrow();
        expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      },
    );

    it('sets completed with a CAS on approved and marks the shipment delivered, without touching Bánh Mì or stock', async () => {
      mockPrismaService.marketOrder.findUnique.mockResolvedValueOnce(
        approvedOrder,
      );
      const tx: any = {
        marketOrder: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUnique: jest
            .fn()
            .mockResolvedValue({ ...approvedOrder, status: 'completed' }),
        },
        marketProduct: { updateMany: jest.fn() },
        marketPhysicalRedemption: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      };
      mockPrismaService.$transaction.mockImplementation((cb: any) => cb(tx));
      mockGamificationService.awardBanh.mockClear();

      const result = await service.markDelivered(43, 'admin@x.com');

      expect(tx.marketOrder.updateMany).toHaveBeenCalledWith({
        where: { id: 43, status: 'approved' },
        data: { status: 'completed' },
      });
      expect(tx.marketPhysicalRedemption.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'DELIVERED' } }),
      );
      expect(mockGamificationService.awardBanh).not.toHaveBeenCalled();
      expect(tx.marketProduct.updateMany).not.toHaveBeenCalled();
      expect(result.status).toBe('completed');
    });

    it('a lost race (CAS count 0) is a conflict, not a second write', async () => {
      mockPrismaService.marketOrder.findUnique.mockResolvedValueOnce(
        approvedOrder,
      );
      const tx: any = {
        marketOrder: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          findUnique: jest.fn(),
        },
        marketPhysicalRedemption: { updateMany: jest.fn() },
      };
      mockPrismaService.$transaction.mockImplementation((cb: any) => cb(tx));

      await expect(service.markDelivered(43, 'admin@x.com')).rejects.toThrow(
        'đã được xử lý',
      );
      expect(tx.marketPhysicalRedemption.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('adjustCurrency — idempotent Admin adjustment', () => {
    const dto = {
      userId: 9,
      amount: 100,
      reason: 'Thưởng học viên xuất sắc',
      idempotencyKey: 'op-123',
    };
    let adjustTx: {
      userStats: { findUnique: jest.Mock };
      pointHistory: { create: jest.Mock };
      currencyTransaction: { create: jest.Mock };
    };

    beforeEach(() => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 9,
        email: 'u9@x.com',
        profile: { fullName: 'Học viên 9' },
      });
      adjustTx = {
        userStats: {
          findUnique: jest.fn().mockResolvedValue({ totalBanhRan: 100 }),
        },
        pointHistory: { create: jest.fn() },
        currencyTransaction: { create: jest.fn() },
      };
      mockPrismaService.$transaction.mockImplementation((cb: any) =>
        cb(adjustTx),
      );
    });

    it('applies once, using a reference derived from the client idempotencyKey', async () => {
      mockGamificationService.awardBanh.mockResolvedValueOnce({
        requested: 100,
        granted: 100,
        rejected: 0,
        remainingDaily: 150,
        newBalance: 100,
        isCapped: false,
      });

      const result = await service.adjustCurrency(dto, 'admin@x.com');

      expect(mockGamificationService.awardBanh).toHaveBeenCalledWith(
        9,
        100,
        'ADMIN_ADJUSTMENT',
        'admin:adjust:op-123',
        expect.anything(),
        expect.anything(),
      );
      expect(result.success).toBe(true);
      expect(result.alreadyApplied).toBe(false);
      // A Bread adjustment never writes the XP log.
      expect(adjustTx.pointHistory.create).not.toHaveBeenCalled();
      expect(adjustTx.currencyTransaction.create).toHaveBeenCalled();
    });

    it('a retry with the SAME idempotencyKey changes the balance only once (no duplicate ledger/legacy writes)', async () => {
      // granted: 0 signals the (userId, source, reference) pre-check in
      // awardBanh already found this exact operation applied.
      mockGamificationService.awardBanh.mockResolvedValueOnce({
        requested: 100,
        granted: 0,
        rejected: 100,
        remainingDaily: 150,
        newBalance: 100,
        isCapped: false,
      });

      const result = await service.adjustCurrency(dto, 'admin@x.com');

      expect(result.alreadyApplied).toBe(true);
      expect(adjustTx.pointHistory.create).not.toHaveBeenCalled();
      expect(adjustTx.currencyTransaction.create).not.toHaveBeenCalled();
    });

    it('a DIFFERENT idempotencyKey for an otherwise-identical adjustment is applied as a new, legitimate operation', async () => {
      mockGamificationService.awardBanh.mockResolvedValueOnce({
        requested: 100,
        granted: 100,
        rejected: 0,
        remainingDaily: 150,
        newBalance: 200,
        isCapped: false,
      });

      const result = await service.adjustCurrency(
        { ...dto, idempotencyKey: 'op-456' },
        'admin@x.com',
      );

      expect(mockGamificationService.awardBanh).toHaveBeenCalledWith(
        9,
        100,
        'ADMIN_ADJUSTMENT',
        'admin:adjust:op-456',
        expect.anything(),
        expect.anything(),
      );
      expect(result.alreadyApplied).toBe(false);
    });
  });

  describe('getReconciliationReport — read-only drift detection', () => {
    // One REPEATABLE READ snapshot for the four reads (audit R13).
    beforeEach(() =>
      mockPrismaService.$transaction.mockImplementation((run: any) =>
        run(mockPrismaService),
      ),
    );

    it('classifies CONSISTENT / DRIFT_POSITIVE / DRIFT_NEGATIVE without mutating anything', async () => {
      mockPrismaService.userStats.findMany.mockResolvedValue([
        { userId: 1, totalBanhRan: 100 }, // consistent
        { userId: 2, totalBanhRan: 150 }, // stored > ledger (seed-style drift)
        { userId: 3, totalBanhRan: 10 }, // stored < ledger
      ]);
      mockPrismaService.banhTransaction.groupBy.mockImplementation(
        ({ _sum }: any) => {
          if (_sum) {
            return Promise.resolve([
              { userId: 1, _sum: { amount: 100 } },
              { userId: 2, _sum: { amount: 40 } },
              { userId: 3, _sum: { amount: 60 } },
            ]);
          }
          return Promise.resolve([]); // _max createdAt — not asserted here
        },
      );

      const report = await service.getReconciliationReport();
      expect(mockPrismaService.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { isolationLevel: 'RepeatableRead' },
      );

      expect(report.totalUsers).toBe(3);
      expect(report.driftCount).toBe(2);
      expect(report.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: 1,
            delta: 0,
            status: 'CONSISTENT',
          }),
          expect.objectContaining({
            userId: 2,
            delta: 110,
            status: 'DRIFT_POSITIVE',
          }),
          expect.objectContaining({
            userId: 3,
            delta: -50,
            status: 'DRIFT_NEGATIVE',
          }),
        ]),
      );
      // Read-only: no write methods on prisma were touched by this call.
      expect(mockPrismaService.userStats.update).not.toHaveBeenCalled();
      expect(mockPrismaService.userStats.upsert).not.toHaveBeenCalled();
      expect(mockPrismaService.banhTransaction.create).not.toHaveBeenCalled();
    });
  });

  describe('runLegacyReconciliation — explicitly-scoped, idempotent one-time correction', () => {
    beforeEach(() =>
      mockPrismaService.$transaction.mockImplementation((run: any) =>
        run(mockPrismaService),
      ),
    );

    beforeEach(() => {
      mockPrismaService.userStats.findMany.mockResolvedValue([
        { userId: 2, totalBanhRan: 101 },
        { userId: 9, totalBanhRan: 50 }, // consistent — no correction expected
      ]);
      mockPrismaService.banhTransaction.groupBy.mockImplementation(
        ({ _sum }: any) =>
          _sum
            ? Promise.resolve([
                { userId: 2, _sum: { amount: 66 } }, // delta +35
                { userId: 9, _sum: { amount: 50 } }, // delta 0
              ])
            : Promise.resolve([]),
      );
      mockPrismaService.user.findMany.mockResolvedValue([]);
    });

    it('only corrects the userIds explicitly passed in, never "all current drift"', async () => {
      mockGamificationService.appendLegacyReconciliationEntry = jest
        .fn()
        .mockResolvedValue({
          applied: true,
          alreadyApplied: false,
          balanceAfter: 101,
        });

      const result = await service.runLegacyReconciliation([2]);

      expect(
        mockGamificationService.appendLegacyReconciliationEntry,
      ).toHaveBeenCalledWith(2, 35, expect.any(String));
      expect(result.results).toEqual([
        expect.objectContaining({ userId: 2, delta: 35, applied: true }),
      ]);
    });

    it('skips a userId with zero delta instead of forcing a no-op correction', async () => {
      mockGamificationService.appendLegacyReconciliationEntry = jest.fn();

      const result = await service.runLegacyReconciliation([9]);

      expect(
        mockGamificationService.appendLegacyReconciliationEntry,
      ).not.toHaveBeenCalled();
      expect(result.results[0]).toEqual(
        expect.objectContaining({ userId: 9, delta: 0, applied: false }),
      );
    });

    it('a second run for the same userId is idempotent (delegates to appendLegacyReconciliationEntry, which guards it)', async () => {
      mockGamificationService.appendLegacyReconciliationEntry = jest
        .fn()
        .mockResolvedValue({
          applied: false,
          alreadyApplied: true,
          balanceAfter: 101,
        });

      const result = await service.runLegacyReconciliation([2]);

      expect(result.results[0]).toEqual(
        expect.objectContaining({
          userId: 2,
          applied: false,
          alreadyApplied: true,
        }),
      );
    });
  });

  describe('getLedgerSummary — truthful ledger-derived totals', () => {
    it('sums current balances, issued (positive) and spent (|negative|) separately', async () => {
      mockPrismaService.userStats.aggregate.mockResolvedValue({
        _sum: { totalBanhRan: 500 },
      });
      mockPrismaService.banhTransaction.aggregate
        .mockResolvedValueOnce({ _sum: { amount: 800 } }) // issued
        .mockResolvedValueOnce({ _sum: { amount: -300 } }); // spent

      const summary = await service.getLedgerSummary();

      expect(summary).toEqual({
        totalCurrentBalance: 500,
        totalIssued: 800,
        totalSpent: 300,
      });
    });
  });

  describe('listLedgerTransactions — filtered ledger list', () => {
    it('applies direction/source/date filters and paginates', async () => {
      mockPrismaService.banhTransaction.findMany.mockResolvedValue([
        { id: 1, userId: 2, amount: -50, source: 'MARKET_PURCHASE' },
      ]);
      mockPrismaService.banhTransaction.count.mockResolvedValue(1);

      const result = await service.listLedgerTransactions({
        userId: 2,
        direction: 'spending',
        source: 'MARKET_PURCHASE',
        dateFrom: '2026-09-01',
        dateTo: '2026-09-30',
        page: 1,
        limit: 10,
      });

      expect(mockPrismaService.banhTransaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 2,
            source: 'MARKET_PURCHASE',
            amount: { lt: 0 },
            dateKey: { gte: '2026-09-01', lte: '2026-09-30' },
          }),
        }),
      );
      expect(result.total).toBe(1);
      expect(result.data).toHaveLength(1);
    });
  });

  describe('getUserLedgerHistory — per-learner ledger, never CurrencyTransaction', () => {
    beforeEach(() =>
      mockPrismaService.$transaction.mockImplementation((run: any) =>
        run(mockPrismaService),
      ),
    );
    it('returns current balance, reconciliation status and BanhTransaction history', async () => {
      mockPrismaService.userStats.findUnique.mockResolvedValue({
        totalBanhRan: 101,
      });
      mockPrismaService.banhTransaction.findMany.mockResolvedValue([
        { id: 1, userId: 2, amount: 20, source: 'VOCAB_MASTERY' },
      ]);
      mockPrismaService.userStats.findMany.mockResolvedValue([
        { userId: 2, totalBanhRan: 101 },
      ]);
      mockPrismaService.banhTransaction.groupBy.mockImplementation(
        ({ _sum }: any) =>
          _sum
            ? Promise.resolve([{ userId: 2, _sum: { amount: 66 } }])
            : Promise.resolve([]),
      );
      mockPrismaService.user.findMany.mockResolvedValue([]);

      const history = await service.getUserLedgerHistory(2);

      expect(history.currentBalance).toBe(101);
      expect(history.reconciliation).toEqual(
        expect.objectContaining({
          userId: 2,
          delta: 35,
          status: 'DRIFT_POSITIVE',
        }),
      );
      expect(history.transactions).toHaveLength(1);
      // Must never read the legacy CurrencyTransaction table.
      expect(
        mockPrismaService.currencyTransaction.create,
      ).not.toHaveBeenCalled();
    });
  });

  describe('Admin Catalog Management', () => {
    describe('adminGetProducts', () => {
      it('returns paginated products with search and category filters', async () => {
        mockPrismaService.marketProduct.count.mockResolvedValue(1);
        mockPrismaService.marketProduct.findMany.mockResolvedValue([
          {
            id: 1,
            name: 'Gấu bông Bánh Mì',
            slug: 'gau-bong-banh-mi',
            price: 500,
            stock: 10,
            isActive: true,
          },
        ]);

        const result = await service.adminGetProducts({
          search: 'gấu',
          isActive: 'true',
          page: 1,
          limit: 10,
        });

        expect(result.data).toHaveLength(1);
        expect(result.data[0].available).toBe(true);
        expect(result.meta.total).toBe(1);
      });

      it('pages 20 at a time by default and reports unfiltered totals for the summary card', async () => {
        mockPrismaService.marketProduct.count
          .mockResolvedValueOnce(45) // filtered total
          .mockResolvedValueOnce(45) // whole catalog
          .mockResolvedValueOnce(40); // whole catalog, active
        mockPrismaService.marketProduct.findMany.mockResolvedValue([]);

        const result = await service.adminGetProducts({ page: 3 });

        expect(mockPrismaService.marketProduct.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ skip: 40, take: 20 }),
        );
        expect(result.meta).toEqual({
          total: 45,
          page: 3,
          limit: 20,
          totalPages: 3,
          catalogTotal: 45,
          catalogActive: 40,
        });
      });
    });

    describe('getAllOrders — paginated', () => {
      beforeEach(() => {
        mockPrismaService.marketOrder.count.mockReset();
        mockPrismaService.marketOrder.findMany.mockReset();
        mockPrismaService.marketOrder.groupBy.mockReset();
      });

      it('takes 20 per page, newest first with id as tie-break, and counts every status', async () => {
        mockPrismaService.marketOrder.count.mockResolvedValue(47);
        mockPrismaService.marketOrder.findMany.mockResolvedValue([
          { id: 9, status: 'pending', bankSnapshot: null },
        ]);
        mockPrismaService.marketOrder.groupBy.mockResolvedValue([
          { status: 'pending', _count: { _all: 3 } },
          { status: 'approved', _count: { _all: 40 } },
          { status: 'rejected', _count: { _all: 4 } },
        ]);

        const result = await service.getAllOrders({ page: 2 });

        expect(mockPrismaService.marketOrder.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            skip: 20,
            take: 20,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
        );
        expect(result.data).toHaveLength(1);
        expect(result.meta).toEqual({
          total: 47,
          page: 2,
          limit: 20,
          totalPages: 3,
          counts: {
            all: 47,
            pending: 3,
            approved: 40,
            completed: 0,
            rejected: 4,
            refunded: 0,
          },
        });
        // The counts are over every order, not over the filter.
        expect(mockPrismaService.marketOrder.groupBy).toHaveBeenCalledWith(
          expect.not.objectContaining({ where: expect.anything() }),
        );
      });

      it('applies the status filter to the page and the total but not to the counts', async () => {
        mockPrismaService.marketOrder.count.mockResolvedValue(3);
        mockPrismaService.marketOrder.findMany.mockResolvedValue([]);
        mockPrismaService.marketOrder.groupBy.mockResolvedValue([
          { status: 'pending', _count: { _all: 3 } },
          { status: 'approved', _count: { _all: 40 } },
        ]);

        const result = await service.getAllOrders({ status: 'pending' });

        expect(mockPrismaService.marketOrder.count).toHaveBeenCalledWith({
          where: { status: 'pending' },
        });
        expect(result.meta.total).toBe(3);
        expect(result.meta.counts.all).toBe(43);
      });

      it('clamps a hostile page and limit', async () => {
        mockPrismaService.marketOrder.count.mockResolvedValue(0);
        mockPrismaService.marketOrder.findMany.mockResolvedValue([]);
        mockPrismaService.marketOrder.groupBy.mockResolvedValue([]);

        const result = await service.getAllOrders({ page: -4, limit: 100000 });

        expect(mockPrismaService.marketOrder.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ skip: 0, take: 100 }),
        );
        expect(result.meta.totalPages).toBe(1);
      });
    });

    describe('adminGetProductById', () => {
      it('returns product with history check', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          name: 'Gấu bông',
          purchaseCount: 3,
        });
        mockPrismaService.marketPhysicalRedemption.count.mockResolvedValue(3);

        const result = await service.adminGetProductById(1);

        expect(result.id).toBe(1);
        expect(result.hasHistory).toBe(true);
        expect(result.redemptionCount).toBe(3);
      });

      it('throws NotFoundException if product does not exist', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue(null);

        await expect(service.adminGetProductById(999)).rejects.toThrow(
          'Không tìm thấy quà tặng với mã #999',
        );
      });
    });

    describe('adminCreateProduct', () => {
      it('creates product with auto-generated slug', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue(null);
        mockPrismaService.marketProduct.create.mockImplementation(
          ({ data }: any) => Promise.resolve({ id: 10, ...data }),
        );

        const result = await service.adminCreateProduct({
          name: 'Bình nước BreadTrans',
          price: 250,
          stock: 20,
        });

        expect(result.slug).toBe('binh-nuoc-breadtrans');
        expect(result.price).toBe(250);
        expect(result.stock).toBe(20);
      });

      it('rejects invalid price <= 0', async () => {
        await expect(
          service.adminCreateProduct({
            name: 'Vật phẩm lỗi',
            price: 0,
            stock: 10,
          }),
        ).rejects.toThrow('Giá Bánh Mì phải lớn hơn 0');
      });

      it('rejects negative stock < 0', async () => {
        await expect(
          service.adminCreateProduct({
            name: 'Vật phẩm lỗi',
            price: 100,
            stock: -5,
          }),
        ).rejects.toThrow('Số lượng tồn kho không được âm');
      });

      it('rejects colliding custom slug with ConflictException', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          slug: 'custom-slug',
        });

        await expect(
          service.adminCreateProduct({
            name: 'Vật phẩm trùng',
            slug: 'custom-slug',
            price: 100,
            stock: 10,
          }),
        ).rejects.toThrow('đã được sử dụng bởi vật phẩm khác');
      });
    });

    describe('adminUpdateProduct', () => {
      it('updates product and validates price', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          slug: 'cu-slug',
        });
        mockPrismaService.marketProduct.update.mockImplementation(
          ({ data }: any) => Promise.resolve({ id: 1, ...data }),
        );

        const result = await service.adminUpdateProduct(1, {
          price: 600,
        });

        expect(result.price).toBe(600);
        expect(
          mockPrismaService.marketProduct.update.mock.calls[0][0].data.stock,
        ).toBeUndefined();
      });

      it('writes a new stock only while the stock is still the one the form loaded (audit R9)', async () => {
        mockPrismaService.marketProduct.findUnique
          .mockResolvedValueOnce({ id: 1, slug: 'cu-slug', stock: 5 })
          .mockResolvedValueOnce({ id: 1, slug: 'cu-slug', stock: 15 });
        mockPrismaService.marketProduct.updateMany.mockResolvedValue({
          count: 1,
        });

        const result = await service.adminUpdateProduct(1, {
          stock: 15,
          expectedStock: 5,
        });

        expect(mockPrismaService.marketProduct.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 1, stock: 5 },
            data: expect.objectContaining({ stock: 15 }),
          }),
        );
        expect(result.stock).toBe(15);
      });

      it('refuses a stock from a form opened before a sale: 409, nothing written (audit R9)', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          slug: 'cu-slug',
          stock: 4,
        });
        // A learner bought one after the admin opened the form at 5.
        mockPrismaService.marketProduct.updateMany.mockResolvedValue({
          count: 0,
        });

        await expect(
          service.adminUpdateProduct(1, {
            name: 'Quà mới',
            stock: 5,
            expectedStock: 5,
          }),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(mockPrismaService.marketProduct.update).not.toHaveBeenCalled();
      });

      it('refuses a stock without the stock the form loaded', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          slug: 'cu-slug',
          stock: 4,
        });

        await expect(
          service.adminUpdateProduct(1, { stock: 5 }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(
          mockPrismaService.marketProduct.updateMany,
        ).not.toHaveBeenCalled();
        expect(mockPrismaService.marketProduct.update).not.toHaveBeenCalled();
      });

      it('rejects update with price <= 0', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({ id: 1 });

        await expect(
          service.adminUpdateProduct(1, { price: -10 }),
        ).rejects.toThrow('Giá Bánh Mì phải lớn hơn 0');
      });
    });

    describe('adminToggleProductActive', () => {
      it('toggles product active state', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          isActive: true,
        });
        mockPrismaService.marketProduct.update.mockResolvedValue({
          id: 1,
          isActive: false,
        });

        const result = await service.adminToggleProductActive(1);
        expect(result.isActive).toBe(false);
      });
    });

    describe('adminDeleteProduct — Safe deactivation policy', () => {
      it('blocks hard deletion if product has redemption history', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 1,
          purchaseCount: 5,
        });
        mockPrismaService.marketPhysicalRedemption.count.mockResolvedValue(5);

        await expect(service.adminDeleteProduct(1)).rejects.toThrow(
          'Không thể xóa vĩnh viễn quà tặng đã có lịch sử đổi quà. Vui lòng sử dụng tính năng "Ngừng hiển thị"',
        );
      });

      it('deactivates product rather than hard-deleting when zero history exists', async () => {
        mockPrismaService.marketProduct.findUnique.mockResolvedValue({
          id: 2,
          purchaseCount: 0,
        });
        mockPrismaService.marketPhysicalRedemption.count.mockResolvedValue(0);
        mockPrismaService.marketProduct.update.mockResolvedValue({
          id: 2,
          isActive: false,
        });

        const result = await service.adminDeleteProduct(2);
        expect(result.success).toBe(true);
        expect(result.isActive).toBe(false);
      });
    });

    describe('reviewOrder — only a pending order', () => {
      // The approve branch writes in a transaction with a pending-status guard.
      const approveInTransaction = (order: Record<string, unknown>) => {
        const tx: any = {
          marketOrder: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUnique: jest
              .fn()
              .mockResolvedValue({ ...order, status: 'approved' }),
          },
          marketPhysicalRedemption: {
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
        };
        mockPrismaService.$transaction.mockImplementation((cb: any) => cb(tx));
        return tx;
      };
      it.each(['approved', 'completed', 'rejected', 'refunded'])(
        'refuses to reject an order that is already %s',
        async (status) => {
          mockPrismaService.marketOrder.findUnique.mockResolvedValue({
            id: 10,
            userId: 1,
            status,
          });

          await expect(
            service.reviewOrder(10, 'rejected', 'Admin', 'Lý do'),
          ).rejects.toBeInstanceOf(ConflictException);
          expect(mockPrismaService.marketOrder.update).not.toHaveBeenCalled();
          expect(mockGamificationService.awardBanh).not.toHaveBeenCalled();
        },
      );

      it('tells the learner an order was approved', async () => {
        const order = { id: 10, userId: 1, totalBanh: 500, status: 'pending' };
        mockPrismaService.marketOrder.findUnique.mockResolvedValue(order);
        approveInTransaction(order);

        await service.reviewOrder(10, 'approved', 'Admin');

        expect(
          mockNotificationsService.createNotification,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: 1,
            type: 'MARKET_ORDER_RESULT',
            title: 'Yêu cầu đổi quà đã được duyệt',
          }),
        );
      });

      it('keeps the review when the notification fails', async () => {
        const order = { id: 10, userId: 1, totalBanh: 500, status: 'pending' };
        mockPrismaService.marketOrder.findUnique.mockResolvedValue(order);
        approveInTransaction(order);
        mockNotificationsService.createNotification.mockRejectedValueOnce(
          new Error('down'),
        );

        await expect(
          service.reviewOrder(10, 'approved', 'Admin'),
        ).resolves.toMatchObject({ status: 'approved' });
      });
    });

    describe('reviewOrder — Rejection requires reason and audits metadata', () => {
      it('requires reason when rejecting order', async () => {
        mockPrismaService.marketOrder.findUnique.mockResolvedValue({
          id: 10,
          status: 'pending',
        });

        await expect(
          service.reviewOrder(10, 'rejected', 'Admin', ''),
        ).rejects.toThrow('Vui lòng nhập lý do từ chối đơn hàng');
      });

      it('refunds Bread and stock, and persists bankSnapshot reason on rejection', async () => {
        const order = {
          id: 10,
          userId: 1,
          totalBanh: 500,
          status: 'pending',
          studentName: 'Học viên A',
          items: [{ productId: 2, quantity: 1 }],
        };
        mockPrismaService.marketOrder.findUnique.mockResolvedValue(order);
        mockPrismaService.$transaction.mockImplementation((cb: any) =>
          cb({
            marketOrder: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              findUnique: jest.fn().mockResolvedValue({
                ...order,
                status: 'rejected',
                bankSnapshot: { reason: 'Hết hàng nhà cung cấp' },
              }),
            },
            marketProduct: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            marketPhysicalRedemption: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
        );

        const result = await service.reviewOrder(
          10,
          'rejected',
          'Admin Quản Trị',
          'Hết hàng nhà cung cấp',
        );

        expect(result.reason).toBe('Hết hàng nhà cung cấp');
        expect(mockGamificationService.awardBanh).toHaveBeenCalledWith(
          1,
          500,
          'MARKET_REFUND',
          'refund:order:10',
          expect.objectContaining({
            metadata: expect.objectContaining({
              reason: 'Hết hàng nhà cung cấp',
            }),
          }),
          expect.anything(),
        );
      });
    });
  });
});
