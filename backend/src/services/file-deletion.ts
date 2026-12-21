import { clearReadmeMarks } from '@/services/mission-readme-mark';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { schedulePurgeOfFiles } from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { recomputeRecordingRangeOfFiles } from '@kleinkram/backend-common/services/mission-recording-range';
import { EntityManager, In } from 'typeorm';

/**
 * Files per statement: each uuid is a bind parameter, and Postgres takes at
 * most 65535 of them, which a mission's files and their versions can exceed.
 */
const FILES_PER_CHUNK = 1000;

/**
 * Soft-deletes the files with their ingestion jobs and schedules their
 * objects for purging. Run it inside the caller's transaction, so a failure
 * deletes none of them.
 */
export const softDeleteFiles = async (
    manager: EntityManager,
    fileUuids: readonly string[],
): Promise<void> => {
    const unique = [...new Set(fileUuids)];
    for (let start = 0; start < unique.length; start += FILES_PER_CHUNK) {
        const chunk = unique.slice(start, start + FILES_PER_CHUNK);

        // Ingestion jobs for versions past the first are keyed by the version
        // uuid, so those are collected as well.
        const versions = await manager.find(FileVersionEntity, {
            where: { fileUuid: In(chunk) },
            withDeleted: true,
            select: { uuid: true },
        });
        await manager.softDelete(IngestionJobEntity, {
            identifier: In([...chunk, ...versions.map(({ uuid }) => uuid)]),
        });

        await manager.softDelete(FileEntity, chunk);
        await clearReadmeMarks(manager, chunk);
        await schedulePurgeOfFiles(manager, chunk);
        await recomputeRecordingRangeOfFiles(manager, chunk);
    }
};
