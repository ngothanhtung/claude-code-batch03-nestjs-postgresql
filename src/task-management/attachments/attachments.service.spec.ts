import {
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  createMockRepository,
  MockRepository,
  pgError,
} from '../../../test/helpers/unit';
import { PgErrorCode } from '../common/pg-error';
import { TasksService } from '../tasks/tasks.service';
import { UsersService } from '../users/users.service';
import { AttachmentsService } from './attachments.service';
import { CreateAttachmentDto } from './dto/create-attachment.dto';
import { Attachment } from './entities/attachment.entity';

describe('AttachmentsService', () => {
  let service: AttachmentsService;
  let repo: MockRepository;
  const tasksService = { exists: jest.fn() };
  const usersService = { exists: jest.fn() };

  const dto: CreateAttachmentDto = {
    fileName: 'a.png',
    fileUrl: 'https://cdn.example.com/a.png',
    mimeType: 'image/png',
    fileSize: 1000,
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    repo = createMockRepository();
    repo.create.mockImplementation((e: object) => ({ ...e }));
    repo.save.mockImplementation((e: object) =>
      Promise.resolve({ ...e, id: 1 }),
    );
    repo.findOne.mockResolvedValue({ id: 1 });
    tasksService.exists.mockResolvedValue(true);
    usersService.exists.mockResolvedValue(true);

    const moduleRef = await Test.createTestingModule({
      providers: [
        AttachmentsService,
        { provide: getRepositoryToken(Attachment), useValue: repo },
        { provide: TasksService, useValue: tasksService },
        { provide: UsersService, useValue: usersService },
      ],
    }).compile();
    service = moduleRef.get(AttachmentsService);
  });

  it('allows an anonymous upload (uploadedBy omitted) without a user lookup', async () => {
    await service.create(1, dto);
    expect(usersService.exists).not.toHaveBeenCalled();
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 1, uploadedBy: null }),
    );
  });

  it('throws 400 for an unknown uploader', async () => {
    usersService.exists.mockResolvedValue(false);
    await expect(service.create(1, { ...dto, uploadedBy: 5 })).rejects.toThrow(
      new BadRequestException('Uploader (user #5) does not exist'),
    );
  });

  it('reports an outdated schema when the DB rejects a valid size', async () => {
    // Old 10 MB CHECK still in place…
    repo.save.mockRejectedValueOnce(
      pgError(PgErrorCode.CHECK_VIOLATION, 'chk_attachments_file_size'),
    );
    await expect(service.create(1, dto)).rejects.toThrow(/migration:run/);
    // …or file_size still INTEGER (> 2 GB).
    repo.save.mockRejectedValueOnce(
      pgError(PgErrorCode.NUMERIC_VALUE_OUT_OF_RANGE),
    );
    await expect(service.create(1, dto)).rejects.toThrow(/migration:run/);
  });

  describe('assertSupportsSize', () => {
    const GB3 = 3_139_135_479;

    it('skips the DB check for files up to 10 MB', async () => {
      await service.assertSupportsSize(10 * 1024 * 1024);
      expect(repo.query).not.toHaveBeenCalled();
    });

    it('rejects large files while the migration is pending', async () => {
      repo.query.mockResolvedValue([
        {
          data_type: 'integer',
          check: 'CHECK (((file_size > 0) AND (file_size <= 10485760)))',
        },
      ]);
      await expect(service.assertSupportsSize(GB3)).rejects.toThrow(
        InternalServerErrorException,
      );
    });

    it('accepts large files once migrated, and caches the result', async () => {
      repo.query.mockResolvedValue([
        { data_type: 'bigint', check: 'CHECK ((file_size > 0))' },
      ]);
      await service.assertSupportsSize(GB3);
      await service.assertSupportsSize(GB3);
      expect(repo.query).toHaveBeenCalledTimes(1);
    });
  });

  it('throws 404 when deleting from a missing task', async () => {
    repo.delete.mockResolvedValue({ affected: 0 });
    tasksService.exists.mockResolvedValue(false);
    await expect(service.remove(1, 2)).rejects.toThrow('Task #1 not found');
  });
});
