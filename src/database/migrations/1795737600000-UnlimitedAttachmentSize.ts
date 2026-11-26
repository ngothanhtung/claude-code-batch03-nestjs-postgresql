import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Chunked uploads remove the 10 MB cap on attachments:
 * - `file_size` INTEGER (max ~2 GB) → BIGINT,
 * - `chk_attachments_file_size` now only requires a positive size.
 *
 * `down` restores INTEGER + the 10 MB check; it fails if larger rows exist
 * (delete them first) rather than silently truncating data.
 */
export class UnlimitedAttachmentSize1795737600000 implements MigrationInterface {
  name = 'UnlimitedAttachmentSize1795737600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE attachments DROP CONSTRAINT chk_attachments_file_size`,
    );
    await queryRunner.query(
      `ALTER TABLE attachments ALTER COLUMN file_size TYPE BIGINT`,
    );
    await queryRunner.query(`
      ALTER TABLE attachments
        ADD CONSTRAINT chk_attachments_file_size CHECK (file_size > 0)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE attachments DROP CONSTRAINT chk_attachments_file_size`,
    );
    await queryRunner.query(
      `ALTER TABLE attachments ALTER COLUMN file_size TYPE INTEGER`,
    );
    await queryRunner.query(`
      ALTER TABLE attachments
        ADD CONSTRAINT chk_attachments_file_size
        CHECK (file_size > 0 AND file_size <= 10485760)
    `);
  }
}
