import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CanCreate } from '../auth/decorators/roles.decorator';
import { ApiErrorResponses } from '../task-management/common/decorators/api-error-responses.decorator';
import { CreateQueueJobDto } from './dto/create-queue-job.dto';
import { ListQueueLogsQueryDto } from './dto/list-queue-logs-query.dto';
import {
  QueueJobAcceptedDto,
  QueueJobStatusDto,
} from './dto/queue-job-response.dto';
import { QueueLogResponseDto } from './dto/queue-log-response.dto';
import { QueueJobsService } from './queue-jobs.service';

const JOB_ID_PARAM = ApiParam({
  name: 'jobId',
  description: 'ID job do BullMQ cấp (trả về khi tạo job).',
  example: '1',
});

@ApiTags('Queue jobs')
@Controller('queue-jobs')
export class QueueJobsController {
  constructor(private readonly queueJobsService: QueueJobsService) {}

  @Post()
  @CanCreate()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Đưa một tác vụ nặng vào queue',
    description: [
      'Nhận request và đưa tác vụ vào queue `queue-jobs`, **trả về ngay** `202 Accepted` ',
      'kèm `jobId` mà không chờ xử lý.',
      '',
      '- Worker xử lý **lần lượt từng job** (concurrency = 1), mỗi job mất ~5 giây.',
      '- Xử lý xong (thành công hoặc lỗi) sẽ ghi một dòng vào bảng `queue_logs`.',
      '- Theo dõi tiến độ qua `GET /queue-jobs/{jobId}` hoặc `GET /queue-jobs/logs`.',
    ].join('\n'),
  })
  @ApiAcceptedResponse({
    description: 'Đã nhận và đưa vào queue.',
    type: QueueJobAcceptedDto,
  })
  @ApiErrorResponses({ 400: 'Dữ liệu không hợp lệ.' })
  enqueue(@Body() dto: CreateQueueJobDto): Promise<QueueJobAcceptedDto> {
    return this.queueJobsService.enqueue(dto);
  }

  @Get('logs')
  @ApiOperation({
    summary: 'Danh sách log xử lý queue',
    description:
      'Các log mới nhất trong bảng `queue_logs` (mới nhất trước), mặc định 20 dòng, tối đa 100.',
  })
  @ApiOkResponse({ type: QueueLogResponseDto, isArray: true })
  @ApiErrorResponses({ 400: 'Tham số `limit` không hợp lệ.' })
  findLogs(
    @Query() query: ListQueueLogsQueryDto,
  ): Promise<QueueLogResponseDto[]> {
    return this.queueJobsService.findLogs(query.limit);
  }

  @Get(':jobId')
  @JOB_ID_PARAM
  @ApiOperation({
    summary: 'Trạng thái một job trong queue',
    description:
      'Đọc trạng thái hiện tại của job từ Redis: `waiting`, `active`, `completed`, `failed`…',
  })
  @ApiOkResponse({ type: QueueJobStatusDto })
  @ApiErrorResponses({
    404: 'Không tìm thấy job (sai ID hoặc job cũ đã bị dọn khỏi Redis).',
  })
  getJobStatus(@Param('jobId') jobId: string): Promise<QueueJobStatusDto> {
    return this.queueJobsService.getJobStatus(jobId);
  }

  @Get(':jobId/logs')
  @JOB_ID_PARAM
  @ApiOperation({
    summary: 'Log xử lý của một job',
    description:
      'Các dòng trong `queue_logs` của job này (mảng rỗng nếu job chưa xử lý xong).',
  })
  @ApiOkResponse({ type: QueueLogResponseDto, isArray: true })
  findLogsByJobId(
    @Param('jobId') jobId: string,
  ): Promise<QueueLogResponseDto[]> {
    return this.queueJobsService.findLogsByJobId(jobId);
  }
}
