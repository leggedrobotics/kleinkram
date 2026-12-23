import { FileState, FileType } from '@kleinkram/shared';
import { LessThan, Repository } from 'typeorm';
import { FileEntity } from '../entities/file/file.entity';
import { attachmentIndexBackfillJobId } from '../queues/job-ids';

/**
 * Version of the MCAP attachment index stored in `McapAttachmentEntity`.
 *
 * Ingestion stamps every MCAP it processes with this version, and the
 * backfill re-reads every MCAP below it. Raise it whenever what is stored per
 * attachment changes, and reset `attachmentIndexFailures` to 0 in the same
 * migration so files the old version gave up on are read again.
 */
export const ATTACHMENT_INDEX_VERSION = 1;

/**
 * Failed reads after which the backfill stops selecting a file, so files
 * whose summary can never be read do not take batch slots every hour.
 */
export const MAX_ATTACHMENT_INDEX_FAILURES = 3;

/**
 * Name of the `files` queue job that indexes the attachments of a single
 * already ingested MCAP.
 */
export const ATTACHMENT_INDEX_BACKFILL_JOB = 'backfillAttachmentIndex';

/** Options every enqueue of {@link ATTACHMENT_INDEX_BACKFILL_JOB} uses. */
export const attachmentIndexBackfillJobOptions = (
    fileUuid: string,
): { jobId: string; removeOnComplete: boolean; removeOnFail: boolean } => ({
    jobId: attachmentIndexBackfillJobId(fileUuid),
    removeOnComplete: true,
    removeOnFail: true,
});

/**
 * Selects MCAP files whose attachment index is older than
 * {@link ATTACHMENT_INDEX_VERSION}, those that failed least first, then newest
 * first. A file leaves the selection once its summary was read, or after
 * {@link MAX_ATTACHMENT_INDEX_FAILURES} failed reads.
 */
export const findFilesNeedingAttachmentIndex = async (
    fileRepository: Repository<FileEntity>,
    limit: number,
): Promise<FileEntity[]> =>
    fileRepository.find({
        // TypeORM pages with a DISTINCT over the selected columns, so the
        // columns it orders by have to be selected too.
        select: {
            uuid: true,
            createdAt: true,
            activeVersion: { uuid: true, attachmentIndexFailures: true },
        },
        where: {
            activeVersion: {
                state: FileState.OK,
                type: FileType.MCAP,
                attachmentIndexVersion: LessThan(ATTACHMENT_INDEX_VERSION),
                attachmentIndexFailures: LessThan(
                    MAX_ATTACHMENT_INDEX_FAILURES,
                ),
            },
        },
        order: {
            activeVersion: { attachmentIndexFailures: 'ASC' },
            createdAt: 'DESC',
        },
        take: limit,
    });
