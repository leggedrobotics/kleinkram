import { FileState, FileType } from '@kleinkram/shared';
import { LessThan, Repository } from 'typeorm';
import { FileEntity } from '../entities/file/file.entity';

/**
 * Version of the MCAP attachment index stored in `McapAttachmentEntity`.
 *
 * Ingestion stamps every MCAP it processes with this version, and the
 * backfill re-reads every MCAP below it. Raise it whenever what is stored per
 * attachment changes.
 */
export const ATTACHMENT_INDEX_VERSION = 1;

/**
 * Name of the `file-queue` job that indexes the attachments of a single
 * already ingested MCAP.
 */
export const ATTACHMENT_INDEX_BACKFILL_JOB = 'backfillAttachmentIndex';

/** Options every enqueue of {@link ATTACHMENT_INDEX_BACKFILL_JOB} uses. */
export const attachmentIndexBackfillJobOptions = (
    fileUuid: string,
): { jobId: string; removeOnComplete: boolean; removeOnFail: boolean } => ({
    jobId: `attachment-index:${fileUuid}`,
    removeOnComplete: true,
    removeOnFail: true,
});

/**
 * Selects MCAP files whose attachment index is older than
 * {@link ATTACHMENT_INDEX_VERSION}, newest first. A file leaves the selection
 * once it has been looked at, whether or not its summary could be read.
 */
export const findFilesNeedingAttachmentIndex = async (
    fileRepository: Repository<FileEntity>,
    limit: number,
): Promise<FileEntity[]> =>
    fileRepository.find({
        select: { uuid: true },
        where: {
            activeVersion: {
                state: FileState.OK,
                type: FileType.MCAP,
                attachmentIndexVersion: LessThan(ATTACHMENT_INDEX_VERSION),
            },
        },
        order: { createdAt: 'DESC' },
        take: limit,
    });
