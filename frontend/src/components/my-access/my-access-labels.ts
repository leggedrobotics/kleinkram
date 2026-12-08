import type { MyAccessSourceDto } from '@kleinkram/api-dto/types/access-control/my-access.dto';
import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import { formatDate } from 'src/services/date-formating';
import { accessGroupRightsMap } from 'src/services/generic';

export const rightsLabel = (rights: AccessGroupRights): string =>
    accessGroupRightsMap[rights];

/** Who gives the rights, as shown after the level: "ANYmal Team", "public project" */
export const sourceName = (source: MyAccessSourceDto): string => {
    if (source.accessGroupType === AccessGroupType.PUBLIC) {
        return 'public project';
    }
    if (source.accessGroupType === AccessGroupType.PRIMARY) return 'you';
    return source.accessGroupName;
};

/** "until 21.12.2026"; the date arrives as a string from JSON */
export const untilLabel = (source: MyAccessSourceDto): string | undefined =>
    source.expiresAt
        ? `until ${formatDate(new Date(source.expiresAt)).split(' ')[0] ?? ''}`
        : undefined;
