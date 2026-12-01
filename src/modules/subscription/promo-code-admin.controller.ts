import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CreatePromoCodeDto,
  PromoCodeAdminDto,
  PromoCodeQueryDto,
  UpdatePromoCodeDto,
} from './dto/promo-code-admin.dto';
import { PromoCodeAdminService } from './promo-code-admin.service';

type AdminRequest = { user: { id: number } };

@ApiTags('admin-promo-codes')
@ApiBearerAuth()
@Controller('admin/promo-codes')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class PromoCodeAdminController {
  constructor(private readonly promoCodes: PromoCodeAdminService) {}

  @Get()
  @ApiOperation({
    summary: 'List promo codes with their usage, one page at a time',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    description:
      '{ data: PromoCodeAdminDto[], meta: { total, page, limit, totalPages } }',
  })
  list(@Query() query: PromoCodeQueryDto) {
    return this.promoCodes.list(query.source, query.page, query.limit);
  }

  @Post()
  @ApiOperation({ summary: 'Create a promo code' })
  @ApiResponse({ status: HttpStatus.CREATED, type: PromoCodeAdminDto })
  @ApiResponse({ status: HttpStatus.CONFLICT, description: 'Code exists' })
  create(
    @Body() dto: CreatePromoCodeDto,
    @Request() request: AdminRequest,
  ): Promise<PromoCodeAdminDto> {
    return this.promoCodes.create(dto, request.user.id);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Edit a promo code or switch it on or off; only the fields sent change',
  })
  @ApiResponse({ status: HttpStatus.OK, type: PromoCodeAdminDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'Expiry in the past or before the start',
  })
  @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Unknown code' })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'Locked: discount or plans of a used code, a limit below what is spent, or a win-back code',
  })
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePromoCodeDto,
  ): Promise<PromoCodeAdminDto> {
    return this.promoCodes.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a promo code nobody has used; a used one is switched off',
  })
  @ApiResponse({ status: HttpStatus.OK, description: 'Deleted: { id }' })
  @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Unknown code' })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'The code is on a purchase, or is a win-back code',
  })
  remove(@Param('id', ParseIntPipe) id: number): Promise<{ id: number }> {
    return this.promoCodes.remove(id);
  }
}
