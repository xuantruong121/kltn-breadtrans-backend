import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Post,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { LearningContentType, PracticeSkill } from '@prisma/client';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UpdateLearnerProfileDto } from './dto/learner-profile.dto';
import { LearningItemDto } from './dto/learning-item.dto';
import { LearningPathService } from './learning-path.service';
import { GateService } from './gate.service';
import { StarterRoadmapService } from './starter-roadmap.service';
import { SubmitGateDto } from './dto/submit-gate.dto';

@ApiTags('learning-path')
@Controller('learning-path')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class LearningPathController {
  constructor(
    private readonly learningPath: LearningPathService,
    private readonly gates: GateService,
    private readonly roadmap: StarterRoadmapService,
  ) {}

  @Get('profile')
  @ApiOperation({
    summary: 'Hồ sơ học tập: mục tiêu, hướng nghề, thời gian, mức luyện tập',
  })
  @ApiResponse({
    status: 200,
    description:
      'Hồ sơ và mức từng kỹ năng; track là mã lĩnh vực, trackName là tên admin đặt.',
  })
  getProfile(@Request() req: { user: { id: number } }) {
    return this.learningPath.getProfile(req.user.id);
  }

  @Put('profile')
  @ApiOperation({
    summary: 'Cập nhật hồ sơ học tập (onboarding, tự chọn mức)',
  })
  @ApiResponse({ status: 200, description: 'Hồ sơ sau cập nhật.' })
  @ApiResponse({
    status: 400,
    description: 'Lĩnh vực mới chọn không tồn tại hoặc đã tắt.',
  })
  @ApiResponse({
    status: 409,
    description: 'Đã có mức từ bài đánh giá đầu vào; không tự chọn mức.',
  })
  updateProfile(
    @Request() req: { user: { id: number } },
    @Body() dto: UpdateLearnerProfileDto,
  ) {
    return this.learningPath.updateProfile(req.user.id, dto);
  }

  @Get('gates/:skill')
  @ApiOperation({
    summary:
      'Bài mở khóa mức kế tiếp của một kỹ năng: có hay không, chờ tới khi nào',
  })
  @ApiResponse({ status: 200, description: 'Trạng thái bài mở khóa' })
  gateStatus(
    @Request() req: { user: { id: number } },
    @Param('skill', new ParseEnumPipe(PracticeSkill)) skill: PracticeSkill,
  ) {
    return this.gates.status(req.user.id, skill);
  }

  @Post('gates/:skill/start')
  @ApiOperation({
    summary: 'Bắt đầu bài mở khóa, hoặc mở lại lần đang làm dở',
  })
  @ApiResponse({ status: 201, description: 'Câu hỏi, không kèm đáp án' })
  @ApiResponse({
    status: 409,
    description: 'Không có bài mở khóa, hoặc chưa hết thời gian chờ',
  })
  startGate(
    @Request() req: { user: { id: number } },
    @Param('skill', new ParseEnumPipe(PracticeSkill)) skill: PracticeSkill,
  ) {
    return this.gates.start(req.user.id, skill);
  }

  @Post('gates/attempts/:id/submit')
  @ApiOperation({
    summary: 'Nộp bài mở khóa; đạt thì mở mức. Nộp lại trả kết quả cũ',
  })
  @ApiResponse({
    status: 201,
    description: 'Điểm và đạt hay chưa, không kèm đáp án',
  })
  @ApiResponse({ status: 404, description: 'Không phải lần làm của người này' })
  submitGate(
    @Request() req: { user: { id: number } },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SubmitGateDto,
  ) {
    return this.gates.submit(req.user.id, id, dto.answers);
  }

  @Get('roadmap')
  @ApiOperation({ summary: 'Lộ trình theo mức hiện tại và bước đang tới' })
  @ApiResponse({
    status: 200,
    description: 'Các bước, đã xong hay chưa, bước nào còn khóa',
  })
  async starterRoadmap(@Request() req: { user: { id: number } }) {
    const roadmap = await this.learningPath.levelRoadmap(req.user.id);
    if (roadmap) return roadmap;
    return {
      ...(await this.roadmap.forUser(req.user.id)),
      level: 'STARTER',
      title: 'Lộ trình cho người mất gốc',
    };
  }

  @Get('week')
  @ApiOperation({
    summary: 'Kế hoạch tuần này và ngày dự kiến lên mức kế tiếp',
  })
  @ApiResponse({
    status: 200,
    description: 'Mục tiêu tuần từng kỹ năng và ước tính, không phải cam kết.',
  })
  week(@Request() req: { user: { id: number } }) {
    return this.learningPath.week(req.user.id);
  }

  @Get('progress')
  @ApiOperation({ summary: 'Tiến bộ từng kỹ năng so với lúc xếp mức' })
  @ApiResponse({
    status: 200,
    description: 'Chỉ số luyện tập nội bộ, không phải kết quả năng lực.',
  })
  progress(@Request() req: { user: { id: number } }) {
    return this.learningPath.progress(req.user.id);
  }

  @Get('today')
  @ApiOperation({
    summary: 'Bài luyện hôm nay: khung 4 bài, mỗi kỹ năng một bài',
    description:
      '`slots`: Nghe, Đọc, Nói, Viết; ô đã luyện trong ngày ghi DONE. `balance`: khi một kỹ năng được luyện nhiều trong ngày (từ 20 phút hoặc 3 bài) mà còn kỹ năng chưa luyện, gợi ý các kỹ năng đó.',
  })
  @ApiResponse({
    status: 200,
    description: 'Khung 4 ô, gợi ý cân bằng, bài khác và từ vựng/ngữ pháp.',
  })
  today(@Request() req: { user: { id: number } }) {
    return this.learningPath.today(req.user.id);
  }

  @Get('quest-targets')
  @ApiOperation({
    summary: 'Nút nhiệm vụ hằng ngày mở bài nào',
    description:
      'Mỗi loại nhiệm vụ trả một bài do bộ gợi ý chọn, đúng loại bài mà nhiệm vụ tính (Nói: bài đọc to hoặc nói tự do, mở ở bài chưa làm hôm nay đầu tiên của bộ). `null` khi không còn bài mở được: client mở danh sách kỹ năng.',
  })
  @ApiResponse({
    status: 200,
    description: 'Bản đồ loại nhiệm vụ → { route, title, skill } hoặc null.',
  })
  questTargets(@Request() req: { user: { id: number } }) {
    return this.learningPath.questTargets(req.user.id);
  }

  @Get('skills/:skill/recommended')
  @ApiOperation({
    summary: 'Đề xuất cho bạn theo kỹ năng (gồm bài còn khóa và lý do)',
  })
  @ApiResponse({ status: 200, description: 'Danh sách đề xuất đã xếp hạng.' })
  recommended(
    @Request() req: { user: { id: number } },
    @Param('skill', new ParseEnumPipe(PracticeSkill)) skill: PracticeSkill,
  ) {
    return this.learningPath.recommendedForSkill(req.user.id, skill);
  }

  @Get('grammar/recommended')
  @ApiOperation({
    summary: 'Đề xuất chủ đề ngữ pháp cho học viên, kèm lý do',
    description:
      'Tối đa 4 chủ đề đã xuất bản, xếp theo mức, chưa làm, cần ôn lại và đã đạt.',
  })
  @ApiResponse({ status: 200, description: 'Danh sách chủ đề đã xếp hạng.' })
  recommendedGrammar(@Request() req: { user: { id: number } }) {
    return this.learningPath.recommendedGrammar(req.user.id);
  }

  @Get('saved')
  @ApiOperation({ summary: 'Bài luyện học viên đã lưu' })
  @ApiResponse({ status: 200, description: 'Danh sách bài đã lưu.' })
  saved(@Request() req: { user: { id: number } }) {
    return this.learningPath.saved(req.user.id);
  }

  @Post('items/save')
  @ApiOperation({ summary: 'Lưu một bài luyện vào lộ trình' })
  @ApiResponse({ status: 201, description: 'Đã lưu.' })
  @ApiResponse({ status: 404, description: 'Không có bài luyện này.' })
  save(@Request() req: { user: { id: number } }, @Body() dto: LearningItemDto) {
    return this.learningPath.saveItem(
      req.user.id,
      dto.contentType,
      dto.contentId,
    );
  }

  @Delete('items/:contentType/:contentId')
  @ApiOperation({ summary: 'Bỏ lưu một bài luyện' })
  @ApiResponse({ status: 200, description: 'Đã bỏ lưu.' })
  unsave(
    @Request() req: { user: { id: number } },
    @Param('contentType', new ParseEnumPipe(LearningContentType))
    contentType: LearningContentType,
    @Param('contentId', ParseIntPipe) contentId: number,
  ) {
    return this.learningPath.unsaveItem(req.user.id, contentType, contentId);
  }
}
