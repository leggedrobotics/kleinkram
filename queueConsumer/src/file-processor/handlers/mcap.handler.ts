import { saveVersionContent } from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import environment from '@kleinkram/backend-common/environment';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { FileState } from '@kleinkram/shared';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { toStateComment } from '../helper/state-comment';
import { FileHandler, FileProcessingContext } from './file-handler.interface';
import { McapMetadataService } from './mcap-metadata.service';

/** The rejection of a request aborted by `AbortSignal.timeout()`. */
const isTimeout = (error: unknown): boolean =>
    error instanceof DOMException && error.name === 'TimeoutError';

@Injectable()
export class McapHandler implements FileHandler {
    constructor(
        private readonly mcapMetadataService: McapMetadataService,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        @InjectRepository(FileEntity) private fileRepo: Repository<FileEntity>,
    ) {}

    canHandle(filename: string): boolean {
        return filename.endsWith('.mcap');
    }

    async process(context: FileProcessingContext): Promise<void> {
        const { primaryFile } = context;

        try {
            const presignedUrl =
                await this.dataStorage.getInternalPresignedDownloadUrl(
                    primaryFile.storageUuid,
                    15 * 60,
                );

            await this.mcapMetadataService.extractFromUrl(
                presignedUrl,
                primaryFile,
            );
        } catch (error) {
            if (isTimeout(error)) {
                // Slow storage or an oversized summary: the recording may be
                // fine, so it is not handed to the MCAP recovery.
                primaryFile.state = FileState.ERROR;
                primaryFile.stateComment = `Reading the summary section of the MCAP file took longer than ${String(environment.MCAP_SUMMARY_READ_TIMEOUT_MS / 1000)} seconds`;
            } else {
                primaryFile.state = FileState.CORRUPTED;
                primaryFile.stateComment = toStateComment(
                    'Failed to read the MCAP file',
                    error,
                );
            }
            await saveVersionContent(this.fileRepo.manager, primaryFile);
            throw error;
        }
    }
}
