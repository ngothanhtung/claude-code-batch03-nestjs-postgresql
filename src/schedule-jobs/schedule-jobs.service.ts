import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

@Injectable()
export class ScheduleJobsService {
  private readonly logger = new Logger(ScheduleJobsService.name);

  /**
   * Chạy định kỳ mỗi 30 giây (vào giây :00 và :30 của mỗi phút).
   * Minh họa: chỉ in ra console.
   */
  @Cron(CronExpression.EVERY_30_SECONDS, { name: 'print-every-30s' })
  handleEvery30Seconds(): void {
    this.logger.log(`Scheduled job chạy lúc ${new Date().toISOString()}`);
  }
}
