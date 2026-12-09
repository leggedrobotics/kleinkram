process.env.DOCKER_HUB_NAMESPACE = 'rslethz';
process.env.ARTIFACTS_UPLOADER_IMAGE =
    'rslethz/kleinkram:artifact-uploader-test';

jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
    },
}));

// NestJS ships as ES modules, which this jest setup cannot load. The service
// under test only uses it for dependency injection decorators.
jest.mock('@nestjs/common', () => ({
    Injectable: () => jest.fn(),
    Inject: () => jest.fn(),
}));
jest.mock('@nestjs/typeorm', () => ({ InjectRepository: () => jest.fn() }));
jest.mock('@kleinkram/validation', () => ({
    normalizeDockerNamespace: (namespace: string) => namespace,
    isImageInDockerNamespace: () => true,
}));
jest.mock('@kleinkram/backend-common', () => ({
    ActionEntity: {},
    environment: {},
}));

import { DockerDaemon } from '../src/actions/services/docker-daemon.service';
import type { ImageResolutionService } from '../src/actions/services/image-resolution.service';

const IMAGE = 'rslethz/action:recover-mcap-latest';

/** A daemon whose docker client records the options of every pull. */
const daemonRecordingPulls = (): {
    pull: (image: string) => Promise<unknown>;
    pulls: unknown[];
} => {
    const pulls: unknown[] = [];
    const docker = {
        pull: (_image: string, options: unknown) => {
            pulls.push(options);
            return Promise.resolve({});
        },
        ping: () => Promise.resolve(true),
        modem: {
            followProgress: (
                _stream: unknown,
                onFinished: (error: null, output: unknown[]) => void,
            ) => {
                onFinished(null, []);
            },
        },
    };
    const daemon = new DockerDaemon({} as ImageResolutionService);
    (daemon as unknown as { docker: unknown }).docker = docker;
    const pull = (image: string) =>
        (
            daemon as unknown as {
                pullImage: (image: string) => Promise<unknown>;
            }
        ).pullImage(image);
    return { pull, pulls };
};

describe('Docker image pull', () => {
    const saved = { ...process.env };

    afterEach(() => {
        process.env = { ...saved };
    });

    test('if no Docker Hub login is configured, should pull without credentials', async () => {
        process.env.DOCKER_HUB_USERNAME = '';
        process.env.DOCKER_HUB_PASSWORD = '';
        const { pull, pulls } = daemonRecordingPulls();

        await pull(IMAGE);

        expect(pulls).toEqual([{}]);
    });

    test('if a Docker Hub login is configured, should pull with it', async () => {
        process.env.DOCKER_HUB_USERNAME = 'robot';
        process.env.DOCKER_HUB_PASSWORD = 'secret';
        const { pull, pulls } = daemonRecordingPulls();

        await pull(IMAGE);

        expect(pulls).toEqual([
            {
                authconfig: {
                    username: 'robot',
                    password: 'secret',
                    serveraddress: 'https://index.docker.io/v1',
                },
            },
        ]);
    });
});
