import {
    AccessControlService,
    ActionEntity,
    ActionTemplateEntity,
    DependencyUnavailableException,
    MissionEntity,
    TemplateAccessService,
    UserEntity,
    WorkerEntity,
} from '@kleinkram/backend-common';
import { ActionDispatcherService } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import { LokiHealthService } from '@kleinkram/backend-common/modules/loki-health/loki-health.service';
import * as schedulingLogic from '@kleinkram/backend-common/scheduling-logic';
import { transitionAction } from '@kleinkram/backend-common/services/action-state-transition';
import {
    ActionSeverity,
    ActionState,
    ActionStateCause,
    ActionTriggerSource,
    UserRole,
} from '@kleinkram/shared';
import { Gauge } from 'prom-client';
import { EntityManager, Repository } from 'typeorm';

// Mock scheduling logic
jest.mock('@kleinkram/backend-common/scheduling-logic', () => ({
    addActionQueue: jest.fn(),
}));

// State changes are written by transitionAction, tested against a real
// database in action-state-history.test.ts; here only the requests matter.
jest.mock('@kleinkram/backend-common/services/action-state-transition', () => ({
    transitionAction: jest.fn().mockResolvedValue(true),
}));

// Mock ioredis
jest.mock('ioredis', () => {
    return jest.fn().mockImplementation(() => {
        return {
            publish: jest.fn().mockResolvedValue(1),
            quit: jest.fn().mockResolvedValue('OK'),
        };
    });
});

describe('ActionDispatcherService Unit Tests', () => {
    let service: ActionDispatcherService;
    let actionRepo: Repository<ActionEntity>;
    let templateRepo: Repository<ActionTemplateEntity>;
    let workerRepo: Repository<WorkerEntity>;
    let accessControlService: AccessControlService;
    let lokiHealthService: LokiHealthService;
    let gauge: Gauge;

    beforeEach(() => {
        (transitionAction as jest.Mock).mockClear();
        actionRepo = {
            create: jest.fn(),
            save: jest.fn(),
            update: jest.fn(),
            manager: {
                transaction: jest.fn(),
            } as unknown as EntityManager,
        } as unknown as Repository<ActionEntity>;

        templateRepo = {
            findOneOrFail: jest.fn(),
        } as unknown as Repository<ActionTemplateEntity>;

        workerRepo = {
            find: jest.fn(),
        } as unknown as Repository<WorkerEntity>;

        accessControlService = {
            canAccessMission: jest.fn(),
        } as unknown as AccessControlService;

        lokiHealthService = {
            waitUntilReady: jest.fn().mockResolvedValue(true),
        } as unknown as LokiHealthService;

        gauge = {
            set: jest.fn(),
        } as unknown as Gauge;

        service = new ActionDispatcherService(
            actionRepo,
            templateRepo,
            workerRepo,
            gauge,
            gauge,
            gauge,
            gauge,
            gauge,
            accessControlService,
            {
                canUse: jest.fn().mockResolvedValue(true),
            } as unknown as TemplateAccessService,
            lokiHealthService,
        );
    });

    test('dispatch should mark action as UNPROCESSABLE when queue rejection occurs after retry', async () => {
        const mission = { uuid: 'mission-uuid' } as MissionEntity;
        const creator = {
            uuid: 'user-uuid',
            role: UserRole.USER,
        } as UserEntity;

        (templateRepo.findOneOrFail as jest.Mock).mockResolvedValue({
            uuid: 'template-uuid',
            cpuCores: 1,
            cpuMemory: 512,
            gpuMemory: 0,
            maxRuntime: 60,
            accessRights: 0,
        });

        (accessControlService.canAccessMission as jest.Mock).mockResolvedValue(
            true,
        );

        // the action is saved in a transaction that first checks (and
        // locks) the mission
        const saveSpy = jest.fn((d: object) =>
            Promise.resolve({ ...d, uuid: 'action-uuid' } as ActionEntity),
        );
        const transactionManager = {
            findOne: jest.fn().mockResolvedValue({ uuid: 'mission-uuid' }),
            create: jest.fn((_entity: unknown, d: object) => d),
            save: saveSpy,
        } as unknown as EntityManager;
        (actionRepo.manager.transaction as jest.Mock).mockImplementation(
            (work: (manager: EntityManager) => Promise<unknown>) =>
                work(transactionManager),
        );

        // Mock addActionQueue to return undefined (failure)
        const addActionQueueSpy = (
            schedulingLogic.addActionQueue as jest.Mock
        ).mockImplementation(() => Promise.resolve());

        // Spy on healthCheck
        const healthCheckSpy = jest
            .spyOn(service, 'healthCheck')
            .mockImplementation(() => Promise.resolve());

        await expect(
            service.dispatch(
                'template-uuid',
                mission,
                creator,
                ActionTriggerSource.MANUAL,
            ),
        ).rejects.toThrow('No worker available');

        expect(transitionAction).toHaveBeenCalledWith(
            transactionManager,
            'action-uuid',
            {
                state: ActionState.PENDING,
                cause: { code: ActionStateCause.SUBMITTED },
                actorUuid: 'user-uuid',
            },
        );
        expect(transitionAction).toHaveBeenLastCalledWith(
            actionRepo.manager,
            'action-uuid',
            {
                state: ActionState.UNPROCESSABLE,
                cause: { code: ActionStateCause.QUEUE_ERROR },
                // a more specific reason from scheduling is kept
                unlessIn: [ActionState.UNPROCESSABLE],
                set: { severity: ActionSeverity.ERROR },
            },
        );

        expect(saveSpy).toHaveBeenCalled();
        expect(healthCheckSpy).toHaveBeenCalled();
        expect(addActionQueueSpy).toHaveBeenCalledTimes(2);
    });

    test('dispatch should fail with a 503 and not create an action when Loki is unavailable', async () => {
        const mission = { uuid: 'mission-uuid' } as MissionEntity;
        const creator = {
            uuid: 'user-uuid',
            role: UserRole.USER,
        } as UserEntity;

        (templateRepo.findOneOrFail as jest.Mock).mockResolvedValue({
            uuid: 'template-uuid',
            accessRights: 0,
        });
        (accessControlService.canAccessMission as jest.Mock).mockResolvedValue(
            true,
        );
        (lokiHealthService.waitUntilReady as jest.Mock).mockResolvedValue(
            false,
        );
        const saveSpy = (actionRepo.save as jest.Mock).mockResolvedValue({});

        let caught: unknown;
        try {
            await service.dispatch(
                'template-uuid',
                mission,
                creator,
                ActionTriggerSource.MANUAL,
            );
        } catch (error) {
            caught = error;
        }

        expect(caught).toBeInstanceOf(DependencyUnavailableException);
        const failure = caught as DependencyUnavailableException;
        expect(failure.getStatus()).toBe(503);
        expect(failure.retryAfterSeconds).toBeGreaterThan(0);
        expect(failure.message).toMatch(/Loki/);

        // the submission is rejected outright, no half-created run is left behind
        expect(saveSpy).not.toHaveBeenCalled();
    });

    test('dispatch should pick the worker by the template requirements only', async () => {
        const mission = { uuid: 'mission-uuid' } as MissionEntity;
        const creator = {
            uuid: 'user-uuid',
            role: UserRole.USER,
        } as UserEntity;
        (templateRepo.findOneOrFail as jest.Mock).mockResolvedValue({
            uuid: 'template-uuid',
            cpuCores: 2,
            cpuMemory: 4,
            gpuMemory: 8,
            maxRuntime: 3,
            accessRights: 0,
        });
        (accessControlService.canAccessMission as jest.Mock).mockResolvedValue(
            true,
        );
        const transactionManager = {
            findOne: jest.fn().mockResolvedValue({ uuid: 'mission-uuid' }),
            create: jest.fn((_entity: unknown, d: object) => d),
            save: jest.fn((d: object) =>
                Promise.resolve({ ...d, uuid: 'action-uuid' } as ActionEntity),
            ),
        } as unknown as EntityManager;
        (actionRepo.manager.transaction as jest.Mock).mockImplementation(
            (work: (manager: EntityManager) => Promise<unknown>) =>
                work(transactionManager),
        );
        const addActionQueueSpy = (schedulingLogic.addActionQueue as jest.Mock)
            .mockReset()
            .mockResolvedValue({ id: 'job' });

        await service.dispatch(
            'template-uuid',
            mission,
            creator,
            ActionTriggerSource.WEBHOOK,
            'trigger-uuid',
        );

        // a webhook or trigger payload never reaches worker selection
        expect(addActionQueueSpy).toHaveBeenCalledTimes(1);
        expect(addActionQueueSpy).toHaveBeenCalledWith(
            expect.anything(),
            {
                cpuCores: 2,
                cpuMemory: 4,
                gpuMemory: 8,
                maxRuntime: 3,
            },
            expect.anything(),
            expect.anything(),
            expect.anything(),
            expect.anything(),
        );
    });

    test('dispatch should not create an action if the mission was deleted meanwhile', async () => {
        const mission = { uuid: 'mission-uuid' } as MissionEntity;
        const creator = {
            uuid: 'user-uuid',
            role: UserRole.USER,
        } as UserEntity;
        (templateRepo.findOneOrFail as jest.Mock).mockResolvedValue({
            uuid: 'template-uuid',
            accessRights: 0,
        });
        (accessControlService.canAccessMission as jest.Mock).mockResolvedValue(
            true,
        );
        // the mission is gone by the time the transaction locks it
        const saveSpy = jest.fn();
        const transactionManager = {
            findOne: jest.fn().mockResolvedValue(null),
            create: jest.fn(),
            save: saveSpy,
        } as unknown as EntityManager;
        (actionRepo.manager.transaction as jest.Mock).mockImplementation(
            (work: (manager: EntityManager) => Promise<unknown>) =>
                work(transactionManager),
        );

        await expect(
            service.dispatch(
                'template-uuid',
                mission,
                creator,
                ActionTriggerSource.MANUAL,
            ),
        ).rejects.toThrow('Mission not found');
        expect(saveSpy).not.toHaveBeenCalled();
    });

    describe('stopAction', () => {
        test('should successfully stop running action, remove from queue and publish cancellation', async () => {
            const mockManager = {
                findOne: jest.fn().mockResolvedValue({
                    uuid: 'action-uuid',
                    worker: {
                        identifier: 'worker-identifier',
                    },
                    state: ActionState.PROCESSING,
                }),
                save: jest.fn().mockResolvedValue({}),
            };

            (actionRepo.manager.transaction as jest.Mock).mockImplementation(
                (
                    callback: (mgr: EntityManager) => Promise<unknown>,
                ): Promise<unknown> => {
                    return callback(mockManager as unknown as EntityManager);
                },
            );

            const mockJob = {
                remove: jest.fn().mockResolvedValue(void 0),
            };
            const mockQueue = {
                getJob: jest.fn().mockResolvedValue(mockJob),
            };
            const mockActionQueues: Record<string, unknown> = {
                ['worker-identifier']: mockQueue,
            };
            (service as unknown as Record<string, unknown>).actionQueues =
                mockActionQueues;

            const mockRedis = {
                publish: jest.fn().mockResolvedValue(1),
            };
            (service as unknown as Record<string, unknown>).redisPublisher =
                mockRedis;

            await service.stopAction('action-uuid', 'user-uuid');

            expect(mockManager.findOne).toHaveBeenCalledWith(ActionEntity, {
                where: { uuid: 'action-uuid' },
                relations: { worker: true },
            });
            expect(transitionAction).toHaveBeenCalledWith(
                mockManager,
                'action-uuid',
                {
                    state: ActionState.CANCELED,
                    cause: { code: ActionStateCause.CANCELED_BY_USER },
                    actorUuid: 'user-uuid',
                },
            );
            expect(mockQueue.getJob).toHaveBeenCalledWith('action-uuid');
            expect(mockJob.remove).toHaveBeenCalled();
            expect(mockRedis.publish).toHaveBeenCalledWith(
                'action-cancellation',
                'action-uuid',
            );
        });

        test('if the action has no worker, should cancel it and publish the cancellation', async () => {
            const mockManager = {
                findOne: jest.fn().mockResolvedValue({
                    uuid: 'action-uuid',
                    worker: undefined,
                    state: ActionState.PROCESSING,
                }),
            };

            (actionRepo.manager.transaction as jest.Mock).mockImplementation(
                (
                    callback: (mgr: EntityManager) => Promise<unknown>,
                ): Promise<unknown> => {
                    return callback(mockManager as unknown as EntityManager);
                },
            );

            const publish = jest.fn().mockResolvedValue(1);
            (service as unknown as Record<string, unknown>).redisPublisher = {
                publish,
            };

            await service.stopAction('action-uuid');

            expect(transitionAction).toHaveBeenCalledWith(
                mockManager,
                'action-uuid',
                expect.objectContaining({ state: ActionState.CANCELED }),
            );
            expect(publish).toHaveBeenCalledWith(
                'action-cancellation',
                'action-uuid',
            );
        });

        test('should throw ConflictException if worker queue is not active', async () => {
            const mockManager = {
                findOne: jest.fn().mockResolvedValue({
                    uuid: 'action-uuid',
                    worker: {
                        identifier: 'inactive-worker',
                    },
                    state: ActionState.PROCESSING,
                }),
                save: jest.fn().mockResolvedValue({}),
            };

            (actionRepo.manager.transaction as jest.Mock).mockImplementation(
                (
                    callback: (mgr: EntityManager) => Promise<unknown>,
                ): Promise<unknown> => {
                    return callback(mockManager as unknown as EntityManager);
                },
            );

            (service as unknown as Record<string, unknown>).actionQueues = {};

            await expect(service.stopAction('action-uuid')).rejects.toThrow(
                'Worker queue not active',
            );
        });

        test('should publish cancellation even if job is not found in the queue', async () => {
            const mockManager = {
                findOne: jest.fn().mockResolvedValue({
                    uuid: 'action-uuid',
                    worker: {
                        identifier: 'worker-identifier',
                    },
                    state: ActionState.PROCESSING,
                }),
                save: jest.fn().mockResolvedValue({}),
            };

            (actionRepo.manager.transaction as jest.Mock).mockImplementation(
                (
                    callback: (mgr: EntityManager) => Promise<unknown>,
                ): Promise<unknown> => {
                    return callback(mockManager as unknown as EntityManager);
                },
            );

            const mockQueue = {
                getJob: jest.fn().mockResolvedValue(null),
            };
            const mockActionQueues: Record<string, unknown> = {
                ['worker-identifier']: mockQueue,
            };
            (service as unknown as Record<string, unknown>).actionQueues =
                mockActionQueues;

            const mockRedis = {
                publish: jest.fn().mockResolvedValue(1),
            };
            (service as unknown as Record<string, unknown>).redisPublisher =
                mockRedis;

            await service.stopAction('action-uuid');

            expect(mockQueue.getJob).toHaveBeenCalledWith('action-uuid');
            expect(mockRedis.publish).toHaveBeenCalledWith(
                'action-cancellation',
                'action-uuid',
            );
        });
    });
});
