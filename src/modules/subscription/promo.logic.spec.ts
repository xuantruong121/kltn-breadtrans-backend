import {
  evaluatePromo,
  frozenPriceHolds,
  normalizePromoCode,
  promoDeleteRefusal,
  promoDiscountVnd,
  promoEditRefusal,
  promoExpiryRefusal,
  promoHasBeenUsed,
  promoMinMaxRedemptions,
  winbackCode,
  type PromoCodeRow,
  type PromoTerms,
  type PromoUsage,
} from './promo.logic';

const now = new Date('2026-11-04T10:00:00Z');
const promo = (over: Partial<PromoCodeRow> = {}): PromoCodeRow => ({
  id: 5,
  code: 'TET20',
  percentOff: 20,
  validFrom: null,
  validTo: null,
  planCodes: [],
  maxRedemptions: null,
  perUserOnce: true,
  userId: null,
  active: true,
  ...over,
});
const ask = (over: Partial<Parameters<typeof evaluatePromo>[0]> = {}) =>
  evaluatePromo({
    promo: promo(),
    now,
    planCode: 'PLUS',
    userId: 7,
    listPriceVnd: 69_000,
    usedByUser: 0,
    usedTotal: 0,
    ...over,
  });

describe('promoDiscountVnd', () => {
  it('rounds the discount down to a thousand', () => {
    expect(promoDiscountVnd(69_000, 20)).toBe(13_000);
    expect(promoDiscountVnd(149_000, 20)).toBe(29_000);
    expect(promoDiscountVnd(715_000, 10)).toBe(71_000);
  });

  it('never discounts more than 90% or below zero', () => {
    expect(promoDiscountVnd(100_000, 100)).toBe(90_000);
    expect(promoDiscountVnd(100_000, 0)).toBe(0);
    expect(promoDiscountVnd(0, 20)).toBe(0);
  });
});

describe('evaluatePromo', () => {
  it('prices a valid code', () => {
    expect(ask()).toEqual({
      ok: true,
      promoCodeId: 5,
      percentOff: 20,
      listPriceVnd: 69_000,
      discountVnd: 13_000,
      amountVnd: 56_000,
    });
  });

  it.each([
    ['NOT_FOUND', { promo: null }],
    ['INACTIVE', { promo: promo({ active: false }) }],
    [
      'NOT_STARTED',
      { promo: promo({ validFrom: new Date('2026-11-05T00:00:00Z') }) },
    ],
    ['EXPIRED', { promo: promo({ validTo: now }) }],
    ['WRONG_PLAN', { promo: promo({ planCodes: ['PRO'] }) }],
    ['NOT_YOURS', { promo: promo({ userId: 8 }) }],
    ['ALREADY_USED', { usedByUser: 1 }],
    [
      'USED_UP',
      { promo: promo({ maxRedemptions: 3, perUserOnce: false }), usedTotal: 3 },
    ],
  ] as const)('refuses %s', (reason, over) => {
    const decision = ask(over);
    expect(decision).toEqual(expect.objectContaining({ ok: false, reason }));
    expect(decision.ok ? '' : decision.message).toMatch(/\S/);
  });

  it('lets the owner of a personal code use it', () => {
    expect(ask({ promo: promo({ userId: 7 }) }).ok).toBe(true);
  });

  it('lets a reusable code be used again by the same learner', () => {
    expect(
      ask({ promo: promo({ perUserOnce: false }), usedByUser: 2 }).ok,
    ).toBe(true);
  });
});

describe('frozenPriceHolds', () => {
  const base = {
    versionPriceVnd: 69_000,
    listPriceVnd: 69_000,
    discountVnd: 13_000,
    amountVnd: 56_000,
    promoCodeId: 5,
  };

  it('accepts a discounted purchase and a full-price one', () => {
    expect(frozenPriceHolds(base)).toBe(true);
    expect(
      frozenPriceHolds({
        ...base,
        discountVnd: 0,
        amountVnd: 69_000,
        promoCodeId: null,
      }),
    ).toBe(true);
  });

  it('refuses a changed version price, a wrong sum or a discount without a code', () => {
    expect(frozenPriceHolds({ ...base, versionPriceVnd: 79_000 })).toBe(false);
    expect(frozenPriceHolds({ ...base, amountVnd: 50_000 })).toBe(false);
    expect(frozenPriceHolds({ ...base, promoCodeId: null })).toBe(false);
    expect(
      frozenPriceHolds({ ...base, discountVnd: -1, amountVnd: 69_001 }),
    ).toBe(false);
  });
});

describe('codes', () => {
  it('normalizes what the learner typed', () => {
    expect(normalizePromoCode('  tet 20 ')).toBe('TET20');
  });

  it('makes readable win-back codes', () => {
    expect(winbackCode(() => 0)).toBe('QUAYLAI-AAAAAA');
    expect(winbackCode()).toMatch(/^QUAYLAI-[A-HJ-KM-NP-Z2-9]{6}$/);
  });
});

describe('promoHasBeenUsed and promoMinMaxRedemptions', () => {
  it('sums completed redemptions and open purchases for minimum maxRedemptions', () => {
    expect(
      promoMinMaxRedemptions({
        purchases: 9,
        redemptions: 3,
        openPurchases: 2,
      }),
    ).toBe(5);
  });

  it('marks a code used only when purchases or redemptions are positive', () => {
    expect(
      promoHasBeenUsed({ purchases: 1, redemptions: 0, openPurchases: 0 }),
    ).toBe(true);
    expect(
      promoHasBeenUsed({ purchases: 0, redemptions: 1, openPurchases: 0 }),
    ).toBe(true);
    expect(
      promoHasBeenUsed({ purchases: 0, redemptions: 0, openPurchases: 2 }),
    ).toBe(false);
  });
});

describe('promoExpiryRefusal', () => {
  it('refuses an expiry at or before now, and one not after validFrom', () => {
    const past = promoExpiryRefusal({
      validFrom: null,
      validTo: new Date('2026-11-04T09:59:59Z'),
      now,
    });
    expect(past?.kind).toBe('INVALID');
    expect(past?.message).toContain('đã qua');

    const start = new Date('2026-12-10T00:00:00Z');
    for (const validTo of [start, new Date('2026-12-05T00:00:00Z')]) {
      const refusal = promoExpiryRefusal({ validFrom: start, validTo, now });
      expect(refusal?.kind).toBe('INVALID');
      expect(refusal?.message).toContain('sau ngày bắt đầu');
    }
  });

  it('accepts null or a future expiry after validFrom', () => {
    expect(
      promoExpiryRefusal({
        validFrom: new Date('2026-11-01T00:00:00Z'),
        validTo: null,
        now,
      }),
    ).toBeNull();
    expect(
      promoExpiryRefusal({
        validFrom: new Date('2026-12-01T00:00:00Z'),
        validTo: new Date('2026-12-10T00:00:00Z'),
        now,
      }),
    ).toBeNull();
  });
});

describe('promoEditRefusal', () => {
  const unused: PromoUsage = { purchases: 0, redemptions: 0, openPurchases: 0 };
  const terms = (over: Partial<PromoTerms> = {}): PromoTerms => ({
    percentOff: 20,
    planCodes: ['PLUS', 'PRO'],
    validFrom: null,
    validTo: null,
    maxRedemptions: null,
    ...over,
  });

  it('allows changing any editable field on an unused ADMIN code', () => {
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: unused,
        current: terms(),
        now,
        patch: {
          percentOff: 30,
          planCodes: ['PRO'],
          validTo: new Date('2026-12-01T00:00:00Z'),
          maxRedemptions: 10,
          note: 'Tết',
        },
      }),
    ).toBeNull();
  });

  it('locks percent and plan set changes once any purchase exists, while keeping order-insensitive and note/expiry edits', () => {
    const used: PromoUsage = { purchases: 1, redemptions: 0, openPurchases: 1 };
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: used,
        current: terms(),
        now,
        patch: { percentOff: 25 },
      })?.kind,
    ).toBe('LOCKED');
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: used,
        current: terms(),
        now,
        patch: { planCodes: ['PLUS'] },
      })?.kind,
    ).toBe('LOCKED');
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: used,
        current: terms(),
        now,
        patch: { planCodes: ['PRO', 'PLUS'] },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: used,
        current: terms(),
        now,
        patch: { percentOff: 20 },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: used,
        current: terms(),
        now,
        patch: { note: 'Ghi chú mới' },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: used,
        current: terms(),
        now,
        patch: { validTo: new Date('2026-12-01T00:00:00Z') },
      }),
    ).toBeNull();
  });

  it('enforces minimum maxRedemptions from redemptions plus openPurchases', () => {
    const usage: PromoUsage = {
      purchases: 5,
      redemptions: 3,
      openPurchases: 2,
    };
    const tooLow = promoEditRefusal({
      source: 'ADMIN',
      usage,
      current: terms(),
      now,
      patch: { maxRedemptions: 4 },
    });
    expect(tooLow?.kind).toBe('LOCKED');
    expect(tooLow?.message).toContain('5');
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage,
        current: terms(),
        now,
        patch: { maxRedemptions: 5 },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage,
        current: terms(),
        now,
        patch: { maxRedemptions: 6 },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage,
        current: terms({ maxRedemptions: 10 }),
        now,
        patch: { maxRedemptions: null },
      }),
    ).toBeNull();
  });

  it('validates changed expiry dates while allowing unchanged past expiry or clearing it', () => {
    const past = new Date('2026-10-01T00:00:00Z');
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: unused,
        current: terms(),
        now,
        patch: { validTo: now },
      })?.kind,
    ).toBe('INVALID');
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: unused,
        current: terms({ validTo: past }),
        now,
        patch: { validTo: new Date('2026-11-01T00:00:00Z') },
      })?.kind,
    ).toBe('INVALID');
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: unused,
        current: terms({ validTo: past }),
        now,
        patch: { validTo: new Date(past.getTime()) },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: unused,
        current: terms({ validTo: past }),
        now,
        patch: { validTo: null },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'ADMIN',
        usage: unused,
        current: terms({ validFrom: new Date('2026-12-10T00:00:00Z') }),
        now,
        patch: { validTo: new Date('2026-12-05T00:00:00Z') },
      })?.kind,
    ).toBe('INVALID');
  });

  it('lets WINBACK codes toggle active only and locks every other field', () => {
    expect(
      promoEditRefusal({
        source: 'WINBACK',
        usage: unused,
        current: terms(),
        now,
        patch: { active: false },
      }),
    ).toBeNull();
    expect(
      promoEditRefusal({
        source: 'WINBACK',
        usage: unused,
        current: terms(),
        now,
        patch: {},
      }),
    ).toBeNull();
    for (const patch of [
      { percentOff: 10 },
      { note: 'x' },
      { validTo: null },
      { maxRedemptions: 5 },
      { active: false, note: 'x' },
    ]) {
      expect(
        promoEditRefusal({
          source: 'WINBACK',
          usage: unused,
          current: terms(),
          now,
          patch,
        })?.kind,
      ).toBe('LOCKED');
    }
  });
});

describe('promoDeleteRefusal', () => {
  it('allows deleting only unused ADMIN codes', () => {
    expect(
      promoDeleteRefusal({
        source: 'ADMIN',
        usage: { purchases: 0, redemptions: 0, openPurchases: 0 },
      }),
    ).toBeNull();
    expect(
      promoDeleteRefusal({
        source: 'ADMIN',
        usage: { purchases: 1, redemptions: 0, openPurchases: 0 },
      })?.kind,
    ).toBe('LOCKED');
    expect(
      promoDeleteRefusal({
        source: 'ADMIN',
        usage: { purchases: 0, redemptions: 1, openPurchases: 0 },
      })?.kind,
    ).toBe('LOCKED');
    expect(
      promoDeleteRefusal({
        source: 'WINBACK',
        usage: { purchases: 0, redemptions: 0, openPurchases: 0 },
      })?.kind,
    ).toBe('LOCKED');
  });
});
