import { NotificationsModule } from '../notifications/notifications.module';
import { WritingModule } from '../writing/writing.module';
import { Module } from '@nestjs/common';
import { ToeicListeningMasterService } from './toeic-listening-master.service';
import { ToeicService } from './toeic.service';
import { ToeicController } from './toeic.controller';
import { AdminExamService } from './admin-exam.service';
import { AdminExamController } from './admin-exam.controller';
import { SpeakingModule } from '../speaking/speaking.module';
import { QuizModule } from '../quiz/quiz.module';
import { ToeicAssessmentService } from './toeic-assessment.service';
import { ToeicOverdueAttemptScheduler } from './toeic-overdue-attempt.scheduler';
import {
  AdminToeicAssessmentController,
  ToeicAssessmentController,
} from './toeic-assessment.controller';
import { ExamWritingService } from './exam-writing.service';
import { GenericExamService } from './generic-exam.service';
import { GenericExamController } from './generic-exam.controller';
import { SkillCmsModule } from '../content/skill-cms.module';
import { AiModule } from '../ai/ai.module';
import { UploadModule } from '../upload/upload.module';
import { ToeicAiExamService } from './toeic-ai-exam.service';
import { PixabayImageSearchProvider } from './pixabay-image-search.provider';
import { OpenverseImageSearchProvider } from './openverse-image-search.provider';
import { ImageSearchProviderChain } from './image-search.provider-chain';
import { WikimediaCommonsImageSearchProvider } from './wikimedia-commons-image-search.provider';
import { SubscriptionModule } from '../subscription/subscription.module';
import { WritingTaskImageController } from './writing-task-image.controller';

@Module({
  imports: [
    SpeakingModule,
    QuizModule,
    SkillCmsModule,
    AiModule,
    UploadModule,
    WritingModule,
    NotificationsModule,
    SubscriptionModule,
  ],
  controllers: [
    ToeicController,
    AdminExamController,
    AdminToeicAssessmentController,
    ToeicAssessmentController,
    GenericExamController,
    WritingTaskImageController,
  ],
  providers: [
    ToeicService,
    AdminExamService,
    ToeicAssessmentService,
    ToeicOverdueAttemptScheduler,
    GenericExamService,
    ExamWritingService,
    ToeicAiExamService,
    ToeicListeningMasterService,
    PixabayImageSearchProvider,
    OpenverseImageSearchProvider,
    WikimediaCommonsImageSearchProvider,
    ImageSearchProviderChain,
  ],
  exports: [
    ToeicService,
    AdminExamService,
    ToeicAssessmentService,
    GenericExamService,
    ExamWritingService,
    ToeicAiExamService,
  ],
})
export class ToeicModule {}
