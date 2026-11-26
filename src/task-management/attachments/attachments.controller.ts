import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiProduces,
  ApiQuery,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { CanCreate, CanModify } from '../../auth/decorators/roles.decorator';
import { User } from '../users/entities/user.entity';
import { ApiErrorResponses } from '../common/decorators/api-error-responses.decorator';
import {
  ALLOWED_EXTENSIONS,
  ALLOWED_TYPES,
  extensionOf,
  isAllowedDeclaredType,
} from './attachment-storage';
import { AttachmentsService } from './attachments.service';
import { MAX_ATTACHMENT_SIZE } from './entities/attachment.entity';
import { AttachmentResponseDto } from './dto/attachment-response.dto';
import { CreateAttachmentDto } from './dto/create-attachment.dto';

const TASK_ID_PARAM = ApiParam({
  name: 'taskId',
  description: 'ID của task chứa tệp đính kèm.',
  example: 1,
});

/** Max files per upload request. */
export const MAX_FILES_PER_UPLOAD = 10;

const ALLOWED_LIST = ALLOWED_EXTENSIONS.map((e) => `\`.${e}\``).join(', ');

/** Builds a Content-Disposition value that keeps non-ASCII file names. */
function contentDisposition(type: 'inline' | 'attachment', fileName: string) {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Parses a single `bytes=start-end` / `bytes=start-` / `bytes=-suffix` range.
 * Returns null when absent or unsupported (multi-range → full content).
 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (start >= size || start > end) return 'invalid';
  return { start, end };
}

const ATTACHMENT_ID_PARAM = ApiParam({
  name: 'attachmentId',
  description: 'ID của tệp đính kèm.',
  example: 1,
});

@ApiTags('Attachments')
@Controller('task-management/tasks/:taskId/attachments')
@TASK_ID_PARAM
export class AttachmentsController {
  constructor(private readonly attachmentsService: AttachmentsService) {}

  @Post()
  @CanCreate()
  @ApiOperation({
    summary: 'Đăng ký tệp đính kèm cho task',
    description: [
      'Lưu **metadata** của một tệp đã được tải lên nơi lưu trữ bên ngoài (S3, CDN…). ',
      'API này **không nhận nội dung tệp** (không phải `multipart/form-data`) — chỉ nhận JSON mô tả tệp.',
      '',
      '- `fileName`: tên tệp, được cắt khoảng trắng, tối đa 255 ký tự.',
      '- `fileUrl`: URL hợp lệ trỏ tới tệp.',
      '- `mimeType`: dạng `type/subtype` (vd. `image/png`), được chuyển về chữ thường, tối đa 100 ký tự.',
      '- `fileSize`: kích thước tính bằng byte, từ 1 B đến **10 MB** (10.485.760 byte).',
      '- `uploadedBy` (tuỳ chọn): ID người tải lên, nếu có phải là người dùng đang tồn tại ',
      '  (sẽ lấy từ người dùng đăng nhập khi có xác thực).',
    ].join('\n'),
  })
  @ApiCreatedResponse({
    description:
      'Đăng ký thành công; trả về tệp đính kèm kèm tóm tắt người tải lên (`uploader`).',
    type: AttachmentResponseDto,
  })
  @ApiErrorResponses({
    400: '`taskId` hoặc dữ liệu không hợp lệ (URL sai, MIME type sai định dạng, kích thước ngoài 1 B–10 MB…), hoặc người tải lên không tồn tại.',
    404: 'Không tìm thấy task.',
  })
  async create(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Body() dto: CreateAttachmentDto,
  ): Promise<AttachmentResponseDto> {
    return AttachmentResponseDto.fromEntity(
      await this.attachmentsService.create(taskId, dto),
    );
  }

  @Post('upload')
  @CanCreate()
  @UseInterceptors(
    FilesInterceptor('files', MAX_FILES_PER_UPLOAD, {
      // Buffered in memory so content can be validated before anything is written.
      storage: memoryStorage(),
      limits: { fileSize: MAX_ATTACHMENT_SIZE, files: MAX_FILES_PER_UPLOAD },
      fileFilter: (_req, file, cb) => {
        if (isAllowedDeclaredType(file.originalname, file.mimetype)) {
          cb(null, true);
        } else {
          cb(
            new BadRequestException(
              `File type not allowed (allowed: ${ALLOWED_EXTENSIONS.join(', ')})`,
            ),
            false,
          );
        }
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['files'],
      properties: {
        files: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: `Tối đa ${MAX_FILES_PER_UPLOAD} tệp, mỗi tệp ≤ 10 MB.`,
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Tải tệp đính kèm lên task',
    description: [
      `Nhận \`multipart/form-data\` với trường \`files\` (1–${MAX_FILES_PER_UPLOAD} tệp), lưu tệp trên server tại`,
      '`public/uploads/task-management/tasks/{taskId}/attachments/{fileName}` và tạo một bản ghi đính kèm cho mỗi tệp.',
      '',
      `- Chỉ chấp nhận: tài liệu văn phòng, tệp nén và hình ảnh — ${ALLOWED_LIST}. Không nhận SVG.`,
      '- Mỗi tệp tối đa **10 MB** (vượt quá → `413`).',
      '- Nội dung tệp được kiểm tra chữ ký (magic bytes) phải khớp phần mở rộng; một tệp không hợp lệ sẽ làm **cả lượt tải** bị từ chối.',
      '- Tên tệp được làm sạch; nếu trùng tên trong cùng task sẽ thêm hậu tố ` (1)`, ` (2)`…',
      '- `uploadedBy` lấy từ người dùng đăng nhập; `mimeType` được chuẩn hoá theo phần mở rộng.',
      '- Tải tệp về qua `GET …/attachments/{attachmentId}/download`.',
    ].join('\n'),
  })
  @ApiCreatedResponse({
    description: 'Tải lên thành công; trả về mảng các tệp đính kèm vừa tạo.',
    type: AttachmentResponseDto,
    isArray: true,
  })
  @ApiErrorResponses({
    400: 'Không có tệp, loại tệp không được phép, hoặc nội dung không khớp phần mở rộng.',
    404: 'Không tìm thấy task.',
    413: 'Có tệp vượt quá 10 MB, hoặc quá số tệp cho phép.',
  })
  async upload(
    @Param('taskId', ParseIntPipe) taskId: number,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: User,
  ): Promise<AttachmentResponseDto[]> {
    const attachments = await this.attachmentsService.upload(
      taskId,
      files,
      user.id,
    );
    return attachments.map((a) => AttachmentResponseDto.fromEntity(a));
  }

  @Get(':attachmentId/download')
  @ApiOperation({
    summary: 'Tải tệp đính kèm về',
    description: [
      'Trả về nội dung của tệp đã tải lên server (qua `POST …/attachments/upload`).',
      '',
      '- Mặc định `Content-Disposition: attachment` (tải về).',
      '- `?inline=true` để xem trực tiếp trong trình duyệt — áp dụng cho hình ảnh, video và PDF.',
      '- Hỗ trợ header `Range: bytes=start-end` (trả `206`) để tua video / tải tiếp.',
      '- Tệp đăng ký bằng URL bên ngoài (S3, CDN…) trả về `404`; hãy mở trực tiếp `fileUrl`.',
    ].join('\n'),
  })
  @ATTACHMENT_ID_PARAM
  @ApiQuery({ name: 'inline', required: false, type: Boolean })
  @ApiProduces('application/octet-stream')
  @ApiOkResponse({ description: 'Nội dung tệp.' })
  @ApiErrorResponses({
    400: 'Tham số không hợp lệ.',
    404: 'Không tìm thấy task / tệp đính kèm, tệp lưu ở nơi khác, hoặc tệp không còn trên đĩa.',
  })
  async download(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query('inline', new ParseBoolPipe({ optional: true })) inline?: boolean,
  ): Promise<StreamableFile | undefined> {
    const { attachment, path } = await this.attachmentsService.getLocalFile(
      taskId,
      attachmentId,
    );
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) {
      throw new NotFoundException(
        `File of attachment #${attachmentId} is missing on disk`,
      );
    }
    const kind = ALLOWED_TYPES[extensionOf(attachment.fileName)]?.kind;
    const canInline =
      inline &&
      (kind === 'image' ||
        kind === 'video' ||
        attachment.mimeType === 'application/pdf');
    const disposition = contentDisposition(
      canInline ? 'inline' : 'attachment',
      attachment.fileName,
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // Single byte range (video seeking, resumable downloads).
    const range = parseRange(req.headers.range, info.size);
    if (range === 'invalid') {
      res.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
      res.setHeader('Content-Range', `bytes */${info.size}`);
      res.end();
      return undefined;
    }
    if (range) {
      res.status(HttpStatus.PARTIAL_CONTENT);
      res.setHeader(
        'Content-Range',
        `bytes ${range.start}-${range.end}/${info.size}`,
      );
      return new StreamableFile(createReadStream(path, range), {
        type: attachment.mimeType,
        length: range.end - range.start + 1,
        disposition,
      });
    }
    return new StreamableFile(createReadStream(path), {
      type: attachment.mimeType,
      length: info.size,
      disposition,
    });
  }

  @Get()
  @ApiOperation({
    summary: 'Danh sách tệp đính kèm của task',
    description: [
      'Trả về **toàn bộ** tệp đính kèm của task (không phân trang), theo thứ tự thời gian tải lên (cũ nhất trước). ',
      '`uploader` là `null` nếu không rõ người tải lên hoặc tài khoản đã bị xoá.',
    ].join('\n'),
  })
  @ApiOkResponse({
    description: 'Mảng các tệp đính kèm của task.',
    type: AttachmentResponseDto,
    isArray: true,
  })
  @ApiErrorResponses({
    400: '`taskId` không phải số nguyên hợp lệ.',
    404: 'Không tìm thấy task.',
  })
  async findAll(
    @Param('taskId', ParseIntPipe) taskId: number,
  ): Promise<AttachmentResponseDto[]> {
    const attachments = await this.attachmentsService.findAll(taskId);
    return attachments.map((a) => AttachmentResponseDto.fromEntity(a));
  }

  @Get(':attachmentId')
  @ApiOperation({
    summary: 'Xem chi tiết tệp đính kèm',
    description:
      'Lấy metadata của một tệp đính kèm; tệp phải thuộc task `taskId`.',
  })
  @ATTACHMENT_ID_PARAM
  @ApiOkResponse({
    description: 'Thông tin tệp đính kèm.',
    type: AttachmentResponseDto,
  })
  @ApiErrorResponses({
    400: '`taskId` hoặc `attachmentId` không phải số nguyên hợp lệ.',
    404: 'Không tìm thấy task, hoặc tệp đính kèm không thuộc task.',
  })
  async findOne(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
  ): Promise<AttachmentResponseDto> {
    return AttachmentResponseDto.fromEntity(
      await this.attachmentsService.findOne(taskId, attachmentId),
    );
  }

  @Delete(':attachmentId')
  @CanModify()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Xoá tệp đính kèm',
    description: [
      'Xoá tệp đính kèm khỏi task.',
      '',
      '- Tệp tải lên server (qua `/upload`) bị **xoá khỏi đĩa** cùng bản ghi.',
      '- Tệp đăng ký bằng URL bên ngoài (S3, CDN…): API chỉ xoá metadata, việc xoá tệp thực tế do phía client/dịch vụ gọi tự xử lý.',
    ].join('\n'),
  })
  @ATTACHMENT_ID_PARAM
  @ApiNoContentResponse({
    description: 'Xoá thành công, không có nội dung trả về.',
  })
  @ApiErrorResponses({
    400: '`taskId` hoặc `attachmentId` không phải số nguyên hợp lệ.',
    404: 'Không tìm thấy task, hoặc tệp đính kèm không thuộc task.',
  })
  async remove(
    @Param('taskId', ParseIntPipe) taskId: number,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
  ): Promise<void> {
    await this.attachmentsService.remove(taskId, attachmentId);
  }
}
