import { Transform } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class InitUploadDto {
  /**
   * Tên tệp gốc (được làm sạch); phần mở rộng quyết định loại tệp.
   * @example "demo-video.mp4"
   */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName: string;

  /**
   * Kích thước toàn bộ tệp (byte). Không giới hạn trên.
   * @example 524288000
   */
  @IsInt()
  @IsPositive()
  @Max(Number.MAX_SAFE_INTEGER)
  fileSize: number;

  /**
   * MIME type trình duyệt khai báo (tuỳ chọn, chỉ dùng để kiểm tra sơ bộ).
   * @example "video/mp4"
   */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  mimeType?: string;
}

export class CompleteUploadDto {
  /**
   * SHA-256 (hex) của **toàn bộ** tệp, do client tính.
   * @example "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
   */
  @Matches(/^[a-fA-F0-9]{64}$/, { message: 'sha256 must be 64 hex characters' })
  sha256: string;
}
