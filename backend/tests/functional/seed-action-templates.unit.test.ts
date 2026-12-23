import {
    ActionTemplateEntity,
    ActionTriggerEntity,
    ProjectEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { systemUser } from '@kleinkram/backend-common/consts';
import CreateUsers from '@kleinkram/backend-common/seeds/user/create-users.seed';
import {
    RECOVER_MCAP_TEMPLATE_UUID,
    SCRIPT_RUNNER_TEMPLATE_UUID,
    TriggerType,
} from '@kleinkram/shared';
import { DataSource } from 'typeorm';
import { SeederFactoryManager } from 'typeorm-extension';

const projectCreator = { uuid: 'project-creator' };

const repository = (existingSystemUser: object | null = null) => ({
    count: jest.fn().mockResolvedValue(1),
    findOne: jest.fn(({ where }: { where: { uuid?: string } }) =>
        Promise.resolve(
            where.uuid === systemUser.uuid ? existingSystemUser : null,
        ),
    ),
    find: jest
        .fn()
        .mockResolvedValue([{ uuid: 'project-uuid', creator: projectCreator }]),
    exists: jest.fn().mockResolvedValue(false),
    create: jest.fn((entity: object) => entity),
    save: jest.fn((entity: object) => Promise.resolve(entity)),
});

/** A database with users, none of them an admin, and one project. */
const populatedDatabase = (existingSystemUser: object | null) => {
    const users = repository(existingSystemUser);
    const templates = repository();
    const triggers = repository();
    const repositories = new Map<unknown, ReturnType<typeof repository>>([
        [UserEntity, users],
        [ActionTemplateEntity, templates],
        [ActionTriggerEntity, triggers],
        [ProjectEntity, repository()],
    ]);
    const dataSource = {
        getRepository: (entity: unknown) => repositories.get(entity),
    } as unknown as DataSource;
    return { dataSource, users, templates, triggers };
};

const runSeed = (dataSource: DataSource): Promise<void> =>
    new CreateUsers().run(dataSource, {} as SeederFactoryManager);

describe('Seeding a populated database without an admin', () => {
    const savedSeed = process.env.SEED;

    beforeEach(() => {
        process.env.SEED = 'true';
        jest.spyOn(console, 'log').mockImplementation(jest.fn());
    });

    afterEach(() => {
        if (savedSeed === undefined) delete process.env.SEED;
        else process.env.SEED = savedSeed;
        jest.restoreAllMocks();
    });

    test('should add the system templates as the System user', async () => {
        const { dataSource, users, templates } = populatedDatabase(systemUser);

        await runSeed(dataSource);

        for (const uuid of [
            SCRIPT_RUNNER_TEMPLATE_UUID,
            RECOVER_MCAP_TEMPLATE_UUID,
        ]) {
            expect(templates.save).toHaveBeenCalledWith(
                expect.objectContaining({
                    uuid,
                    isSystem: true,
                    creator: systemUser,
                }),
            );
        }
        expect(users.save).not.toHaveBeenCalled();
    });

    test('if the System user is missing, should create it first', async () => {
        const { dataSource, users, templates } = populatedDatabase(null);

        await runSeed(dataSource);

        expect(users.save).toHaveBeenCalledTimes(1);
        expect(users.save).toHaveBeenCalledWith(systemUser);
        expect(templates.save).toHaveBeenCalledWith(
            expect.objectContaining({ creator: systemUser }),
        );
    });

    test('should add the recovery trigger as the creator of the project', async () => {
        const { dataSource, triggers } = populatedDatabase(systemUser);

        await runSeed(dataSource);

        expect(triggers.save).toHaveBeenCalledTimes(1);
        expect(triggers.save).toHaveBeenCalledWith(
            expect.objectContaining({
                projectUuid: 'project-uuid',
                type: TriggerType.CORRUPTED_FILE,
                creator: projectCreator,
            }),
        );
    });
});
