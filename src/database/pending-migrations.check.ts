import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Warns loudly at startup when the database is behind the code (pending
 * migrations), instead of failing later on the first affected request.
 */
@Injectable()
export class PendingMigrationsCheck implements OnApplicationBootstrap {
  private readonly logger = new Logger('Migrations');

  constructor(private readonly dataSource: DataSource) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const executed = new Set(
        (
          await this.dataSource.query<{ name: string }[]>(
            'SELECT name FROM migrations',
          )
        ).map((row) => row.name),
      );
      const pending = this.dataSource.migrations
        .map((m) => m.name ?? m.constructor.name)
        .filter((name) => !executed.has(name));
      if (pending.length) {
        this.logger.warn(
          `Database schema is out of date — ${pending.length} pending migration(s): ` +
            `${pending.join(', ')}. Run \`npm run migration:run\`.`,
        );
      }
    } catch (error) {
      this.logger.warn(`Could not check migrations: ${String(error)}`);
    }
  }
}
