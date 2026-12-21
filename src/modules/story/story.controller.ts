import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { StoryAccuseDto, StoryAnswerDto, StoryHintDto } from './dto/story.dto';
import { StoryOpenGuard, isStoryOpen } from './story.access';
import { StoryService } from './story.service';

@ApiTags('story')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('games/story')
export class StoryController {
  constructor(private readonly story: StoryService) {}

  @Get('status')
  @ApiOperation({
    summary:
      'Trò Thám Tử Bánh Mì đã mở chưa (đóng ở production cho đến khi chủ bật)',
  })
  @ApiResponse({ status: 200, description: '{ open: boolean }' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  status() {
    return { open: isStoryOpen(process.env) };
  }

  @UseGuards(StoryOpenGuard)
  @Get('cases')
  @ApiOperation({
    summary: 'Các vụ án của Thám Tử Bánh Mì và tiến độ của học viên',
  })
  @ApiResponse({
    status: 200,
    description: 'Danh sách vụ án, sao đạt được, thưởng',
  })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  cases(@Request() req: any) {
    return this.story.list(req.user.id);
  }

  @UseGuards(StoryOpenGuard)
  @Post('cases/:id/start')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Mở vụ án (bắt đầu lần đầu) và trả về cảnh đang chơi',
  })
  @ApiResponse({ status: 200, description: 'Cảnh hiện tại, không có đáp án' })
  @ApiResponse({ status: 404, description: 'Không có vụ án này' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  start(@Request() req: any, @Param('id') id: string) {
    return this.story.start(req.user.id, id);
  }

  @UseGuards(StoryOpenGuard)
  @Get('cases/:id/current')
  @ApiOperation({
    summary: 'Cảnh đang chơi của một vụ án, hoặc null nếu chưa bắt đầu',
  })
  @ApiResponse({ status: 200, description: 'Cảnh hiện tại hoặc null' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  current(@Request() req: any, @Param('id') id: string) {
    return this.story.current(req.user.id, id);
  }

  @UseGuards(StoryOpenGuard)
  @Post('cases/:id/restart')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Chơi lại vụ đã phá để lấy thêm sao (thưởng chỉ trả một lần)',
  })
  @ApiResponse({ status: 200, description: 'Cảnh đầu của lượt chơi mới' })
  @ApiResponse({ status: 400, description: 'Vụ án chưa phá xong' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  restart(@Request() req: any, @Param('id') id: string) {
    return this.story.restart(req.user.id, id);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @UseGuards(StoryOpenGuard)
  @Post('cases/:id/answer')
  @HttpCode(200)
  @ApiOperation({ summary: 'Trả lời câu đang hỏi' })
  @ApiResponse({
    status: 200,
    description:
      'Đúng hay sai, lời đáp, manh mối mới, cảnh kế tiếp; thưởng khi phá án lần đầu',
  })
  @ApiResponse({
    status: 400,
    description: 'Đáp án không hợp lệ hoặc không có câu để trả lời',
  })
  @ApiResponse({ status: 409, description: 'Câu hỏi đã đổi' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  answer(
    @Request() req: any,
    @Param('id') id: string,
    @Body() dto: StoryAnswerDto,
  ) {
    return this.story.answer(req.user.id, id, dto);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @UseGuards(StoryOpenGuard)
  @Post('cases/:id/hint')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Hỏi thú ảo: dịch tiếng Việt và loại một đáp án sai (tối đa 3 lần mỗi vụ)',
  })
  @ApiResponse({ status: 200, description: 'Bản dịch và đáp án bị loại' })
  @ApiResponse({ status: 400, description: 'Hết lượt gợi ý' })
  @ApiResponse({ status: 409, description: 'Câu hỏi đã đổi' })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  hint(
    @Request() req: any,
    @Param('id') id: string,
    @Body() dto: StoryHintDto,
  ) {
    return this.story.hint(req.user.id, id, dto);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @UseGuards(StoryOpenGuard)
  @Post('cases/:id/accuse')
  @HttpCode(200)
  @ApiOperation({ summary: 'Buộc tội một nghi phạm bằng hai manh mối' })
  @ApiResponse({ status: 200, description: 'Kết quả buộc tội và cảnh kế tiếp' })
  @ApiResponse({
    status: 400,
    description: 'Chưa tới bảng manh mối hoặc dữ liệu sai',
  })
  @ApiResponse({ status: 401, description: 'Chưa đăng nhập' })
  accuse(
    @Request() req: any,
    @Param('id') id: string,
    @Body() dto: StoryAccuseDto,
  ) {
    return this.story.accuse(req.user.id, id, dto);
  }
}
