import { AccessGroupRights } from '@kleinkram/shared';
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
