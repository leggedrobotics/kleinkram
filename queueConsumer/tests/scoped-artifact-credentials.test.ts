import type { StorageCredentials } from '@kleinkram/backend-common/modules/storage/types';
import { ArtifactState } from '@kleinkram/shared';

const LONG_LIVED_ACCESS_KEY = 'long-lived-access-key';
const LONG_LIVED_SECRET_KEY = 'long-lived-secret-key';
process.env.S3_ACCESS_KEY = LONG_LIVED_ACCESS_KEY;
process.env.S3_SECRET_KEY = LONG_LIVED_SECRET_KEY;
process.env.S3_ENDPOINT = 'http://localhost:9000';
process.env.S3_ARTIFACTS_BUCKET_NAME = 'action-artifacts';
process.env.DOCKER_HUB_NAMESPACE = 'rslethz';
process.env.ARTIFACTS_UPLOADER_IMAGE =
    'rslethz/kleinkram:artifact-uploader-test';
process.env.DEV = 'true';

jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// NestJS ships as ES modules, which this jest setup cannot load. The services
// under test only use it for dependency injection decorators.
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
    environment: { S3_ARTIFACTS_BUCKET_NAME: 'action-artifacts' },
}));
jest.mock(
    '@kleinkram/backend-common/entities/action/action-diagnostic.entity',
    () => ({ ActionDiagnosticEntity: {} }),
);

import { artifactUploaderEnvironment } from '../src/actions/helper/artifact-uploader-environment';
import { ArtifactService } from '../src/actions/services/artifact.service';
import { DockerDaemon } from '../src/actions/services/docker-daemon.service';
import type { ImageResolutionService } from '../src/actions/services/image-resolution.service';

const ACTION = '7b0f6f1c-3c1e-4f39-8f0b-6a9d3c1f2e10';
const RUNNER = 'runner-1';

const SCOPED: StorageCredentials = {
    accessKey: 'scoped-access-key',
    secretKey: 'scoped-secret-key',
    sessionToken: 'scoped-session-token',
    region: 'eu-central-1',
    createOnly: false,
};

/** A docker client that records the uploader container it is asked for. */
const fakeDocker = (): {
    docker: unknown;
    created: { Env?: string[] }[];
} => {
    const created: { Env?: string[] }[] = [];
    const docker = {
        ping: () => Promise.resolve(true),
        getImage: () => ({
            inspect: () => Promise.resolve({ RepoDigests: [] }),
        }),
        createContainer: (options: { Env?: string[] }) => {
            created.push(options);
            // A log stream that ends without output.
            const logs = {
                on: (event: string, listener: () => void) => {
                    if (event === 'end') setImmediate(listener);
                },
            };
            return Promise.resolve({
                id: 'uploader',
                start: () => Promise.resolve(),
                logs: () => Promise.resolve(logs),
                modem: { demuxStream: jest.fn() },
            });
        },
    };
    return { docker, created };
};

const daemonWith = (docker: unknown): DockerDaemon => {
    const daemon = new DockerDaemon({
        resolveImage: () =>
            Promise.resolve({
                source: 'LOCAL',
                localCreatedAt: undefined,
                remoteCreatedAt: undefined,
                shouldPull: false,
            }),
    } as unknown as ImageResolutionService);
    (daemon as unknown as { docker: unknown }).docker = docker;
    return daemon;
};

const artifactServiceWith = (
    generateTemporaryCredential: jest.Mock,
): {
    service: ArtifactService;
    daemon: {
        launchArtifactUploadContainer: jest.Mock;
        removeArtifactVolume: jest.Mock;
        removeContainer: jest.Mock;
    };
    actionRepository: { update: jest.Mock };
} => {
    const actionRepository = {
        update: jest.fn().mockResolvedValue({}),
        findOne: jest.fn().mockResolvedValue({ diagnosticCount: 0 }),
        increment: jest.fn().mockResolvedValue({}),
        createQueryBuilder: () => {
            const builder = {
                update: () => builder,
                set: () => builder,
                where: () => builder,
                andWhere: () => builder,
                execute: () => Promise.resolve({}),
            };
            return builder;
        },
    };
    const diagnosticRepository = {
        create: (value: unknown) => value,
        save: jest.fn().mockResolvedValue({}),
    };
    const daemon = {
        launchArtifactUploadContainer: jest.fn().mockResolvedValue({
            container: {
                id: 'uploader',
                wait: () => Promise.resolve({ StatusCode: 0 }),
            },
            repoDigests: [],
            artifactMetadata: { size: 1, files: ['out'] },
            uploaderStderr: '',
            containerLimits: {},
            volumeName: 'volume',
        }),
        removeArtifactVolume: jest.fn().mockResolvedValue(undefined),
        removeContainer: jest.fn(),
    };
    const service = new ArtifactService(
        actionRepository as never,
        diagnosticRepository as never,
        daemon as never,
        { generateTemporaryCredential } as never,
    );
    return { service, daemon, actionRepository };
};

describe('Scoped artifact credentials', () => {
    describe('uploader environment', () => {
        test('should hold the scoped credentials, session token and region', () => {
            const lines = artifactUploaderEnvironment({
                actionUuid: ACTION,
                s3Endpoint: 'http://127.0.0.1:9000',
                bucketName: 'action-artifacts',
                credentials: SCOPED,
            });

            expect(lines).toEqual(
                expect.arrayContaining([
                    `KLEINKRAM_ACTION_UUID=${ACTION}`,
                    'S3_ACCESS_KEY=scoped-access-key',
                    'S3_SECRET_KEY=scoped-secret-key',
                    'S3_SESSION_TOKEN=scoped-session-token',
                    'S3_REGION=eu-central-1',
                    'S3_ARTIFACTS_BUCKET_NAME=action-artifacts',
                ]),
            );
        });

        test('should not contain the queue consumer storage key in the uploader container', async () => {
            const { docker, created } = fakeDocker();

            await daemonWith(docker).launchArtifactUploadContainer(
                ACTION,
                RUNNER,
                SCOPED,
            );

            expect(created).toHaveLength(1);
            const environment = (created[0]?.Env ?? []).join('\n');
            expect(environment).toContain('S3_SESSION_TOKEN=');
            expect(environment).not.toContain(LONG_LIVED_ACCESS_KEY);
            expect(environment).not.toContain(LONG_LIVED_SECRET_KEY);
        });
    });

    describe('artifact service', () => {
        test('should request credentials for exactly the archive of the action', async () => {
            const generate = jest.fn().mockResolvedValue(SCOPED);
            const { service, daemon } = artifactServiceWith(generate);

            const { artifactPath } = await service.uploadArtifacts(
                ACTION,
                RUNNER,
            );

            expect(generate).toHaveBeenCalledWith(`${ACTION}.tar.gz`);
            expect(daemon.launchArtifactUploadContainer).toHaveBeenCalledWith(
                ACTION,
                RUNNER,
                SCOPED,
            );
            expect(artifactPath).toBe(`/action-artifacts/${ACTION}.tar.gz`);
        });

        test('if no credentials can be issued, should mark the artifacts as failed without starting the uploader', async () => {
            const generate = jest
                .fn()
                .mockRejectedValue(new Error('sts unavailable'));
            const { service, daemon, actionRepository } =
                artifactServiceWith(generate);

            const { artifactPath } = await service.uploadArtifacts(
                ACTION,
                RUNNER,
            );

            expect(artifactPath).toBe('');
            expect(daemon.launchArtifactUploadContainer).not.toHaveBeenCalled();
            expect(daemon.removeArtifactVolume).toHaveBeenCalledWith(
                RUNNER,
                ACTION,
            );
            expect(actionRepository.update).toHaveBeenCalledWith(
                { uuid: ACTION },
                { artifacts: ArtifactState.ERROR },
            );
        });
    });
});
