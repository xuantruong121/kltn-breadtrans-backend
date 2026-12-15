import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BUSINESS_TIMEZONE } from '../../common/time/business-time.util';
import { OFF_MIDNIGHT_CRON } from '../../common/time/off-midnight-cron';
import { PlanPurchaseService } from './plan-purchase.service';

/**
 * Every five minutes, closes purchases whose payment window passed without
 * payment (PlanPurchaseService.expireStalePurchases). Before this, an unpaid
 * purchase stayed "Chờ thanh toán" until the learner bought again. The same
 * round asks PayOS about orders still open (confirmPaidEarly), so a payment
 * whose webhook was lost is confirmed within minutes.
 */
@Injectable()
export class StalePurchaseScheduler {
  private readonly logger = new Logger(StalePurchaseScheduler.name);
  private running = false;

  constructor(private readonly purchases: PlanPurchaseService) {}

  // Hour 0 runs at 00:02, then 00:05 onwards (OFF_MIDNIGHT_CRON). Both
  // methods share `running`, so a slow round still blocks the next tick.
  @Cron(OFF_MIDNIGHT_CRON.everyFiveMinutes, { timeZone: BUSINESS_TIMEZONE })
  async sweep(): Promise<void> {
    await this.sweepOnce();
  }

  @Cron(OFF_MIDNIGHT_CRON.everyFiveMinutesAfterMidnight, {
    timeZone: BUSINESS_TIMEZONE,
  })
  async sweepAfterMidnight(): Promise<void> {
    await this.sweepOnce();
  }

  private async sweepOnce(): Promise<void> {
    if (process.env.STALE_PURCHASE_SWEEP_ENABLED === 'false') return;
    // A slow PayOS round must not overlap the next tick.
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.purchases.expireStalePurchases();
      if (result.expired + result.paid + result.review + result.failed > 0) {
        this.logger.log(
          `stale_purchase_sweep expired=${result.expired} paid=${result.paid} review=${result.review} open=${result.open} failed=${result.failed}`,
        );
      }
      // Orders still inside their window: a paid one whose webhook never
      // came is confirmed now, not after the window and its grace.
      const early = await this.purchases.confirmPaidEarly();
      if (early.paid + early.review + early.failed > 0) {
        this.logger.log(
          `early_paid_check paid=${early.paid} review=${early.review} still=${early.still} failed=${early.failed}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `stale_purchase_sweep_unavailable: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    } finally {
      this.running = false;
    }
  }
}
