import { ImageSource } from '@kleinkram/shared';

jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

// NestJS ships as ES modules, which this jest setup cannot load. The service
// only uses it for the dependency injection decorator.
jest.mock('@nestjs/common', () => ({ Injectable: () => jest.fn() }));
jest.mock('@kleinkram/validation', () => ({
    validateDockerImageName: jest.fn(),
}));

import type Dockerode from 'dockerode';
import { dockerHubAuth } from '../src/actions/helper/registry-auth';
import {
    decideResolution,
    ImageResolutionService,
} from '../src/actions/services/image-resolution.service';
import logger from '../src/logger';

const IMAGE = 'rslethz/kleinkram:artifact-uploader-dev';
const OLD_DIGEST = 'sha256:1111';
const NEW_DIGEST = 'sha256:2222';
const LOCAL_CREATED = new Date('2026-12-03T09:33:17Z');

const pulledLocal = {
    createdAt: LOCAL_CREATED,
    digests: [`rslethz/kleinkram@${OLD_DIGEST}`],
};
const builtLocal = { createdAt: LOCAL_CREATED, digests: [] };

const noRemoteDate = jest.fn(() => Promise.resolve(undefined));

/** A docker client with one local image and a stubbed registry check. */
const fakeDocker = (distribution: jest.Mock, local = pulledLocal): Dockerode =>
    ({
        getImage: () => ({
            inspect: () =>
                Promise.resolve({
                    Created: local.createdAt.toISOString(),
                    RepoDigests: local.digests,
                }),
            distribution,
        }),
    }) as unknown as Dockerode;

describe('Image resolution', () => {
    afterEach(() => {
        jest.clearAllMocks();
    });

    describe('decideResolution', () => {
        test('should pull if there is no local image', async () => {
            const result = await decideResolution(
                { digests: [] },
                NEW_DIGEST,
                noRemoteDate,
            );
            expect(result).toMatchObject({
                source: ImageSource.PULLED,
                shouldPull: true,
            });
        });

        test('should use the local copy if its digest matches the registry', async () => {
            const result = await decideResolution(
                pulledLocal,
                OLD_DIGEST,
                noRemoteDate,
            );
            expect(result).toMatchObject({
                source: ImageSource.CACHED,
                shouldPull: false,
            });
        });

        test('if a pulled copy differs from the registry, should pull without asking for dates', async () => {
            const result = await decideResolution(
                pulledLocal,
                NEW_DIGEST,
                noRemoteDate,
            );
            expect(result).toMatchObject({
                source: ImageSource.PULLED,
                shouldPull: true,
            });
            expect(noRemoteDate).not.toHaveBeenCalled();
        });

        test('if the registry image is older than a pulled copy, should still pull it', async () => {
            const olderRemote = jest.fn(() =>
                Promise.resolve(new Date('2026-12-01T00:00:00Z')),
            );
            const result = await decideResolution(
                pulledLocal,
                NEW_DIGEST,
                olderRemote,
            );
            expect(result.shouldPull).toBe(true);
        });

        test('should not match a digest that only contains the registry digest', async () => {
            const result = await decideResolution(
                {
                    createdAt: LOCAL_CREATED,
                    digests: [`rslethz/kleinkram@${NEW_DIGEST}ff`],
                },
                NEW_DIGEST,
                noRemoteDate,
            );
            expect(result.shouldPull).toBe(true);
        });

        test('if the registry cannot be asked, should use the local copy', async () => {
            const result = await decideResolution(
                pulledLocal,
                undefined,
                noRemoteDate,
            );
            expect(result).toMatchObject({
                source: ImageSource.LOCALLY_BUILT_LOCAL_ONLY,
                shouldPull: false,
            });
        });

        test('if the registry has a newer image than a local build, should pull', async () => {
            const newerRemote = jest.fn(() =>
                Promise.resolve(new Date('2026-12-09T07:16:33Z')),
            );
            const result = await decideResolution(
                builtLocal,
                NEW_DIGEST,
                newerRemote,
            );
            expect(result).toMatchObject({
                source: ImageSource.PULLED,
                shouldPull: true,
            });
        });

        test('if a local build is newer than the registry image, should keep it', async () => {
            const olderRemote = jest.fn(() =>
                Promise.resolve(new Date('2026-12-01T00:00:00Z')),
            );
            const result = await decideResolution(
                builtLocal,
                NEW_DIGEST,
                olderRemote,
            );
            expect(result).toMatchObject({
                source: ImageSource.LOCALLY_BUILT,
                shouldPull: false,
            });
        });
    });

    describe('registry digest check', () => {
        const auth = {
            username: 'robot',
            password: 'secret',
            serveraddress: 'https://index.docker.io/v1',
        };

        test('should send the registry login with the digest check', async () => {
            const distribution = jest.fn(() =>
                Promise.resolve({ Descriptor: { digest: NEW_DIGEST } }),
            );
            const result = await new ImageResolutionService().resolveImage(
                fakeDocker(distribution),
                IMAGE,
                auth,
            );
            expect(distribution).toHaveBeenCalledWith({ authconfig: auth });
            expect(result.shouldPull).toBe(true);
        });

        test('if the registry refuses the check, should log a warning and use the local copy', async () => {
            const distribution = jest.fn(() =>
                Promise.reject(
                    new Error('(HTTP code 401) no such image - unauthorized'),
                ),
            );
            const result = await new ImageResolutionService().resolveImage(
                fakeDocker(distribution),
                IMAGE,
                auth,
            );
            expect(result.source).toBe(ImageSource.LOCALLY_BUILT_LOCAL_ONLY);
            expect(logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('401'),
            );
        });
    });

    describe('dockerHubAuth', () => {
        const saved = { ...process.env };

        afterEach(() => {
            process.env = { ...saved };
        });

        test('should return the login if username and password are set', () => {
            process.env.DOCKER_HUB_USERNAME = 'robot';
            process.env.DOCKER_HUB_PASSWORD = 'secret';
            expect(dockerHubAuth()).toEqual({
                username: 'robot',
                password: 'secret',
                serveraddress: 'https://index.docker.io/v1',
            });
        });

        test('if the password is empty, should return no login', () => {
            process.env.DOCKER_HUB_USERNAME = 'robot';
            process.env.DOCKER_HUB_PASSWORD = '';
            expect(dockerHubAuth()).toBeUndefined();
        });
    });
});
