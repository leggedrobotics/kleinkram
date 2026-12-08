import { ActionEntity, environment } from '@kleinkram/backend-common';
import { ActionDiagnosticEntity } from '@kleinkram/backend-common/entities/action/action-diagnostic.entity';
import {
    IStorageBucket,
    StorageCredentials,
} from '@kleinkram/backend-common/modules/storage/types';
import {
    ACTION_DIAGNOSTIC_LIMIT,
    ActionSeverity,
    ArtifactState,
    DiagnosticSeverity,
    severitiesBelow,
} from '@kleinkram/shared';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { sanitizeStateComment } from '../../file-processor/helper/state-comment';
import logger from '../../logger';
import { tracing } from '../../tracing';
import { artifactObjectName } from '../helper/artifact-uploader-environment';
import {
    ContainerLimits,
    defaultContainerLimitations,
    DockerDaemon,
} from './docker-daemon.service';

/**
 * Service for handling artifact uploads after action completion.
 * Encapsulates the artifact upload container logic and s3 path management.
 */
@Injectable()
export class ArtifactService {
    constructor(
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
        @InjectRepository(ActionDiagnosticEntity)
        private diagnosticRepository: Repository<ActionDiagnosticEntity>,
        private readonly dockerDaemon: DockerDaemon,
        @Inject('ArtifactStorageBucket')
        private readonly artifactStorage: IStorageBucket,
    ) {}

    /**
     * Upload artifacts for a completed action.
     * Launches the artifact uploader container, waits for completion,
     * and updates the action entity with artifact metadata.
     *
     * @param actionUuid The UUID of the action to upload artifacts for.
     */
    @tracing()
    async uploadArtifacts(
        actionUuid: string,
        runnerId: string,
    ): Promise<{
        artifactPath: string;
        artifactSize?: number;
        artifactFiles?: string[];
        containerLimits: ContainerLimits;
        volumeName: string;
    }> {
        // Mark as uploading
        await this.actionRepository.update(
            { uuid: actionUuid },
            { artifacts: ArtifactState.UPLOADING },
        );

        const filename = artifactObjectName(actionUuid);

        // The uploader only gets credentials that can write its own archive.
        let credentials: StorageCredentials;
        try {
            credentials =
                await this.artifactStorage.generateTemporaryCredential(
                    filename,
                );
        } catch (error: unknown) {
            logger.error(
                `Could not get storage credentials for the artifact upload of action ${actionUuid}: ${String(error)}`,
            );
            await this.dockerDaemon.removeArtifactVolume(runnerId, actionUuid);
            await this.markUploadFailed(
                actionUuid,
                'Artifact upload failed: no storage credentials',
            );
            return {
                artifactPath: '',
                containerLimits: defaultContainerLimitations,
                volumeName: DockerDaemon.getArtifactVolumeName(
                    runnerId,
                    actionUuid,
                ),
            };
        }

        const {
            container: artifactUploadContainer,
            artifactMetadata,
            uploaderStderr,
            containerLimits,
            volumeName,
        } = await this.dockerDaemon.launchArtifactUploadContainer(
            actionUuid,
            runnerId,
            credentials,
        );

        const { StatusCode: exitCode } =
            (await artifactUploadContainer.wait()) as {
                StatusCode: number;
            };
        this.dockerDaemon.removeContainer(artifactUploadContainer.id);

        await this.dockerDaemon.removeArtifactVolume(runnerId, actionUuid);

        // The uploader prints ARTIFACT_METADATA only after the object is in
        // the bucket. Without it there is nothing to download, so do not
        // point the action at a key that was never written.
        if (exitCode !== 0 || artifactMetadata === undefined) {
            logger.error(
                `Artifact upload failed for action ${actionUuid} (uploader exit code ${String(exitCode)})`,
            );
            // A Python traceback ends with the exception, which names the cause.
            const lastLine = uploaderStderr.trim().split(/\r?\n/).pop() ?? '';
            const detail = sanitizeStateComment(lastLine);
            await this.markUploadFailed(
                actionUuid,
                detail
                    ? `Artifact upload failed: ${detail}`
                    : `Artifact upload failed (uploader exit code ${String(exitCode)})`,
            );
            return { artifactPath: '', containerLimits, volumeName };
        }

        const bucketName = environment.S3_ARTIFACTS_BUCKET_NAME;
        const artifactPath = `/${bucketName}/${filename}`;

        const expirationDate = new Date();
        expirationDate.setDate(expirationDate.getDate() + 90);

        await this.actionRepository.update(
            { uuid: actionUuid },
            {
                artifacts: ArtifactState.UPLOADED,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                artifact_path: artifactPath,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                artifact_size: artifactMetadata.size,
                // eslint-disable-next-line @typescript-eslint/naming-convention
                artifact_files: artifactMetadata.files,
                artifactExpirationDate: expirationDate,
            },
        );

        logger.debug(`Artifacts uploaded for action ${actionUuid}`);

        return {
            artifactPath,
            artifactSize: artifactMetadata.size,
            artifactFiles: artifactMetadata.files,
            containerLimits,
            volumeName,
        };
    }

    private async markUploadFailed(
        actionUuid: string,
        message: string,
    ): Promise<void> {
        await this.actionRepository.update(
            { uuid: actionUuid },
            { artifacts: ArtifactState.ERROR },
        );
        // Reporting is best effort: a failed write here must not turn a
        // finished run into a system failure in the action manager.
        await this.reportUploadFailure(actionUuid, message).catch(
            (error: unknown) => {
                logger.error(
                    `Failed to record the artifact upload failure for action ${actionUuid}: ${String(error)}`,
                );
            },
        );
    }

    /**
     * Records a failed upload as a warning on the action, so that the cause
     * shows up in the action's diagnostics instead of only in the queue
     * consumer's debug log.
     */
    private async reportUploadFailure(
        actionUuid: string,
        failure: string,
    ): Promise<void> {
        const message = sanitizeStateComment(failure);

        // Same limit as ActionDiagnosticService.record.
        const action = await this.actionRepository.findOne({
            where: { uuid: actionUuid },
            select: { uuid: true, diagnosticCount: true },
        });
        if ((action?.diagnosticCount ?? 0) >= ACTION_DIAGNOSTIC_LIMIT) {
            await this.actionRepository.update(
                { uuid: actionUuid },
                { diagnosticsTruncated: true },
            );
        } else {
            await this.diagnosticRepository.save(
                this.diagnosticRepository.create({
                    actionUuid,
                    severity: DiagnosticSeverity.WARNING,
                    code: 'ARTIFACT_UPLOAD_FAILED',
                    message,
                    count: 1,
                }),
            );
            await this.actionRepository.increment(
                { uuid: actionUuid },
                'diagnosticCount',
                1,
            );
        }
        await this.actionRepository
            .createQueryBuilder()
            .update(ActionEntity)
            .set({ severity: ActionSeverity.WARNING })
            .where('uuid = :uuid', { uuid: actionUuid })
            .andWhere('severity IN (:...overwritable)', {
                overwritable: severitiesBelow(ActionSeverity.WARNING),
            })
            .execute();
    }
}
