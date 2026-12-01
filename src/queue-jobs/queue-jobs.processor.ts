import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { QueueLogStatus } from './entities/queue-log.entity';
import { HeavyTaskJobData, QUEUE_JOBS_QUEUE } from './queue-jobs.constants';
import { QueueJobsService } from './queue-jobs.service';

/**
 * Consumer của queue `queue-jobs`.
 *
 * `concurrency: 1` → mỗi lần chỉ xử lý MỘT job; các job còn lại nằm chờ
 * trong Redis và được xử lý lần lượt theo thứ tự đưa vào (FIFO).
 * Xử lý xong (thành công hay lỗi) đều ghi một dòng vào bảng `queue_logs`.
 */
@Processor(QUEUE_JOBS_QUEUE, { concurrency: 1 })
export class QueueJobsProcessor extends WorkerHost {
  private readonly logger = new Logger(QueueJobsProcessor.name);

  constructor(private readonly queueJobsService: QueueJobsService) {
    super();
  }

  async process(
    job: Job<HeavyTaskJobData, Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const startedAt = new Date();
    const attempt = job.attemptsMade + 1;
    const base = {
      jobId: String(job.id),
      jobName: job.name,
      payload: job.data,
      attempt,
      startedAt,
    };
    this.logger.log(`▶ Bắt đầu xử lý job #${job.id}: "${job.data.message}"`);

    let result: Record<string, unknown>;
    try {
      result = await this.queueJobsService.runHeavyTask(job.data);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`✖ Job #${job.id} lỗi: ${message}`);
      await this.queueJobsService.writeLog({
        ...base,
        status: QueueLogStatus.FAILED,
        error: message,
        finishedAt: new Date(),
      });
      throw error; // để BullMQ đánh dấu job là failed
    }

    const log = await this.queueJobsService.writeLog({
      ...base,
      status: QueueLogStatus.COMPLETED,
      result,
      finishedAt: new Date(),
    });
    this.logger.log(
      `✔ Xong job #${job.id} sau ${log.durationMs}ms → queue_logs #${log.id}`,
    );
    return result;
  }
}
