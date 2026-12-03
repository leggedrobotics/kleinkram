import { findFileOfVersion } from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FileSourceResult, FileSourceStrategy } from './file-source.interface';

@Injectable()
export class S3Strategy implements FileSourceStrategy {
    constructor(
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        @InjectRepository(FileEntity)
        private fileEntityRepository: Repository<FileEntity>,
    ) {}

    async fetch(identifier: string): Promise<FileSourceResult> {
        // uploads are identified by the version they belong to
        const fileEntity = await findFileOfVersion(
            this.fileEntityRepository.manager,
            identifier,
        );
        if (!fileEntity) throw new Error(`No upload ${identifier}`);

        const stream = await this.dataStorage.getFileStream(identifier);

        return {
            stream,
            filename: fileEntity.filename,
        };
    }
}
