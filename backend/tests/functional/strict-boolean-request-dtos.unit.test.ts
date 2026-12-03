import {
    ActionQuery,
    AddUsersToAccessGroupDto,
    CreateMission,
    CreateProject,
    KeepFileVersionDto,
    SetAccessGroupUserPermissionsDto,
    UpdateProject,
} from '@kleinkram/api-dto';
import type { ArgumentMetadata } from '@nestjs/common';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

/**
 * Regression tests for booleans in request bodies and queries.
 *
 * The global ValidationPipe converts types implicitly, so a field with only
 * `@IsBoolean()` read the string "false" as `true`: `canEditGroup: "false"`
 * made a user a group editor. Body booleans now have to be real booleans,
 * query booleans map "true"/"false" to the right value.
 */

// Same options as the global pipe in backend/src/main.ts.
const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    transform: true,
    transformOptions: {
        enableImplicitConversion: true,
    },
});

const run = (
    type: ArgumentMetadata['type'],
    metatype: new () => object,
    value: object,
): Promise<Record<string, unknown>> =>
    pipe.transform(value, { type, metatype }) as Promise<
        Record<string, unknown>
    >;

const userUuid = 'a2d3f7e0-0000-4000-8000-000000000001';
const projectUuid = 'a2d3f7e0-0000-4000-8000-000000000002';

interface BodyCase {
    name: string;
    metatype: new () => object;
    field: string;
    base: Record<string, unknown>;
    optional: boolean;
}

const bodyCases: BodyCase[] = [
    {
        name: 'AddUsersToAccessGroupDto',
        metatype: AddUsersToAccessGroupDto,
        field: 'canEditGroup',
        base: { userUuids: [userUuid] },
        optional: true,
    },
    {
        name: 'SetAccessGroupUserPermissionsDto',
        metatype: SetAccessGroupUserPermissionsDto,
        field: 'canEditGroup',
        base: {},
        optional: false,
    },
    {
        name: 'CreateMission',
        metatype: CreateMission,
        field: 'ignoreMissingMetadata',
        base: { name: 'mission', projectUUID: projectUuid, metadata: {} },
        optional: true,
    },
    {
        name: 'CreateMission',
        metatype: CreateMission,
        field: 'ignoreTags',
        base: { name: 'mission', projectUUID: projectUuid, metadata: {} },
        optional: true,
    },
    {
        name: 'CreateProject',
        metatype: CreateProject,
        field: 'autoConvert',
        base: { name: 'project', description: 'description' },
        optional: true,
    },
    {
        name: 'UpdateProject',
        metatype: UpdateProject,
        field: 'autoConvert',
        base: { name: 'project', description: 'description' },
        optional: true,
    },
    {
        name: 'KeepFileVersionDto',
        metatype: KeepFileVersionDto,
        field: 'keepForever',
        base: {},
        optional: false,
    },
];

describe('Strict booleans in request bodies', () => {
    describe.each(bodyCases)('$name $field', (testCase) => {
        const body = (value: unknown): object => ({
            ...testCase.base,
            [testCase.field]: value,
        });

        test.each([true, false])('should keep %p', async (value) => {
            const dto = await run('body', testCase.metatype, body(value));
            expect(dto[testCase.field]).toBe(value);
        });

        test.each(['false', 'true', '', 0, 1, 'yes', null, {}, []])(
            'should answer 400 for %p',
            async (value) => {
                await expect(
                    run('body', testCase.metatype, body(value)),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );

        if (testCase.optional) {
            test('should leave the field out when it is missing', async () => {
                const dto = await run('body', testCase.metatype, testCase.base);
                expect(dto[testCase.field]).toBeUndefined();
            });
        } else {
            test('should answer 400 when the field is missing', async () => {
                await expect(
                    run('body', testCase.metatype, testCase.base),
                ).rejects.toBeInstanceOf(BadRequestException);
            });
        }
    });
});

describe('Boolean query parameters', () => {
    describe('ActionQuery.exactMatch', () => {
        test.each([
            ['true', true],
            ['false', false],
            ['1', true],
            ['0', false],
        ])('should read %p as %p', async (value, expected) => {
            const dto = await run('query', ActionQuery, { exactMatch: value });
            expect(dto.exactMatch).toBe(expected);
        });

        test('should leave the field out when it is missing', async () => {
            const dto = await run('query', ActionQuery, {});
            expect(dto.exactMatch).toBeUndefined();
        });

        test.each(['yes', 'maybe', ''])(
            'should answer 400 for %p',
            async (value) => {
                await expect(
                    run('query', ActionQuery, { exactMatch: value }),
                ).rejects.toBeInstanceOf(BadRequestException);
            },
        );
    });
});
