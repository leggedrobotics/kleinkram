import type {
    TriggerJob,
    TriggerJobs,
    TypedJob,
} from '@kleinkram/backend-common/queues/contracts';
import {
    ActionState,
    ActionTriggerSource,
    TriggerType,
} from '@kleinkram/shared';
import { HttpException } from '@nestjs/common';
import {
    MAX_PIPELINE_DEPTH,
    TriggerQueueProcessorProvider,
} from '../src/trigger-processor/trigger-queue-processor.provider';

// NestJS ships as ES modules, which this jest setup cannot load. The provider
// only uses it for dependency injection and queue decorators.
jest.mock('@nestjs/common', () => ({
    HttpException: class extends Error {
        constructor(
            response: string,
            private readonly status: number,
        ) {
            super(response);
        }
        getStatus(): number {
            return this.status;
        }
    },
    Injectable: () => jest.fn(),
    Logger: class {
        log = jest.fn();
        warn = jest.fn();
        error = jest.fn();
        debug = jest.fn();
    },
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@nestjs/bullmq', () => ({
    Processor: () => jest.fn(),
    OnWorkerEvent: () => jest.fn(),
    WorkerHost: Object,
}));
// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { error: jest.fn() },
}));
jest.mock('../src/tracing', () => ({ TraceJob: () => jest.fn() }));
// Only the entity classes are needed, as tokens; the index pulls in NestJS.
jest.mock('@kleinkram/backend-common', () => ({
    ActionEntity: 'ActionEntity',
    ActionTemplateEntity: 'ActionTemplateEntity',
    ActionTriggerEntity: 'ActionTriggerEntity',
    FileEntity: 'FileEntity',
    FileEventEntity: 'FileEventEntity',
    MissionEntity: 'MissionEntity',
}));
jest.mock(
    '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service',
    () => ({ ActionDispatcherService: 'ActionDispatcherService' }),
);
jest.mock(
    '@kleinkram/backend-common/entities/file/file-version.transitions',
    () => ({ setKeepForever: jest.fn() }),
);

const MISSION = { uuid: 'mission-uuid' };
const CREATOR = { uuid: 'creator-uuid' };

/** Template versions by uuid; two versions share the name `convert`. */
const TEMPLATES: Record<string, { uuid: string; name: string }> =
    Object.fromEntries(
        [
            { uuid: 'convert-v1', name: 'convert' },
            { uuid: 'convert-v2', name: 'convert' },
            { uuid: 'report', name: 'report' },
        ].map((template) => [template.uuid, template]),
    );

interface Upstream {
    state: ActionState;
    /** Triggers whose follow-up of this upstream action already exists. */
    startedBy?: string[];
    /** Whether the upstream action's file is still in the mission. */
    fileInMission?: boolean;
    templateUuid?: string;
    pipelineDepth?: number;
    fileUuid?: string;
}

const trigger = (
    upstreamTemplateUuid: string,
    states: ActionState[],
): Record<string, unknown> => ({
    uuid: `trigger-after-${upstreamTemplateUuid}`,
    name: `after-${upstreamTemplateUuid}`,
    type: TriggerType.ACTION_COMPLETED,
    config: { upstreamTemplateUuid, states },
    template: { uuid: 'report', name: 'report' },
    mission: MISSION,
    creator: CREATOR,
});

const setup = (
    upstream: Upstream,
    triggers: Record<string, unknown>[],
    creatorSeesUpstream = true,
) => {
    const dispatch = jest.fn().mockResolvedValue('follow-up-uuid');
    const findTriggers = jest.fn().mockResolvedValue(triggers);
    const actionRepository = {
        findOne: jest.fn().mockResolvedValue({
            uuid: 'upstream-uuid',
            state: upstream.state,
            pipelineDepth: upstream.pipelineDepth ?? 0,
            fileUuid: upstream.fileUuid,
            mission: MISSION,
            template: TEMPLATES[upstream.templateUuid ?? 'convert-v2'],
        }),
        exists: jest.fn((options: { where: { triggerUuid: string } }) =>
            Promise.resolve(
                upstream.startedBy?.includes(options.where.triggerUuid) ??
                    false,
            ),
        ),
        manager: {
            findOne: jest.fn(
                (_entity: unknown, options: { where: { uuid: string } }) =>
                    Promise.resolve(TEMPLATES[options.where.uuid] ?? null),
            ),
        },
    };
    const fileRepository = {
        exists: jest.fn().mockResolvedValue(upstream.fileInMission ?? true),
    };
    const provider = new TriggerQueueProcessorProvider(
        { find: findTriggers } as never,
        fileRepository as never,
        {} as never,
        actionRepository as never,
        { dispatch } as never,
        {
            canUse: jest.fn().mockResolvedValue(creatorSeesUpstream),
        } as never,
    );
    const run = () =>
        provider.handleActionCompleted({
            data: { actionUuid: 'upstream-uuid' },
        } as TypedJob<TriggerJobs, typeof TriggerJob.ACTION_COMPLETED>);
    return { dispatch, findTriggers, run };
};

describe('Action Completed Trigger', () => {
    it('should start the follow-up with the upstream action and the next depth', async () => {
        const { dispatch, run } = setup(
            { state: ActionState.DONE, pipelineDepth: 2, fileUuid: 'file' },
            [trigger('convert-v2', [ActionState.DONE])],
        );

        await run();

        expect(dispatch).toHaveBeenCalledWith(
            'report',
            MISSION,
            CREATOR,
            ActionTriggerSource.ACTION_COMPLETED,
            'trigger-after-convert-v2',
            {
                upstreamActionUuid: 'upstream-uuid',
                pipelineDepth: 3,
                fileUuid: 'file',
            },
        );
    });

    it('if the trigger names another version of the upstream template, should still start the follow-up', async () => {
        const { dispatch, run } = setup(
            { state: ActionState.DONE, templateUuid: 'convert-v2' },
            [trigger('convert-v1', [ActionState.DONE])],
        );

        await run();

        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('if the upstream action ran another template, should start nothing', async () => {
        const { dispatch, run } = setup(
            { state: ActionState.DONE, templateUuid: 'report' },
            [trigger('convert-v1', [ActionState.DONE])],
        );

        await run();

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('if the trigger creator can no longer see the upstream template, should start nothing', async () => {
        const { dispatch, run } = setup(
            { state: ActionState.DONE },
            [trigger('convert-v2', [ActionState.DONE])],
            false,
        );

        await run();

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('if the upstream action ended in a state the trigger does not list, should start nothing', async () => {
        const { dispatch, run } = setup({ state: ActionState.FAILED }, [
            trigger('convert-v2', [ActionState.DONE]),
        ]);

        await run();

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('if the upstream action was canceled, should not look for triggers', async () => {
        const { findTriggers, run } = setup({ state: ActionState.CANCELED }, [
            trigger('convert-v2', [ActionState.DONE, ActionState.FAILED]),
        ]);

        await run();

        expect(findTriggers).not.toHaveBeenCalled();
    });

    it('if the upstream action ends a chain of the maximum length, should start nothing', async () => {
        const { dispatch, run } = setup(
            { state: ActionState.DONE, pipelineDepth: MAX_PIPELINE_DEPTH },
            [trigger('convert-v2', [ActionState.DONE])],
        );

        await run();

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('if the trigger already started a follow-up of this action, should not start another one', async () => {
        const { dispatch, run } = setup(
            {
                state: ActionState.DONE,
                startedBy: ['trigger-after-convert-v2'],
            },
            [trigger('convert-v2', [ActionState.DONE])],
        );

        await run();

        expect(dispatch).not.toHaveBeenCalled();
    });

    it('if a follow-up fails to start on a server-side error, should fail the job so the queue retries it', async () => {
        const { dispatch, run } = setup({ state: ActionState.DONE }, [
            trigger('convert-v2', [ActionState.DONE]),
        ]);
        dispatch.mockRejectedValue(new HttpException('Loki', 503));

        await expect(run()).rejects.toThrow(AggregateError);
    });

    it('if a follow-up is refused, e.g. for lost access, should end the job without a retry', async () => {
        const { dispatch, run } = setup({ state: ActionState.DONE }, [
            trigger('convert-v2', [ActionState.DONE]),
        ]);
        dispatch.mockRejectedValue(new HttpException('Conflict', 409));

        await expect(run()).resolves.toBeUndefined();
    });

    it('if the upstream file left the mission, should start the follow-up without it', async () => {
        const { dispatch, run } = setup(
            { state: ActionState.DONE, fileUuid: 'file', fileInMission: false },
            [trigger('convert-v2', [ActionState.DONE])],
        );

        await run();

        expect(dispatch).toHaveBeenCalledWith(
            'report',
            MISSION,
            CREATOR,
            ActionTriggerSource.ACTION_COMPLETED,
            'trigger-after-convert-v2',
            { upstreamActionUuid: 'upstream-uuid', pipelineDepth: 1 },
        );
    });
});

describe('Trigger Queue', () => {
    test('if a job has a name the worker has no case for, should fail it', async () => {
        const provider = new TriggerQueueProcessorProvider(
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
        );

        await expect(
            provider.process({ name: 'renamedJob', data: {} } as never),
        ).rejects.toThrow('Unknown job name renamedJob');
    });
});
