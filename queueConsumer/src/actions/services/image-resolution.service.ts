import { ImageSource } from '@kleinkram/shared';
import { validateDockerImageName } from '@kleinkram/validation';
import { Injectable } from '@nestjs/common';
import Dockerode from 'dockerode';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import logger from '../../logger';
import { dockerHubAuth, RegistryAuth } from '../helper/registry-auth';

const execAsync = promisify(execFile);

export interface ImageResolutionResult {
    source: ImageSource;
    localCreatedAt?: Date;
    remoteCreatedAt?: Date;
    shouldPull: boolean;
}

export interface LocalImage {
    createdAt?: Date;
    /** `RepoDigests` of the local image, e.g. `rslethz/kleinkram@sha256:…`. */
    digests: string[];
}

interface DockerImageInspect {
    Created: string;
    RepoDigests?: string[];
}

interface DistributionInspect {
    Descriptor?: { digest?: string };
}

/**
 * Decides whether the runner pulls an image or runs its local copy.
 *
 * Docker records a `RepoDigest` only for images that came from a registry,
 * so a local image without one was built on this host. A pulled copy is
 * replaced whenever the registry's digest differs; a local build is kept
 * unless the registry has a newer image. The local copy is also used when
 * the registry cannot be asked, so a registry outage does not stop actions.
 */
export const decideResolution = async (
    local: LocalImage,
    remoteDigest: string | undefined,
    fetchRemoteCreatedAt: () => Promise<Date | undefined>,
): Promise<ImageResolutionResult> => {
    if (!local.createdAt) {
        logger.info('Local image missing. Pulling...');
        return { source: ImageSource.PULLED, shouldPull: true };
    }

    if (!remoteDigest) {
        logger.info('Remote digest unavailable. Using local-only fallback.');
        return {
            source: ImageSource.LOCALLY_BUILT_LOCAL_ONLY,
            shouldPull: false,
            localCreatedAt: local.createdAt,
        };
    }

    if (local.digests.some((digest) => digest.endsWith(`@${remoteDigest}`))) {
        logger.debug('Local digest matches remote. Using cached.');
        return {
            source: ImageSource.CACHED,
            shouldPull: false,
            localCreatedAt: local.createdAt,
            remoteCreatedAt: local.createdAt,
        };
    }

    if (local.digests.length > 0) {
        logger.info(
            'Registry has a different image than the local copy. Pulling...',
        );
        return {
            source: ImageSource.PULLED,
            shouldPull: true,
            localCreatedAt: local.createdAt,
        };
    }

    const remoteCreatedAt = await fetchRemoteCreatedAt();
    if (remoteCreatedAt && remoteCreatedAt > local.createdAt) {
        logger.info('Remote image is newer than the local build. Pulling...');
        return {
            source: ImageSource.PULLED,
            shouldPull: true,
            localCreatedAt: local.createdAt,
            remoteCreatedAt,
        };
    }

    logger.info('Local build is newer or remote date unknown. Keeping local.');
    return {
        source: ImageSource.LOCALLY_BUILT,
        shouldPull: false,
        localCreatedAt: local.createdAt,
        remoteCreatedAt,
    };
};

@Injectable()
export class ImageResolutionService {
    async resolveImage(
        docker: Dockerode,
        imageTag: string,
        auth: RegistryAuth | undefined = dockerHubAuth(),
    ): Promise<ImageResolutionResult> {
        const [local, remoteDigest] = await Promise.all([
            this.getLocalImageMetadata(docker, imageTag),
            this.getRemoteImageDigest(docker, imageTag, auth),
        ]);

        return decideResolution(local, remoteDigest, () =>
            this.fetchRemoteCreationDate(imageTag),
        );
    }

    private async getLocalImageMetadata(
        docker: Dockerode,
        imageTag: string,
    ): Promise<LocalImage> {
        try {
            const image = docker.getImage(imageTag);
            const inspectData = (await image.inspect()) as DockerImageInspect;
            return {
                createdAt: new Date(inspectData.Created),
                digests: inspectData.RepoDigests ?? [],
            };
        } catch {
            return { digests: [] };
        }
    }

    /**
     * The digest the registry has under this tag. Without the login, Docker
     * Hub answers 401 for an image in a private repository.
     */
    private async getRemoteImageDigest(
        docker: Dockerode,
        imageTag: string,
        auth: RegistryAuth | undefined,
    ): Promise<string | undefined> {
        try {
            const data = (await docker
                .getImage(imageTag)
                .distribution({ authconfig: auth })) as DistributionInspect;
            const digest = data.Descriptor?.digest;
            if (!digest) {
                logger.warn(`Registry returned no digest for ${imageTag}`);
            }
            return digest;
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.warn(
                `Could not get the registry digest of ${imageTag}: ${message}`,
            );
            return undefined;
        }
    }

    private async fetchRemoteCreationDate(
        imageTag: string,
    ): Promise<Date | undefined> {
        try {
            validateDockerImageName(imageTag);
            const { stdout } = await execAsync('crane', ['config', imageTag]);
            const { created } = JSON.parse(stdout) as { created?: string };
            return created ? new Date(created) : undefined;
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.warn(
                `'crane' command failed: ${message}. Ensure crane is installed.`,
            );
            return undefined;
        }
    }
}
