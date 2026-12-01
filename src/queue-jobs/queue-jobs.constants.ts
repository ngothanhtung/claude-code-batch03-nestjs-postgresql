/** Tên queue BullMQ (dùng chung cho producer và consumer). */
export const QUEUE_JOBS_QUEUE = 'queue-jobs';

/** Tên loại job trong queue. */
export const HEAVY_TASK_JOB = 'heavy-task';

/** Thời gian giả lập cho mỗi tác vụ nặng (ms). */
export const HEAVY_TASK_DURATION_MS = 100_000;

/** Dữ liệu được đưa vào queue cho mỗi job. */
export interface HeavyTaskJobData {
  message: string;
  data?: Record<string, unknown>;
}
