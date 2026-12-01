import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreatePromoCodeDto {
  @ApiProperty({
    example: 'TET2027',
    description: 'Letters, digits and dashes; stored upper-case',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9-]{3,30}$/, {
    message: 'Mã gồm 3–30 chữ, số hoặc dấu gạch ngang.',
  })
  code!: string;

  @ApiProperty({ example: 20, minimum: 1, maximum: 90 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  percentOff!: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  validFrom?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  validTo?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ['PLUS'],
    description: 'Empty or missing = every paid plan',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsIn(['PLUS', 'PRO'], { each: true })
  planCodes?: string[];

  @ApiPropertyOptional({ example: 100, description: 'Missing = no limit' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxRedemptions?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  perUserOnce?: boolean;

  @ApiPropertyOptional({ example: 'Khuyến mãi Tết' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

/**
 * Every field is optional and only the ones sent change. `validTo` and
 * `maxRedemptions` accept null to clear them. `code` is not here on purpose:
 * learners have typed and been sent it, so the whitelist drops it.
 */
export class UpdatePromoCodeDto {
  @ApiPropertyOptional({ description: 'false stops the code at once' })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 90,
    description: 'Locked once the code is on a purchase',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  percentOff?: number;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Empty = every paid plan. Locked once the code is on a purchase',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsIn(['PLUS', 'PRO'], { each: true })
  planCodes?: string[];

  @ApiPropertyOptional({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'null removes the expiry',
  })
  @IsOptional()
  @IsDateString()
  validTo?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description:
      'null removes the limit; not below uses spent plus payments waiting',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxRedemptions?: number | null;

  @ApiPropertyOptional({ example: 'Khuyến mãi Tết', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

export class PromoCodeAdminDto {
  @ApiProperty() id!: number;
  @ApiProperty() code!: string;
  @ApiProperty() percentOff!: number;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  validFrom!: Date | null;
  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  validTo!: Date | null;
  @ApiProperty({ type: [String] }) planCodes!: string[];
  @ApiPropertyOptional({ nullable: true, type: Number })
  maxRedemptions!: number | null;
  @ApiProperty() perUserOnce!: boolean;
  @ApiProperty({ enum: ['ADMIN', 'WINBACK'] }) source!: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  ownerEmail!: string | null;
  @ApiProperty() active!: boolean;
  @ApiPropertyOptional({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ description: 'Completed purchases that used the code' })
  redemptions!: number;
  @ApiProperty({ description: 'Total discount given, VND' })
  discountGivenVnd!: number;
  @ApiProperty({ description: 'Purchases holding the code, in every status' })
  purchaseCount!: number;
  @ApiProperty({
    description: 'Purchases holding the code, waiting for payment',
  })
  openPurchaseCount!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class PromoCodeQueryDto {
  @ApiPropertyOptional({ enum: ['ADMIN', 'WINBACK'] })
  @IsOptional()
  @IsIn(['ADMIN', 'WINBACK'])
  source?: 'ADMIN' | 'WINBACK';

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
