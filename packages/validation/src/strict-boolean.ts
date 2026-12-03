import { Transform } from 'class-transformer';
import { IsBoolean, ValidateIf } from 'class-validator';

/**
 * The global validation pipe converts types implicitly, which turns any
 * non-empty string (including "false") into `true` before `@IsBoolean()`
 * runs. This transform puts back the value exactly as the client sent it.
 */
const keepRawValue = (): PropertyDecorator =>
    Transform(({ obj, key }) => (obj as Record<string, unknown>)[key]);

/**
 * A request body boolean that must be sent as `true` or `false`.
 *
 * The value is kept as sent, so the string "false" is rejected with a 400
 * instead of being read as `true`. Use `TransformToBoolean()` with
 * `@IsBoolean()` for query parameters, which always arrive as strings.
 */
export const IsStrictBoolean = (): PropertyDecorator => {
    const raw = keepRawValue();
    const isBoolean = IsBoolean();
    return (target: object, propertyKey: string | symbol): void => {
        raw(target, propertyKey);
        isBoolean(target, propertyKey);
    };
};

/**
 * A request body boolean that may be left out, but must be `true` or `false`
 * when sent.
 *
 * The value is kept as sent (see {@link IsStrictBoolean}). Only a missing
 * field skips the check; `@IsOptional()` would also let `null` through.
 */
export const IsOptionalStrictBoolean = (): PropertyDecorator => {
    const raw = keepRawValue();
    const skipIfMissing = ValidateIf(
        (_object: unknown, value: unknown) => value !== undefined,
    );
    const isBoolean = IsBoolean();
    return (target: object, propertyKey: string | symbol): void => {
        raw(target, propertyKey);
        skipIfMissing(target, propertyKey);
        isBoolean(target, propertyKey);
    };
};
