import { KEEP_UPDATED_AT } from '@kleinkram/backend-common/entities/base-entity.entity';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    cancelVersion,
    expireVersions,
    failVersion,
    purgeObjects,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';

import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    FileCopyJobs,
    QueueName,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { fileCopyJobId } from '@kleinkram/backend-common/queues/job-ids';
import { FileEventType, FileState, QueueState } from '@kleinkram/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import crypto from 'node:crypto';
import {
    In,
    IsNull,
    LessThanOrEqual,
    MoreThan,
    Not,
    Repository,
} from 'typeorm';
import logger from '../logger';
import { failStaleUploads } from './failed-uploads';
import { reconcileStorage } from './storage-reconciliation';

@Injectable()
export class FileCleanupQueueProcessorProvider {
    constructor(
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @InjectRepository(IngestionJobEntity)
        private queueRepository: Repository<IngestionJobEntity>,

        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        @InjectQueue(QueueName.FILE_COPIES)
        private readonly fileCopyQueue: TypedQueue<FileCopyJobs>,
    ) {}

    async fixFileHashes(): Promise<void> {
        logger.debug('Fixing file hashes');

        const files = await this.fileRepository.find({
            where: {
                activeVersion: {
                    hash: IsNull(),
                    state: Not(FileState.LOST),
                },
            },
            relations: {
                mission: {
                    project: true,
                },
            },
        });
        for (const file of files) {
            if (!file.mission?.project) {
                logger.error(
                    `File ${file.uuid} has no mission or project, skipping`,
                );
                continue;
            }

            // one unreadable object must not keep the others from their hash
            try {
                const hash = await this.hashObject(file.storageUuid);
                // A repaired hash is not a change to the file, so
                // it must not bump `updatedAt`.
                await this.fileRepository.manager.update(
                    FileVersionEntity,
                    { uuid: file.storageUuid },
                    { hash, ...KEEP_UPDATED_AT },
                );
            } catch (error: unknown) {
                logger.warn(
                    `Could not hash file ${file.uuid}: ${String(error)}`,
                );
            }
        }
    }

    private async hashObject(storageUuid: string): Promise<string> {
        const hash = crypto.createHash('md5');
        const stream = await this.dataStorage.getFileStream(storageUuid);
        for await (const chunk of stream) hash.update(chunk as Buffer);
        return hash.digest('base64');
    }

    /**
     * Repairs the storage copy of each file's project, mission and name (the
     * object tags) and marks files whose object is missing as LOST. Tags are
     * written best effort when a file changes, so they can drift; see
     * `reconcileStorage`.
     */
    async reconcileStorage(): Promise<void> {
        const result = await reconcileStorage(
            this.dataStorage,
            this.fileRepository.manager.getRepository(FileVersionEntity),
            logger,
            async (names) => {
                const uploads = await this.fileRepository.manager.find(
                    UploadEntity,
                    {
                        where: { uuid: In(names) },
                        select: { uuid: true },
                    },
                );
                return new Set(uploads.map((upload) => upload.uuid));
            },
        );
        const summary = `Storage reconciliation: ${JSON.stringify(result)}`;
        // anything repaired or suspicious is a warning, so it can be
        // alerted on; a clean run is only debug output
        if (result.lostCheckSkipped > 0) {
            logger.error(
                `${summary}. ${result.lostCheckSkipped.toString()} files look lost, too many to be plausible; none were marked. Check the storage.`,
            );
        } else if (
            result.tagsRepaired +
                result.tagRepairsFailed +
                result.lostChecksFailed +
                result.filesMarkedLost +
                result.objectsWithoutFile >
            0
        ) {
            logger.warn(summary);
        } else {
            logger.debug(summary);
        }
    }

    async cleanupFailedUploads(): Promise<void> {
        logger.debug('Cleaning up failed uploads');
        const failedUploads = await failStaleUploads(
            this.fileRepository,
            (uuid) => this.fileCopyQueue.getJob(fileCopyJobId(uuid)),
            logger,
        );
        // the identifier of an upload's queue entry is its version
        await this.queueRepository.update(
            {
                identifier: In(failedUploads.map((file) => file.storageUuid)),
                state: QueueState.AWAITING_UPLOAD,
            },
            { state: QueueState.ERROR },
        );

        // set pending queue entries to error
        await this.queueRepository.update(
            {
                state: QueueState.AWAITING_UPLOAD,
                updatedAt: LessThanOrEqual(
                    new Date(Date.now() - 1000 * 60 * 60 * 12),
                ),
            },
            { state: QueueState.ERROR },
        );

        await this.cancelAbandonedVersions();

        // Clean up canceled uploads older than 24 hours
        const canceledUploads = await this.fileRepository.find({
            where: {
                activeVersion: {
                    state: FileState.CANCELED,
                    updatedAt: LessThanOrEqual(
                        new Date(Date.now() - 1000 * 60 * 60 * 24),
                    ),
                },
            },
        });
        if (canceledUploads.length > 0) {
            logger.debug(
                `Cleaning up ${String(canceledUploads.length)} canceled uploads`,
            );
            const canceledUuids = canceledUploads.map(
                (file) => file.storageUuid,
            );
            await this.queueRepository
                .softDelete({
                    identifier: In(canceledUuids),
                })
                .catch((error: unknown) => {
                    logger.error(
                        `Failed to soft-delete ingestion jobs for canceled uploads: ${String(error)}`,
                    );
                });

            await Promise.all(
                canceledUploads.map(async (file) => {
                    try {
                        // Again in the statement, and only while
                        // there is no other version to fall back to.
                        await this.fileRepository.manager.query(
                            `UPDATE "file_entity" f
                             SET "deletedAt" = now()
                             WHERE f."uuid" = $1
                               AND EXISTS (
                                   SELECT 1 FROM "file_version_entity" v
                                   WHERE v."uuid" = f."activeVersionUuid"
                                     AND v."state" = 'CANCELED')
                               AND NOT EXISTS (
                                   SELECT 1 FROM "file_version_entity" o
                                   WHERE o."fileUuid" = f."uuid"
                                     AND o."uuid" <> f."activeVersionUuid"
                                     AND o."deletedAt" IS NULL)`,
                            [file.uuid],
                        );
                    } catch (error: unknown) {
                        logger.error(
                            `Failed to clean up canceled upload ${file.uuid}: ${String(error)}`,
                        );
                    }
                }),
            );
        }
    }

    /**
     * Cancels new versions whose upload never finished. They were never
     * current, so their files stay as they are.
     */
    private async cancelAbandonedVersions(): Promise<void> {
        const manager = this.fileRepository.manager;
        const versions = await manager.find(FileVersionEntity, {
            where: {
                versionNumber: MoreThan(1),
                state: FileState.UPLOADING,
                // twice as long as anyone can write to the storage
                updatedAt: LessThanOrEqual(
                    new Date(Date.now() - 1000 * 60 * 60 * 24),
                ),
            },
        });
        for (const version of versions) await cancelVersion(manager, version);

        // Confirmed, but the job that reads it was lost on the way
        const stuck = await manager
            .createQueryBuilder(FileVersionEntity, 'version')
            .innerJoin('version.file', 'file')
            .where('version.uuid <> file.activeVersionUuid')
            .andWhere('version.state = :ok', { ok: FileState.OK })
            .andWhere('version.inactiveSince IS NULL')
            .andWhere('version.updatedAt <= :cutoff', {
                cutoff: new Date(Date.now() - 1000 * 60 * 60 * 24),
            })
            .getMany();
        for (const version of stuck) {
            await failVersion(manager, version, 'Processing did not finish');
        }
    }

    /**
     * Deletes versions that are not current anymore after their retention,
     * except for the ones kept forever, and then removes the stored objects of
     * everything that was deleted long enough ago.
     */
    async applyRetention(): Promise<void> {
        const manager = this.fileRepository.manager;
        const expired = await expireVersions(manager);
        for (const { fileUuid, versionNumber } of expired) {
            await this.recordExpiry(fileUuid, versionNumber);
        }
        const purged = await purgeObjects(
            manager,
            (name) => this.dataStorage.deleteFile(name),
            (uuid, error) => {
                logger.error(
                    `Removing the object of version ${uuid} failed: ${String(error)}`,
                );
            },
        );
        logger.debug(
            `Retention: ${expired.length.toString()} versions expired, ${purged.toString()} objects removed`,
        );
    }

    private async recordExpiry(
        fileUuid: string,
        versionNumber: number,
    ): Promise<void> {
        const file = await this.fileRepository.findOne({
            where: { uuid: fileUuid },
            relations: { mission: true },
        });
        if (!file) return;
        await this.fileRepository.manager.save(
            FileEventEntity,
            this.fileRepository.manager.create(FileEventEntity, {
                file,
                ...(file.mission ? { mission: file.mission } : {}),
                type: FileEventType.VERSION_DELETED,
                filenameSnapshot: file.filename,
                details: { versionNumber, reason: 'retention' },
            }),
        );
    }
}
