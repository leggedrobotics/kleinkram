import {
    ActionKeyGrant,
    ApiKeyEntity,
    currentActionKey,
    currentKeyScope,
    KeyScope,
} from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { Brackets, SelectQueryBuilder, WhereExpressionBuilder } from 'typeorm';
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

/** Expects `mission.project` to be loaded. */
export const actionKeyGrantOf = (apiKey: ApiKeyEntity): ActionKeyGrant => ({
    missionUuid: apiKey.mission.uuid,
    projectUuid: apiKey.mission.project?.uuid ?? '',
    rights: apiKey.rights,
});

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

/** Whether the action key of the current request, if any, grants `rights` on the mission. */
export const actionKeyGrantsMission = (
    missionUuid: string,
    rights: AccessGroupRights,
): boolean => {
    const grant = currentActionKey();
    return (
        grant !== undefined &&
        sameUuid(grant.missionUuid, missionUuid) &&
        rights <= grant.rights
    );
};

/** An action key may read the project of its mission, but not change it. */
export const actionKeyGrantsProject = (
    projectUuid: string,
    rights: AccessGroupRights,
): boolean => {
    const grant = currentActionKey();
    return (
        grant !== undefined &&
        rights === AccessGroupRights.READ &&
        sameUuid(grant.projectUuid, projectUuid)
    );
};

/**
 * Adds the mission of the current action key, if any, to the alternatives of
 * an access condition. `missionColumn` is left out for queries over projects,
 * which then include the project of the key's mission.
 */
export const orActionKeyGrant = (
    qb: WhereExpressionBuilder,
    projectColumn: string,
    missionColumn?: string,
): void => {
    const grant = currentActionKey();
    if (grant === undefined) return;
    const tok = uuidv4().replaceAll('-', '');
    if (missionColumn === undefined) {
        qb.orWhere(`${projectColumn} = :actionKeyProject_${tok}`, {
            [`actionKeyProject_${tok}`]: grant.projectUuid,
        });
        return;
    }
    qb.orWhere(`${missionColumn} = :actionKeyMission_${tok}`, {
        [`actionKeyMission_${tok}`]: grant.missionUuid,
    });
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
    currentActionKey,
    currentKeyScope,
    isAdmin,
    requestUsesApiKey,
    runWithActionKey,
    runWithKeyScope,
    type KeyScope,
} from '@kleinkram/backend-common';
