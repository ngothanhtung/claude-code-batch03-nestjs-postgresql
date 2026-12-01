import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { QueueLog, QueueLogStatus } from '../entities/queue-log.entity';

export class QueueLogResponseDto {
  id: number;

  jobId: string;

  jobName: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  payload: Record<string, unknown>;

  @ApiProperty({ enum: QueueLogStatus })
  status: QueueLogStatus;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  result: Record<string, unknown> | null;

  error: string | null;

  attempt: number;

  startedAt: Date;

  finishedAt: Date;

  durationMs: number;

  createdAt: Date;

  static fromEntity(log: QueueLog): QueueLogResponseDto {
    const dto = new QueueLogResponseDto();
    dto.id = log.id;
    dto.jobId = log.jobId;
    dto.jobName = log.jobName;
    dto.payload = log.payload;
    dto.status = log.status;
    dto.result = log.result;
    dto.error = log.error;
    dto.attempt = log.attempt;
    dto.startedAt = log.startedAt;
    dto.finishedAt = log.finishedAt;
    dto.durationMs = log.durationMs;
    dto.createdAt = log.createdAt;
    return dto;
  }
}
