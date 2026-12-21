import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  MaxLength,
} from 'class-validator';

export class StoryAnswerDto {
  @ApiProperty({
    example: 'counter-q1',
    description: 'Câu đang hỏi (để chắc client và server cùng một câu)',
  })
  @IsString()
  @MaxLength(60)
  questionId!: string;

  @ApiProperty({ example: 'a', description: 'Mã đáp án đã chọn' })
  @IsString()
  @MaxLength(60)
  optionId!: string;
}

export class StoryHintDto {
  @ApiProperty({ example: 'counter-q1', description: 'Câu đang hỏi' })
  @IsString()
  @MaxLength(60)
  questionId!: string;
}

export class StoryAccuseDto {
  @ApiProperty({
    enum: ['ben', 'cora', 'victor'],
    example: 'ben',
    description: 'Người bị buộc tội',
  })
  @IsIn(['ben', 'cora', 'victor'])
  suspectId!: 'ben' | 'cora' | 'victor';

  @ApiProperty({
    example: ['keys', 'key-found'],
    description: 'Đúng hai manh mối đã tìm thấy để chứng minh',
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  clueIds!: string[];
}
