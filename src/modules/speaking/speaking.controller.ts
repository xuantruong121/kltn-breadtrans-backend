import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
  Request,
  Query,
  Headers,
  HttpCode,
  HttpStatus,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiHeader,
  ApiResponse,
} from '@nestjs/swagger';
import { SpeakingService } from './speaking.service';
import { CreateExerciseDto } from './dto/create-exercise.dto';
import { CreateUploadIntentDto } from './dto/create-upload-intent.dto';
import { TtsRequestDto } from './dto/tts-request.dto';
import { WordIpaRequestDto } from './dto/word-ipa.dto';
import { WordIpaService } from './word-ipa.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '@prisma/client';
import { AiRateLimitGuard } from '../../common/guards/ai-rate-limit.guard';

@ApiTags('Speaking Practice')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('speaking')
export class SpeakingController {
  constructor(
    private readonly speakingService: SpeakingService,
    private readonly wordIpaService: WordIpaService,
  ) {}

  // ── ADMIN: Quản lý bài tập ───────────────────────────────────────────────

  @Post('exercises')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN)
  @ApiOperation({ summary: '[Admin] Tạo bài tập phát âm mới' })
  createExercise(@Body() dto: CreateExerciseDto) {
    return this.speakingService.createExercise(dto);
  }

  // ── STUDENT: Xem & Làm bài ────────────────────────────────────────────────

  // GET exercises (the catalog) lives in SpeakingCatalogController: guests may browse.

  @Get('exercises/:id')
  @ApiOperation({ summary: 'Lấy thông tin chi tiết một bài tập' })
  findOne(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: any,
    @Query('parentAttemptId') parentAttemptId?: string,
    @Query('parentComponentId') parentComponentId?: string,
  ) {
    return this.speakingService.findExerciseById(
      id,
      req.user.id,
      req.user.role,
      parentAttemptId && parentComponentId
        ? {
            attemptId: Number(parentAttemptId),
            componentId: Number(parentComponentId),
          }
        : undefined,
    );
  }

  @Get('capabilities')
  @ApiOperation({
    summary:
      'Lấy cấu hình năng lực upload audio phát âm (Phase 2 Direct R2 / Legacy Proxy)',
  })
  getCapabilities() {
    return this.speakingService.getCapabilities();
  }

  // No AI grading taken here (2026-11-18): the presigned answer is graded,
  // and its AI grading taken, at finalize. Both took one before, so a Free
  // learner got 5 answers out of 10 gradings.
  @UseGuards(JwtAuthGuard)
  @Post('exercises/:id/upload-intents')
  @ApiOperation({
    summary:
      'Phase 2: Khởi tạo upload intent cho client tải audio trực tiếp lên R2',
    description:
      'Backend kiểm tra quyền hạn, quota và tạo presigned PUT URL ngắn hạn (10 phút) có gắn định danh đối tượng máy chủ quy định.',
  })
  @ApiResponse({
    status: 201,
    description: 'Upload intent được tạo thành công cùng presigned PUT URL',
  })
  createUploadIntent(
    @Param('id', ParseIntPipe) exerciseId: number,
    @Request() req: any,
    @Body() dto: CreateUploadIntentDto,
    @Headers('x-trace-id') traceIdHeader?: string,
    @Query('parentAttemptId') parentAttemptId?: string,
    @Query('parentComponentId') parentComponentId?: string,
  ) {
    return this.speakingService.createUploadIntent(
      exerciseId,
      req.user.id,
      dto,
      traceIdHeader,
      req.user.role,
      parentAttemptId && parentComponentId
        ? {
            attemptId: Number(parentAttemptId),
            componentId: Number(parentComponentId),
          }
        : undefined,
    );
  }

  // The AI grading is taken in the service, after a replay is answered
  // (audit follow-up 2026-11-18): the guard took one for a retried finalize.
  @UseGuards(JwtAuthGuard)
  @Post('upload-intents/:uploadIntentId/finalize')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Phase 2: Xác nhận hoàn tất upload trực tiếp lên R2 & Enqueue chấm điểm',
    description:
      'Backend xác thực tồn tại và dung lượng file trên R2 qua HEAD request, lưu bản ghi bài nộp và đẩy job vào BullMQ.',
  })
  @ApiResponse({
    status: 202,
    description:
      'Bài nộp được xác nhận thành công và chuyển vào hàng đợi chấm điểm',
  })
  finalizeUpload(
    @Param('uploadIntentId') uploadIntentId: string,
    @Request() req: any,
    @Headers('x-trace-id') traceIdHeader?: string,
  ) {
    return this.speakingService.finalizeUploadForLearner(
      uploadIntentId,
      req.user.id,
      traceIdHeader,
      req.user.role,
    );
  }

  // The AI grading is taken in the service (see finalize).
  @UseGuards(JwtAuthGuard)
  @Post('exercises/:id/submit')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      '[Legacy Proxy Fallback] Nộp audio để AI chấm phát âm (Bất đồng bộ - Durable Queue)',
    description:
      'Upload file audio WAV mono 16kHz qua NestJS API buffer. Giữ lại tương thích ngược và làm cơ chế dự phòng an toàn.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    description: 'Khóa chống trùng lặp duy nhất cho mỗi lần bấm nộp bài',
    required: true,
  })
  @ApiResponse({
    status: 202,
    description: 'Yêu cầu chấm điểm đã được tiếp nhận thành công',
    schema: {
      type: 'object',
      properties: {
        submissionId: { type: 'number', example: 123 },
        status: { type: 'string', example: 'PENDING' },
        pollUrl: { type: 'string', example: '/speaking/submissions/123' },
        acceptedAt: { type: 'string', example: '2026-09-09T00:00:00.000Z' },
      },
    },
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'File audio giọng đọc (16kHz mono PCM WAV)',
    schema: {
      type: 'object',
      required: ['audio'],
      properties: {
        audio: {
          type: 'string',
          format: 'binary',
          description: 'File audio (.wav) - tối đa 10MB',
        },
      },
    },
  })
  @UseInterceptors(FileInterceptor('audio'))
  submitAudio(
    @Param('id', ParseIntPipe) exerciseId: number,
    @Request() req: any,
    @Headers('idempotency-key') idempotencyKey: string,
    @Headers('x-trace-id') traceIdHeader: string | undefined,
    @UploadedFile(
      new ParseFilePipe({
        validators: [new MaxFileSizeValidator({ maxSize: 10 * 1024 * 1024 })],
      }),
    )
    audio: Express.Multer.File,
    @Query('parentAttemptId') parentAttemptId?: string,
    @Query('parentComponentId') parentComponentId?: string,
  ) {
    return this.speakingService.submitAudioForLearner(
      exerciseId,
      req.user.id,
      audio,
      idempotencyKey,
      traceIdHeader,
      req.user.role,
      parentAttemptId && parentComponentId
        ? {
            attemptId: Number(parentAttemptId),
            componentId: Number(parentComponentId),
          }
        : undefined,
    );
  }

  @Get('submissions/my')
  @ApiOperation({ summary: 'Xem lịch sử bài luyện phát âm của tôi' })
  getMySubmissions(@Request() req: any) {
    return this.speakingService.getMySubmissions(req.user.id);
  }

  @Get('my-submissions')
  @ApiOperation({ summary: 'Compatibility: xem lịch sử bài luyện phát âm' })
  getMySubmissionsLegacy(@Request() req: any) {
    return this.speakingService.getMySubmissions(req.user.id);
  }

  @Get('submissions/:submissionId')
  @ApiOperation({
    summary: 'Tra cứu trạng thái và kết quả bài nộp phát âm',
    description:
      'Chỉ chủ sở hữu bài nộp hoặc Admin mới có quyền truy cập. Trả về thông tin trạng thái, điểm số và audio an toàn.',
  })
  getSubmission(
    @Param('submissionId', ParseIntPipe) submissionId: number,
    @Request() req: any,
  ) {
    return this.speakingService.getSubmission(submissionId, req.user);
  }

  @Get('submissions/:submissionId/audio')
  @ApiOperation({
    summary: 'Lấy đường dẫn URL audio có chữ ký bảo mật ngắn hạn',
  })
  getSubmissionAudio(
    @Param('submissionId', ParseIntPipe) submissionId: number,
    @Request() req: any,
  ) {
    return this.speakingService.getAudioSignedUrl(submissionId, req.user);
  }

  // No AiRateLimitGuard: it would take one of the learner's daily AI gradings.
  // The service has its own allowance and caches each word for everybody.
  @Post('word-ipa')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Phiên âm IPA của từng từ dưới kết quả bài nói',
    description:
      'Nhận tối đa 40 từ đơn tiếng Anh, trả { ipa: { từ: "/…/" } }. Từ chưa có phiên âm hoặc không hợp lệ bị bỏ khỏi kết quả; không bao giờ báo lỗi chỉ vì thiếu phiên âm.',
  })
  @ApiResponse({ status: 200, description: 'Bảng từ → phiên âm IPA' })
  async wordIpa(@Body() dto: WordIpaRequestDto, @Request() req: any) {
    return { ipa: await this.wordIpaService.lookup(req.user.id, dto.words) };
  }

  @Post('tts')
  // A sample voice is not a grading: no daily AI allowance, only a per-minute
  // limit against bursts (owner 2026-12-15).
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Tạo giọng đọc mẫu chuẩn Neural TTS (US/UK)',
    description:
      'Hỗ trợ chỉnh giọng Mỹ/Anh và tốc độ đọc (0.5x, 0.75x, 1x, 1.25x, 1.5x) trả về định dạng audio/mpeg.',
  })
  @ApiResponse({
    status: 200,
    description: 'Audio file stream MP3',
  })
  async generateTts(@Body() dto: TtsRequestDto, @Res() res: Response) {
    const audioBuffer = await this.speakingService.generateTts(
      dto.text,
      dto.accent,
      dto.rate,
    );

    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Length': audioBuffer.length,
      'Cache-Control': 'public, max-age=604800, immutable',
    });

    res.send(audioBuffer);
  }

  @UseGuards(AiRateLimitGuard)
  @Post('part3-5/submit')
  @ApiOperation({
    summary:
      'Chấm điểm TOEIC Speaking Part 3-5 (Trả lời câu hỏi / Nêu giải pháp / Ý kiến)',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        promptText: { type: 'string', description: 'Nội dung câu hỏi đề bài' },
        studentResponse: {
          type: 'string',
          description: 'Bài nói hoặc lời nói của học viên',
        },
      },
    },
  })
  submitPart3To5(
    @Body('promptText') promptText: string,
    @Body('studentResponse') studentResponse: string,
  ) {
    return this.speakingService.evaluateSpeakingPart3To5(
      promptText,
      studentResponse,
    );
  }
}
