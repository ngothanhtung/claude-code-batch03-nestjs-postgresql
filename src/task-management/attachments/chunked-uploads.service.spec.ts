import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { localPathFor } from './attachment-storage';
import { AttachmentsService } from './attachments.service';
import {
  CHUNK_SIZE,
  ChunkedUploadsService,
  SESSION_TTL_MS,
} from './chunked-uploads.service';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** A fake PDF of `size` bytes with a valid signature. */
function pdf(size: number) {
  const buf = Buffer.alloc(size, 7);
  buf.write('%PDF-1.7\n');
  return buf;
}

describe('ChunkedUploadsService', () => {
  let root: string;
  let service: ChunkedUploadsService;
  let attachments: {
    assertTaskExists: jest.Mock;
    assertSupportsSize: jest.Mock;
    createStored: jest.Mock;
  };
  const prevUploadDir = process.env.UPLOAD_DIR;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'chunked-spec-'));
    process.env.UPLOAD_DIR = root;
    attachments = {
      assertTaskExists: jest.fn().mockResolvedValue(undefined),
      assertSupportsSize: jest.fn().mockResolvedValue(undefined),
      createStored: jest.fn((taskId: number, input: object) =>
        Promise.resolve({ id: 1, taskId, ...input }),
      ),
    };
    service = new ChunkedUploadsService(
      attachments as unknown as AttachmentsService,
    );
  });

  afterEach(async () => {
    process.env.UPLOAD_DIR = prevUploadDir;
    await rm(root, { recursive: true, force: true });
  });

  const send = (
    uploadId: string,
    index: number,
    data: Buffer,
    opts: { userId?: number; hash?: string; length?: number } = {},
  ) =>
    service.writeChunk(
      5,
      uploadId,
      index,
      opts.userId ?? 1,
      opts.hash ?? sha(data),
      opts.length ?? data.length,
      Readable.from([data]),
    );

  it('splits the file into 2 MB chunks', async () => {
    const s = await service.init(5, 1, {
      fileName: 'a.pdf',
      fileSize: 2 * CHUNK_SIZE + 10,
    });
    expect(s).toMatchObject({ chunkSize: CHUNK_SIZE, totalChunks: 3 });
  });

  it('fails fast (before any chunk) when the DB cannot store the size', async () => {
    attachments.assertSupportsSize.mockRejectedValueOnce(new Error('outdated'));
    await expect(
      service.init(5, 1, { fileName: 'big.mov', fileSize: 3_139_135_479 }),
    ).rejects.toThrow('outdated');
  });

  it('keeps the chunks when complete fails on the schema check (retryable)', async () => {
    const file = pdf(30);
    const s = await service.init(5, 1, { fileName: 'a.pdf', fileSize: 30 });
    await send(s.id, 0, file);
    attachments.assertSupportsSize.mockRejectedValueOnce(new Error('outdated'));
    await expect(service.complete(5, s.id, 1, sha(file))).rejects.toThrow(
      'outdated',
    );
    expect((await service.status(5, s.id, 1)).received).toHaveLength(1);
    await expect(
      service.complete(5, s.id, 1, sha(file)),
    ).resolves.toBeDefined();
  });

  it('rejects disallowed types at init', async () => {
    await expect(
      service.init(5, 1, { fileName: 'run.exe', fileSize: 10 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.init(5, 1, { fileName: 'x.svg', fileSize: 10 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('uploads out of order, resumes, assembles and verifies the whole file', async () => {
    const file = pdf(CHUNK_SIZE * 2 + 123);
    const parts = [
      file.subarray(0, CHUNK_SIZE),
      file.subarray(CHUNK_SIZE, CHUNK_SIZE * 2),
      file.subarray(CHUNK_SIZE * 2),
    ];
    const s = await service.init(5, 1, {
      fileName: 'Báo cáo.pdf',
      fileSize: file.length,
    });

    await send(s.id, 2, parts[2]);
    await send(s.id, 0, parts[0]);
    const { received } = await service.status(5, s.id, 1);
    expect(received).toEqual([
      { index: 0, sha256: sha(parts[0]) },
      { index: 2, sha256: sha(parts[2]) },
    ]);

    await expect(service.complete(5, s.id, 1, sha(file))).rejects.toThrow(
      ConflictException,
    );

    await send(s.id, 1, parts[1]);
    const created = await service.complete(5, s.id, 1, sha(file));
    expect(attachments.createStored).toHaveBeenCalledWith(5, {
      fileName: 'Báo cáo.pdf',
      fileUrl: expect.stringContaining('/tasks/5/attachments/') as string,
      mimeType: 'application/pdf',
      fileSize: file.length,
      uploadedBy: 1,
    });
    const stored = await readFile(localPathFor(created.fileUrl)!);
    expect(sha(stored)).toBe(sha(file));
    // Session is gone once completed.
    await expect(service.status(5, s.id, 1)).rejects.toThrow(NotFoundException);
  });

  it('rejects a chunk with a wrong checksum, size or index', async () => {
    const s = await service.init(5, 1, { fileName: 'a.pdf', fileSize: 100 });
    const data = pdf(100);
    await expect(send(s.id, 0, data, { hash: sha(pdf(99)) })).rejects.toThrow(
      /Checksum mismatch/,
    );
    await expect(send(s.id, 0, data, { hash: 'nope' })).rejects.toThrow(
      /X-Chunk-Sha256/,
    );
    await expect(send(s.id, 0, data.subarray(0, 50))).rejects.toThrow(
      /must be 100 bytes/,
    );
    // Body longer than declared/expected → stopped while streaming.
    await expect(
      send(s.id, 0, Buffer.concat([data, data]), { length: 100 }),
    ).rejects.toThrow(PayloadTooLargeException);
    await expect(send(s.id, 1, data)).rejects.toThrow(/between 0 and 0/);
    expect((await service.status(5, s.id, 1)).received).toEqual([]);
  });

  it('checks the file signature on the first chunk', async () => {
    const s = await service.init(5, 1, { fileName: 'fake.pdf', fileSize: 20 });
    await expect(send(s.id, 0, Buffer.alloc(20, 65))).rejects.toThrow(
      /does not match its extension/,
    );
  });

  it('fails on a whole-file checksum mismatch but keeps the session', async () => {
    const file = pdf(50);
    const s = await service.init(5, 1, { fileName: 'a.pdf', fileSize: 50 });
    await send(s.id, 0, file);
    await expect(service.complete(5, s.id, 1, sha(pdf(49)))).rejects.toThrow(
      /File checksum mismatch/,
    );
    expect(
      existsSync(join(root, 'task-management/tasks/5/attachments/a.pdf')),
    ).toBe(false);
    expect((await service.status(5, s.id, 1)).received).toHaveLength(1);
  });

  it('only lets the session owner use it', async () => {
    const s = await service.init(5, 1, { fileName: 'a.pdf', fileSize: 10 });
    await expect(service.status(5, s.id, 2)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(send(s.id, 0, pdf(10), { userId: 2 })).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.status(6, s.id, 1)).rejects.toThrow(NotFoundException);
    await expect(service.status(5, '../../etc', 1)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('aborts and sweeps expired sessions', async () => {
    const a = await service.init(5, 1, { fileName: 'a.pdf', fileSize: 10 });
    await service.abort(5, a.id, 1);
    await expect(service.status(5, a.id, 1)).rejects.toThrow(NotFoundException);

    const old = await service.init(5, 1, { fileName: 'b.pdf', fileSize: 10 });
    const fresh = await service.init(5, 1, { fileName: 'c.pdf', fileSize: 10 });
    const sessionFile = join(root, '.chunks', old.id, 'session.json');
    const stale = new Date(Date.now() - SESSION_TTL_MS - 1000).toISOString();
    await writeFile(sessionFile, JSON.stringify({ ...old, updatedAt: stale }));
    const past = new Date(Date.now() - SESSION_TTL_MS - 1000);
    await utimes(sessionFile, past, past);

    expect(await service.sweepExpired()).toBe(1);
    await expect(service.status(5, old.id, 1)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.status(5, fresh.id, 1)).resolves.toBeDefined();
  });
});
