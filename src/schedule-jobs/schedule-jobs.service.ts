import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

@Injectable()
export class ScheduleJobsService {
  private readonly logger = new Logger(ScheduleJobsService.name);

  /**
   * Chạy định kỳ mỗi 7 giây.
   * Minh họa: chỉ in ra console.
   */
  @Cron('*/7 * * * * *')
  handleEvery30Seconds(): void {
    this.logger.log(`Scheduled job chạy lúc ${new Date().toISOString()}`);
  }

  /**
   * Chạy hằng ngày lúc 21:00 theo giờ Việt Nam.
   * CronExpression.EVERY_DAY_AT_9PM tương đương '0 21 * * *'.
   * Khai báo timeZone để job vẫn chạy đúng 21:00 (giờ VN)
   * kể cả khi server được deploy ở múi giờ khác (ví dụ UTC).
   * Minh họa: chỉ in ra console.
   */
  @Cron(CronExpression.EVERY_DAY_AT_9PM, {
    name: 'daily-at-21h',
    timeZone: 'Asia/Ho_Chi_Minh',
  })
  handleDailyAt21h(): void {
    this.logger.log(`Daily job 21:00 chạy lúc ${new Date().toISOString()}`);
  }
}
