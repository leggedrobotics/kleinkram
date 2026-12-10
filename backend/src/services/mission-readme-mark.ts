import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { EntityManager, In } from 'typeorm';

/**
 * Removes the README mark from the missions of these files, for files that
 * are deleted or leave their mission. Files are deleted softly, so the
 * foreign key only clears the mark once a file is purged.
 *
 * It writes the missions that marked the files. When a transaction touches
 * more than one mission, lock them in uuid order first, as
 * `recomputeMissionRecordingRange` does, so that it cannot deadlock with
 * another write to the same missions.
 */
export const clearReadmeMarks = async (
    manager: EntityManager,
    fileUuids: string[],
): Promise<void> => {
    if (fileUuids.length === 0) return;
    await manager.update(
        MissionEntity,
        { readmeFileUuid: In(fileUuids) },
        { readmeFileUuid: null },
    );
};
