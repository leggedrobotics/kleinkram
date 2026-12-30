import { SortOrder } from '@kleinkram/api-dto';
import { FileEntity as File } from '@kleinkram/backend-common/entities/file/file.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@kleinkram/backend-common/entities/project/project.entity';
import { MethodNotAllowedException } from '@nestjs/common';
import {
    Brackets,
    EntityManager,
    ObjectLiteral,
    Repository,
    SelectQueryBuilder,
} from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { toCalendarDate } from './metadata-values';

export const stringToBoolean = (value: string): boolean | undefined => {
    value = value.toLowerCase();
    switch (value) {
        case 'true': {
            return true;
        }
        case 'false': {
            return false;
        }
    }
    return undefined;
};

export const stringToNumber = (value: string): number | undefined => {
    if (value === '') {
        return;
    }

    const number = Number(value);
    if (!Number.isNaN(number)) {
        return number;
    }
    return undefined;
};

export const stringToLocation = (value: string): string | undefined => {
    return value;
};

/** `%` and `_` in a user's search term match themselves */
export const escapeLike = (value: string): string =>
    value.replaceAll(/[\\%_]/g, (char) => `\\${char}`);

export const convertGlobToLikePattern = (glob: string): string => {
    return glob
        .replaceAll('%', String.raw`\%`)
        .replaceAll('_', String.raw`\_`)
        .replaceAll('*', '%')
        .replaceAll('?', '_');
};

export const getFilteredProjectIdSubQuery = (
    projectRepository: Repository<ProjectEntity>,
    projectIds: string[],
    projectPatterns: string[],
    exactMatch: boolean,
): SelectQueryBuilder<{ uuid: string }> => {
    const query = projectRepository
        .createQueryBuilder('project')
        .select('project.uuid', 'uuid');

    if (projectIds.length > 0) {
        query.orWhere('project.uuid IN (:...projectIds)', {
            projectIds,
        });
    }

    if (projectPatterns.length > 0) {
        const whereStatement = exactMatch
            ? 'LOWER(project.name) = ANY(ARRAY[:...projectPatterns])'
            : 'LOWER(project.name) LIKE ANY(ARRAY[:...projectPatterns])';

        query.orWhere(whereStatement, {
            projectPatterns: projectPatterns.map((pattern) =>
                exactMatch
                    ? pattern.toLowerCase()
                    : `%${pattern.toLowerCase()}%`,
            ),
        });
    }

    return query;
};

const metadataMatchesKeyValuePair = (
    key: string,
    value: string,
    tok?: string,
): Brackets => {
    /*
     * we need to add a random token to the typeorm params as
     * in general we will add this bracket multiple times
     * to the same query
     * */

    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    if (tok === undefined) {
        tok = uuidv4().replaceAll('-', '');
    }

    const valueBracket = new Brackets((qb) => {
        qb.orWhere(`metadata.STRING = :stringValue_${tok}`, {
            [`stringValue_${tok}`]: value,
        });
        const numberValue = stringToNumber(value);
        if (numberValue !== undefined) {
            qb.orWhere(`metadata.NUMBER = :numberValue_${tok}`, {
                [`numberValue_${tok}`]: numberValue,
            });
        }
        const booleanValue = stringToBoolean(value);
        if (booleanValue !== undefined) {
            qb.orWhere(`metadata.BOOLEAN = :booleanValue_${tok}`, {
                [`booleanValue_${tok}`]: booleanValue,
            });
        }
        const dateValue = toCalendarDate(value);
        if (dateValue !== undefined) {
            qb.orWhere(`metadata.DATE = :dateValue_${tok}`, {
                [`dateValue_${tok}`]: dateValue,
            });
        }
        const locationValue = stringToLocation(value);
        if (locationValue !== undefined) {
            qb.orWhere(`metadata.LOCATION = :locationValue_${tok}`, {
                [`locationValue_${tok}`]: locationValue,
            });
        }
    });

    return new Brackets((qb) => {
        // field names are unique per project ignoring case, so match the same
        qb.andWhere(`lower(metadataType.name) = :key_${tok}`, {
            [`key_${tok}`]: key.toLowerCase(),
        }).andWhere(valueBracket);
    });
};

export const getFilteredMissionIdSubQuery = (
    missionRepository: Repository<MissionEntity>,
    missionIds: string[],
    missionPatterns: string[],
    missionMetadata: Record<string, string>,
): SelectQueryBuilder<{ uuid: string }> => {
    const query = missionRepository
        .createQueryBuilder('mission')
        .select('mission.uuid', 'uuid');

    if (missionIds.length > 0) {
        query.orWhere('mission.uuid IN (:...missionIds)', {
            missionIds,
        });
    }

    if (missionPatterns.length > 0) {
        query.orWhere('mission.name LIKE ANY(ARRAY[:...missionPatterns])', {
            missionPatterns,
        });
    }

    if (Object.keys(missionMetadata).length > 0) {
        query
            .leftJoin('mission.metadata', 'metadata')
            .leftJoin('metadata.metadataType', 'metadataType');

        for (const [key, value] of Object.entries(missionMetadata)) {
            query.orWhere(metadataMatchesKeyValuePair(key, value));
        }
    }

    return query;
};

export const getFilteredFileIdSubQuery = (
    fileRepository: Repository<File>,
    fileIds: string[],
    filePatterns: string[],
): SelectQueryBuilder<{ uuid: string }> => {
    const query = fileRepository
        .createQueryBuilder('file')
        .select('file.uuid', 'uuid');

    if (fileIds.length > 0) {
        query.orWhere('file.uuid IN (:...fileIds)', {
            fileIds,
        });
    }

    if (filePatterns.length > 0) {
        query.orWhere('file.filename LIKE ANY(ARRAY[:...filePatterns])', {
            filePatterns,
        });
    }

    return query;
};

export interface MissionFileStats {
    fileCount: number;
    fileSize: number;
}

/**
 * Number of files and total size of the active versions per mission, in one
 * grouped query. Missions without files are missing from the map.
 *
 * A grouped query instead of correlated subqueries in the mission query: that
 * query joins the metadata of each mission, so subqueries there would run once
 * per metadata row, not once per mission.
 */
export const getMissionFileStats = async (
    manager: EntityManager,
    missionUuids: string[],
): Promise<Map<string, MissionFileStats>> => {
    const stats = new Map<string, MissionFileStats>();
    if (missionUuids.length === 0) return stats;

    const rows = await manager
        .createQueryBuilder()
        .select('file."missionUuid"', 'missionUuid')
        .addSelect('COUNT(file.uuid)', 'fileCount')
        .addSelect('COALESCE(SUM(version.size), 0)', 'fileSize')
        .from('file_entity', 'file')
        .leftJoin(
            'file_version_entity',
            'version',
            'version.uuid = file."activeVersionUuid" AND version."deletedAt" IS NULL',
        )
        .where('file."missionUuid" IN (:...missionUuids)', { missionUuids })
        .groupBy('file."missionUuid"')
        .getRawMany<{
            missionUuid: string;
            fileCount: string;
            fileSize: string;
        }>();

    for (const row of rows) {
        stats.set(row.missionUuid, {
            fileCount: Number.parseInt(row.fileCount) || 0,
            fileSize: Number.parseInt(row.fileSize) || 0,
        });
    }
    return stats;
};

export const addProjectCreatorFilter = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    creatorUuid: string | undefined,
): SelectQueryBuilder<T> => {
    if (creatorUuid) {
        query.andWhere('project.creator.uuid = :creatorUuid', {
            creatorUuid,
        });
    }

    return query;
};

export const addProjectFilters = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    projectRepository: Repository<ProjectEntity>,
    projectIds: string[],
    projectPatterns: string[],
    exactMatch = false,
): SelectQueryBuilder<T> => {
    if (projectIds.length > 0 || projectPatterns.length > 0) {
        const projectLikePatterns = exactMatch
            ? projectPatterns
            : projectPatterns.map((element) =>
                  convertGlobToLikePattern(element),
              );

        const projectUUIDQuery = getFilteredProjectIdSubQuery(
            projectRepository,
            projectIds,
            projectLikePatterns,
            exactMatch,
        );

        query
            .andWhere(`project.uuid IN (${projectUUIDQuery.getQuery()})`)
            .setParameters({
                ...query.getParameters(),
                ...projectUUIDQuery.getParameters(),
            });
    }

    return query;
};

export const addMissionFilters = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    missionRepository: Repository<MissionEntity>,
    missionIds: string[],
    missionPatterns: string[],
    missionMetadata: Record<string, string>,
): SelectQueryBuilder<T> => {
    if (
        missionIds.length > 0 ||
        missionPatterns.length > 0 ||
        Object.keys(missionMetadata).length > 0
    ) {
        const missionLikePatterns = missionPatterns.map((element) =>
            convertGlobToLikePattern(element),
        );

        const missionIdSubQuery = getFilteredMissionIdSubQuery(
            missionRepository,
            missionIds,
            missionLikePatterns,
            missionMetadata,
        );

        query
            .andWhere(`mission.uuid IN (${missionIdSubQuery.getQuery()})`)
            .setParameters({
                ...query.getParameters(),
                ...missionIdSubQuery.getParameters(),
            });
    }

    return query;
};

export const addFileFilters = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    fileRepository: Repository<File>,
    fileIds: string[],
    filePatterns: string[],
): SelectQueryBuilder<T> => {
    if (fileIds.length > 0 || filePatterns.length > 0) {
        const fileLikePatterns = filePatterns.map((element) =>
            convertGlobToLikePattern(element),
        );

        const fileIdSubQuery = getFilteredFileIdSubQuery(
            fileRepository,
            fileIds,
            fileLikePatterns,
        );

        query
            .andWhere(`file.uuid IN (${fileIdSubQuery.getQuery()})`)
            .setParameters({
                ...query.getParameters(),
                ...fileIdSubQuery.getParameters(),
            });
    }

    return query;
};

/**
 * Orders the rows of a page like the (already sorted and paginated) ids they
 * were fetched by, so that the sorting only has to happen once.
 */
export const sortLikeIds = <T extends { uuid: string }>(
    rows: T[],
    ids: string[],
): T[] => {
    const position = new Map(ids.map((id, index) => [id, index]));
    // eslint-disable-next-line unicorn/no-array-sort
    return [...rows].sort(
        (a, b) => (position.get(a.uuid) ?? 0) - (position.get(b.uuid) ?? 0),
    );
};

export const addSort = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    allowedSortKeyMap: Record<string, string>,
    sortBy: string,
    sortOrder: SortOrder,
    nullableSortKeys: ReadonlySet<string> = new Set(),
): SelectQueryBuilder<T> => {
    // `in` would also accept inherited names such as `constructor`
    if (!Object.hasOwn(allowedSortKeyMap, sortBy)) {
        throw new MethodNotAllowedException(`Invalid sortBy key: ${sortBy}`);
    }

    // Rows without a value come last in both directions: the ones that have
    // one are what a sort by that column is asked for.
    query.orderBy(
        allowedSortKeyMap[sortBy],
        sortOrder === SortOrder.ASC ? 'ASC' : 'DESC',
        nullableSortKeys.has(sortBy) ? 'NULLS LAST' : undefined,
    );
    return query;
};

/**
 * Restricts a query to rows whose recording overlaps the range. A row without
 * a recording start never matches, whatever the range.
 */
export const addRecordedRangeFilter = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    startColumn: string,
    endColumn: string,
    startDate: Date | undefined,
    endDate: Date | undefined,
): SelectQueryBuilder<T> => {
    if (startDate === undefined && endDate === undefined) return query;
    query.andWhere(`${startColumn} IS NOT NULL`);
    if (endDate !== undefined) {
        query.andWhere(`${startColumn} <= :rangeEnd`, { rangeEnd: endDate });
    }
    if (startDate !== undefined) {
        query.andWhere(
            `COALESCE(${endColumn}, ${startColumn}) >= :rangeStart`,
            {
                rangeStart: startDate,
            },
        );
    }
    return query;
};

/** Restricts a query to rows whose `column` lies in the range. */
export const addInstantRangeFilter = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    column: string,
    startDate: Date | undefined,
    endDate: Date | undefined,
): SelectQueryBuilder<T> => {
    if (startDate !== undefined) {
        query.andWhere(`${column} >= :rangeStart`, { rangeStart: startDate });
    }
    if (endDate !== undefined) {
        query.andWhere(`${column} <= :rangeEnd`, { rangeEnd: endDate });
    }
    return query;
};
