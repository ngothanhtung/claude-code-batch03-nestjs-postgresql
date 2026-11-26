import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  canonicalMimeType,
  isAllowedDeclaredType,
  matchesSignature,
  publicUrlFor,
  removeStoredFile,
  reserveTaskFile,
  sanitizeFileName,
  uploadRoot,
  ALLOWED_EXTENSIONS,
} from './attachment-storage';
import { AttachmentsService } from './attachments.service';
import { Attachment } from './entities/attachment.entity';

/** Fixed chunk size: 2 MB (the last chunk may be smaller). */
export const CHUNK_SIZE = 2 * 1024 * 1024;

/** Sessions with no activity for this long are swept. */
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const SHA256_HEX = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PART_FILE = /^(\d+)-([a-f0-9]{64})\.part$/;

export type UploadSession = {
  id: string;
  taskId: number;
  userId: number;
  fileName: string;
  fileSize: number;
  mimeType: string;
  chunkSize: number;
  totalChunks: number;
  createdAt: string;
  updatedAt: string;
};

export type ReceivedChunk = { index: number; sha256: string };

/**
 * Resumable chunked uploads (no size limit):
 *
 * 1. `init` creates a session → client gets `uploadId`, `chunkSize`, `totalChunks`.
 * 2. `writeChunk` streams one chunk straight to disk while hashing it; the
 *    chunk is kept only if its size and SHA-256 match (atomic rename, so a
 *    half-written chunk is never visible).
 * 3. `status` lists the verified chunks (+ their SHA-256) → client resumes by
 *    sending only what is missing.
 * 4. `complete` concatenates the chunks into the task folder, verifies the
 *    whole-file SHA-256 and the file signature, then creates the attachment.
 *
 * State lives on disk next to the chunks:
 *   <UPLOAD_DIR>/.chunks/{uploadId}/session.json
 *   <UPLOAD_DIR>/.chunks/{uploadId}/{index}-{sha256}.part
 */
@Injectable()
export class ChunkedUploadsService {
  private readonly logger = new Logger(ChunkedUploadsService.name);
  /** Guards against two concurrent `complete` calls for one session. */
  private readonly completing = new Set<string>();

  constructor(private readonly attachmentsService: AttachmentsService) {}

  private sessionsRoot() {
    return join(uploadRoot(), '.chunks');
  }

  private sessionDir(uploadId: string) {
    return join(this.sessionsRoot(), uploadId);
  }

  async init(
    taskId: number,
    userId: number,
    input: { fileName: string; fileSize: number; mimeType?: string },
  ): Promise<UploadSession> {
    await this.attachmentsService.assertTaskExists(taskId);
    // Fail before any byte is sent if the DB can't record this size.
    await this.attachmentsService.assertSupportsSize(input.fileSize);
    const fileName = sanitizeFileName(input.fileName);
    if (
      !isAllowedDeclaredType(
        fileName,
        input.mimeType || 'application/octet-stream',
      )
    ) {
      throw new BadRequestException(
        `File type not allowed (allowed: ${ALLOWED_EXTENSIONS.join(', ')})`,
      );
    }
    void this.sweepExpired();

    const now = new Date().toISOString();
    const session: UploadSession = {
      id: randomUUID(),
      taskId,
      userId,
      fileName,
      fileSize: input.fileSize,
      mimeType: canonicalMimeType(fileName),
      chunkSize: CHUNK_SIZE,
      totalChunks: Math.ceil(input.fileSize / CHUNK_SIZE),
      createdAt: now,
      updatedAt: now,
    };
    await mkdir(this.sessionDir(session.id), { recursive: true });
    await this.saveSession(session);
    return session;
  }

  async status(
    taskId: number,
    uploadId: string,
    userId: number,
  ): Promise<{ session: UploadSession; received: ReceivedChunk[] }> {
    const session = await this.loadSession(taskId, uploadId, userId);
    return { session, received: await this.receivedChunks(uploadId) };
  }

  async writeChunk(
    taskId: number,
    uploadId: string,
    index: number,
    userId: number,
    expectedSha256: string | undefined,
    declaredLength: number | undefined,
    body: Readable,
  ): Promise<ReceivedChunk> {
    const session = await this.loadSession(taskId, uploadId, userId);
    if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
      throw new BadRequestException(
        `Chunk index must be between 0 and ${session.totalChunks - 1}`,
      );
    }
    const sha256 = expectedSha256?.toLowerCase();
    if (!sha256 || !SHA256_HEX.test(sha256)) {
      throw new BadRequestException(
        'Header X-Chunk-Sha256 (hex SHA-256 of the chunk) is required',
      );
    }
    const expectedSize = this.chunkLength(session, index);
    if (declaredLength !== undefined && declaredLength !== expectedSize) {
      throw new BadRequestException(
        `Chunk ${index} must be ${expectedSize} bytes, got ${declaredLength}`,
      );
    }

    const dir = this.sessionDir(uploadId);
    const tmp = join(dir, `${index}.${randomUUID()}.tmp`);
    const hash = createHash('sha256');
    let received = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > expectedSize) {
          callback(
            new PayloadTooLargeException(
              `Chunk ${index} exceeds ${expectedSize} bytes`,
            ),
          );
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });

    try {
      await pipeline(body, meter, createWriteStream(tmp));
      if (received !== expectedSize) {
        throw new BadRequestException(
          `Chunk ${index} must be ${expectedSize} bytes, got ${received}`,
        );
      }
      const digest = hash.digest('hex');
      if (digest !== sha256) {
        throw new BadRequestException(
          `Checksum mismatch for chunk ${index} (expected ${sha256}, got ${digest})`,
        );
      }
      // Reject a disallowed file as early as the first chunk.
      if (
        index === 0 &&
        !matchesSignature(session.fileName, await readHead(tmp))
      ) {
        throw new BadRequestException(
          `"${session.fileName}": content does not match its extension`,
        );
      }

      // Replace any earlier copy of this chunk, then publish atomically.
      await this.removeParts(uploadId, index);
      await rename(tmp, join(dir, `${index}-${digest}.part`));
      await this.touch(session);
      return { index, sha256: digest };
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  }

  async complete(
    taskId: number,
    uploadId: string,
    userId: number,
    fileSha256: string,
  ): Promise<Attachment> {
    const session = await this.loadSession(taskId, uploadId, userId);
    // Before the (long) assembly: chunks stay on disk, so the client can retry.
    await this.attachmentsService.assertSupportsSize(session.fileSize);
    if (this.completing.has(uploadId)) {
      throw new ConflictException('This upload is already being completed');
    }
    this.completing.add(uploadId);
    try {
      const parts = new Map(
        (await this.receivedChunks(uploadId)).map((c) => [c.index, c]),
      );
      const missing: number[] = [];
      for (let i = 0; i < session.totalChunks; i++) {
        if (!parts.has(i)) missing.push(i);
      }
      if (missing.length) {
        throw new ConflictException({
          message: `Upload incomplete: ${missing.length} chunk(s) missing`,
          missingChunks: missing.slice(0, 1000),
        });
      }

      // Concatenate in order while hashing the whole file.
      const { storedName, path } = await reserveTaskFile(
        taskId,
        session.fileName,
      );
      const fileUrl = publicUrlFor(taskId, storedName);
      const hash = createHash('sha256');
      const out = await open(path, 'w');
      try {
        for (let i = 0; i < session.totalChunks; i++) {
          const part = join(
            this.sessionDir(uploadId),
            `${i}-${parts.get(i)!.sha256}.part`,
          );
          for await (const buf of createReadStream(part)) {
            hash.update(buf as Buffer);
            await out.write(buf as Buffer);
          }
        }
      } catch (error) {
        await out.close();
        await removeStoredFile(fileUrl);
        throw error;
      }
      await out.close();

      const digest = hash.digest('hex');
      const size = (await stat(path)).size;
      if (digest !== fileSha256.toLowerCase() || size !== session.fileSize) {
        await removeStoredFile(fileUrl);
        throw new BadRequestException(
          `File checksum mismatch (expected ${fileSha256.toLowerCase()}, got ${digest}; ` +
            `size ${size}/${session.fileSize})`,
        );
      }

      let attachment: Attachment;
      try {
        attachment = await this.attachmentsService.createStored(taskId, {
          fileName: storedName,
          fileUrl,
          mimeType: session.mimeType,
          fileSize: size,
          uploadedBy: userId,
        });
      } catch (error) {
        await removeStoredFile(fileUrl);
        throw error;
      }
      await rm(this.sessionDir(uploadId), { recursive: true, force: true });
      return attachment;
    } finally {
      this.completing.delete(uploadId);
    }
  }

  async abort(taskId: number, uploadId: string, userId: number) {
    await this.loadSession(taskId, uploadId, userId);
    await rm(this.sessionDir(uploadId), { recursive: true, force: true });
  }

  // --- helpers --------------------------------------------------------------

  private chunkLength(session: UploadSession, index: number) {
    return index < session.totalChunks - 1
      ? session.chunkSize
      : session.fileSize - session.chunkSize * (session.totalChunks - 1);
  }

  private async loadSession(
    taskId: number,
    uploadId: string,
    userId: number,
  ): Promise<UploadSession> {
    // Validating the id also prevents path traversal via `uploadId`.
    if (!UUID.test(uploadId)) {
      throw new NotFoundException(`Upload ${uploadId} not found`);
    }
    let session: UploadSession;
    try {
      session = JSON.parse(
        await readFile(join(this.sessionDir(uploadId), 'session.json'), 'utf8'),
      ) as UploadSession;
    } catch {
      throw new NotFoundException(`Upload ${uploadId} not found or expired`);
    }
    if (session.taskId !== taskId) {
      throw new NotFoundException(
        `Upload ${uploadId} not found on task #${taskId}`,
      );
    }
    if (session.userId !== userId) {
      throw new ForbiddenException('This upload belongs to another user');
    }
    return session;
  }

  private async saveSession(session: UploadSession) {
    const dir = this.sessionDir(session.id);
    const tmp = join(dir, `session.${randomUUID()}.tmp`);
    await writeFile(tmp, JSON.stringify(session));
    await rename(tmp, join(dir, 'session.json'));
  }

  private async touch(session: UploadSession) {
    await this.saveSession({ ...session, updatedAt: new Date().toISOString() });
  }

  private async receivedChunks(uploadId: string): Promise<ReceivedChunk[]> {
    const files = await readdir(this.sessionDir(uploadId)).catch(() => []);
    return files
      .map((f) => PART_FILE.exec(f))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => ({ index: Number(m[1]), sha256: m[2] }))
      .sort((a, b) => a.index - b.index);
  }

  private async removeParts(uploadId: string, index: number) {
    const dir = this.sessionDir(uploadId);
    const files = await readdir(dir);
    await Promise.all(
      files
        .filter((f) => PART_FILE.exec(f)?.[1] === String(index))
        .map((f) => unlink(join(dir, f)).catch(() => undefined)),
    );
  }

  /** Best-effort cleanup of abandoned sessions (runs on each `init`). */
  async sweepExpired(now = Date.now()): Promise<number> {
    let removed = 0;
    const ids = await readdir(this.sessionsRoot()).catch(() => []);
    for (const id of ids) {
      if (!UUID.test(id)) continue;
      try {
        const raw = await readFile(
          join(this.sessionDir(id), 'session.json'),
          'utf8',
        );
        const { updatedAt } = JSON.parse(raw) as UploadSession;
        if (now - Date.parse(updatedAt) < SESSION_TTL_MS) continue;
      } catch {
        // Unreadable session: fall through only if the folder itself is old.
        const info = await stat(this.sessionDir(id)).catch(() => null);
        if (!info || now - info.mtimeMs < SESSION_TTL_MS) continue;
      }
      await rm(this.sessionDir(id), { recursive: true, force: true });
      removed++;
    }
    if (removed) this.logger.log(`Swept ${removed} expired upload session(s)`);
    return removed;
  }
}

async function readHead(path: string): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}
