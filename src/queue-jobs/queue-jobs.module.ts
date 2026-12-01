import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { QueueLog } from './entities/queue-log.entity';
import { QUEUE_JOBS_QUEUE } from './queue-jobs.constants';
import { QueueJobsController } from './queue-jobs.controller';
import { QueueJobsProcessor } from './queue-jobs.processor';
import { QueueJobsService } from './queue-jobs.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([QueueLog]),
    BullModule.registerQueue({
      name: QUEUE_JOBS_QUEUE,
      defaultJobOptions: {
        // Lịch sử lâu dài nằm ở bảng queue_logs; Redis chỉ giữ job gần đây.
        removeOnComplete: { count: 1000 },
        removeOnFail: { count: 5000 },
      },
    }),
  ],
  controllers: [QueueJobsController],
  providers: [QueueJobsService, QueueJobsProcessor],
})
export class QueueJobsModule {}
