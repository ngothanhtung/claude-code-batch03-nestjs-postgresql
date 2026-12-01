import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `queue_logs`: one row per job processed by the queue-jobs worker
 * (both completed and failed), written after processing finishes.
 */
export class AddQueueLogs1796083200000 implements MigrationInterface {
  name = 'AddQueueLogs1796083200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE queue_logs (
        id           SERIAL        NOT NULL,
        job_id       VARCHAR(100)  NOT NULL,
        job_name     VARCHAR(100)  NOT NULL,
        payload      JSONB         NOT NULL,
        status       VARCHAR(20)   NOT NULL,
        result       JSONB,
        error        TEXT,
        attempt      INTEGER       NOT NULL DEFAULT 1,
        started_at   TIMESTAMPTZ   NOT NULL,
        finished_at  TIMESTAMPTZ   NOT NULL,
        duration_ms  INTEGER       NOT NULL,
        created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
        CONSTRAINT queue_logs_pkey PRIMARY KEY (id),
        CONSTRAINT chk_queue_logs_status CHECK (status IN ('completed', 'failed'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX idx_queue_logs_job_id ON queue_logs (job_id)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE queue_logs`);
  }
}
