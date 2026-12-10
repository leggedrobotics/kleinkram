import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { EntityManager, In } from 'typeorm';

/**
 * Removes the README mark from the missions of these files, for files that
 * are deleted or leave their mission. Files are deleted softly, so the
 * foreign key only clears the mark once a file is purged.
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
