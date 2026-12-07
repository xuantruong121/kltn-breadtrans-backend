import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';

import { MAX_IPA_WORDS } from '../word-ipa.logic';

export class WordIpaRequestDto {
  @ApiProperty({
    description: `Các từ tiếng Anh cần phiên âm IPA (tối đa ${MAX_IPA_WORDS} từ, mỗi từ một từ đơn). Từ không hợp lệ bị bỏ qua.`,
    example: ['tour', 'city', 'starts'],
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IPA_WORDS)
  @IsString({ each: true })
  words: string[];
}
