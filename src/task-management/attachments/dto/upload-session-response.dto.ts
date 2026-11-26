import type { ReceivedChunk, UploadSession } from '../chunked-uploads.service';
import { SESSION_TTL_MS } from '../chunked-uploads.service';

export class ReceivedChunkDto {
  /** Chỉ số mảnh (bắt đầu từ 0). */
  index: number;
  /** SHA-256 (hex) của mảnh đã được server xác minh. */
  sha256: string;
}

export class UploadSessionResponseDto {
  /** ID phiên tải lên — dùng cho các lệnh gửi mảnh / hoàn tất / huỷ. */
  uploadId: string;
  taskId: number;
  fileName: string;
  fileSize: number;
  mimeType: string;
  /** Kích thước mỗi mảnh (byte); mảnh cuối có thể nhỏ hơn. */
  chunkSize: number;
  totalChunks: number;
  /** Các mảnh server đã nhận và xác minh — client chỉ cần gửi phần còn thiếu. */
  receivedChunks: ReceivedChunkDto[];
  /** Phiên bị xoá nếu không có hoạt động tới thời điểm này. */
  expiresAt: string;

  static from(
    session: UploadSession,
    received: ReceivedChunk[],
  ): UploadSessionResponseDto {
    return {
      uploadId: session.id,
      taskId: session.taskId,
      fileName: session.fileName,
      fileSize: session.fileSize,
      mimeType: session.mimeType,
      chunkSize: session.chunkSize,
      totalChunks: session.totalChunks,
      receivedChunks: received,
      expiresAt: new Date(
        Date.parse(session.updatedAt) + SESSION_TTL_MS,
      ).toISOString(),
    };
  }
}
