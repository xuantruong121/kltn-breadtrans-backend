import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { GamificationModule } from '../gamification/gamification.module';
import { StoryController } from './story.controller';
import { StoryService } from './story.service';

/** Thám Tử Bánh Mì, the Arena's detective game with chapters. */
@Module({
  imports: [PrismaModule, GamificationModule],
  controllers: [StoryController],
  providers: [StoryService],
})
export class StoryModule {}
