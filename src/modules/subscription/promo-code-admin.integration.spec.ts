import { BadRequestException, ConflictException } from '@nestjs/common';
import { PlanStatus, PlanVersionStatus, PromoCodeSource } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { describeWithIsolatedDatabase } from '../../../test/safety/isolated';
import { PromoCodeAdminService } from './promo-code-admin.service';
import { PlanPurchaseService } from './plan-purchase.service';
import { SubscriptionService } from './subscription.service';

/**
 * Editing and deleting a promo code against a real database: the counts and
 * the write share one lock with `priceFor`, a code on any purchase cannot be
 * deleted, and an open payment holds a use of the limit.
 */
describeWithIsolatedDatabase('PromoCodeAdminService edit and delete', () => {
  let prisma: PrismaService;
  let admin: PromoCodeAdminService;
  let purchases: PlanPurchaseService;
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const userIds: number[] = [];
  const promoIds: number[] = [];
  let planId: number;
  let versionId: number;
  const originalBankEnv = {
    bin: process.env.PAYMENT_BANK_BIN,
    name: process.env.PAYMENT_BANK_NAME,
    number: process.env.PAYMENT_BANK_ACCOUNT_NUMBER,
    accountName: process.env.PAYMENT_BANK_ACCOUNT_NAME,
  };

  const newCode = async (
    over: Partial<{
      percentOff: number;
      validTo: Date | null;
      maxRedemptions: number | null;
      source: PromoCodeSource;
    }> = {},
  ) => {
    const row = await prisma.promoCode.create({
      data: {
        code: `ADM${Math.floor(Math.random() * 1e9)}`,
        percentOff: 20,
        planCodes: [],
        perUserOnce: true,
        ...over,
      },
    });
    promoIds.push(row.id);
    return row;
  };

  const newUser = async (label: string) => {
    const user = await prisma.user.create({
      data: { email: `promo_admin_${label}_${suffix}@breadtrans.local` },
    });
    userIds.push(user.id);
    return user.id;
  };

  beforeAll(async () => {
    process.env.PAYMENT_BANK_BIN = '970415';
    process.env.PAYMENT_BANK_NAME = 'Integration Test Bank';
    process.env.PAYMENT_BANK_ACCOUNT_NUMBER = '123456789';
    process.env.PAYMENT_BANK_ACCOUNT_NAME = 'BREADTRANS TEST';
    prisma = new PrismaService();
    await prisma.$connect();
    admin = new PromoCodeAdminService(prisma);
    purchases = new PlanPurchaseService(
      prisma,
      new SubscriptionService(prisma),
    );
    const plan = await prisma.plan.create({
      data: {
        code: `TEST_ADM_${suffix}`,
        displayName: 'Promo admin',
        status: PlanStatus.ACTIVE,
      },
    });
    planId = plan.id;
    versionId = (
      await prisma.planVersion.create({
        data: {
          planId,
          version: 1,
          displayName: 'Promo admin',
          durationDays: 30,
          priceVnd: 100000,
          currency: 'VND',
          status: PlanVersionStatus.PUBLISHED,
          isCurrent: true,
          effectiveFrom: new Date(),
          publishedAt: new Date(),
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.planPayment.deleteMany({
      where: { planPurchase: { userId: { in: userIds } } },
    });
    await prisma.planPurchase.deleteMany({
      where: { userId: { in: userIds } },
    });
    await prisma.promoCode.deleteMany({ where: { id: { in: promoIds } } });
    await prisma.planVersion.deleteMany({ where: { id: versionId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    for (const [key, value] of [
      ['PAYMENT_BANK_BIN', originalBankEnv.bin],
      ['PAYMENT_BANK_NAME', originalBankEnv.name],
      ['PAYMENT_BANK_ACCOUNT_NUMBER', originalBankEnv.number],
      ['PAYMENT_BANK_ACCOUNT_NAME', originalBankEnv.accountName],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('deletes a code nobody has used', async () => {
    const row = await newCode();
    await expect(admin.remove(row.id)).resolves.toEqual({ id: row.id });
    expect(
      await prisma.promoCode.findUnique({ where: { id: row.id } }),
    ).toBeNull();
  });

  it('changes the discount of a code nobody has used', async () => {
    const row = await newCode();
    const saved = await admin.update(row.id, { percentOff: 35 });
    expect(saved.percentOff).toBe(35);
    expect(saved.purchaseCount).toBe(0);
  });

  it('keeps a code that is on a purchase, even one still unpaid', async () => {
    const row = await newCode();
    const userId = await newUser('del');
    const bought = await purchases.createPurchase(
      userId,
      versionId,
      `adm-del-${suffix}`,
      row.code,
    );
    expect(bought.discountVnd).toBeGreaterThan(0);

    await expect(admin.remove(row.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(
      await prisma.promoCode.findUnique({ where: { id: row.id } }),
    ).not.toBeNull();

    // The discount and the plans are frozen, the description is not.
    await expect(
      admin.update(row.id, { percentOff: 50 }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      admin.update(row.id, { planCodes: ['PRO'] }),
    ).rejects.toBeInstanceOf(ConflictException);
    const unchanged = await prisma.promoCode.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(unchanged.percentOff).toBe(20);
    const described = await admin.update(row.id, { note: 'Đợt Tết' });
    expect(described.note).toBe('Đợt Tết');
    expect(described.purchaseCount).toBe(1);
    expect(described.openPurchaseCount).toBe(1);
  });

  it('does not let the limit drop below the uses held by open payments', async () => {
    const row = await newCode({ maxRedemptions: 5 });
    const first = await newUser('limit-a');
    const second = await newUser('limit-b');
    await purchases.createPurchase(
      first,
      versionId,
      `adm-a-${suffix}`,
      row.code,
    );
    await purchases.createPurchase(
      second,
      versionId,
      `adm-b-${suffix}`,
      row.code,
    );

    await expect(
      admin.update(row.id, { maxRedemptions: 1 }),
    ).rejects.toBeInstanceOf(ConflictException);
    const atTwo = await admin.update(row.id, { maxRedemptions: 2 });
    expect(atTwo.maxRedemptions).toBe(2);
    const noLimit = await admin.update(row.id, { maxRedemptions: null });
    expect(noLimit.maxRedemptions).toBeNull();
  });

  it('a code past its expiry works again once the expiry moves out', async () => {
    const row = await newCode({
      validTo: new Date(Date.now() - 86_400_000),
    });
    const userId = await newUser('expiry');
    await expect(
      purchases.createPurchase(
        userId,
        versionId,
        `adm-exp-a-${suffix}`,
        row.code,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await admin.update(row.id, {
      validTo: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    const again = await purchases.createPurchase(
      userId,
      versionId,
      `adm-exp-b-${suffix}`,
      row.code,
    );
    expect(again.discountVnd).toBeGreaterThan(0);

    const cleared = await admin.update(row.id, { validTo: null });
    expect(cleared.validTo).toBeNull();
  });

  it('lets a win-back code switch off and nothing else', async () => {
    const row = await newCode({ source: PromoCodeSource.WINBACK });
    await expect(admin.remove(row.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      admin.update(row.id, { percentOff: 40 }),
    ).rejects.toBeInstanceOf(ConflictException);
    const off = await admin.update(row.id, { active: false });
    expect(off.active).toBe(false);
  });
});
