/**
 * Promo-code pricing and eligibility. Pure: no Prisma, no I/O, so every rule
 * is pinned by a spec. The service loads the code and the counts, asks here,
 * and stores what comes back.
 */
import { randomInt } from 'node:crypto';

export type PromoCodeRow = {
  id: number;
  code: string;
  percentOff: number;
  validFrom: Date | null;
  validTo: Date | null;
  planCodes: string[];
  maxRedemptions: number | null;
  perUserOnce: boolean;
  userId: number | null;
  active: boolean;
};

export type PromoRefusal =
  | 'NOT_FOUND'
  | 'INACTIVE'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'WRONG_PLAN'
  | 'NOT_YOURS'
  | 'ALREADY_USED'
  | 'USED_UP';

export type PromoDecision =
  | {
      ok: true;
      promoCodeId: number;
      percentOff: number;
      listPriceVnd: number;
      discountVnd: number;
      amountVnd: number;
    }
  | { ok: false; reason: PromoRefusal; message: string };

const MESSAGES: Record<PromoRefusal, string> = {
  NOT_FOUND: 'Mã giảm giá không tồn tại.',
  INACTIVE: 'Mã giảm giá đã ngừng sử dụng.',
  NOT_STARTED: 'Mã giảm giá chưa đến ngày dùng.',
  EXPIRED: 'Mã giảm giá đã hết hạn.',
  WRONG_PLAN: 'Mã giảm giá không áp dụng cho gói này.',
  NOT_YOURS: 'Mã giảm giá này dành cho tài khoản khác.',
  ALREADY_USED: 'Bạn đã dùng mã giảm giá này rồi.',
  USED_UP: 'Mã giảm giá đã hết lượt dùng.',
};

/** Codes are typed loosely and stored upper-case without spaces. */
export function normalizePromoCode(code: string): string {
  return code.trim().replace(/\s+/g, '').toUpperCase();
}

/**
 * Admin edit and delete rules. A code that has been on any purchase, in any
 * status, keeps the terms that purchase was priced with; the DB also refuses
 * to delete it (onDelete: Restrict). Win-back codes are the system's own.
 */
export type PromoUsage = {
  /** Purchases that hold the code, in every status. */
  purchases: number;
  /** Completed purchases that used it. */
  redemptions: number;
  /** Purchases still waiting for payment that hold it. */
  openPurchases: number;
};

/** INVALID is a wrong input (400); LOCKED is a rule of the code's state (409). */
export type PromoAdminRefusal = { kind: 'INVALID' | 'LOCKED'; message: string };

export type PromoTerms = {
  percentOff: number;
  planCodes: string[];
  validFrom: Date | null;
  validTo: Date | null;
  maxRedemptions: number | null;
};

/** Fields an admin may change; undefined = leave as is, null = clear. */
export type PromoEditPatch = {
  active?: boolean;
  percentOff?: number;
  planCodes?: string[];
  validTo?: Date | null;
  maxRedemptions?: number | null;
  note?: string | null;
};

const WINBACK_EDIT_MESSAGE =
  'Mã kéo quay lại do hệ thống tạo riêng cho từng học viên, chỉ bật hoặc tắt được.';
const WINBACK_DELETE_MESSAGE =
  'Mã kéo quay lại do hệ thống tạo, không xoá được.';
const TERMS_LOCKED_MESSAGE =
  'Mã đã có lượt mua nên không đổi mức giảm và gói áp dụng. Muốn đổi, hãy tắt mã này và tạo mã mới.';
export const PROMO_DELETE_USED_MESSAGE =
  'Mã đã có lượt mua nên không xoá được. Hãy tắt mã để ngừng dùng.';

export function promoHasBeenUsed(usage: PromoUsage): boolean {
  return usage.purchases > 0 || usage.redemptions > 0;
}

/** The fewest uses a limit may be set to: what is spent plus what is held. */
export function promoMinMaxRedemptions(usage: PromoUsage): number {
  return usage.redemptions + usage.openPurchases;
}

/** An expiry that has passed, or that is not after the start, is refused. */
export function promoExpiryRefusal(input: {
  validFrom: Date | null;
  validTo: Date | null;
  now: Date;
}): PromoAdminRefusal | null {
  const { validFrom, validTo, now } = input;
  if (validTo && validTo.getTime() <= now.getTime()) {
    return {
      kind: 'INVALID',
      message:
        'Ngày hết hạn đã qua: mã sẽ không dùng được. Chọn hôm nay hoặc một ngày sau.',
    };
  }
  if (validFrom && validTo && validTo <= validFrom) {
    return {
      kind: 'INVALID',
      message: 'Ngày hết hạn phải sau ngày bắt đầu của mã.',
    };
  }
  return null;
}

function sameSet(a: string[], b: string[]): boolean {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

export function promoEditRefusal(input: {
  source: 'ADMIN' | 'WINBACK';
  patch: PromoEditPatch;
  usage: PromoUsage;
  current: PromoTerms;
  now: Date;
}): PromoAdminRefusal | null {
  const { source, patch, usage, current, now } = input;
  if (source === 'WINBACK') {
    const touchesTerms = Object.keys(patch).some(
      (key) =>
        key !== 'active' && patch[key as keyof PromoEditPatch] !== undefined,
    );
    return touchesTerms
      ? { kind: 'LOCKED', message: WINBACK_EDIT_MESSAGE }
      : null;
  }
  if (promoHasBeenUsed(usage)) {
    const percentChanged =
      patch.percentOff !== undefined && patch.percentOff !== current.percentOff;
    const plansChanged =
      patch.planCodes !== undefined &&
      !sameSet(patch.planCodes, current.planCodes);
    if (percentChanged || plansChanged) {
      return { kind: 'LOCKED', message: TERMS_LOCKED_MESSAGE };
    }
  }
  if (patch.maxRedemptions !== undefined && patch.maxRedemptions !== null) {
    const min = promoMinMaxRedemptions(usage);
    if (patch.maxRedemptions < min) {
      return {
        kind: 'LOCKED',
        message: `Lượt tối đa không thể thấp hơn ${min}: đã dùng ${usage.redemptions}, đang chờ thanh toán ${usage.openPurchases}. Muốn dừng mã, hãy tắt mã.`,
      };
    }
  }
  if (
    patch.validTo !== undefined &&
    patch.validTo !== null &&
    patch.validTo.getTime() !== current.validTo?.getTime()
  ) {
    return promoExpiryRefusal({
      validFrom: current.validFrom,
      validTo: patch.validTo,
      now,
    });
  }
  return null;
}

export function promoDeleteRefusal(input: {
  source: 'ADMIN' | 'WINBACK';
  usage: PromoUsage;
}): PromoAdminRefusal | null {
  if (input.source === 'WINBACK') {
    return { kind: 'LOCKED', message: WINBACK_DELETE_MESSAGE };
  }
  if (promoHasBeenUsed(input.usage)) {
    return { kind: 'LOCKED', message: PROMO_DELETE_USED_MESSAGE };
  }
  return null;
}

/**
 * The discount, rounded down to a whole thousand VND so the price stays
 * readable (69,000 at 20% → 13,000 off → 56,000).
 */
export function promoDiscountVnd(listPriceVnd: number, percentOff: number) {
  if (listPriceVnd <= 0 || percentOff <= 0) return 0;
  const raw = (listPriceVnd * Math.min(percentOff, 90)) / 100;
  return Math.floor(raw / 1000) * 1000;
}

export function refuse(reason: PromoRefusal): PromoDecision {
  return { ok: false, reason, message: MESSAGES[reason] };
}

export function evaluatePromo(input: {
  promo: PromoCodeRow | null;
  now: Date;
  planCode: string;
  userId: number;
  listPriceVnd: number;
  /** Completed purchases of this learner that used the code, plus their open payments with it for another plan version. */
  usedByUser: number;
  /** Completed purchases that used the code, plus other learners' open payments with it. */
  usedTotal: number;
}): PromoDecision {
  const { promo, now } = input;
  if (!promo) return refuse('NOT_FOUND');
  if (!promo.active) return refuse('INACTIVE');
  if (promo.validFrom && now < promo.validFrom) return refuse('NOT_STARTED');
  if (promo.validTo && now >= promo.validTo) return refuse('EXPIRED');
  if (promo.userId !== null && promo.userId !== input.userId)
    return refuse('NOT_YOURS');
  if (promo.planCodes.length && !promo.planCodes.includes(input.planCode))
    return refuse('WRONG_PLAN');
  if (promo.perUserOnce && input.usedByUser > 0) return refuse('ALREADY_USED');
  if (promo.maxRedemptions !== null && input.usedTotal >= promo.maxRedemptions)
    return refuse('USED_UP');
  const discountVnd = promoDiscountVnd(input.listPriceVnd, promo.percentOff);
  return {
    ok: true,
    promoCodeId: promo.id,
    percentOff: promo.percentOff,
    listPriceVnd: input.listPriceVnd,
    discountVnd,
    amountVnd: input.listPriceVnd - discountVnd,
  };
}

/**
 * The terms a purchase was frozen with still describe its plan version:
 * list price = version price, amount = list price - discount, and a discount
 * only with a code.
 */
export function frozenPriceHolds(input: {
  versionPriceVnd: number | null;
  listPriceVnd: number;
  discountVnd: number;
  amountVnd: number;
  promoCodeId: number | null;
}): boolean {
  return (
    input.versionPriceVnd !== null &&
    input.listPriceVnd === input.versionPriceVnd &&
    input.discountVnd >= 0 &&
    input.amountVnd === input.listPriceVnd - input.discountVnd &&
    (input.discountVnd === 0 || input.promoCodeId !== null)
  );
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A personal win-back code, e.g. QUAYLAI-7KQ4M2 (no 0/O/1/I/L to misread). */
export function winbackCode(random = (n: number) => randomInt(n)): string {
  let tail = '';
  for (let i = 0; i < 6; i += 1) tail += ALPHABET[random(ALPHABET.length)];
  return `QUAYLAI-${tail}`;
}

export const WINBACK_PERCENT = 20;
export const WINBACK_VALID_DAYS = 7;
/** Sent this many Vietnam days after a paid plan ended. */
export const WINBACK_AFTER_DAYS = 3;
