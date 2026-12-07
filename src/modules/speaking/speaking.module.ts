import { Module } from '@nestjs/common';
import { LearnerProgressModule } from '../learning-path/learner-progress.module';
import { SpeakingController } from './speaking.controller';
import { SpeakingCatalogController } from './speaking-catalog.controller';
import { SpeakingService } from './speaking.service';
import { SpeakingProcessingModule } from './speaking-processing.module';
import { EventsModule } from '../events/events.module';
import { SpeakingWorkerService } from './speaking-worker.service';
import { SpeakingReconciliationScheduler } from './speaking-reconciliation.scheduler';
import { SpeakingEventsSubscriberService } from './speaking-events-subscriber.service';
import { SubscriptionModule } from '../subscription/subscription.module';
import { SpeakingContentAccessService } from './speaking-content-access.service';
import { WordIpaService } from './word-ipa.service';

@Module({
  imports: [
    SpeakingProcessingModule,
    EventsModule,
    SubscriptionModule,
    LearnerProgressModule,
  ],
  controllers: [SpeakingCatalogController, SpeakingController],
  providers: [
    SpeakingService,
    SpeakingWorkerService,
    SpeakingReconciliationScheduler,
    SpeakingEventsSubscriberService,
    SpeakingContentAccessService,
    WordIpaService,
  ],
  exports: [
    SpeakingService,
    SpeakingWorkerService,
    SpeakingProcessingModule,
    SpeakingContentAccessService,
  ],
})
export class SpeakingModule {}
