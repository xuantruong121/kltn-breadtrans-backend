import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BUSINESS_TIMEZONE } from '../../common/time/business-time.util';
import { OFF_MIDNIGHT_CRON } from '../../common/time/off-midnight-cron';
import { ToeicAssessmentService } from './toeic-assessment.service';
import { ToeicService } from './toeic.service';

/**
 * Every five minutes, closes TOEIC exams whose clock ran out while the
 * learner was gone: Listening & Reading attempts first, then the sections of
 * Speaking & Writing and 4-skill sessions. Before this, a learner who closed
 * the browser left the attempt open until they came back.
 */
@Injectable()
export class ToeicOverdueAttemptScheduler {
  private readonly logger = new Logger(ToeicOverdueAttemptScheduler.name);
  private running = false;

  constructor(
    private readonly toeic: ToeicService,
    private readonly assessments: ToeicAssessmentService,
  ) {}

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
    if (process.env.TOEIC_OVERDUE_SWEEP_ENABLED === 'false') return;
    if (this.running) return;
    this.running = true;
    try {
      // The child attempt of a combined exam must be submitted before its
      // section can close, so the attempt sweep goes first.
      const attempts = await this.toeic.finalizeOverdueAttempts();
      const sections = await this.assessments.closeOverdueSections();
      if (
        attempts.finalized +
          attempts.failed +
          sections.closed +
          sections.failed >
        0
      ) {
        this.logger.log(
          `toeic_overdue_sweep attempts=${attempts.finalized} attempts_failed=${attempts.failed} sections=${sections.closed} sections_failed=${sections.failed}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `toeic_overdue_sweep_unavailable: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    } finally {
      this.running = false;
    }
  }
}
