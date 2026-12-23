import {
    ActionEntity,
    ActionTemplateEntity,
    environment,
} from '@kleinkram/backend-common';
import { ActionRunnerEntity } from '@kleinkram/backend-common/entities/action/action-runner.entity';
import { resolveExternalS3Endpoint } from '@kleinkram/backend-common/modules/storage/storage-config.factory';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { transitionAction } from '@kleinkram/backend-common/services/action-state-transition';
import {
    ActionSeverity,
    ActionState,
    ActionStateCause,
    ImageSource,
} from '@kleinkram/shared';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Dockerode from 'dockerode';
import si from 'systeminformation';
import { Repository } from 'typeorm';
import logger from '../../logger';
import {
    ContainerEnvironment,
    ContainerLimits,
    ContainerStartOptions,
    DockerDaemon,
} from './docker-daemon.service';

// Label keys for container metadata
export const LABEL_PREFIX = 'kleinkram';
export const LABEL_RUNNER_ID = `${LABEL_PREFIX}.runner_id`;
export const LABEL_ACTION_UUID = `${LABEL_PREFIX}.action_uuid`;
export const LABEL_CREATED_AT = `${LABEL_PREFIX}.created_at`;
export const LABEL_MAX_RUNTIME = `${LABEL_PREFIX}.max_runtime`;
export const LABEL_EXPIRES_AT = `${LABEL_PREFIX}.expires_at`;

// How long before a runner is considered inactive (5 minutes)
const RUNNER_INACTIVE_THRESHOLD_MS = 5 * 60 * 1000;

// How long the presigned script URL handed to a container stays valid. The
// container only needs it once, at startup, but the image may still have to be
// pulled first, so this is generous rather than tight.
const SCRIPT_URL_EXPIRY_SECONDS = 60 * 60;

/**
 * The image a template runs. The migrations store the same `-latest` image of
 * a system action on every instance, so its tag is chosen here.
 */
const imageOf = (
    template: Pick<ActionTemplateEntity, 'image_name' | 'isSystem'>,
): string =>
    template.isSystem
        ? template.image_name.replace(
              /-latest$/,
              () => `-${environment.SYSTEM_ACTION_IMAGE_TAG}`,
          )
        : template.image_name;

/**
 * Service for managing container lifecycle with Docker Labels.
 * Implements the "Safe Janitor" reconciliation loop to prevent friendly fire.
 */
@Injectable()
export class ContainerLifecycleService {
    constructor(
        private readonly dockerDaemon: DockerDaemon,
        @InjectRepository(ActionRunnerEntity)
        private actionRunnerRepository: Repository<ActionRunnerEntity>,
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
        @Inject('ScriptStorageBucket')
        private readonly scriptStorage: IStorageBucket,
    ) {}

    /**
     * Start an action container with labels for tracking.
     */
    async startActionContainer(
        runnerId: string,
        action: Readonly<ActionEntity>,
        apiKey: string,
        onProcessing: () => Promise<void>,
    ): Promise<{
        container: Dockerode.Container;
        repoDigests: string[];
        sha: string;
        source: ImageSource;
        localCreatedAt: Date | undefined;
        remoteCreatedAt: Date | undefined;
        containerLimits: ContainerLimits;
        needsGpu: boolean;
        volumeName: string;
        dockerImage: string;
    }> {
        if (!action.template) {
            throw new Error('Action template is undefined');
        }
        if (!action.mission?.project) {
            throw new Error('Mission or project is undefined');
        }

        const environmentVariables: ContainerEnvironment = {
            KLEINKRAM_API_KEY: apiKey,
            KLEINKRAM_PROJECT_UUID: action.mission.project.uuid,
            KLEINKRAM_MISSION_UUID: action.mission.uuid,
            KLEINKRAM_ACTION_UUID: action.uuid,
            KLEINKRAM_API_ENDPOINT: environment.BACKEND_URL,
            KLEINKRAM_S3_ENDPOINT: resolveExternalS3Endpoint(),
            ...(action.fileUuid
                ? { KLEINKRAM_FILE_UUID: action.fileUuid }
                : {}),
            ...(action.upstreamActionUuid
                ? {
                      KLEINKRAM_UPSTREAM_ACTION_UUID: action.upstreamActionUuid,
                  }
                : {}),
        };

        // Single-file script actions carry their code in the scripts bucket
        // rather than in their image; the shared runner image fetches it from
        // this URL on startup.
        //
        // The URL is signed for the *external* endpoint: action containers run
        // on the `bridge` network (see `NetworkMode`) and reach storage the
        // same way the artifact uploader does, through `S3_ENDPOINT`. An
        // internally signed URL would name a host they cannot resolve.
        //
        // A truthiness check, not `!== undefined`: TypeORM loads an unset
        // nullable column as `null`, and presigning a null key throws, which
        // would fail every ordinary action before its container starts.
        if (action.scriptObject) {
            environmentVariables.KLEINKRAM_SCRIPT_URL =
                await this.scriptStorage.getPresignedDownloadUrl(
                    action.scriptObject,
                    SCRIPT_URL_EXPIRY_SECONDS,
                );
        }

        // A run may ask for less runtime than the template allows, never more;
        // the API rejects anything larger before the action is queued.
        const maxRuntimeMs =
            (action.maxRuntimeHours ?? action.template.maxRuntime) *
            60 *
            60 *
            1000;

        const labels: Record<string, string> = {
            [LABEL_RUNNER_ID]: runnerId,
            [LABEL_ACTION_UUID]: action.uuid,
            [LABEL_CREATED_AT]: new Date().toISOString(),
        };

        const needsGpu = action.template.gpuMemory > 0;
        const dockerImage = imageOf(action.template);

        const containerOptions: Partial<ContainerStartOptions> = {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            docker_image: dockerImage,
            name: `${runnerId}-${action.uuid}`,
            limits: {
                // eslint-disable-next-line @typescript-eslint/naming-convention
                max_runtime: maxRuntimeMs,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                n_cpu: action.template.cpuCores || 1,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                memory_limit: Math.ceil(
                    (action.template.cpuMemory || 2) * 1024 * 1024 * 1024,
                ),
            },
            // eslint-disable-next-line @typescript-eslint/naming-convention
            needs_gpu: needsGpu,
            environment: environmentVariables,
            command: action.template.command ?? '',
            entrypoint: action.template.entrypoint ?? '',
            labels: {
                ...labels,
                [LABEL_MAX_RUNTIME]: maxRuntimeMs.toString(),
                [LABEL_EXPIRES_AT]: new Date(
                    Date.now() + maxRuntimeMs,
                ).toISOString(),
            },
        };

        const result = await this.dockerDaemon.startContainer(
            onProcessing,
            containerOptions,
        );

        return {
            ...result,
            dockerImage,
        };
    }

    /**
     * The Safe Janitor: Reconciliation loop to clean up zombie containers.
     * Prevents friendly fire between environments by checking runner heartbeats.
     */
    async performReconciliation(currentRunnerId: string): Promise<void> {
        logger.debug('Starting container reconciliation...');

        // Fetch all containers with our prefix
        const containers = await this.dockerDaemon.docker.listContainers({
            all: true,
            filters: {
                label: [`${LABEL_PREFIX}.runner_id`],
            },
        });

        if (containers.length === 0) {
            logger.debug('No kleinkram containers found.');
            return;
        }

        // Fetch all known runners from DB
        const knownRunners = await this.actionRunnerRepository.find({
            select: {
                uuid: true,
                lastSeenAt: true,
            },
        });
        const runnerMap = new Map(knownRunners.map((r) => [r.uuid, r]));

        // Fetch all currently active actions
        const activeActions = await this.actionRepository.find({
            where: { state: ActionState.PROCESSING },
            select: {
                uuid: true,
            },
        });
        const activeActionUuids = new Set(activeActions.map((a) => a.uuid));

        // Track seen containers for crashed action detection
        const seenActionUuids = new Set<string>();

        const now = Date.now();

        for (const containerInfo of containers) {
            const labels = containerInfo.Labels;
            const containerRunnerId = labels[LABEL_RUNNER_ID];
            const containerActionUuid = labels[LABEL_ACTION_UUID];

            if (containerActionUuid) {
                seenActionUuids.add(containerActionUuid);
            }

            if (!containerRunnerId || !containerActionUuid) {
                // Legacy container without proper labels - apply old logic (kill if > 24h)
                await this.handleLegacyContainer(containerInfo);
                continue;
            }

            // Case 1: My Container
            if (containerRunnerId === currentRunnerId) {
                // Check for timeout if labels exist
                const expiresAtString = labels[LABEL_EXPIRES_AT];
                if (expiresAtString) {
                    const expiresAt = new Date(expiresAtString).getTime();
                    if (now > expiresAt) {
                        logger.info(
                            `[Janitor] Killing timed out container ${containerInfo.Id} (action ${containerActionUuid})`,
                        );
                        await this.dockerDaemon.killAndRemoveContainer(
                            containerInfo.Id,
                        );
                        await this.markActionAsFailed(
                            containerActionUuid,
                            ActionStateCause.TIME_LIMIT_EXCEEDED,
                            143, // SIGTERM equivalent or custom exit code for timeout
                        );
                        continue;
                    }
                }

                if (!activeActionUuids.has(containerActionUuid)) {
                    // Re-check atomically by attempting to mark as FAILED only if NOT in an active state.
                    // This prevents killing a container for an action that just started or moved to processing.
                    const failed = await this.markActionAsFailed(
                        containerActionUuid,
                        ActionStateCause.ORPHANED_CONTAINER_KILLED,
                        undefined,
                        [ActionState.PROCESSING, ActionState.STARTING],
                    );

                    if (failed) {
                        logger.info(
                            `[Janitor] Killing zombie container ${containerInfo.Id} (action ${containerActionUuid} confirmed not active)`,
                        );
                        await this.dockerDaemon.killAndRemoveContainer(
                            containerInfo.Id,
                        );
                    } else {
                        logger.debug(
                            `[Janitor] Skipping kill of container ${containerInfo.Id} (action ${containerActionUuid} is active or already handled)`,
                        );
                    }
                }
                continue;
            }

            // Case 2: Known Runner (but not me)
            const runner = runnerMap.get(containerRunnerId);
            if (runner) {
                const lastSeen = runner.lastSeenAt.getTime();
                const isInactive =
                    now - lastSeen > RUNNER_INACTIVE_THRESHOLD_MS;

                if (isInactive) {
                    logger.info(
                        `[Janitor] Killing container ${containerInfo.Id} from inactive runner ${containerRunnerId}`,
                    );
                    await this.dockerDaemon.killAndRemoveContainer(
                        containerInfo.Id,
                    );
                    await this.markActionAsFailed(
                        containerActionUuid,
                        ActionStateCause.RUNNER_REPLACED,
                        137,
                    );
                } else {
                    logger.debug(
                        `[Janitor] Ignoring container ${containerInfo.Id} from active runner ${containerRunnerId}`,
                    );
                }
                continue;
            }

            // Case 3: Unknown Runner (different environment)
            logger.debug(
                `[Janitor] Ignoring container ${containerInfo.Id} from unknown runner ${containerRunnerId} (likely different environment)`,
            );
        }

        // --- Crash Detection: Actions in PROCESSING but no container ---
        const { hostname } = await si.osInfo();
        const actionsOnThisWorker = await this.actionRepository.find({
            where: {
                state: ActionState.PROCESSING,
                worker: { identifier: hostname },
            },
            select: {
                uuid: true,
            },
        });

        for (const action of actionsOnThisWorker) {
            if (!seenActionUuids.has(action.uuid)) {
                logger.info(
                    `[Janitor] Action ${action.uuid} is PROCESSING but has no container - marking as FAILED`,
                );
                await this.markActionAsFailed(
                    action.uuid,
                    ActionStateCause.CONTAINER_LOST,
                );
            }
        }

        logger.debug('Container reconciliation complete.');
    }

    /**
     * Handle legacy containers without proper labels.
     * Kill if older than 24 hours.
     */
    private async handleLegacyContainer(
        containerInfo: Dockerode.ContainerInfo,
    ): Promise<void> {
        const createdAt = new Date(containerInfo.Created * 1000);
        const ageMs = Date.now() - createdAt.getTime();
        const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

        if (ageMs > MAX_AGE_MS) {
            logger.info(
                `[Janitor] Killing legacy container ${containerInfo.Id} (older than 24h)`,
            );
            await this.dockerDaemon.killAndRemoveContainer(containerInfo.Id);
        } else {
            logger.debug(
                `[Janitor] Ignoring legacy container ${containerInfo.Id} (less than 24h old)`,
            );
        }
    }

    /**
     * Mark an action as failed in the database.
     *
     * @param cause why. The janitor is the only component that knows whether
     * it killed a container because we restarted the runner or because the
     * action outstayed its own limits, so it has to record that verdict here
     * rather than leave it to be guessed from the exit code later. Who is to
     * blame follows from the cause.
     * @param unlessIn leave the action alone when it is in one of these states
     * @returns whether the action was marked as failed
     */
    private async markActionAsFailed(
        actionUuid: string,
        cause: ActionStateCause,
        exitCode?: number,
        unlessIn?: readonly ActionState[],
    ): Promise<boolean> {
        return transitionAction(this.actionRepository.manager, actionUuid, {
            state: ActionState.FAILED,
            cause: { code: cause },
            unlessIn,
            set: {
                severity: ActionSeverity.ERROR,
                ...(exitCode !== undefined && {
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    exit_code: exitCode,
                }),
            },
        });
    }

    /**
     * Stop a container gracefully.
     */
    async stopContainer(containerId: string): Promise<void> {
        await this.dockerDaemon.stopContainer(containerId);
    }

    /**
     * Kill and remove a container.
     */
    async killAndRemoveContainer(containerId: string): Promise<void> {
        await this.dockerDaemon.killAndRemoveContainer(containerId);
    }

    /**
     * Remove a container.
     */
    removeContainer(containerId: string, clearVolume = false): void {
        this.dockerDaemon.removeContainer(containerId, clearVolume);
    }
}
