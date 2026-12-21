import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import { QueueName } from '@kleinkram/backend-common/queues/contracts';
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FileCopyProcessor } from './file-copy.processor';
import { FileCopyService } from './file-copy.service';
import { LostCopiesProvider } from './lost-copies.provider';

@Module({
    imports: [
        TypeOrmModule.forFeature([FileEntity]),
        BullModule.registerQueue(
            { name: QueueName.FILE_COPIES },
            { name: QueueName.TRIGGERS },
        ),
        StorageModule,
    ],
    providers: [FileCopyService, FileCopyProcessor, LostCopiesProvider],
    // the cleanup of failed uploads looks for the jobs of pending copies
    exports: [BullModule, LostCopiesProvider],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class FileCopyModule {}
