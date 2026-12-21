import { ActionStateCause, StateCauseError } from '@kleinkram/shared';
import { ActionManagerService } from '../src/actions/services/action-manager.service';

// NestJS ships as ES modules, which this jest setup cannot load. The service
// only uses it for dependency injection.
jest.mock('@nestjs/common', () => ({ Injectable: () => jest.fn() }));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('../src/tracing', () => ({ tracing: () => jest.fn() }));
// Only the entity classes are needed, as tokens; the index pulls in NestJS.
jest.mock('@kleinkram/backend-common', () => ({
    ActionEntity: 'ActionEntity',
    ApiKeyEntity: 'ApiKeyEntity',
    UserEntity: 'UserEntity',
    issueApiKey: jest.fn(),
}));
jest.mock(
    '@kleinkram/backend-common/entities/action/action-runner.entity',
    () => ({ ActionRunnerEntity: 'ActionRunnerEntity' }),
);
jest.mock('@kleinkram/backend-common/services/action-state-transition', () => ({
    transitionAction: jest.fn(),
}));
jest.mock('../src/actions/services/action-cancellation.service', () => ({}));
jest.mock('../src/actions/services/action-error-hint.service', () => ({}));
jest.mock('../src/actions/services/artifact.service', () => ({}));
jest.mock('../src/actions/services/container-lifecycle.service', () => ({}));
jest.mock('../src/actions/services/container-stats.service', () => ({}));
jest.mock('../src/actions/services/docker-daemon.service', () => ({}));
jest.mock('../src/actions/services/log-ingestion.service', () => ({}));

const ACTION = {
    uuid: 'action-uuid',
    mission: { uuid: 'mission-uuid' },
    template: { uuid: 'template-uuid', accessRights: 0 },
    creator: { uuid: 'creator-uuid' },
};

const serviceWithCreator = (disabledAt: Date | null) => {
    const canAccessMission = jest.fn().mockResolvedValue(true);
    const service = new ActionManagerService(
        {} as never,
        {
            manager: {
                findOne: jest
                    .fn()
                    .mockResolvedValue({ uuid: 'creator-uuid', disabledAt }),
            },
        } as never,
        {} as never,
        { canAccessMission } as never,
        { canUse: jest.fn().mockResolvedValue(true) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
    );
    return { service, canAccessMission };
};

describe('Action key of a disabled creator', () => {
    it('if the creator was disabled while the action was queued, should fail with CREATOR_DISABLED and issue no key', async () => {
        const { service, canAccessMission } = serviceWithCreator(new Date());

        const created = service.createAPIkey(ACTION as never);

        await expect(created).rejects.toBeInstanceOf(StateCauseError);
        await expect(created).rejects.toMatchObject({
            stateCause: { code: ActionStateCause.CREATOR_DISABLED },
        });
        expect(canAccessMission).not.toHaveBeenCalled();
    });
});
