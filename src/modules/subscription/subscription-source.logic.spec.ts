import { SubscriptionSource } from '@prisma/client';
import { effectiveSubscriptionSource } from './subscription-source.logic';

describe('effectiveSubscriptionSource', () => {
  it('a purchase with a payment stays a purchase', () => {
    expect(
      effectiveSubscriptionSource({
        source: SubscriptionSource.PURCHASE,
        planPurchaseId: 12,
      }),
    ).toBe(SubscriptionSource.PURCHASE);
  });

  it('a row stored as PURCHASE with no payment is an admin gift (the old default)', () => {
    expect(
      effectiveSubscriptionSource({
        source: SubscriptionSource.PURCHASE,
        planPurchaseId: null,
      }),
    ).toBe(SubscriptionSource.ADMIN);
  });

  it('an explicit source is never rewritten', () => {
    for (const source of [
      SubscriptionSource.ADMIN,
      SubscriptionSource.TRIAL,
      SubscriptionSource.REFERRAL,
      SubscriptionSource.MARKET,
    ]) {
      expect(
        effectiveSubscriptionSource({ source, planPurchaseId: null }),
      ).toBe(source);
    }
  });
});
