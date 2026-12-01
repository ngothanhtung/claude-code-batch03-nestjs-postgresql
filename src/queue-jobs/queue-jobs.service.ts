import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { setTimeout as sleep } from 'node:timers/promises';
import { Repository } from 'typeorm';
import { CreateQueueJobDto } from './dto/create-queue-job.dto';
import {
  QueueJobAcceptedDto,
  QueueJobStatusDto,
} from './dto/queue-job-response.dto';
import { QueueLogResponseDto } from './dto/queue-log-response.dto';
import { QueueLog, QueueLogStatus } from './entities/queue-log.entity';
import {
  HEAVY_TASK_DURATION_MS,
  HEAVY_TASK_JOB,
  HeavyTaskJobData,
  QUEUE_JOBS_QUEUE,
} from './queue-jobs.constants';

export interface WriteQueueLogInput {
  jobId: string;
  jobName: string;
  payload: HeavyTaskJobData;
  status: QueueLogStatus;
  result?: Record<string, unknown> | null;
  error?: string | null;
  attempt: number;
  startedAt: Date;
  finishedAt: Date;
}

@Injectable()
export class QueueJobsService {
  private readonly logger = new Logger(QueueJobsService.name);

  constructor(
    @InjectQueue(QUEUE_JOBS_QUEUE)
    private readonly queue: Queue<HeavyTaskJobData>,
    @InjectRepository(QueueLog)
    private readonly queueLogs: Repository<QueueLog>,
  ) {}

  // --- Producer: nhận request từ controller, đưa vào queue ------------------

  async enqueue(dto: CreateQueueJobDto): Promise<QueueJobAcceptedDto> {
    const job = await this.queue.add(HEAVY_TASK_JOB, {
      message: dto.message,
      data: dto.data,
    });
    const waitingCount = await this.queue.getWaitingCount();
    this.logger.log(
      `Đã đưa job #${job.id} vào queue (đang chờ: ${waitingCount})`,
    );

    const accepted = new QueueJobAcceptedDto();
    accepted.jobId = String(job.id);
    accepted.name = job.name;
    accepted.waitingCount = waitingCount;
    return accepted;
  }

  async getJobStatus(jobId: string): Promise<QueueJobStatusDto> {
    const job = await this.queue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Không tìm thấy job #${jobId} trong queue`);
    }

    const dto = new QueueJobStatusDto();
    dto.jobId = String(job.id);
    dto.name = job.name;
    dto.state = await job.getState();
    dto.data = { ...job.data };
    dto.result = (job.returnvalue as Record<string, unknown> | null) ?? null;
    dto.failedReason = job.failedReason ?? null;
    dto.attemptsMade = job.attemptsMade;
    dto.createdAt = new Date(job.timestamp);
    dto.processedAt = job.processedOn ? new Date(job.processedOn) : null;
    dto.finishedAt = job.finishedOn ? new Date(job.finishedOn) : null;
    return dto;
  }

  // --- Tác vụ nặng: được gọi bởi QueueJobsProcessor -------------------------

  /** Minh họa một tác vụ nặng: mất HEAVY_TASK_DURATION_MS (5s) cho mỗi job. */
  async runHeavyTask(data: HeavyTaskJobData): Promise<Record<string, unknown>> {
    await sleep(HEAVY_TASK_DURATION_MS);
    return {
      processedMessage: data.message.toUpperCase(),
      processedAt: new Date().toISOString(),
    };
  }

  // --- Logs (Postgres) ------------------------------------------------------

  async writeLog(input: WriteQueueLogInput): Promise<QueueLog> {
    const log = this.queueLogs.create({
      jobId: input.jobId,
      jobName: input.jobName,
      payload: { ...input.payload },
      status: input.status,
      result: input.result ?? null,
      error: input.error ?? null,
      attempt: input.attempt,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      durationMs: input.finishedAt.getTime() - input.startedAt.getTime(),
    });
    return this.queueLogs.save(log);
  }

  async findLogs(limit: number): Promise<QueueLogResponseDto[]> {
    const logs = await this.queueLogs.find({
      order: { id: 'DESC' },
      take: limit,
    });
    return logs.map((log) => QueueLogResponseDto.fromEntity(log));
  }

  async findLogsByJobId(jobId: string): Promise<QueueLogResponseDto[]> {
    const logs = await this.queueLogs.find({
      where: { jobId },
      order: { id: 'DESC' },
    });
    return logs.map((log) => QueueLogResponseDto.fromEntity(log));
  }
}
