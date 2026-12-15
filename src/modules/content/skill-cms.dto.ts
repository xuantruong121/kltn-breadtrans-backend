import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Min,
  MaxLength,
  ArrayMaxSize,
  ArrayMinSize,
  Matches,
  ValidateNested,
  registerDecorator,
  type ValidationOptions,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { type PracticeLevel, QuizPublicationStatus } from '@prisma/client';
import { SPEAKING_TASK_TYPES } from '../speaking/speaking-contract';
import { PRACTICE_LEVELS } from '../subscription/practice-level';
import { WRITING_KINDS, type WritingKind } from './skill-cms-list';

/** Accepts a string or a plain JSON object (never an array). */
function IsStringOrPlainObject(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isStringOrPlainObject',
      target: target.constructor,
      propertyName,
      options: {
        message: `${propertyName} phải là chuỗi hoặc đối tượng.`,
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' ||
          (!!value && typeof value === 'object' && !Array.isArray(value)),
      },
    });
}

/** Accepts an array or a plain JSON object. */
function IsArrayOrPlainObject(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isArrayOrPlainObject',
      target: target.constructor,
      propertyName,
      options: {
        message: `${propertyName} phải là mảng hoặc đối tượng.`,
        ...options,
      },
      validator: {
        validate: (value: unknown) => !!value && typeof value === 'object',
      },
    });
}

export class SkillContentDto {
  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsIn([...PRACTICE_LEVELS])
  level?: PracticeLevel;

  @IsOptional()
  @IsInt()
  @Min(1)
  timeLimit?: number;

  @IsOptional()
  @IsString()
  passage?: string;

  @IsOptional()
  @IsString()
  topic?: string;

  @IsOptional()
  @IsString()
  mode?: string;

  @IsOptional()
  @IsString()
  accent?: string;

  /** Reading: paragraph array. Listening: metadata object { mode, levels, accents, ... }. */
  @IsOptional()
  @IsArrayOrPlainObject()
  bilingualContent?: unknown[] | Record<string, unknown>;

  @IsOptional()
  @IsString()
  type?: string;

  /**
   * Writing: the kind the admin picked, kept in bilingualContent.writingKind
   * so an empty "Viết câu" or "Viết theo tranh" exercise reopens as itself.
   * TRANSLATION also creates the exercise in the "Dịch câu" topic.
   */
  @IsOptional()
  @IsIn(WRITING_KINDS)
  writingKind?: WritingKind;

  @IsOptional()
  @IsBoolean()
  isPremiumContent?: boolean;

  @IsOptional()
  @IsEnum(QuizPublicationStatus)
  publicationStatus?: QuizPublicationStatus;

  // Speaking set fields. Kept explicit so the admin UI never sends arbitrary JSON.
  // No category: Phân loại folded into Lĩnh vực (2026-11-21), set with PUT
  // :domain/:id/tracks. Its table and columns were dropped (2026-11-22).

  @IsOptional()
  @IsString()
  targetText?: string;

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  audioUrl?: string;

  @IsOptional()
  @IsIn([...PRACTICE_LEVELS])
  difficulty?: PracticeLevel;
}

export class SkillQuestionDto {
  @IsString()
  @IsNotEmpty()
  type!: string;

  @IsObject()
  content!: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

export class ListeningTranscriptSegmentDto {
  @IsString()
  @IsNotEmpty()
  speaker!: string;

  @IsString()
  @IsNotEmpty()
  text!: string;

  @IsOptional()
  @IsString()
  translation?: string;

  /** Explicit voice for this speaker (e.g. en-us-female-01). */
  @IsOptional()
  @IsString()
  voiceKey?: string;

  /**
   * Kept so a question that copies the quiz transcript stays identical to it:
   * the audio builder dedupes blocks on speaker, speakerId, voiceKey, text
   * and translation.
   */
  @IsOptional()
  @IsString()
  speakerId?: string;
}

export class ListeningQuestionContentDto {
  @IsOptional()
  @IsString()
  prompt?: string;

  @IsOptional()
  @IsString()
  text?: string;

  @IsOptional()
  @IsString()
  correctAnswer?: string;

  @IsOptional()
  @IsString()
  audioText?: string;

  @IsOptional()
  @IsString()
  speaker?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ListeningTranscriptSegmentDto)
  transcriptSegments?: ListeningTranscriptSegmentDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  options?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  correctIndex?: number;

  /** Vietnamese text, or { vi, en, evidence } as published content stores it. */
  @IsOptional()
  @IsStringOrPlainObject()
  explanation?: string | Record<string, unknown>;

  @IsOptional()
  @IsIn(['US', 'UK'])
  accent?: 'US' | 'UK';

  @IsOptional()
  @IsIn([...PRACTICE_LEVELS])
  level?: PracticeLevel;

  @IsOptional()
  @IsIn(['LISTENING'])
  skill?: 'LISTENING';

  /** Comprehension: an optional picture the question is about. */
  @IsOptional()
  @IsString()
  imageUrl?: string;
}

export class ListeningQuestionDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['DICTATION', 'DIALOGUE', 'MULTIPLE_CHOICE'])
  type!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => ListeningQuestionContentDto)
  content!: ListeningQuestionContentDto;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

/** One word of help on a "Dịch câu" sentence. */
export class TranslationHintDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  vi!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  en!: string;
}

export class WritingQuestionDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['WRITING'])
  type!: string;

  @IsString()
  @IsNotEmpty()
  prompt!: string;

  @IsOptional()
  @IsString()
  taskType?: string;

  @IsOptional()
  @IsIn([...PRACTICE_LEVELS])
  level?: PracticeLevel;

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  keywords?: string[];

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @Min(1, { each: true })
  wordRange?: number[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sampleSentences?: string[];

  @IsOptional()
  @IsString()
  explanation?: string;

  /** Source, author and licence of a photo the AI draft found. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  imageCredit?: string;

  /** "Dịch câu": the English translations the check accepts (the review queue adds more). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(400, { each: true })
  acceptedAnswers?: string[];

  /** "Dịch câu": word help shown on request. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => TranslationHintDto)
  hints?: TranslationHintDto[];

  /** "Dịch câu": one grammar note shown after a check. */
  @IsOptional()
  @IsString()
  @MaxLength(400)
  grammarTip?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

export class SkillTracksDto {
  @ApiProperty({
    type: [String],
    example: ['IT_SOFTWARE'],
    description:
      'Mã lĩnh vực của nội dung; thay thế danh sách cũ. Chỉ thêm được lĩnh vực đang bật; lĩnh vực đã tắt mà nội dung đang có thì giữ được.',
  })
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/^[A-Z0-9_]{1,40}$/, { each: true })
  tracks!: string[];
}

export class SkillPublishDto {
  @IsEnum(QuizPublicationStatus)
  status!: QuizPublicationStatus;
}

export class SpeakingExerciseDto {
  @IsOptional()
  @IsIn([...SPEAKING_TASK_TYPES])
  taskType?: string;

  @IsString()
  @IsNotEmpty()
  title!: string;

  @IsString()
  @IsNotEmpty()
  targetText!: string;

  @IsOptional()
  @IsIn([...PRACTICE_LEVELS])
  difficulty?: PracticeLevel;

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  audioUrl?: string;

  @IsOptional()
  @IsBoolean()
  isPremiumContent?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  stimulusId?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  order?: number;
}

export class SpeakingExerciseReorderDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  @Min(1, { each: true })
  exerciseIds!: number[];
}
