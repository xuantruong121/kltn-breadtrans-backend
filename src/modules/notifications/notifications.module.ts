import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsCronService } from './notifications.cron';
import { WeeklyReportService } from './weekly-report.service';
import { PrismaModule } from '../../prisma/prisma.module';
import { EmailService } from '../../common/email/email.service';
import { MistakesModule } from '../mistakes/mistakes.module';

@Module({
  imports: [PrismaModule, MistakesModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationsCronService,
    WeeklyReportService,
    EmailService,
  ],
  exports: [NotificationsService, NotificationsCronService],
})
export class NotificationsModule {}
