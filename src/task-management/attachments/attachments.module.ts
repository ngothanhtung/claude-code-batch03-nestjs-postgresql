import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TasksModule } from '../tasks/tasks.module';
import { UsersModule } from '../users/users.module';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { ChunkedUploadsController } from './chunked-uploads.controller';
import { ChunkedUploadsService } from './chunked-uploads.service';
import { Attachment } from './entities/attachment.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Attachment]), TasksModule, UsersModule],
  controllers: [AttachmentsController, ChunkedUploadsController],
  providers: [AttachmentsService, ChunkedUploadsService],
  exports: [AttachmentsService],
})
export class AttachmentsModule {}
