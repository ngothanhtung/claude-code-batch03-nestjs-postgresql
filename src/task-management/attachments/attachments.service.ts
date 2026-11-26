import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ALLOWED_EXTENSIONS,
  canonicalMimeType,
  decodeOriginalName,
  localPathFor,
  matchesSignature,
  publicUrlFor,
  removeStoredFile,
  sanitizeFileName,
  storeTaskFile,
} from './attachment-storage';
import { USER_SUMMARY_COLUMNS } from '../common/dto/user-summary.dto';
import { getPgError, PgErrorCode } from '../common/pg-error';
import { TasksService } from '../tasks/tasks.service';
import { UsersService } from '../users/users.service';
import { CreateAttachmentDto } from './dto/create-attachment.dto';
import { Attachment, MAX_ATTACHMENT_SIZE } from './entities/attachment.entity';

const OUTDATED_SCHEMA =
  'Database schema is out of date: attachments.file_size cannot store this size. ' +
  'Run `npm run migration:run` (UnlimitedAttachmentSize) on the server.';

const ATTACHMENT_SELECT = {
  id: true,
  taskId: true,
  uploadedBy: true,
  fileName: true,
  fileUrl: true,
  mimeType: true,
  fileSize: true,
  createdAt: true,
  uploader: USER_SUMMARY_COLUMNS,
} as const;

@Injectable()
export class AttachmentsService {
  constructor(
    @InjectRepository(Attachment)
    private readonly attachmentsRepository: Repository<Attachment>,
    private readonly tasksService: TasksService,
    private readonly usersService: UsersService,
  ) {}

  async create(taskId: number, dto: CreateAttachmentDto): Promise<Attachment> {
    await this.ensureTaskExists(taskId);
    if (
      dto.uploadedBy != null &&
      !(await this.usersService.exists(dto.uploadedBy))
    ) {
      throw new BadRequestException(
        `Uploader (user #${dto.uploadedBy}) does not exist`,
      );
    }
    const attachment = this.attachmentsRepository.create({
      taskId,
      uploadedBy: dto.uploadedBy ?? null,
      fileName: dto.fileName,
      fileUrl: dto.fileUrl,
      mimeType: dto.mimeType,
      fileSize: dto.fileSize,
    });
    const saved = await this.saveHandlingConstraints(attachment);
    return this.findOne(taskId, saved.id);
  }

  /**
   * Stores uploaded files on disk under the task's folder and records one
   * attachment per file. All files are validated (allowed extension + matching
   * file signature) before anything is written; if the DB insert fails, the
   * files written by this call are removed again.
   */
  async upload(
    taskId: number,
    files: Express.Multer.File[] | undefined,
    uploadedBy: number,
  ): Promise<Attachment[]> {
    if (!files?.length) {
      throw new BadRequestException('No file uploaded (field name: "files")');
    }
    await this.ensureTaskExists(taskId);

    const prepared = files.map((file) => {
      const fileName = sanitizeFileName(decodeOriginalName(file.originalname));
      if (!matchesSignature(fileName, file.buffer)) {
        throw new BadRequestException(
          `"${fileName}": file type not allowed or content does not match its extension ` +
            `(allowed: ${ALLOWED_EXTENSIONS.join(', ')})`,
        );
      }
      return { fileName, file };
    });

    const stored: string[] = [];
    try {
      const rows: Attachment[] = [];
      for (const { fileName, file } of prepared) {
        const storedName = await storeTaskFile(taskId, fileName, file.buffer);
        const fileUrl = publicUrlFor(taskId, storedName);
        stored.push(fileUrl);
        rows.push(
          this.attachmentsRepository.create({
            taskId,
            uploadedBy,
            fileName: storedName,
            fileUrl,
            mimeType: canonicalMimeType(storedName),
            fileSize: file.size,
          }),
        );
      }
      const saved = await this.attachmentsRepository.manager.transaction(
        (manager) => manager.save(rows),
      );
      return Promise.all(saved.map((a) => this.findOne(taskId, a.id)));
    } catch (error) {
      await Promise.allSettled(stored.map((url) => removeStoredFile(url)));
      throw error;
    }
  }

  /**
   * Whether `attachments.file_size` can hold sizes above 10 MB / 2 GB (i.e.
   * the UnlimitedAttachmentSize migration ran). Checked before a chunked
   * upload starts so a big upload fails in seconds, not after gigabytes.
   * Only a positive result is cached (re-checked until migrated).
   */
  async assertSupportsSize(fileSize: number): Promise<void> {
    if (fileSize <= MAX_ATTACHMENT_SIZE || this.largeFilesSupported) return;
    const rows: { data_type: string; check: string | null }[] =
      await this.attachmentsRepository.query(
        `SELECT c.data_type,
                pg_get_constraintdef(k.oid) AS "check"
           FROM information_schema.columns c
           LEFT JOIN pg_constraint k ON k.conname = 'chk_attachments_file_size'
          WHERE c.table_name = 'attachments' AND c.column_name = 'file_size'`,
      );
    const row = rows[0];
    const ok =
      row?.data_type === 'bigint' &&
      !row.check?.includes(String(MAX_ATTACHMENT_SIZE));
    if (!ok) throw new InternalServerErrorException(OUTDATED_SCHEMA);
    this.largeFilesSupported = true;
  }

  private largeFilesSupported = false;

  /** Records a file already written to the task folder (chunked uploads). */
  async createStored(
    taskId: number,
    input: Pick<
      Attachment,
      'fileName' | 'fileUrl' | 'mimeType' | 'fileSize' | 'uploadedBy'
    >,
  ): Promise<Attachment> {
    const saved = await this.saveHandlingConstraints(
      this.attachmentsRepository.create({ taskId, ...input }),
    );
    return this.findOne(taskId, saved.id);
  }

  async assertTaskExists(taskId: number): Promise<void> {
    await this.ensureTaskExists(taskId);
  }

  /** Absolute disk path of a locally stored attachment (for download). */
  async getLocalFile(
    taskId: number,
    attachmentId: number,
  ): Promise<{ attachment: Attachment; path: string }> {
    const attachment = await this.findOne(taskId, attachmentId);
    const path = localPathFor(attachment.fileUrl);
    if (!path) {
      throw new NotFoundException(
        `Attachment #${attachmentId} is stored externally; open its fileUrl instead`,
      );
    }
    return { attachment, path };
  }

  /** A task's attachments are few, so they are returned unpaginated. */
  async findAll(taskId: number): Promise<Attachment[]> {
    await this.ensureTaskExists(taskId);
    // Uses idx_attachments_task; uploader joined in the same query (no N+1).
    return this.attachmentsRepository.find({
      where: { taskId },
      relations: { uploader: true },
      select: ATTACHMENT_SELECT,
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  async findOne(taskId: number, attachmentId: number): Promise<Attachment> {
    const attachment = await this.attachmentsRepository.findOne({
      where: { id: attachmentId, taskId },
      relations: { uploader: true },
      select: ATTACHMENT_SELECT,
    });
    if (!attachment) {
      await this.ensureTaskExists(taskId);
      throw new NotFoundException(
        `Attachment #${attachmentId} not found on task #${taskId}`,
      );
    }
    return attachment;
  }

  /**
   * Deletes the attachment row and, for files uploaded to this server, the
   * file on disk. Externally stored files (S3, CDN…) are left untouched.
   */
  async remove(taskId: number, attachmentId: number): Promise<void> {
    const existing = await this.attachmentsRepository.findOne({
      where: { id: attachmentId, taskId },
      select: { id: true, fileUrl: true },
    });
    const result = await this.attachmentsRepository.delete({
      id: attachmentId,
      taskId,
    });
    if (!result.affected) {
      await this.ensureTaskExists(taskId);
      throw new NotFoundException(
        `Attachment #${attachmentId} not found on task #${taskId}`,
      );
    }
    if (existing) await removeStoredFile(existing.fileUrl);
  }

  private async ensureTaskExists(taskId: number): Promise<void> {
    if (!(await this.tasksService.exists(taskId))) {
      throw new NotFoundException(`Task #${taskId} not found`);
    }
  }

  private async saveHandlingConstraints(
    attachment: Attachment,
  ): Promise<Attachment> {
    try {
      return await this.attachmentsRepository.save(attachment);
    } catch (error) {
      const pg = getPgError(error);
      if (pg?.code === PgErrorCode.FOREIGN_KEY_VIOLATION) {
        throw pg.constraint === 'attachments_task_id_fkey'
          ? new NotFoundException(`Task #${attachment.taskId} not found`)
          : new BadRequestException(
              `Uploader (user #${attachment.uploadedBy}) does not exist`,
            );
      }
      // Size accepted by the API but rejected by the DB → the 10 MB / INTEGER
      // schema is still in place (UnlimitedAttachmentSize migration not run).
      if (
        pg?.code === PgErrorCode.NUMERIC_VALUE_OUT_OF_RANGE ||
        (pg?.code === PgErrorCode.CHECK_VIOLATION && attachment.fileSize > 0)
      ) {
        throw new InternalServerErrorException(OUTDATED_SCHEMA);
      }
      if (pg?.code === PgErrorCode.CHECK_VIOLATION) {
        throw new BadRequestException('fileSize must be positive');
      }
      throw error;
    }
  }
}
