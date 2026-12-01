import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule, TypeOrmModuleOptions } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import databaseConfig from './config/database.config';
import redisConfig, { RedisConfig } from './config/redis.config';
import { PendingMigrationsCheck } from './database/pending-migrations.check';
import { QueueJobsModule } from './queue-jobs/queue-jobs.module';
import { ScheduleJobsModule } from './schedule-jobs/schedule-jobs.module';
import { TaskManagementModule } from './task-management/task-management.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, redisConfig],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): TypeOrmModuleOptions => ({
        ...config.getOrThrow<TypeOrmModuleOptions>('database'),
        autoLoadEntities: true,
      }),
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: config.getOrThrow<RedisConfig>('redis'),
      }),
    }),
    ScheduleModule.forRoot(),
    TaskManagementModule,
    AuthModule,
    ScheduleJobsModule,
    QueueJobsModule,
  ],
  controllers: [AppController],
  providers: [AppService, PendingMigrationsCheck],
})
export class AppModule {}
