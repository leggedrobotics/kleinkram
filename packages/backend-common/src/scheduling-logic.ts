import {
    ActionSeverity,
    ActionState,
    ActionStateCause,
} from '@kleinkram/shared';
import type { Job } from 'bullmq';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { ActionEntity } from './entities/action/action.entity';
import { WorkerEntity } from './entities/worker/worker.entity';
import { ActionJob, ActionJobs, enqueue, TypedQueue } from './queues/contracts';
import { actionJobId } from './queues/job-ids';
import { ACTION_JOB_RETENTION } from './queues/job-options';
import { transitionAction } from './services/action-state-transition';
import { RuntimeDescription } from './types';

/** What scheduling needs of a logger; Nest's `Logger` has it. */
interface SchedulingLogger {
    debug: (message: string, ...optionalParams: unknown[]) => void;
}

/** The action queue of each reachable worker, by worker identifier. */
export type ActionQueues = Record<string, TypedQueue<ActionJobs>>;

export async function findWorkerForAction(
    runtimeRequirements: RuntimeDescription,
    workerRepository: Repository<WorkerEntity>,
    actionQueues: ActionQueues,
    logger: SchedulingLogger,
): Promise<WorkerEntity | undefined> {
    const defaultWhere = {
        reachable: true,
        cpuMemory: MoreThanOrEqual(runtimeRequirements.cpuMemory + 1), // +1 as OS requires at least 1GB
        cpuCores: MoreThanOrEqual(runtimeRequirements.cpuCores),
        gpuMemory: MoreThanOrEqual(runtimeRequirements.gpuMemory),
    };
    const worker = await workerRepository.find({
        where: defaultWhere,
        order: {
            hostname: 'DESC',
        },
    });

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    const activeWorkers = worker.filter((w) => actionQueues[w.identifier]);

    logger.debug(
        `Available Worker (GPU: ${runtimeRequirements.gpuMemory.toString()}GB): ${activeWorkers.map((a) => a.identifier).join(', ')}`,
    );

    if (activeWorkers.length === 0) {
        return;
    }

    const nrJobs: Record<string, number> = {};
    await Promise.all(
        Object.entries(actionQueues).map(async ([name, queue]) => {
            nrJobs[name] = await queue.count();
        }),
    );
    logger.debug('jobDistribution: ', nrJobs);
    //  eslint-disable-next-line unicorn/no-array-sort
    return activeWorkers.sort(
        (a, b) => nrJobs[a.identifier] - nrJobs[b.identifier],
    )[0];
}

export async function addActionQueue(
    action: ActionEntity,
    runtimeRequirements: RuntimeDescription,
    workerRepository: Repository<WorkerEntity>,
    actionRepository: Repository<ActionEntity>,
    actionQueues: ActionQueues,
    logger: SchedulingLogger,
): Promise<Job<ActionJobs[typeof ActionJob.RUN]> | undefined> {
    const worker = await findWorkerForAction(
        runtimeRequirements,
        workerRepository,
        actionQueues,
        logger,
    );
    if (!worker) {
        await transitionAction(actionRepository.manager, action.uuid, {
            state: ActionState.UNPROCESSABLE,
            cause: { code: ActionStateCause.NO_WORKER_AVAILABLE },
            set: { severity: ActionSeverity.ERROR },
        });
        return;
    }
    logger.debug(`Selected worker: ${worker.identifier}`);

    logger.debug('Worker found');
    await actionRepository
        .createQueryBuilder()
        .update()
        .set({ worker: { uuid: worker.uuid } })
        .where('uuid = :uuid', { uuid: action.uuid })
        .execute();

    const queue = actionQueues[worker.identifier];
    try {
        logger.debug(`trying to add to queue: ${queue.name}`);
        return await enqueue(
            queue,
            ActionJob.RUN,
            { uuid: action.uuid },
            {
                jobId: actionJobId(action.uuid),
                backoff: {
                    delay: 60 * 1000, // 60 seconds
                    type: 'exponential',
                },
                ...ACTION_JOB_RETENTION,
                attempts: 60, // one hour of attempts
            },
        );
    } catch (error) {
        console.error(error);
        return undefined;
    }
}
