import {
  Controller,
  Post,
  Body,
  Request,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { AiService } from './ai.service';
import { TutorService } from './tutor.service';
import type { TutorTurn } from './tutor-prompt.logic';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiProperty,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AiRateLimitGuard } from '../../common/guards/ai-rate-limit.guard';
import { IsString, IsOptional, IsArray } from 'class-validator';

export class ChatDto {
  @ApiProperty({
    example:
      'Can you explain the difference between present perfect and past simple?',
    required: false,
  })
  @IsOptional()
  @IsString()
  prompt?: string;

  @ApiProperty({
    required: false,
    type: 'array',
    items: { type: 'object' },
  })
  @IsOptional()
  @IsArray()
  messages?: Array<{ role: string; content: string }>;
}

@ApiTags('ai')
@Controller('ai')
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly tutor: TutorService,
  ) {}

  // The tutor has its own daily limit by plan (TutorService), so this route
  // does not also count against the shared AI grading quota.
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('chat')
  @ApiOperation({
    summary:
      'Hỏi Trợ lý Bánh Mì; messages là hội thoại gần đây, tin cuối của người học là câu hỏi',
  })
  async chat(
    @Request() req: { user: { id: number } },
    @Body() chatDto: ChatDto,
  ) {
    const turns: TutorTurn[] = (chatDto.messages ?? [])
      .filter((m) => typeof m?.content === 'string' && m.content.trim())
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      }));
    let message = chatDto.prompt?.trim();
    let history = turns;
    if (!message) {
      const last = turns.map((t) => t.role).lastIndexOf('user');
      if (last >= 0) {
        message = turns[last].content.trim();
        history = turns.slice(0, last);
      }
    }

    if (!message) {
      throw new BadRequestException(
        'Vui lòng cung cấp nội dung câu hỏi (prompt hoặc messages)',
      );
    }

    const { reply, quota, limited } = await this.tutor.reply(req.user.id, {
      message,
      history,
    });
    return { reply, answer: reply, quota, limited };
  }

  @UseGuards(JwtAuthGuard, AiRateLimitGuard)
  @ApiBearerAuth()
  @Post('explain-toeic-error/:questionId')
  @ApiOperation({
    summary: 'Trợ lý Bánh Mì giải thích tại sao câu TOEIC này bị sai',
  })
  async explainToeicError(
    @Body()
    body: {
      questionContent: any;
      userAnswer: string;
      correctAnswer: string;
    },
  ) {
    const explanation = await this.aiService.explainToeicError(
      body.questionContent,
      body.userAnswer,
      body.correctAnswer,
    );
    return { success: true, explanation };
  }
}
