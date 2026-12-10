import {
    ApiKeyEntity,
    currentKeyScope,
    KeyScope,
} from '@kleinkram/backend-common';
import { AccessGroupRights, UserRole } from '@kleinkram/shared';
import { Brackets, SelectQueryBuilder } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';

/** Expects `projects`, `missions` and `missions.project` to be loaded. */
export const keyScopeOf = (apiKey: ApiKeyEntity): KeyScope => ({
    apiKeyUuid: apiKey.uuid,
    allProjects: apiKey.allProjects,
    projectUuids: (apiKey.projects ?? []).map((project) => project.uuid),
    missionUuids: (apiKey.missions ?? []).map((mission) => mission.uuid),
    missionProjectUuids: [
        ...new Set(
            (apiKey.missions ?? []).flatMap((mission) =>
                mission.project ? [mission.project.uuid] : [],
            ),
        ),
    ],
    rights: apiKey.rights,
});

/**
 * Whether the user may skip the access checks. A request made with an API
 * key never does: an admin's key has the rights of the admin's groups only.
 */
export const isAdmin = (user: { role?: UserRole }): boolean =>
    user.role === UserRole.ADMIN && currentKeyScope() === undefined;

const sameUuid = (a: string, b: string): boolean =>
    a.toLowerCase() === b.toLowerCase();

const includesUuid = (list: readonly string[], uuid: string): boolean =>
    list.some((entry) => sameUuid(entry, uuid));

/**
 * Whether the current key, if any, allows `rights` on the project itself, e.g.
 * renaming it or creating a mission in it. A key that only lists missions of
 * the project may read the project, but not change it.
 */
export const keyScopeAllowsProject = (
    projectUuid: string,
    rights: AccessGroupRights,
): boolean => {
    const scope = currentKeyScope();
    if (scope === undefined) return true;
    if (rights > scope.rights) return false;
    if (scope.allProjects) return true;
    if (includesUuid(scope.projectUuids, projectUuid)) return true;
    return (
        rights === AccessGroupRights.READ &&
        includesUuid(scope.missionProjectUuids, projectUuid)
    );
};

/** Whether the current key, if any, allows `rights` on a mission and its content. */
export const keyScopeAllowsMission = (
    projectUuid: string,
    missionUuid: string,
    rights: AccessGroupRights,
): boolean => {
    const scope = currentKeyScope();
    if (scope === undefined) return true;
    if (rights > scope.rights) return false;
    return (
        scope.allProjects ||
        includesUuid(scope.projectUuids, projectUuid) ||
        includesUuid(scope.missionUuids, missionUuid)
    );
};

/**
 * Limits a list query to what the current key may read. `missionColumn` is
 * left out for queries over projects, which then include the projects of the
 * key's missions.
 */
export const addKeyScopeToQuery = <T extends SelectQueryBuilder<any>>( // eslint-disable-line @typescript-eslint/no-explicit-any
    query: T,
    projectColumn: string,
    missionColumn?: string,
): T => {
    const scope = currentKeyScope();
    if (scope === undefined || scope.allProjects) return query;

    const tok = uuidv4().replaceAll('-', '');
    const projects =
        missionColumn === undefined
            ? [...scope.projectUuids, ...scope.missionProjectUuids]
            : [...scope.projectUuids];
    query.andWhere(
        new Brackets((qb) => {
            qb.where(`${projectColumn} = ANY(:keyProjects_${tok}::uuid[])`, {
                [`keyProjects_${tok}`]: projects,
            });
            if (missionColumn !== undefined) {
                qb.orWhere(
                    `${missionColumn} = ANY(:keyMissions_${tok}::uuid[])`,
                    { [`keyMissions_${tok}`]: [...scope.missionUuids] },
                );
            }
        }),
    );
    return query;
};

export {
    currentKeyScope,
    runWithKeyScope,
    type KeyScope,
} from '@kleinkram/backend-common';
