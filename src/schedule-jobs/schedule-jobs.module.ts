import { Module } from '@nestjs/common';
import { ScheduleJobsService } from './schedule-jobs.service';

@Module({
  providers: [ScheduleJobsService],
})
export class ScheduleJobsModule {}
