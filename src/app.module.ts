import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule, TypeOrmModuleOptions } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import databaseConfig from './config/database.config';
import { PendingMigrationsCheck } from './database/pending-migrations.check';
import { ScheduleJobsModule } from './schedule-jobs/schedule-jobs.module';
import { TaskManagementModule } from './task-management/task-management.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [databaseConfig] }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): TypeOrmModuleOptions => ({
        ...config.getOrThrow<TypeOrmModuleOptions>('database'),
        autoLoadEntities: true,
      }),
    }),
    ScheduleModule.forRoot(),
    TaskManagementModule,
    AuthModule,
    ScheduleJobsModule,
  ],
  controllers: [AppController],
  providers: [AppService, PendingMigrationsCheck],
})
export class AppModule {}
