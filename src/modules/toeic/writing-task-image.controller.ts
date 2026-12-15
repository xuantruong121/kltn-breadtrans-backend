import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ToeicAiExamService } from './toeic-ai-exam.service';

export class WritingTaskImageDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(600)
  brief: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  keywords?: string[];

  /** `assetId` of the photos already turned down ("Tìm ảnh khác"). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  exclude?: string[];
}

/** Lives here because the photo search and the check belong to this module. */
@ApiTags('Admin Contextual AI')
@Controller('admin/writing/ai')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@ApiBearerAuth()
export class WritingTaskImageController {
  constructor(private readonly exams: ToeicAiExamService) {}

  @Post('task-image')
  @ApiOperation({
    summary: 'Admin: tìm ảnh cho một câu "Viết theo tranh" AI vừa soạn',
  })
  @ApiResponse({ status: 201, description: 'Ảnh, kết quả kiểm và nguồn ảnh' })
  @ApiResponse({ status: 503, description: 'Chưa tìm được ảnh phù hợp' })
  find(@Body() dto: WritingTaskImageDto) {
    return this.exams.findWritingTaskImage(
      dto.brief,
      dto.keywords,
      dto.exclude,
    );
  }
}
