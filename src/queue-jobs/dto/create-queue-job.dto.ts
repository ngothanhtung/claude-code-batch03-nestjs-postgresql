import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { trim } from '../../task-management/common/transforms';

export class CreateQueueJobDto {
  /** Mô tả ngắn cho tác vụ cần xử lý. */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  message: string;

  @ApiPropertyOptional({
    description: 'Dữ liệu tuỳ ý (object JSON) kèm theo tác vụ.',
    type: 'object',
    additionalProperties: true,
    example: { orderId: 123, email: 'user@example.com' },
  })
  @IsOptional()
  @IsObject()
  data?: Record<string, unknown>;
}
