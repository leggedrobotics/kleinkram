import {
    DateStringValidate,
    metadataApplier,
    normalizeUuid,
    NumberValidate,
    StringValidate,
    UUIDArrayValidate,
    UUIDValidate,
} from '@kleinkram/validation';
import {
    BadRequestException,
    createParamDecorator,
    ExecutionContext,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateOrReject } from 'class-validator';

export const QueryUUID = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<string> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const value = request.query[data];
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(UUIDValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid UUID`,
                );
            });

            return normalizeUuid(value as string);
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'string',
            true,
            'uuid',
        ),
    )(parameterName);

export const QueryOptionalUUID = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        // TODO: what type should this be? string | undefined or string
        async (data: string, context: ExecutionContext) => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const value = request.query[data];

            if (value === undefined) {
                return;
            }

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(UUIDValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid UUID`,
                );
            });

            return normalizeUuid(value as string);
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'uuid',
            false,
        ),
    )(parameterName);

export const QueryString = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<string> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const value = request.query[data];

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(StringValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid String`,
                );
            });

            return value as string;
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'string',
            true,
        ),
    )(parameterName);

export const QueryOptionalString = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<string> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const value = request.query[data];

            if (value === undefined || value === '') {
                return '';
            }

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(StringValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid String`,
                );
            });

            return value as string;
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'string',
            false,
        ),
    )(parameterName);

export const QueryOptionalUUIDArray = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<string[]> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const raw_value = request.query[data];

            if (raw_value === undefined) {
                return [];
            }

            let value = [];
            try {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument
                value = JSON.parse(raw_value);
            } catch {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid UUID Array`,
                );
            }

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(UUIDArrayValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid UUID Array`,
                );
            });

            return (value as string[]).map((uuid) => normalizeUuid(uuid));
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'uuid[]',
            false,
        ),
    )(parameterName);

export const QueryUUIDArray = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<string[]> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const raw_value = request.query[data];

            if (raw_value === undefined) {
                return [];
            }

            let value = [];
            try {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument
                value = JSON.parse(raw_value);
            } catch {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid UUID Array`,
                );
            }

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(UUIDArrayValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid UUID Array`,
                );
            });

            return (value as string[]).map((uuid) => normalizeUuid(uuid));
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'uuid[]',
            true,
        ),
    )(parameterName);

export const QueryBoolean = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        (data: string, context: ExecutionContext) => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const value = request.query[data];

            // Handle string "true" or "false" conversion first
            let booleanValue: boolean | undefined;
            if (typeof value === 'string') {
                if (value.toLowerCase() === 'true') {
                    booleanValue = true;
                } else if (value.toLowerCase() === 'false') {
                    booleanValue = false;
                }
            } else if (typeof value === 'boolean') {
                booleanValue = value;
            }

            // If it's not a recognizable boolean string or an actual boolean,
            // throw an error or attempt validation with the original value
            if (booleanValue === undefined) {
                throw new BadRequestException(
                    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                    `Parameter ${data} is not a valid Boolean. Received: "${value}"`,
                );
            }

            return booleanValue;
        },
        // Ensure metadataApplier is correctly imported or defined
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'boolean',
            true,
        ),
    )(parameterName);

export const QueryDate = (
    parameterName: string,
    parameterDescription: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext) => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            const value = request.query[data];

            if (value === undefined) {
                return new Date(0);
            }

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const object = plainToInstance(DateStringValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    `Parameter ${data} is not a valid Date`,
                );
            });

            return value as string;
        },
        metadataApplier(
            parameterName,
            parameterDescription,
            'query',
            'DateString',
            false,
        ),
    )(parameterName);

export const QuerySkip = (
    parameterName: string,
    parameterDescription?: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<number> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/no-unsafe-member-access
            const value_raw = request.query[data] as string | undefined;

            if (value_raw === undefined) {
                return 0;
            }

            let value = 0;
            try {
                value = Number.parseInt(value_raw);
            } catch {
                throw new BadRequestException(
                    'QuerySkip is not a valid Number',
                );
            }

            if (value < 0) {
                throw new BadRequestException('QuerySkip is too small');
            }

            // Postgres' OFFSET is a bigint; larger values fail the query
            if (value > Number.MAX_SAFE_INTEGER) {
                throw new BadRequestException('QuerySkip is too large');
            }

            const object = plainToInstance(NumberValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    'Parameter is not a valid Number',
                );
            });

            return value;
        },
        metadataApplier(
            parameterName,
            parameterDescription ?? 'Pagination Skip',
            'query',
            'number',
            false,
        ),
    )(parameterName);

const MAX_TAKE = 10_000;
const DEFAULT_TAKE = 100;

export const QueryTake = (
    parameterName: string,

    parameterDescription?: string,
) =>
    createParamDecorator(
        async (data: string, context: ExecutionContext): Promise<number> => {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const request = context.switchToHttp().getRequest();

            // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/no-unsafe-member-access
            const raw_value = request.query[data] as string | undefined;

            if (raw_value === undefined) {
                return DEFAULT_TAKE; // default value
            }

            let value = 0;
            try {
                value = Number.parseInt(raw_value);
            } catch {
                throw new BadRequestException(
                    'QueryTake is not a valid Number',
                );
            }

            if (value > MAX_TAKE) {
                throw new BadRequestException('QueryTake is too large');
            } else if (value < 1) {
                throw new BadRequestException('QueryTake is too small');
            }

            const object = plainToInstance(NumberValidate, { value });
            await validateOrReject(object).catch(() => {
                throw new BadRequestException(
                    'Parameter is not a valid Number',
                );
            });

            return value;
        },
        metadataApplier(
            parameterName,
            parameterDescription ?? 'Pagination Take',
            'query',
            'number',
            false,
        ),
    )(parameterName);
