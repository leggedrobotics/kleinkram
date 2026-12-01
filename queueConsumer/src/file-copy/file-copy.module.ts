import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import {
    FILE_COPY_MAX_STALLED_COUNT,
    FILE_COPY_QUEUE,
} from '@kleinkram/backend-common/services/file-copy';
import { BullModule } from '@nestjs/bull';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FileCopyProcessor } from './file-copy.processor';
import { FileCopyService } from './file-copy.service';

@Module({
    imports: [
        TypeOrmModule.forFeature([FileEntity]),
        BullModule.registerQueue({
            name: FILE_COPY_QUEUE,
            settings: { maxStalledCount: FILE_COPY_MAX_STALLED_COUNT },
        }),
        BullModule.registerQueue({ name: 'trigger-queue' }),
        StorageModule,
    ],
    providers: [FileCopyService, FileCopyProcessor],
    // the cleanup of failed uploads looks for the jobs of pending copies
    exports: [BullModule],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class FileCopyModule {}
