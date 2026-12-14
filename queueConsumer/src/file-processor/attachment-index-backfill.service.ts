import { KEEP_UPDATED_AT } from '@kleinkram/backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    ATTACHMENT_INDEX_VERSION,
    MAX_ATTACHMENT_INDEX_FAILURES,
} from '@kleinkram/backend-common/services/attachment-index-backfill';
import { FileType } from '@kleinkram/shared';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import logger from '../logger';
import {
    AttachmentIndex,
    replaceAttachmentIndex,
} from './handlers/mcap-attachments';
import { McapMetadataService } from './handlers/mcap-metadata.service';

const PRESIGNED_URL_TTL_SECONDS = 60 * 60;

/** What {@link AttachmentIndexBackfillService.backfillFile} did with a file. */
export type AttachmentIndexBackfillOutcome =
    /** The file was gone, not an MCAP, or already up to date. */
    | 'skipped'
    /** The index was read and stored. */
    | 'updated'
    /**
     * The summary could not be read; the file keeps its version and counts
     * one more failure.
     */
    | 'failed';

/**
 * Indexes the attachments of MCAP files ingested before attachments were
 * indexed, from the summary section of each file; the messages are never read.
 */
@Injectable()
export class AttachmentIndexBackfillService {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepo: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly mcapMetadataService: McapMetadataService,
    ) {}

    /**
     * Brings the attachment index of one file up to
     * {@link ATTACHMENT_INDEX_VERSION}. Running it twice is harmless: the
     * second run finds the file up to date.
     */
    async backfillFile(
        fileUuid: string,
    ): Promise<AttachmentIndexBackfillOutcome> {
        const file = await this.fileRepo.findOne({
            where: {
                uuid: fileUuid,
                activeVersion: {
                    type: FileType.MCAP,
                    attachmentIndexVersion: LessThan(ATTACHMENT_INDEX_VERSION),
                },
            },
        });
        if (!file) return 'skipped';

        const index = await this.readIndex(file);
        const versionUuid = file.storageUuid;
        const unindexed = {
            uuid: versionUuid,
            attachmentIndexVersion: LessThan(ATTACHMENT_INDEX_VERSION),
        };

        // Only the columns this job owns are written, and `updatedAt` is left
        // alone: the index describes data the file always had.
        if (!index) {
            await this.fileRepo.manager.update(FileVersionEntity, unindexed, {
                attachmentIndexFailures: () => '"attachmentIndexFailures" + 1',
                ...KEEP_UPDATED_AT,
            });
            return 'failed';
        }

        await this.fileRepo.manager.transaction(async (manager) => {
            const stamped = await manager.update(FileVersionEntity, unindexed, {
                attachmentIndexVersion: ATTACHMENT_INDEX_VERSION,
                unindexedAttachmentCount: index.unindexedCount,
                ...KEEP_UPDATED_AT,
            });
            // a run that finished in the meantime already stored the index
            if (stamped.affected)
                await replaceAttachmentIndex(manager, versionUuid, index);
        });

        return 'updated';
    }

    private async readIndex(
        file: FileEntity,
    ): Promise<AttachmentIndex | undefined> {
        try {
            return await this.mcapMetadataService.probeAttachmentIndexFromUrl(
                await this.dataStorage.getInternalPresignedDownloadUrl(
                    file.storageUuid,
                    PRESIGNED_URL_TTL_SECONDS,
                ),
            );
        } catch (error: unknown) {
            logger.warn(
                `[AttachmentIndexBackfill] Could not read the summary of ${file.filename} (${file.uuid}), failed attempt ${String(file.attachmentIndexFailures + 1)} of ${String(MAX_ATTACHMENT_INDEX_FAILURES)}: ${String(error)}`,
            );
            return undefined;
        }
    }
}
