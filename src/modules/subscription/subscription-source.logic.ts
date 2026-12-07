import { SubscriptionSource } from '@prisma/client';

/**
 * How a subscription was obtained, as the learner is told.
 *
 * Subscription.source defaults to PURCHASE, and the admin "tặng gói" used to
 * create rows without setting it, so every gift was stored as PURCHASE (found
 * 2026-12-07 when Gói của tôi showed "Chuyển khoản VietQR" for a gifted Plus).
 * A real purchase always carries a planPurchaseId; every other creator sets its
 * own source (TRIAL, REFERRAL, MARKET). So PURCHASE without a planPurchaseId
 * can only be a gift from an admin, whatever the stored column says.
 */
export function effectiveSubscriptionSource(row: {
  source: SubscriptionSource;
  planPurchaseId: number | null;
}): SubscriptionSource {
  if (row.source === SubscriptionSource.PURCHASE && row.planPurchaseId === null)
    return SubscriptionSource.ADMIN;
  return row.source;
}
