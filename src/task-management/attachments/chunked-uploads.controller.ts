import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { CanCreate } from '../../auth/decorators/roles.decorator';
import { ApiErrorResponses } from '../common/decorators/api-error-responses.decorator';
import { User } from '../users/entities/user.entity';
import { ALLOWED_EXTENSIONS } from './attachment-storage';
import { CHUNK_SIZE, ChunkedUploadsService } from './chunked-uploads.service';
import { AttachmentResponseDto } from './dto/attachment-response.dto';
import { CompleteUploadDto, InitUploadDto } from './dto/init-upload.dto';
import {
  ReceivedChunkDto,
  UploadSessionResponseDto,
} from './dto/upload-session-response.dto';

const UPLOAD_ID = ApiParam({
  name: 'uploadId',
  description: 'ID phiên tải lên (UUID) nhận được khi khởi tạo.',
});

@ApiTags('Attachments')
@Controller('task-management/tasks/:taskId/attachments/uploads')
@ApiParam({ name: 'taskId', description: 'ID của task.', example: 1 })
export class ChunkedUploadsController {
  constructor(private readonly uploads: ChunkedUploadsService) {}

  @Post()
  @CanCreate()
  @ApiOperation({
    summary: 'Khởi tạo tải lên theo mảnh (chunked, resumable)',
    description: [
      'Dùng cho tệp **mọi kích thước** (kể cả video). Quy trình:',
      '',
      `1. \`POST …/uploads\` → nhận \`uploadId\`, \`chunkSize\` (${CHUNK_SIZE / 1024 / 1024} MB), \`totalChunks\`.`,
      '2. Với mỗi mảnh `i`: `PUT …/uploads/{uploadId}/chunks/{i}` — body là byte thô của mảnh ',
      '   (`application/octet-stream`), header `X-Chunk-Sha256` = SHA-256 (hex) của mảnh. Có thể gửi song song, không cần theo thứ tự.',
      '3. `POST …/uploads/{uploadId}/complete` với `sha256` của **toàn bộ** tệp → server ghép, kiểm tra checksum, tạo tệp đính kèm.',
      '',
      '**Resume:** `GET …/uploads/{uploadId}` trả về các mảnh đã nhận (kèm SHA-256) — chỉ gửi lại phần thiếu. ',
      'Phiên không hoạt động quá 24 giờ sẽ bị xoá.',
      '',
      `Loại tệp cho phép: ${ALLOWED_EXTENSIONS.join(', ')}. Nội dung được kiểm tra chữ ký (magic bytes) ngay ở mảnh đầu tiên.`,
    ].join('\n'),
  })
  @ApiCreatedResponse({ type: UploadSessionResponseDto })
  @ApiErrorResponses({
    400: 'Dữ liệu không hợp lệ hoặc loại tệp không được phép.',
    404: 'Không tìm thấy task.',
  })
  async init(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Body() dto: InitUploadDto,
    @CurrentUser() user: User,
  ): Promise<UploadSessionResponseDto> {
    const session = await this.uploads.init(taskId, user.id, dto);
    return UploadSessionResponseDto.from(session, []);
  }

  @Get(':uploadId')
  @ApiOperation({
    summary: 'Trạng thái phiên tải lên (để resume)',
    description:
      'Trả về thông tin phiên và danh sách mảnh đã được xác minh. Chỉ người tạo phiên mới xem được.',
  })
  @UPLOAD_ID
  @ApiOkResponse({ type: UploadSessionResponseDto })
  @ApiErrorResponses({
    403: 'Phiên thuộc về người dùng khác.',
    404: 'Không tìm thấy phiên (hoặc đã hết hạn / đã hoàn tất).',
  })
  async status(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @CurrentUser() user: User,
  ): Promise<UploadSessionResponseDto> {
    const { session, received } = await this.uploads.status(
      taskId,
      uploadId,
      user.id,
    );
    return UploadSessionResponseDto.from(session, received);
  }

  @Put(':uploadId/chunks/:index')
  @CanCreate()
  @ApiOperation({
    summary: 'Gửi một mảnh',
    description: [
      'Body là byte thô của mảnh (`Content-Type: application/octet-stream`), được ghi thẳng xuống đĩa (không đệm trong bộ nhớ).',
      '',
      '- Kích thước phải đúng `chunkSize` (mảnh cuối: phần còn lại).',
      '- Header `X-Chunk-Sha256` bắt buộc; sai checksum → `400` và mảnh bị loại bỏ.',
      '- Gửi lại một mảnh đã có sẽ **thay thế** mảnh cũ (idempotent).',
    ].join('\n'),
  })
  @UPLOAD_ID
  @ApiParam({ name: 'index', description: 'Chỉ số mảnh, từ 0.', example: 0 })
  @ApiHeader({
    name: 'X-Chunk-Sha256',
    required: true,
    description: 'SHA-256 (hex) của nội dung mảnh.',
  })
  @ApiConsumes('application/octet-stream')
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiOkResponse({ type: ReceivedChunkDto })
  @ApiErrorResponses({
    400: 'Chỉ số / kích thước mảnh sai, thiếu hoặc sai checksum, hoặc nội dung không khớp loại tệp.',
    403: 'Phiên thuộc về người dùng khác.',
    404: 'Không tìm thấy phiên.',
    413: 'Mảnh lớn hơn kích thước cho phép.',
  })
  async writeChunk(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Param('index', ParseIntPipe) index: number,
    @Headers('x-chunk-sha256') sha256: string | undefined,
    @Req() req: Request,
    @CurrentUser() user: User,
  ): Promise<ReceivedChunkDto> {
    const length = req.headers['content-length'];
    return this.uploads.writeChunk(
      taskId,
      uploadId,
      index,
      user.id,
      sha256,
      length === undefined ? undefined : Number(length),
      req,
    );
  }

  @Post(':uploadId/complete')
  @CanCreate()
  @ApiOperation({
    summary: 'Hoàn tất tải lên',
    description: [
      'Ghép các mảnh theo thứ tự vào `public/uploads/task-management/tasks/{taskId}/attachments/{fileName}`, ',
      'tính SHA-256 toàn tệp và so với `sha256` client gửi; khớp thì tạo tệp đính kèm và xoá phiên.',
      '',
      '- Thiếu mảnh → `409` kèm `missingChunks`.',
      '- Sai checksum toàn tệp → `400`, tệp ghép bị xoá (phiên vẫn còn để gửi lại).',
    ].join('\n'),
  })
  @UPLOAD_ID
  @ApiCreatedResponse({ type: AttachmentResponseDto })
  @ApiErrorResponses({
    400: 'Checksum toàn tệp không khớp.',
    403: 'Phiên thuộc về người dùng khác.',
    404: 'Không tìm thấy phiên.',
    409: 'Còn thiếu mảnh, hoặc phiên đang được hoàn tất.',
  })
  async complete(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Body() dto: CompleteUploadDto,
    @CurrentUser() user: User,
  ): Promise<AttachmentResponseDto> {
    return AttachmentResponseDto.fromEntity(
      await this.uploads.complete(taskId, uploadId, user.id, dto.sha256),
    );
  }

  @Delete(':uploadId')
  @CanCreate()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Huỷ phiên tải lên',
    description: 'Xoá phiên và các mảnh đã nhận.',
  })
  @UPLOAD_ID
  @ApiNoContentResponse({ description: 'Đã huỷ.' })
  @ApiErrorResponses({
    403: 'Phiên thuộc về người dùng khác.',
    404: 'Không tìm thấy phiên.',
  })
  async abort(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @CurrentUser() user: User,
  ): Promise<void> {
    await this.uploads.abort(taskId, uploadId, user.id);
  }
}
