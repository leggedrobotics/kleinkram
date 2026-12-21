import {
    QueueName,
    TriggerJob,
    TriggerJobs,
    TypedJob,
} from '@kleinkram/backend-common/queues/contracts';
import {
    ACTION_JOB_PAYLOADS,
    assertJobPayload,
    FILE_COPY_JOB_PAYLOADS,
    FILE_JOB_PAYLOADS,
    FILE_REPAIR_JOB_PAYLOADS,
    invalidPayloadFields,
    TRIGGER_JOB_PAYLOADS,
} from '@kleinkram/backend-common/queues/payload-checks';
import { UnrecoverableError } from 'bullmq';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Payloads as producers enqueue them, one file per job name. A job that is
 * waiting in Redis during a deploy has one of these shapes, so a check that
 * no longer accepts one would fail that job.
 */
const FIXTURES = path.join(__dirname, 'job-payloads');

const CHECKS_BY_QUEUE: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, (v: unknown) => boolean>>>>
> = {
    [QueueName.FILES]: FILE_JOB_PAYLOADS,
    [QueueName.FILE_COPIES]: FILE_COPY_JOB_PAYLOADS,
    [QueueName.FILE_REPAIR]: FILE_REPAIR_JOB_PAYLOADS,
    [QueueName.TRIGGERS]: TRIGGER_JOB_PAYLOADS,
    actions: ACTION_JOB_PAYLOADS,
};

const fixtureNames = (queue: string): Set<string> =>
    new Set(
        fs
            .readdirSync(path.join(FIXTURES, queue))
            .map((file) => path.basename(file, '.json')),
    );

const readFixture = (queue: string, jobName: string): unknown[] =>
    JSON.parse(
        fs.readFileSync(path.join(FIXTURES, queue, `${jobName}.json`), 'utf8'),
    ) as unknown[];

const fileEventJob = (data: unknown): TypedJob<TriggerJobs> =>
    ({
        name: TriggerJob.FILE_EVENT,
        id: 'job-1',
        queueName: QueueName.TRIGGERS,
        data,
    }) as TypedJob<TriggerJobs>;

describe('Job payloads', () => {
    describe.each(Object.entries(CHECKS_BY_QUEUE))(
        'queue %s',
        (queue, checks) => {
            test('should have a fixture for every job name and none for another name', () => {
                expect(fixtureNames(queue)).toEqual(
                    new Set(Object.keys(checks)),
                );
            });

            test.each(Object.keys(checks))(
                'should accept every saved payload of %s',
                (jobName) => {
                    const payloads = readFixture(queue, jobName);
                    expect(payloads.length).toBeGreaterThan(0);
                    for (const payload of payloads) {
                        expect(
                            invalidPayloadFields(checks[jobName], payload),
                        ).toEqual([]);
                    }
                },
            );
        },
    );

    test('should fail a job with a missing field without retries', () => {
        expect(() => {
            assertJobPayload(
                fileEventJob({ event: 'UPLOAD' }),
                TRIGGER_JOB_PAYLOADS,
            );
        }).toThrow(
            new UnrecoverableError(
                'Job fileEvent (job-1) on queue triggers has an invalid payload: fileUuid missing or of the wrong type',
            ),
        );
    });

    test('should fail a job whose field has the wrong type or value', () => {
        expect(() => {
            assertJobPayload(
                fileEventJob({ fileUuid: 42, event: 'UNKNOWN' }),
                TRIGGER_JOB_PAYLOADS,
            );
        }).toThrow('fileUuid, event missing or of the wrong type');
    });

    test('should fail a job whose payload is not an object', () => {
        expect(() => {
            assertJobPayload(fileEventJob(null), TRIGGER_JOB_PAYLOADS);
        }).toThrow(UnrecoverableError);
    });

    test('should accept a payload with a field it has no check for', () => {
        expect(() => {
            assertJobPayload(
                fileEventJob({ fileUuid: 'a', event: 'UPLOAD', addedLater: 1 }),
                TRIGGER_JOB_PAYLOADS,
            );
        }).not.toThrow();
    });

    test('if the job name has no checks, should leave it to the worker', () => {
        const job = {
            name: 'renamedJob',
            data: {},
        } as unknown as TypedJob<TriggerJobs>;
        expect(() => {
            assertJobPayload(job, TRIGGER_JOB_PAYLOADS);
        }).not.toThrow();
    });
});
