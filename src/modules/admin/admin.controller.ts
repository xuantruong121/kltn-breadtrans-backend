import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  ParseIntPipe,
  DefaultValuePipe,
  Request,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminDictionaryService } from './admin-dictionary.service';
import { RetentionMetricsService } from './retention-metrics.service';
import { AiReviewCostsService } from './ai-review-costs.service';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiResponse,
} from '@nestjs/swagger';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuditView } from '../../common/decorators/audit-view.decorator';
import { Role, TopicCategory } from '@prisma/client';
import { CreateUserDto, UpdateUserDto } from './dto/admin-user.dto';
import {
  CreateDictionaryEntryDto,
  UpdateDictionaryEntryDto,
} from './dto/admin-dictionary.dto';
import {
  CreateVocabTopicDto,
  UpdateVocabTopicDto,
  CreateVocabWordDto,
  UpdateVocabWordDto,
  ReorderVocabWordsDto,
} from '../vocab/dto';

@ApiTags('admin')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@ApiBearerAuth()
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly dictionaryService: AdminDictionaryService,
    private readonly retentionMetrics: RetentionMetricsService,
    private readonly aiReviewCosts: AiReviewCostsService,
    private readonly authService: AuthService,
  ) {}

  @Get('dashboard-stats')
  @ApiOperation({ summary: 'Lay thong ke tong quan cho Admin Dashboard' })
  @ApiResponse({
    status: 200,
    description:
      'range 30d|6m|12m (mac dinh 30d), theo ngay/thang gio Viet Nam. activeStudents chi dem hoc vien co lam bai hoac hoat dong hoc trong khoang, khong dem dang nhap. stats.previous va finance.previous la cung so do cua ky truoc (30 ngay / 6 / 12 thang truoc do). newStudentsWithDiagnostic: hoc vien moi da hoan thanh bai danh gia dau vao (chi dem, khong co trinh do). finance.plansEndingSoon: hoc vien co goi tra phi het han trong 7 ngay ma khong co goi nao sau do. waitingSince: thoi diem cua muc cho lau nhat moi hang Can xu ly. gamification.flow: Banh Mi hoc vien nhan (issued) va tieu (spent) trong khoang, tinh rong theo tung nguon (cuoc, tra lai, thang cung mot tro choi; mua va hoan tien), adminAdjusted la quan tri vien dieu chinh, tach rieng; khong tinh SEED_FIXTURE, LEGACY_RECONCILIATION. Doanh thu (finance) va luot doi qua (gamification.totalOrders/approvedOrders) tinh trong khoang da chon; pendingOrders, totalBreads, activeSubscriptionsCount la hien tai. monthlyTrends.activityCount gom bai nop, bai noi, ngu phap, luyen de, noi dung, danh gia dau vao. contentBreakdown: vocabDecks, grammarTopics, listeningLessons, readingLessons, writingLessons, speakingSets (chi luyen ky nang), exams, mediaTopics.',
  })
  getDashboardStats(@Query('range') range?: string) {
    return this.adminService.getDashboardStats(range);
  }

  @Get('retention-metrics')
  @ApiOperation({
    summary:
      'Chi so giu chan theo tuan: D1/D7/D30 theo dot dang ky, ti le chuoi >= 7 ngay, gia han va quay lai',
  })
  @ApiQuery({ name: 'weeks', required: false, type: Number })
  @ApiResponse({ status: 200, description: 'Bang chi so theo tuan' })
  getRetentionMetrics(@Query('weeks') weeks?: string) {
    return this.retentionMetrics.getMetrics(weeks ? Number(weeks) : undefined);
  }

  @Get('users')
  @AuditView()
  @ApiOperation({ summary: 'Lay danh sach tat ca nguoi dung' })
  getAllUsers(@Query('role') role?: string) {
    return this.adminService.getAllUsers(role);
  }

  @Get('users/:id/learning-tracking')
  @AuditView()
  @ApiOperation({
    summary: 'Admin xem tổng quan học tập của một học viên',
  })
  getLearnerLearningTracking(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.getLearnerLearningTracking(id);
  }

  @Get('users/:id/learning-tracking/:section')
  @AuditView()
  @ApiOperation({
    summary: 'Admin xem một trang của một mục trong hồ sơ học viên',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description:
      'section: listening|speaking|reading|writing|vocabulary|grammar|exams|activity. Trả items, total, page, pageSize.',
  })
  @ApiResponse({ status: 404, description: 'Không có mục này' })
  getLearnerTrackingPage(
    @Param('id', ParseIntPipe) id: number,
    @Param('section') section: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.adminService.getLearnerTrackingPage(id, section, page);
  }

  @Post('users')
  @ApiOperation({
    summary: 'Admin tạo tài khoản mới (Học viên hoặc Quản trị viên)',
  })
  @ApiResponse({ status: 409, description: 'Email đã tồn tại.' })
  createUser(@Body() dto: CreateUserDto) {
    return this.adminService.createUser(dto);
  }

  @Post('users/:id/send-password-reset')
  @ApiOperation({
    summary:
      'Admin gui email dat lai mat khau cho nguoi dung (lien ket mot lan, 15 phut)',
  })
  @ApiResponse({
    status: 201,
    description:
      'status: SENT da gui | COOLDOWN gui qua gan nhau (1 phut) | UNDELIVERABLE email thuoc mien thu nghiem, khong nhan duoc thu | EMAIL_FAILED loi gui thu.',
  })
  @ApiResponse({ status: 404, description: 'Nguoi dung khong ton tai.' })
  sendPasswordReset(@Param('id', ParseIntPipe) id: number) {
    return this.authService.sendPasswordResetForAdmin(id);
  }

  @Patch('users/:id')
  @ApiOperation({
    summary:
      'Admin cập nhật thông tin người dùng (Họ tên, SĐT, Role, Password)',
  })
  updateUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateUserDto,
  ) {
    return this.adminService.updateUser(id, dto);
  }

  @Delete('users/:id')
  @ApiOperation({ summary: 'Admin xoa tai khoan nguoi dung' })
  deleteUser(@Param('id', ParseIntPipe) id: number, @Request() req: any) {
    return this.adminService.deleteUser(id, req.user?.id);
  }

  // ============== DICTIONARY STORE (F13) ==============
  @Get('dictionary')
  @ApiOperation({
    summary:
      'Admin: Kho tu dien, phan trang, loc theo trang thai/nguon/tu loai/thieu truong',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'pageSize', required: false })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['APPROVED', 'PENDING_REVIEW', 'REJECTED'],
  })
  @ApiQuery({
    name: 'source',
    required: false,
    enum: ['CURATED', 'EXTERNAL', 'AI'],
  })
  @ApiQuery({ name: 'pos', required: false })
  @ApiQuery({
    name: 'missing',
    required: false,
    enum: ['ipa', 'audio', 'example'],
  })
  @ApiResponse({ status: 200, description: 'items, total, statusCounts' })
  listDictionary(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('source') source?: string,
    @Query('pos') pos?: string,
    @Query('missing') missing?: string,
  ) {
    return this.dictionaryService.list({
      page: Number(page),
      pageSize: Number(pageSize),
      q,
      status,
      source,
      pos,
      missing,
    });
  }

  // Declared before dictionary/:id, or "phonetics" would be read as an id.
  @Get('dictionary/phonetics')
  @ApiOperation({
    summary:
      'Admin: Phien am US/UK va audio cua mot tu theo tu dien ngoai, khong ghi gi vao kho',
  })
  @ApiQuery({ name: 'word', required: true })
  @ApiQuery({ name: 'pos', required: false })
  @ApiResponse({
    status: 200,
    description:
      'found, unavailable, ipaUs, ipaUk, usIsShared, ukIsShared, audioUs, audioUk',
  })
  @ApiResponse({ status: 400, description: 'Khong phai mot tu hop le' })
  dictionaryPhonetics(@Query('word') word: string, @Query('pos') pos?: string) {
    return this.dictionaryService.phonetics(word, pos);
  }

  @Get('dictionary/:id')
  @ApiOperation({ summary: 'Admin: Mot muc tu dien va cac bo dang dung no' })
  @ApiResponse({ status: 404, description: 'Khong co muc nay' })
  getDictionaryEntry(@Param('id', ParseIntPipe) id: number) {
    return this.dictionaryService.get(id);
  }

  @Post('dictionary')
  @ApiOperation({ summary: 'Admin: Them muc tu dien (da duyet)' })
  @ApiResponse({ status: 409, description: 'Tu va tu loai da co trong kho' })
  createDictionaryEntry(
    @Body() dto: CreateDictionaryEntryDto,
    @Request() req: { user: { id: number } },
  ) {
    return this.dictionaryService.create(dto, req.user.id);
  }

  @Patch('dictionary/:id')
  @ApiOperation({
    summary: 'Admin: Sua muc tu dien (ap dung cho moi bo va moi lan tra)',
  })
  @ApiResponse({
    status: 409,
    description: 'Trung tu/tu loai, hoac hoc vien da hoc tu nay',
  })
  updateDictionaryEntry(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateDictionaryEntryDto,
  ) {
    return this.dictionaryService.update(id, dto);
  }

  @Post('dictionary/:id/approve')
  @ApiOperation({ summary: 'Admin: Duyet muc tu dien' })
  approveDictionaryEntry(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: { id: number } },
  ) {
    return this.dictionaryService.approve(id, req.user.id);
  }

  @Post('dictionary/:id/reject')
  @ApiOperation({ summary: 'Admin: Loai muc tu dien (khong dung khi tra)' })
  @ApiResponse({ status: 409, description: 'Muc dang nam trong bo flashcard' })
  rejectDictionaryEntry(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: { id: number } },
  ) {
    return this.dictionaryService.reject(id, req.user.id);
  }

  @Delete('dictionary/:id')
  @ApiOperation({ summary: 'Admin: Xoa muc tu dien chua bo nao dung' })
  @ApiResponse({ status: 409, description: 'Muc dang nam trong bo flashcard' })
  deleteDictionaryEntry(@Param('id', ParseIntPipe) id: number) {
    return this.dictionaryService.remove(id);
  }

  // ============== VOCAB MANAGEMENT (PHASE 4 CMS) ==============
  @Get('vocab/topics')
  @ApiOperation({
    summary: 'Admin: Danh sach bo tu vung; gui page de nhan mot trang da loc',
  })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'pageSize', required: false })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'category', required: false })
  @ApiQuery({
    name: 'level',
    required: false,
    description: 'STARTER, BASIC, INTERMEDIATE, ADVANCED hoac NONE',
  })
  @ApiQuery({ name: 'status', required: false, enum: ['DRAFT', 'PUBLISHED'] })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['NEWEST', 'OLDEST', 'TITLE', 'LEVEL', 'FEWEST'],
  })
  @ApiResponse({
    status: 200,
    description:
      'Mang (khong co page) hoac { items, total, page, pageSize, facets }',
  })
  getVocabTopics(@Query() query: Record<string, string | undefined>) {
    return this.adminService.getVocabTopics(query);
  }

  @Get('vocab/topics/:id/summary')
  @ApiOperation({
    summary: 'Admin: Chu de tu vung kem so lieu cho checklist (khong kem tu)',
  })
  getVocabTopicSummary(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.getVocabTopicSummary(id);
  }

  @Get('vocab/topics/:id/words')
  @ApiOperation({ summary: 'Admin: Danh sach tu cua chu de, phan trang' })
  getVocabWordsPage(
    @Param('id', ParseIntPipe) id: number,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('q') q?: string,
  ) {
    return this.adminService.getVocabWordsPage(id, {
      page: Number(page),
      pageSize: Number(pageSize),
      q,
    });
  }

  @Post('vocab/topics/:topicId/words/:wordId/move')
  @ApiOperation({ summary: 'Admin: Doi vi tri mot tu len (-1) hoac xuong (1)' })
  moveVocabWord(
    @Param('topicId', ParseIntPipe) topicId: number,
    @Param('wordId', ParseIntPipe) wordId: number,
    @Body('direction') direction: number,
  ) {
    return this.adminService.moveVocabWord(
      topicId,
      wordId,
      direction < 0 ? -1 : 1,
    );
  }

  @Get('vocab/topics/:id')
  @ApiOperation({ summary: 'Admin: Chi tiet chu de tu vung kem danh sach tu' })
  getVocabTopicDetail(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.getVocabTopicDetail(id);
  }

  @Post('vocab/topics')
  @ApiOperation({ summary: 'Admin: Tao chu de tu vung moi (DRAFT)' })
  createVocabTopic(@Body() dto: CreateVocabTopicDto) {
    return this.adminService.createVocabTopic(dto);
  }

  @Patch('vocab/topics/:id')
  @ApiOperation({ summary: 'Admin: Cap nhat thong tin chu de tu vung' })
  updateVocabTopic(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateVocabTopicDto,
  ) {
    return this.adminService.updateVocabTopic(id, dto);
  }

  @Post('vocab/topics/:id/publish')
  @ApiOperation({
    summary: 'Admin: Kiem tra hop le va xuat ban chu de tu vung',
  })
  publishVocabTopic(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.publishVocabTopic(id);
  }

  @Post('vocab/topics/:id/unpublish')
  @ApiOperation({ summary: 'Admin: Go xuat ban (chuyen ve DRAFT)' })
  unpublishVocabTopic(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.unpublishVocabTopic(id);
  }

  @Delete('vocab/topics/:id')
  @ApiOperation({
    summary: 'Admin: Xoa chu de tu vung (bao ve lich su hoc tap)',
  })
  deleteVocabTopic(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.deleteVocabTopic(id);
  }

  @Post('vocab/topics/:id/words')
  @ApiOperation({ summary: 'Admin: Them tu vung vao chu de' })
  addVocabWord(
    @Param('id', ParseIntPipe) topicId: number,
    @Body() dto: CreateVocabWordDto,
  ) {
    return this.adminService.addVocabWord(topicId, dto);
  }

  @Patch('vocab/topics/:topicId/words/:wordId')
  @ApiOperation({ summary: 'Admin: Cap nhat tu vung' })
  updateVocabWord(
    @Param('topicId', ParseIntPipe) topicId: number,
    @Param('wordId', ParseIntPipe) wordId: number,
    @Body() dto: UpdateVocabWordDto,
  ) {
    return this.adminService.updateVocabWord(topicId, wordId, dto);
  }

  @Delete('vocab/topics/:topicId/words/:wordId')
  @ApiOperation({ summary: 'Admin: Xoa tu vung (bao ve lich su hoc tap)' })
  deleteVocabWord(
    @Param('topicId', ParseIntPipe) topicId: number,
    @Param('wordId', ParseIntPipe) wordId: number,
  ) {
    return this.adminService.deleteVocabWord(topicId, wordId);
  }

  @Post('vocab/topics/:id/reorder-words')
  @ApiOperation({ summary: 'Admin: Sap xep thu tu tu vung trong chu de' })
  reorderVocabWords(
    @Param('id', ParseIntPipe) topicId: number,
    @Body() dto: ReorderVocabWordsDto,
  ) {
    return this.adminService.reorderVocabWords(topicId, dto.wordIds);
  }

  // ============== SPEAKING MANAGEMENT ==============
  @Get('speaking/exercises')
  @ApiOperation({ summary: 'Admin: Lay danh sach bai tap phat am' })
  getSpeakingExercises() {
    return this.adminService.getSpeakingExercises();
  }

  @Post('speaking/exercises')
  @ApiOperation({ summary: 'Admin: Tao bai tap phat am moi' })
  createSpeakingExercise(
    @Body()
    dto: {
      title: string;
      targetText: string;
      category?: TopicCategory;
      difficulty?: string;
    },
  ) {
    return this.adminService.createSpeakingExercise(dto);
  }

  @Delete('speaking/exercises/:id')
  @ApiOperation({ summary: 'Admin: Xoa bai tap phat am' })
  deleteSpeakingExercise(@Param('id', ParseIntPipe) id: number) {
    return this.adminService.deleteSpeakingExercise(id);
  }

  // ============== CLOUD RESOURCES & COST MANAGEMENT (FINOPS) ==============

  @Get('system-costs')
  @ApiOperation({ summary: 'Lay bao cao tong quan chi phi & tai nguyen Cloud' })
  getSystemCosts() {
    return this.adminService.getSystemCostsOverview();
  }

  @Get('system-costs/ai-review')
  @ApiOperation({
    summary:
      'Token va chi phi uoc tinh cua buoc AI kiem dinh dap an, theo nha cung cap va model',
  })
  @ApiQuery({ name: 'days', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description: 'Bang token, luot goi, chi phi uoc tinh',
  })
  getAiReviewCosts(@Query('days') days?: string) {
    return this.aiReviewCosts.getCosts(days ? Number(days) : undefined);
  }

  @Post('system-costs/purge-ai-cache')
  @ApiOperation({ summary: 'Xoa toan bo cache cua Gemini AI tren Redis' })
  purgeAiCache() {
    return this.adminService.purgeAiCache();
  }

  @Post('system-costs/trigger-r2-cleanup')
  @ApiOperation({
    summary: 'Kich hoat quet & don dep file audio cu hon 90 ngay tren R2',
  })
  triggerR2Cleanup() {
    return this.adminService.triggerR2Cleanup();
  }
}
