import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum QueueLogStatus {
  COMPLETED = 'completed',
  FAILED = 'failed',
}

/** Một dòng log cho mỗi lần queue-jobs xử lý xong (thành công hoặc lỗi) một job. */
@Entity({ name: 'queue_logs' })
@Check('chk_queue_logs_status', `status IN ('completed', 'failed')`)
@Index('idx_queue_logs_job_id', ['jobId'])
export class QueueLog {
  @PrimaryGeneratedColumn('increment', {
    type: 'integer',
    primaryKeyConstraintName: 'queue_logs_pkey',
  })
  id: number;

  /** ID job do BullMQ cấp. */
  @Column({ name: 'job_id', type: 'varchar', length: 100 })
  jobId: string;

  @Column({ name: 'job_name', type: 'varchar', length: 100 })
  jobName: string;

  /** Dữ liệu client gửi lên khi tạo job. */
  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  @Column({ type: 'varchar', length: 20 })
  status: QueueLogStatus;

  /** Kết quả xử lý (khi completed). */
  @Column({ type: 'jsonb', nullable: true })
  result: Record<string, unknown> | null;

  /** Thông báo lỗi (khi failed). */
  @Column({ type: 'text', nullable: true })
  error: string | null;

  /** Số lần đã thử xử lý job này. */
  @Column({ type: 'integer', default: 1 })
  attempt: number;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz' })
  finishedAt: Date;

  @Column({ name: 'duration_ms', type: 'integer' })
  durationMs: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
