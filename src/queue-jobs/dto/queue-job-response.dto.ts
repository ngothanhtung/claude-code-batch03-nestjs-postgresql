import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const JOB_STATES = [
  'waiting',
  'delayed',
  'active',
  'completed',
  'failed',
  'paused',
  'prioritized',
  'waiting-children',
  'unknown',
];

/** Trả về ngay khi job được đưa vào queue (chưa xử lý). */
export class QueueJobAcceptedDto {
  /** ID job do BullMQ cấp — dùng để tra cứu trạng thái. */
  jobId: string;

  /** Loại job. */
  name: string;

  /** Số job đang chờ trong queue (tính cả job vừa thêm). */
  waitingCount: number;
}

/** Trạng thái hiện tại của một job trong queue (Redis). */
export class QueueJobStatusDto {
  jobId: string;

  name: string;

  @ApiProperty({ enum: JOB_STATES, example: 'completed' })
  state: string;

  @ApiProperty({
    description: 'Dữ liệu đã gửi khi tạo job.',
    type: 'object',
    additionalProperties: true,
  })
  data: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Kết quả xử lý (khi `completed`).',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  result: Record<string, unknown> | null;

  /** Lý do lỗi (khi `failed`). */
  failedReason: string | null;

  /** Số lần đã thử xử lý. */
  attemptsMade: number;

  /** Thời điểm job được đưa vào queue. */
  createdAt: Date;

  /** Thời điểm worker bắt đầu xử lý. */
  processedAt: Date | null;

  /** Thời điểm xử lý xong. */
  finishedAt: Date | null;
}
