import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { StorageModule } from '@kleinkram/backend-common/modules/storage/storage.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { QueuesModule } from '../queues/queues.module';
import { FileCopyProcessor } from './file-copy.processor';
import { FileCopyService } from './file-copy.service';
import { LostCopiesProvider } from './lost-copies.provider';

@Module({
    imports: [
        TypeOrmModule.forFeature([FileEntity]),
        QueuesModule,
        StorageModule,
    ],
    providers: [FileCopyService, FileCopyProcessor, LostCopiesProvider],
    exports: [LostCopiesProvider],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class FileCopyModule {}
