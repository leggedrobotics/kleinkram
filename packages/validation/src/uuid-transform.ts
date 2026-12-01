import { Transform } from 'class-transformer';
import { isUUID } from 'class-validator';

/**
 * Brings a uuid into the form the database returns it in: lowercase.
 *
 * UUIDs are case-insensitive (RFC 9562) and PostgreSQL compares them that way,
 * but JavaScript compares strings. A uuid from a request therefore has to be
 * normalized before it is compared with, or looked up by, one from the
 * database.
 *
 * @param value the raw value
 * @returns the lowercase uuid, or `value` unchanged if it is not a uuid, so a
 * validator can still reject it
 */
export const normalizeUuid = <T>(value: T): T =>
    // 'loose' accepts every version, also the non-RFC ones tests and
    // seeds use
    isUUID(value, 'loose')
        ? ((value as unknown as string).toLowerCase() as unknown as T)
        : value;

/**
 * Normalizes the keys of an object keyed by uuid, see {@link normalizeUuid}.
 *
 * @returns a new object, or `value` unchanged if it is not a plain object
 */
export const normalizeUuidKeys = <T>(value: T): T =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (Object.fromEntries(
              Object.entries(value).map(([key, entry]): [string, unknown] => [
                  normalizeUuid(key),
                  entry,
              ]),
          ) as T)
        : value;

/**
 * Property decorator applying {@link normalizeUuid} to a uuid, or to every
 * entry of a list of uuids. Every uuid field of a request DTO needs it.
 */
export const NormalizeUuid = (): PropertyDecorator =>
    Transform(({ value }: { value: unknown }): unknown =>
        Array.isArray(value)
            ? value.map((entry: unknown) => normalizeUuid(entry))
            : normalizeUuid(value),
    );

/**
 * Property decorator applying {@link normalizeUuidKeys} to an object keyed by
 * uuid.
 */
export const NormalizeUuidKeys = (): PropertyDecorator =>
    Transform(({ value }: { value: unknown }): unknown =>
        normalizeUuidKeys(value),
    );
