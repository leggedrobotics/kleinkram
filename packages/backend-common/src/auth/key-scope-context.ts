import { AccessGroupRights, UserRole } from '@kleinkram/shared';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * What the personal API key of the current request may reach. The owner's
 * own rights still apply on top: a request passes only where both allow it.
 */
export interface KeyScope {
    apiKeyUuid: string;
    allProjects: boolean;
    projectUuids: readonly string[];
    missionUuids: readonly string[];
    /** The projects of {@link missionUuids}, which the key may see but not change. */
    missionProjectUuids: readonly string[];
    /** The highest right the key grants anywhere. */
    rights: AccessGroupRights;
}

/**
 * Every access check of a user (the guard services and the access
 * constraints of the list queries) and the audit log read the key from here
 * instead of taking it as a parameter, so a check or query that is added
 * later is limited by the key as well without being told about it.
 */
const storage = new AsyncLocalStorage<KeyScope>();

export const runWithKeyScope = <T>(scope: KeyScope, run: () => T): T =>
    storage.run(scope, run);

/** The scope of the personal key of the current request, if it used one. */
export const currentKeyScope = (): KeyScope | undefined => storage.getStore();

/**
 * The mission an action key was issued for and the right it carries there.
 * The key reaches that mission even when its creator's groups do not, e.g.
 * for an admin who launched the action on a mission of another group.
 */
export interface ActionKeyGrant {
    missionUuid: string;
    projectUuid: string;
    rights: AccessGroupRights;
}

const actionKeyStorage = new AsyncLocalStorage<ActionKeyGrant>();

export const runWithActionKey = <T>(grant: ActionKeyGrant, run: () => T): T =>
    actionKeyStorage.run(grant, run);

/** The grant of the action key of the current request, if it used one. */
export const currentActionKey = (): ActionKeyGrant | undefined =>
    actionKeyStorage.getStore();

/**
 * Runs `run` outside the API key of the current request, for checks of
 * someone other than the caller, such as the stored creator of a trigger.
 */
export const runOutsideApiKey = <T>(run: () => T): T =>
    storage.exit(() => actionKeyStorage.exit(run));

/** Whether the current request authenticated with an API key of either kind. */
export const requestUsesApiKey = (): boolean =>
    currentKeyScope() !== undefined || currentActionKey() !== undefined;

/**
 * Whether the user may skip the access checks. A request made with an API key
 * never does: a personal key of an admin has the rights of the admin's groups,
 * and an action key runs code its creator may not have written.
 */
export const isAdmin = (user: { role?: UserRole | undefined }): boolean =>
    user.role === UserRole.ADMIN && !requestUsesApiKey();
