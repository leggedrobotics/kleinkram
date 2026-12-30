import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Repository } from 'typeorm';

import {
    buildFile,
    findFileOfVersion,
    insertFile,
    MissionDeletedError,
    saveVersionContent,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { settleVersion } from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    enqueue,
    QueueName,
    TriggerJob,
    TriggerJobs,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import {
    FileLocation,
    FileOrigin,
    FileState,
    QueueState,
    TriggerEvent,
} from '@kleinkram/shared';
import logger from '../logger';
import {
    FILE_HANDLER,
    FileHandler,
    FileProcessingContext,
} from './handlers/file-handler.interface';
import {
    driveFileType,
    normalizeDriveFilename,
    unsupportedDriveFileMessage,
} from './helper/drive-file-type';
import { createHashingStream } from './helper/hash-helper';
import { MagicNumberValidator } from './helper/magic-number.validator';
import { FileSourceStrategy } from './strategies/file-source.interface';

interface DownloadResult {
    filePath: string;
    filename: string;
    hash: string;
    size: number;
}

@Injectable()
export class FileIngestionService {
    constructor(
        @Inject(FILE_HANDLER) private readonly fileHandlers: FileHandler[],
        @InjectRepository(FileEntity) private fileRepo: Repository<FileEntity>,
        @InjectRepository(IngestionJobEntity)
        private queueRepo: Repository<IngestionJobEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        @InjectQueue(QueueName.TRIGGERS)
        private readonly triggerQueue: TypedQueue<TriggerJobs>,
    ) {}

    /**
     * Announces a corrupted file so that `CORRUPTED_FILE` triggers, the
     * automatic MCAP recovery among them, get a chance to run.
     *
     * Only the current version counts: a corrupted new version never becomes
     * current, so the file still reads fine. Versions an action uploaded are
     * skipped like in `settle`, or a recovery that produced another broken
     * file would start itself again. Failing to enqueue must not fail the
     * ingestion, which has already recorded the corruption.
     */
    private async announceCorruption(file: FileEntity): Promise<void> {
        const version = file.activeVersion;
        if (!version || version.uploadedByAction) return;
        try {
            const current = await this.fileRepo.findOneBy({ uuid: file.uuid });
            if (current?.activeVersionUuid !== version.uuid) return;
            await enqueue(this.triggerQueue, TriggerJob.FILE_EVENT, {
                fileUuid: file.uuid,
                event: TriggerEvent.CORRUPTED,
            });
        } catch (error: unknown) {
            logger.error(
                `Failed to enqueue corruption trigger for ${file.uuid}: ${String(error)}`,
            );
        }
    }

    async processJob(
        queueItem: IngestionJobEntity,
        strategy: FileSourceStrategy,
    ): Promise<void> {
        await this.runWithWorkspace(
            async (workDirectory: string): Promise<void> => {
                let file: FileEntity | null = null;
                try {
                    const fileData = await this.downloadAndHash(
                        queueItem,
                        strategy,
                        workDirectory,
                    );
                    if (fileData === null) return;

                    const primaryFile = await this.createAndSaveFileEntity(
                        queueItem,
                        fileData,
                    );

                    file = primaryFile;
                    if (primaryFile === null) {
                        logger.warn(
                            `File ${queueItem.identifier} was deleted while job ` +
                                `${queueItem.uuid} was still ingesting, discarding it`,
                        );
                        await this.updateQueueState(
                            queueItem,
                            QueueState.CANCELED,
                        );
                        return;
                    }

                    // the content is what counts, not what the client said
                    primaryFile.hash = fileData.hash;

                    await this.ensureFileIsInS3(
                        queueItem,
                        primaryFile,
                        fileData.filePath,
                    );

                    const validationResult =
                        await MagicNumberValidator.validate(
                            fileData.filePath,
                            primaryFile.type,
                        );

                    if (!validationResult.valid) {
                        logger.warn(
                            `Magic number validation failed for ${primaryFile.filename} (${primaryFile.type})`,
                        );
                        primaryFile.state = FileState.CORRUPTED;
                        primaryFile.stateComment =
                            validationResult.error ??
                            'Magic number validation failed';
                        await saveVersionContent(
                            this.fileRepo.manager,
                            primaryFile,
                        );
                        await this.settle(primaryFile);
                        await this.updateQueueState(
                            queueItem,
                            QueueState.CORRUPTED,
                        );
                        await this.announceCorruption(primaryFile);
                        return;
                    }

                    await this.executeFileHandlers(
                        queueItem,
                        primaryFile,
                        fileData,
                        workDirectory,
                    );

                    // Only BAG, MCAP and DB3 have a handler, and only a
                    // handler promotes the entity out of UPLOADING. Uploads
                    // are promoted by the upload confirmation, but a Drive
                    // import of any other type (YAML, TUM, SVO2, MD, CSV)
                    // would otherwise stay UPLOADING forever: invisible to
                    // the preview, skipped by `klein download`, and excluded
                    // from the healthy-state queries. Handlers that fail set
                    // a terminal state and rethrow, so reaching this point
                    // still marked UPLOADING means ingestion succeeded.
                    if (primaryFile.state === FileState.UPLOADING) {
                        primaryFile.state = FileState.OK;
                    }
                    await saveVersionContent(
                        this.fileRepo.manager,
                        primaryFile,
                    );
                    await this.settle(primaryFile);

                    await this.updateQueueState(
                        queueItem,
                        QueueState.COMPLETED,
                    );
                } catch (error: unknown) {
                    // its files are deleted with it, the new ones included
                    if (error instanceof MissionDeletedError) {
                        logger.warn(
                            `The mission of job ${queueItem.uuid} was deleted while ` +
                                'it was still ingesting, discarding it',
                        );
                        await this.updateQueueState(
                            queueItem,
                            QueueState.CANCELED,
                        );
                        return;
                    }
                    const errorMessage = String(error);
                    logger.error(`Failed to ingest file: ${errorMessage}`);
                    // it may not even have been downloaded
                    file ??= await this.findUploadedFile(queueItem);
                    if (file) {
                        await this.failNewVersion(file, errorMessage);
                        // A handler that could not read the bytes marks the
                        // file corrupted rather than errored, and that is
                        // what the recovery triggers listen for.
                        if (file.state === FileState.CORRUPTED) {
                            await this.announceCorruption(file);
                        }
                    }
                    await this.updateQueueState(
                        queueItem,
                        QueueState.ERROR,
                        errorMessage,
                    );
                    throw error;
                }
            },
        );
    }

    /**
     * Makes a new version current now that it was read, and lets triggers know.
     * Versions an action uploaded start no actions, or an action that writes
     * to the file it was started for would never stop.
     */
    private async settle(file: FileEntity): Promise<void> {
        const version = file.activeVersion;
        if (!version) return;
        const becameCurrent = await settleVersion(
            this.fileRepo.manager,
            version.uuid,
        );
        if (!becameCurrent || version.uploadedByAction) return;
        await enqueue(this.triggerQueue, TriggerJob.FILE_EVENT, {
            fileUuid: file.uuid,
            event: TriggerEvent.NEW_VERSION,
        });
    }

    private async findUploadedFile(
        queueItem: IngestionJobEntity,
    ): Promise<FileEntity | null> {
        // the identifier of a Drive import is not an uuid
        if (queueItem.location === FileLocation.DRIVE) return null;
        return findFileOfVersion(this.fileRepo.manager, queueItem.identifier);
    }

    /**
     * A new version that could not be read is left next to the current one,
     * with the reason. Files keep their own error handling.
     */
    private async failNewVersion(
        file: FileEntity,
        errorMessage: string,
    ): Promise<void> {
        const version = file.activeVersion;
        if (!version || version.versionNumber === 1) return;
        if (file.state === FileState.OK) {
            file.state = FileState.ERROR;
            file.stateComment = errorMessage.slice(0, 1000);
        }
        try {
            await saveVersionContent(this.fileRepo.manager, file);
            await this.settle(file);
        } catch (error: unknown) {
            logger.error(
                `Could not record the failure of ${file.filename}: ${String(error)}`,
            );
        }
    }

    /**
     * Downloads the file into the workspace while hashing it. Returns `null`
     * for a Drive file of a type Kleinkram does not store, which is marked
     * unsupported in the upload list instead of being downloaded.
     */
    private async downloadAndHash(
        queueItem: IngestionJobEntity,
        strategy: FileSourceStrategy,
        workDirectory: string,
    ): Promise<DownloadResult | null> {
        await this.updateQueueState(queueItem, QueueState.DOWNLOADING);

        const source = await strategy.fetch(queueItem.identifier);

        if (queueItem.location === FileLocation.DRIVE) {
            source.filename = normalizeDriveFilename(source.filename);
            if (driveFileType(source.filename) === undefined) {
                source.stream.destroy();
                queueItem.displayName = source.filename;
                await this.updateQueueState(
                    queueItem,
                    QueueState.UNSUPPORTED_FILE_TYPE,
                    unsupportedDriveFileMessage(source.filename),
                );
                return null;
            }
        }

        queueItem.displayName = source.filename;
        await this.queueRepo.save(queueItem);

        // Drive file names are user-controlled and, unlike a filesystem, Drive
        // allows separators in them, so joining one straight onto the workspace
        // path lets a name such as `../../x` write outside the workspace.
        const downloadPath = path.join(
            workDirectory,
            path.basename(source.filename),
        );

        // A Drive import has no object yet, `ensureFileIsInS3` tags it.
        const taggingPromise =
            queueItem.location === FileLocation.DRIVE
                ? Promise.resolve()
                : this.tagObject(
                      queueItem,
                      queueItem.identifier,
                      source.filename,
                  );

        const { stream: hashStream, getHash } = createHashingStream();

        // This ensures pipeline() starts reading from source.stream IMMEDIATELY,
        // preventing the connection from timing out while tags are being added.
        await Promise.all([
            pipeline(
                source.stream,
                hashStream,
                fs.createWriteStream(downloadPath),
            ),
            taggingPromise,
        ]);

        return {
            filePath: downloadPath,
            filename: source.filename,
            hash: getHash(),
            size: fs.statSync(downloadPath).size,
        };
    }

    /**
     * Resolves the file entity a job writes its results to. Returns `null` when
     * the upload it belongs to has been deleted in the meantime, in which case
     * the job has nothing left to ingest.
     */
    private async createAndSaveFileEntity(
        queueItem: IngestionJobEntity,
        data: DownloadResult,
    ): Promise<FileEntity | null> {
        // Drive Files do not have a UUID identifier, so we cannot verify existence by UUID.
        // For standard uploads, the identifier is the uuid of the uploaded
        // version, which need not be the active one anymore.
        if (queueItem.location !== FileLocation.DRIVE) {
            // The row is created up front and resolved again by the source
            // strategy, so it existed when the download started. A miss here
            // means it was soft-deleted while we were downloading; re-creating
            // it would resurrect the deleted upload as a new row whose object
            // is already gone from storage.
            return await findFileOfVersion(
                this.fileRepo.manager,
                queueItem.identifier,
            );
        }

        // downloadAndHash skips Drive files of other types
        const type = driveFileType(data.filename);
        if (type === undefined)
            throw new Error(unsupportedDriveFileMessage(data.filename));

        const entity = buildFile({
            ...(queueItem.mission ? { mission: queueItem.mission } : {}),
            filename: data.filename,
            ...(queueItem.creator ? { creator: queueItem.creator } : {}),
            date: new Date(),
            size: data.size,
            type,
            state: FileState.UPLOADING,
            hash: data.hash,
            // only Drive jobs reach this point, uploads return above
            origin: FileOrigin.GOOGLE_DRIVE,
        });

        return await insertFile(this.fileRepo.manager, entity);
    }

    private async ensureFileIsInS3(
        queueItem: IngestionJobEntity,
        file: FileEntity,
        filePath: string,
    ): Promise<void> {
        if (queueItem.location === FileLocation.DRIVE) {
            await this.dataStorage.uploadFile(file.storageUuid, filePath);
            await this.tagObject(queueItem, file.storageUuid, file.filename);
        }
    }

    /** Best effort: the nightly reconciliation repairs missing tags. */
    private async tagObject(
        queueItem: IngestionJobEntity,
        objectName: string,
        filename: string,
    ): Promise<void> {
        try {
            await this.dataStorage.addTags(objectName, {
                missionUuid: queueItem.mission?.uuid ?? '',
                projectUuid: queueItem.mission?.project?.uuid ?? '',
                filename,
            });
            logger.debug(`File Tags added for ${objectName}`);
        } catch (error: unknown) {
            logger.warn(`Failed to tag ${objectName}: ${String(error)}`);
        }
    }

    private async executeFileHandlers(
        queueItem: IngestionJobEntity,
        primaryFile: FileEntity,
        fileData: DownloadResult,
        workDirectory: string,
    ): Promise<void> {
        await this.updateQueueState(queueItem, QueueState.PROCESSING);

        const context: FileProcessingContext = {
            workDirectory: workDirectory,
            filePath: fileData.filePath,
            fileType: path.extname(fileData.filename),
            queueItem,
            primaryFile,
        };

        for (const fileHandler of this.fileHandlers) {
            if (fileHandler.canHandle(fileData.filename)) {
                logger.debug(
                    `Starting handler ${fileHandler.constructor.name} for ${fileData.filename}`,
                );
                await fileHandler.process(context);
            }
        }
    }

    private async updateQueueState(
        queueItem: IngestionJobEntity,
        state: QueueState,
        errorMessage?: string,
    ): Promise<void> {
        queueItem.state = state;
        if (state === QueueState.COMPLETED) {
            queueItem.processingDuration = 0; // You might want to calculate real duration here
        }
        if (errorMessage) {
            queueItem.errorMessage = errorMessage.slice(0, 1000); // Truncate to avoid DB errors
        }
        await this.queueRepo.save(queueItem);
    }

    private async runWithWorkspace(
        callback: (workDirectory: string) => Promise<void>,
    ): Promise<void> {
        const workDirectory = path.join('/tmp', `job-${randomUUID()}`);

        if (!fs.existsSync(workDirectory)) {
            fs.mkdirSync(workDirectory, { recursive: true });
        }

        try {
            await callback(workDirectory);
        } finally {
            try {
                if (fs.existsSync(workDirectory)) {
                    fs.rmSync(workDirectory, { recursive: true, force: true });
                }
            } catch (cleanupError: unknown) {
                logger.warn(
                    `Failed to clean up temp dir ${workDirectory}: ${String(cleanupError)}`,
                );
            }
        }
    }
}
