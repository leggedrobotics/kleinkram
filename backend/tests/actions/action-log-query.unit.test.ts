import { ActionService } from '@/services/action.service';
import { ActionLogsQueryDto } from '@kleinkram/api-dto';
import { quoteLogQlString } from '@kleinkram/backend-common/loki/logql';
import { LogType } from '@kleinkram/shared';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

jest.mock('axios', () => ({ get: jest.fn() }));

const { get: mockedGet } = jest.requireMock<{ get: jest.Mock }>('axios');

const ACTION_UUID = '6f1c7d9e-2b4a-4c3e-9f8a-1d2e3f4a5b6c';

const sentLogQuery = async (query: Partial<ActionLogsQueryDto>) => {
    const service = Object.create(ActionService.prototype) as ActionService;
    Object.assign(service, {
        actionRepository: {
            findOneOrFail: jest.fn().mockResolvedValue({
                uuid: ACTION_UUID,
                createdAt: new Date('2026-01-01T00:00:00Z'),
                executionEndedAt: new Date('2026-01-01T01:00:00Z'),
            }),
        },
    });
    await service.getLogs(ACTION_UUID, {
        skip: 0,
        take: 10,
        ...query,
    } as ActionLogsQueryDto);

    const [, options] = mockedGet.mock.calls[0] as [
        string,
        { params: { query: string } },
    ];
    return options.params.query;
};

describe('Action Log Query', () => {
    describe('quoteLogQlString', () => {
        test('should wrap ordinary text in double quotes unchanged', () => {
            expect(quoteLogQlString('error in step 3')).toBe(
                '"error in step 3"',
            );
        });

        test('should escape double quotes and backslashes', () => {
            expect(quoteLogQlString(String.raw`say "hi" from C:\tmp`)).toBe(
                String.raw`"say \"hi\" from C:\\tmp"`,
            );
        });

        test('should keep a trailing backslash inside the literal', () => {
            expect(quoteLogQlString('trail\\')).toBe(String.raw`"trail\\"`);
        });

        test('should escape newlines and control characters', () => {
            expect(quoteLogQlString('a\nb\tc\u0001')).toBe(
                String.raw`"a\nb\tc\u0001"`,
            );
        });

        test('should leave backticks and non-ASCII text as they are', () => {
            expect(quoteLogQlString('`tick` ünï €')).toBe('"`tick` ünï €"');
        });
    });

    describe('ActionLogsQueryDto', () => {
        const pipe = new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            forbidUnknownValues: true,
            transform: true,
            transformOptions: { enableImplicitConversion: true },
        });

        const parse = (
            query: Record<string, unknown>,
        ): Promise<ActionLogsQueryDto> =>
            pipe.transform(query, {
                type: 'query',
                metatype: ActionLogsQueryDto,
            }) as Promise<ActionLogsQueryDto>;

        test('should accept stdout and stderr as level', async () => {
            await expect(parse({ level: 'stdout' })).resolves.toMatchObject({
                level: LogType.STDOUT,
            });
            await expect(parse({ level: 'stderr' })).resolves.toMatchObject({
                level: LogType.STDERR,
            });
        });

        test('should reject any other level', async () => {
            await expect(
                parse({ level: 'stdout" | line_format "x' }),
            ).rejects.toBeInstanceOf(BadRequestException);
        });
    });

    describe('ActionService.getLogs', () => {
        beforeEach(() => {
            mockedGet.mockReset();
            mockedGet.mockResolvedValue({ data: { data: { result: [] } } });
        });

        test('should pass ordinary search text as a plain line filter', async () => {
            const logQl = await sentLogQuery({ search: 'error in step 3' });
            expect(logQl).toBe(
                `{job="queue-consumer"} | json action_run_uuid="labels.action_run_uuid" | action_run_uuid="${ACTION_UUID}" |= "error in step 3"`,
            );
        });

        test('if the search contains quotes and backslashes, should keep it inside one line filter', async () => {
            const logQl = await sentLogQuery({
                search: String.raw`x" | line_format "{{.foo}}\ y`,
            });
            expect(logQl).toBe(
                `{job="queue-consumer"} | json action_run_uuid="labels.action_run_uuid" | action_run_uuid="${ACTION_UUID}" |= ${String.raw`"x\" | line_format \"{{.foo}}\\ y"`}`,
            );
        });

        test('should filter by the stream when a level is given', async () => {
            const logQl = await sentLogQuery({ level: LogType.STDERR });
            expect(logQl).toMatch(/ \| json \| type="stderr"$/);
        });
    });
});
