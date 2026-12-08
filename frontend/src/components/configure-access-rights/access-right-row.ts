import type { DefaultRightDto } from '@kleinkram/api-dto/types/access-control/default-right.dto';

/**
 * A row of the access rights table: an access group with its rights on the
 * project, the picture of a user's own group and, for existing projects, when
 * that access ends.
 */
export type AccessRightRow = DefaultRightDto & {
    /** null or missing: the access does not end (a string when read from JSON) */
    expirationDate?: Date | null;
    /** the picture of a user's own group, see AccessGroupAvatar */
    avatarUrl?: string | null;
    /** a user's email address, or its masked hint, for a user's own group */
    email?: string | null;
};
