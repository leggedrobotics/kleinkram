// NestJS ships as ES modules, which this jest setup cannot load. The service
// under test only uses it for dependency injection decorators.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@kleinkram/validation', () => ({
    normalizeDockerNamespace: (namespace: string) => namespace,
}));
jest.mock('@kleinkram/backend-common', () => ({
    ActionEntity: {},
    environment: jest.requireActual<{ default: unknown }>(
        '@kleinkram/backend-common/environment',
    ).default,
}));
jest.mock(
    '@kleinkram/backend-common/entities/action/action-runner.entity',
    () => ({ ActionRunnerEntity: {} }),
);
jest.mock(
    '@kleinkram/backend-common/modules/storage/storage-config.factory',
    () => ({ resolveExternalS3Endpoint: () => 'http://localhost:9000' }),
);
jest.mock('@kleinkram/backend-common/services/action-state-transition', () => ({
    transitionAction: jest.fn(),
}));
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../src/actions/services/docker-daemon.service', () => ({
    DockerDaemon: {},
}));

import type { ActionEntity } from '@kleinkram/backend-common';
import { ContainerLifecycleService } from '../src/actions/services/container-lifecycle.service';

const LATEST = 'rslethz/action:recover-mcap-latest';

/** Starts an action of a template and returns the image Docker is asked for. */
const startedImage = async (
    imageName: string,
    isSystem: boolean,
): Promise<string> => {
    const startContainer = jest.fn().mockResolvedValue({});
    const service = new ContainerLifecycleService(
        { startContainer } as never,
        {} as never,
        {} as never,
        {} as never,
    );
    const { dockerImage } = await service.startActionContainer(
        'runner',
        {
            uuid: 'action',
            mission: { uuid: 'mission', project: { uuid: 'project' } },
            template: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                image_name: imageName,
                isSystem,
                maxRuntime: 1,
                cpuCores: 1,
                cpuMemory: 1,
                gpuMemory: -1,
            },
        } as ActionEntity,
        'api-key',
        () => Promise.resolve(),
    );
    expect(startContainer).toHaveBeenCalledWith(
        expect.any(Function),
        // eslint-disable-next-line @typescript-eslint/naming-convention
        expect.objectContaining({ docker_image: dockerImage }),
    );
    return dockerImage;
};

describe('Image of a system action', () => {
    const saved = { ...process.env };

    beforeEach(() => {
        process.env.BACKEND_URL = 'http://localhost:3000';
        process.env.DEV = 'false';
        delete process.env.SYSTEM_ACTION_IMAGE_TAG;
    });

    afterEach(() => {
        process.env = { ...saved };
    });

    test('if DEV is false, should run the latest image', async () => {
        expect(await startedImage(LATEST, true)).toBe(LATEST);
    });

    test('if DEV is true, should run the dev image', async () => {
        process.env.DEV = 'true';

        expect(await startedImage(LATEST, true)).toBe(
            'rslethz/action:recover-mcap-dev',
        );
    });

    test('if SYSTEM_ACTION_IMAGE_TAG is set, should run the image with that tag', async () => {
        process.env.SYSTEM_ACTION_IMAGE_TAG = 'dev';

        expect(await startedImage(LATEST, true)).toBe(
            'rslethz/action:recover-mcap-dev',
        );
    });

    test('if the template is not a system template, should run its image as is', async () => {
        process.env.DEV = 'true';

        expect(await startedImage('user/action:mine-latest', false)).toBe(
            'user/action:mine-latest',
        );
    });
});
