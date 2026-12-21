import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AiGradingRefundInterceptor } from './common/interceptors/ai-grading-refund.interceptor';
import { AdminAuditInterceptor } from './common/interceptors/admin-audit.interceptor';
import { AppController } from './app.controller';
import { HealthController } from './health.controller';
import { AppService } from './app.service';
import { AuthModule } from './modules/auth/auth.module';
import { UserModule } from './modules/user/user.module';
import { QuizModule } from './modules/quiz/quiz.module';
import { AiModule } from './modules/ai/ai.module';
import { GamificationModule } from './modules/gamification/gamification.module';
import { WordBlasterModule } from './modules/word-blaster/word-blaster.module';
import { DungeonModule } from './modules/dungeon/dungeon.module';
import { StoryModule } from './modules/story/story.module';
import { UploadModule } from './modules/upload/upload.module';
import { SpeakingModule } from './modules/speaking/speaking.module';
import { PrismaModule } from './prisma/prisma.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ReadingModule } from './modules/reading/reading.module';
import { WritingModule } from './modules/writing/writing.module';
import { VocabModule } from './modules/vocab/vocab.module';
import { ToeicModule } from './modules/toeic/toeic.module';
import { EventsModule } from './modules/events/events.module';
import { AdminModule } from './modules/admin/admin.module';
import { GrammarModule } from './modules/grammar/grammar.module';
import { MistakesModule } from './modules/mistakes/mistakes.module';
import { AccountModule } from './modules/account/account.module';
import { MarketModule } from './modules/market/market.module';
import { ContentModule } from './modules/content/content.module';
import { ScheduleModule } from '@nestjs/schedule';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PaymentModule } from './modules/payment/payment.module';
import { DiagnosticModule } from './modules/diagnostic/diagnostic.module';
import { LearningPathModule } from './modules/learning-path/learning-path.module';
import { LearnerProgressModule } from './modules/learning-path/learner-progress.module';
import { LearningTrackModule } from './modules/learning-track/learning-track.module';
import { SupportModule } from './modules/support/support.module';
import { LoggingMiddleware } from './common/middleware/logging.middleware';
import { RedisModule } from '@nestjs-modules/ioredis';
import { JobsModule } from './jobs/jobs.module';
import { IssueReportModule } from './modules/issue-report/issue-report.module';
import { SubscriptionModule } from './modules/subscription/subscription.module';
import { LocationModule } from './modules/location/location.module';
import { SkillCmsModule } from './modules/content/skill-cms.module';
import { SuggestionModule } from './modules/suggestion/suggestion.module';

@Module({
  imports: [
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    RedisModule.forRoot({
      type: 'single',
      url: process.env.REDIS_URL || 'redis://localhost:6379',
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: Number(process.env.THROTTLER_LIMIT ?? 100),
      },
    ]),
    AuthModule,
    UserModule,
    QuizModule,
    AiModule,
    GamificationModule,
    WordBlasterModule,
    DungeonModule,
    StoryModule,
    UploadModule,
    SpeakingModule,
    PrismaModule,
    ReadingModule,
    WritingModule,
    VocabModule,
    ToeicModule,
    EventsModule,
    AdminModule,
    GrammarModule,
    MistakesModule,
    AccountModule,
    MarketModule,
    ContentModule,
    NotificationsModule,
    PaymentModule,
    DiagnosticModule,
    LearningPathModule,
    LearnerProgressModule,
    LearningTrackModule,
    SupportModule,
    JobsModule,
    IssueReportModule,
    SubscriptionModule,
    LocationModule,
    SkillCmsModule,
    SuggestionModule,
  ],

  controllers: [AppController, HealthController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    // In the module, not main.ts, so every way of starting the app has it.
    {
      provide: APP_INTERCEPTOR,
      useClass: AiGradingRefundInterceptor,
    },
    // Logs admin writes. Same reason: in the module so the harness app has it.
    {
      provide: APP_INTERCEPTOR,
      useClass: AdminAuditInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LoggingMiddleware).forRoutes('*');
  }
}
