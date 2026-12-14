import type { PersonalApiKeyDto } from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import { PersonalApiKeyStatus } from '@kleinkram/shared';
import { differenceInCalendarDays } from 'date-fns';
import { formatDay } from 'src/services/date-formating';
import { accessGroupRightsMap } from 'src/services/generic';

/** A key expiring within this many days is pointed out. */
export const API_KEY_EXPIRES_SOON_DAYS = 7;

/**
 * The projects and missions a key reaches, missions as `project/mission` like
 * `klein key create -m` takes them.
 */
export const apiKeyAccessEntries = (key: PersonalApiKeyDto): string[] => [
    ...key.projects.map((project) => project.name),
    ...key.missions.map((mission) => `${mission.projectName}/${mission.name}`),
];

/** What a personal key reaches, e.g. "anymal_forest, gravel_pit/run_04". */
export const apiKeyAccessLabel = (key: PersonalApiKeyDto): string => {
    if (key.allProjects) return 'All projects';
    const entries = apiKeyAccessEntries(key);
    return entries.length === 0 ? 'Nothing (deleted)' : entries.join(', ');
};

export const apiKeyRightsLabel = (key: PersonalApiKeyDto): string =>
    accessGroupRightsMap[key.rights];

/** Days until an active key expires, 0 on its last day. */
export const apiKeyDaysLeft = (key: PersonalApiKeyDto): number =>
    differenceInCalendarDays(new Date(key.expiresAt), new Date());

/** "Expires 09.01.2027", "Expired 08.12.2026" or "Revoked 10.12.2026". */
export const apiKeyStatusLabel = (key: PersonalApiKeyDto): string => {
    if (key.status === PersonalApiKeyStatus.REVOKED && key.revokedAt) {
        return `Revoked ${formatDay(new Date(key.revokedAt))}`;
    }
    const verb =
        key.status === PersonalApiKeyStatus.ACTIVE ? 'Expires' : 'Expired';
    return `${verb} ${formatDay(new Date(key.expiresAt))}`;
};

/** One line: permission, access and expiry or revocation. */
export const apiKeySummary = (key: PersonalApiKeyDto): string =>
    [
        apiKeyRightsLabel(key),
        apiKeyAccessLabel(key),
        apiKeyStatusLabel(key),
    ].join(' · ');
