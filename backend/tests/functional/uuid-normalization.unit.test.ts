import { fromBody, resolveAccessUuid } from '@/endpoints/auth/access-source';
import { readUuidArray } from '@/endpoints/auth/guards/body-fields';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import {
    QueryOptionalUUID,
    QueryOptionalUUIDArray,
    QueryUUID,
    QueryUUIDArray,
} from '@/validation/query-decorators';
import {
    AccessGroupProjectRightsDto,
    CreateMission,
    CreateProject,
    FileQueryDto,
    ProjectAccessDto,
    TransferFilesDto,
    UpdateMissionMetadataRequestDto,
} from '@kleinkram/api-dto';
import { ApiKeyEntity } from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import {
    BodyUUID,
    BodyUUIDArray,
    normalizeUuid,
    normalizeUuidKeys,
} from '@kleinkram/validation';
import { ExecutionContext, ValidationPipe } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { getMetadataStorage } from 'class-validator';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import 'reflect-metadata';

const UPPER = '0E7D7F4A-5D3C-4B8E-9B1A-2F4D6C8E0A1B';
const LOWER = UPPER.toLowerCase();
const OTHER = '2b7e9c10-5555-4666-8777-123456789abc';

type DtoClass = new () => object;

const ENDPOINTS_DIRECTORY = path.join(
    __dirname,
    '..',
    '..',
    'src',
    'endpoints',
);

/** The DTO class of every `@Body()` and `@Query()` of every controller. */
const findRequestDtos = (): DtoClass[] => {
    const dtos = new Set<DtoClass>();
    const files = readdirSync(ENDPOINTS_DIRECTORY, { recursive: true })
        .map(String)
        .filter((file) => file.endsWith('.controller.ts'));
    for (const file of files) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const module = require(path.join(ENDPOINTS_DIRECTORY, file)) as Record<
            string,
            unknown
        >;
        for (const controller of Object.values(module)) {
            if (typeof controller !== 'function') continue;
            const prototype = controller.prototype as object | undefined;
            if (!prototype) continue;
            for (const handler of Object.getOwnPropertyNames(prototype)) {
                const parameters = Reflect.getMetadata(
                    'design:paramtypes',
                    prototype,
                    handler,
                ) as unknown[] | undefined;
                const routeArguments = Reflect.getMetadata(
                    ROUTE_ARGS_METADATA,
                    controller,
                    handler,
                ) as Record<string, { index: number }> | undefined;
                if (!parameters || !routeArguments) continue;
                for (const { index } of Object.values(routeArguments)) {
                    const type = parameters[index];
                    if (typeof type === 'function') dtos.add(type as DtoClass);
                }
            }
        }
    }
    return [...dtos];
};

/** Every `[dto, property, isList]` of a request that is validated as a uuid. */
const findUuidFields = (): [string, string, boolean, DtoClass][] => {
    const fields = new Map<string, [string, string, boolean, DtoClass]>();
    const dtos = [
        ...findRequestDtos(),
        // items of a list, which the parameter type doesn't name
        AccessGroupProjectRightsDto,
        ProjectAccessDto,
    ];
    for (const dto of dtos) {
        const metadatas = getMetadataStorage().getTargetValidationMetadatas(
            dto,
            '',
            true,
            false,
        );
        for (const { name, propertyName, each } of metadatas) {
            if (name !== 'isUuid') continue;
            fields.set(`${dto.name}.${propertyName}`, [
                dto.name,
                propertyName,
                each,
                dto,
            ]);
        }
    }
    return [...fields.values()];
};

const validate = async <T extends object>(
    metatype: new () => T,
    type: 'body' | 'query',
    value: unknown,
): Promise<T> =>
    // same options as the global pipe in `main.ts`
    (await new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
    }).transform(value, { type, metatype })) as T;

const handler = (): void => {
    // stands for the route handler
};

const contextOf = (request: object): ExecutionContext =>
    ({
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => handler,
        getClass: () => Object,
    }) as unknown as ExecutionContext;

/** What a parameter decorator hands to the handler for this request. */
const readParameter = (
    decorator: ParameterDecorator,
    request: object,
): unknown => {
    class Controller {
        handler(): void {
            // only carries the decorator
        }
    }
    decorator(Controller.prototype, 'handler', 0);
    const [entry] = Object.values(
        Reflect.getMetadata(
            ROUTE_ARGS_METADATA,
            Controller,
            'handler',
        ) as Record<
            string,
            {
                data: string;
                factory: (data: string, context: ExecutionContext) => unknown;
            }
        >,
    );
    return entry.factory(entry.data, contextOf(request));
};

describe('UUID Normalization', () => {
    test('should lowercase uuids and leave other values unchanged', () => {
        expect(normalizeUuid(UPPER)).toBe(LOWER);
        expect(normalizeUuid('Not A UUID')).toBe('Not A UUID');
        expect(normalizeUuid(42)).toBe(42);
        expect(normalizeUuid(null)).toBeNull();
    });

    test('should lowercase only the uuid keys of an object', () => {
        expect(
            normalizeUuidKeys({ [UPPER]: UPPER, ['Some Name']: 'x' }),
        ).toEqual({ [LOWER]: UPPER, ['Some Name']: 'x' });
        expect(normalizeUuidKeys([UPPER])).toEqual([UPPER]);
        expect(normalizeUuidKeys('text')).toBe('text');
    });

    describe('request DTOs', () => {
        const fields = findUuidFields();

        test('should find the uuid fields of the API', () => {
            expect(fields.length).toBeGreaterThan(30);
        });

        test.each(fields)(
            'should lowercase %s.%s',
            (_name, property, isList, dto) => {
                const instance = plainToInstance(
                    dto,
                    { [property]: isList ? [UPPER, OTHER] : UPPER },
                    { enableImplicitConversion: true },
                ) as Record<string, unknown>;
                expect(instance[property]).toEqual(
                    isList ? [LOWER, OTHER] : LOWER,
                );
            },
        );

        test('should lowercase the files, the mission and the rename keys of a transfer', async () => {
            const body = await validate(TransferFilesDto, 'body', {
                fileUUIDs: [UPPER, OTHER],
                missionUUID: UPPER,
                renames: { [UPPER]: 'A_New_Name.bag' },
            });
            expect(body.fileUUIDs).toEqual([LOWER, OTHER]);
            expect(body.missionUUID).toBe(LOWER);
            expect(body.renames).toEqual({ [LOWER]: 'A_New_Name.bag' });
        });

        test.each([
            ['fileUUIDs is not a list', { fileUUIDs: 42, missionUUID: LOWER }],
            [
                'fileUUIDs holds a malformed uuid',
                { fileUUIDs: ['ABC'], missionUUID: LOWER },
            ],
            [
                'renames is not an object',
                { fileUUIDs: [LOWER], missionUUID: LOWER, renames: 'x' },
            ],
        ])('should still reject a transfer if %s', async (_label, body) => {
            await expect(
                validate(TransferFilesDto, 'body', body),
            ).rejects.toMatchObject({ status: 400 });
        });

        test('should lowercase the metadata type uuids but not the values', async () => {
            const create = await validate(CreateMission, 'body', {
                name: 'mission',
                projectUUID: UPPER,
                metadata: { [UPPER]: 'VALUE' },
            });
            expect(create.metadata).toEqual({ [LOWER]: 'VALUE' });

            const update = await validate(
                UpdateMissionMetadataRequestDto,
                'body',
                { metadata: { [UPPER]: UPPER } },
            );
            expect(update.metadata).toEqual({ [LOWER]: UPPER });
        });

        test('should lowercase the uuids of a new project', async () => {
            const body = await validate(CreateProject, 'body', {
                name: 'project',
                description: 'd',
                requiredMetadataTypes: [UPPER],
                removedDefaultGroups: [UPPER],
                accessGroups: [
                    { accessGroupUUID: UPPER, rights: 10 },
                    { userUuid: UPPER, rights: 30 },
                ],
            });
            expect(body.accessGroups).toEqual([
                { accessGroupUUID: LOWER, rights: 10 },
                { userUuid: LOWER, rights: 30 },
            ]);
            expect(body.requiredMetadataTypes).toEqual([LOWER]);
            expect(body.removedDefaultGroups).toEqual([LOWER]);
        });

        test('should lowercase uuids in a query, also a single list entry', async () => {
            const query = await validate(FileQueryDto, 'query', {
                fileUuids: UPPER,
                missionUuids: [UPPER, OTHER],
                metadataByTypeUuid: JSON.stringify({ [UPPER]: 'VALUE' }),
            });
            expect(query.fileUuids).toEqual([LOWER]);
            expect(query.missionUuids).toEqual([LOWER, OTHER]);
            expect(query.metadataByTypeUuid).toEqual({ [LOWER]: 'VALUE' });
        });
    });

    test.each([
        ['ParameterUuid', ParameterUuid('uuid'), { params: { uuid: UPPER } }],
        ['QueryUUID', QueryUUID('uuid', ''), { query: { uuid: UPPER } }],
        [
            'QueryOptionalUUID',
            QueryOptionalUUID('uuid', ''),
            { query: { uuid: UPPER } },
        ],
        ['BodyUUID', BodyUUID('uuid', ''), { body: { uuid: UPPER } }],
    ])(
        'should lowercase the value of @%s',
        async (_name, decorator, request) => {
            expect(await readParameter(decorator, request)).toBe(LOWER);
        },
    );

    test.each([
        ['BodyUUIDArray', BodyUUIDArray('u', ''), { body: { u: [UPPER] } }],
        [
            'QueryUUIDArray',
            QueryUUIDArray('u', ''),
            { query: { u: JSON.stringify([UPPER]) } },
        ],
        [
            'QueryOptionalUUIDArray',
            QueryOptionalUUIDArray('u', ''),
            { query: { u: JSON.stringify([UPPER]) } },
        ],
    ])(
        'should lowercase every value of @%s',
        async (_name, decorator, request) => {
            expect(await readParameter(decorator, request)).toEqual([LOWER]);
        },
    );

    describe('guards', () => {
        test('should compare the lowercase uuid', () => {
            const reflector = {
                get: () => fromBody('missionUUID'),
            } as unknown as Reflector;
            const request = { body: { missionUUID: UPPER } };
            expect(
                resolveAccessUuid(
                    reflector,
                    contextOf(request),
                    request as never,
                ),
            ).toBe(LOWER);
            expect(readUuidArray({ uuids: [UPPER] }, 'uuids')).toEqual([LOWER]);
        });

        test('should match the mission of an API key in any case, and no other', () => {
            const service = Object.create(
                MissionGuardService.prototype,
            ) as MissionGuardService;
            const key = {
                mission: { uuid: LOWER },
                rights: AccessGroupRights.READ,
            } as ApiKeyEntity;
            expect(service.canKeyAccessMission(key, UPPER)).toBe(true);
            expect(service.canKeyAccessMission(key, OTHER)).toBe(false);
            expect(
                service.canKeyAccessMission(
                    key,
                    UPPER,
                    AccessGroupRights.DELETE,
                ),
            ).toBe(false);
        });
    });
});
