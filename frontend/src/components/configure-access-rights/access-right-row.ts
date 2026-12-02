import type { DefaultRightDto } from '@kleinkram/api-dto/types/access-control/default-right.dto';

/**
 * A row of the access rights table: an access group with its rights on the
 * project and, for existing projects, when that access ends.
 */
export type AccessRightRow = DefaultRightDto & {
    /** null or missing: the access does not end (a string when read from JSON) */
    expirationDate?: Date | null;
};
