import { addAccessConstraints } from '@/endpoints/auth/auth-helper';
import { isAdmin } from '@/endpoints/auth/key-scope';
import {
    CancelProcessingResponseDto,
    DeleteMissionResponseDto,
    DriveCreate,
} from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { findFileOfVersion } from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    cancelVersion,
    confirmVersion,
    failVersion,
    lockFile,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';
import {
    findNewestUpload,
    findUpload,
} from '@kleinkram/backend-common/entities/file/upload.helpers';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    createQueue,
    enqueue,
    FileJob,
    FileJobs,
    PENDING_JOB_STATES,
    QueueName,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { ingestionJobId } from '@kleinkram/backend-common/queues/job-ids';
import { fileUploadTriggerJobOptions } from '@kleinkram/backend-common/queues/job-options';
import {
    findFilesMissingRecordingTimes,
    recordingTimesBackfillJobOptions,
} from '@kleinkram/backend-common/services/recording-times-backfill';
import {
    FileEventType,
    FileLocation,
    FileOrigin,
    FileSource,
    FileState,
    QueueState,
    TriggerEvent,
} from '@kleinkram/shared';
import { getGoogleDriveInfo } from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
    OnModuleDestroy,
    OnModuleInit,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import * as fs from 'node:fs';
import { Gauge } from 'prom-client';
import { EntityManager, IsNull, LessThan, Repository } from 'typeorm';
import logger from '../logger';
import { TriggerService } from './trigger.service';
import { UserService } from './user.service';

/**
 * Upper bound of files a single manual backfill run queues, so that a click
 * cannot enqueue a million storage reads at once.
 */
const RECORDING_TIMES_BACKFILL_BATCH_SIZE = 2000;

const QUEUE_STATES = new Set<number>(
    Object.values(QueueState).filter(
        (value): value is number => typeof value === 'number',
    ),
);

/**
 * Parses the `stateFilter` of `GET /files/queue`: a comma-separated list of
 * numeric queue states, e.g. `10,20`.
 *
 * @returns the states, or `undefined` if no filter was given
 */
export const parseQueueStateFilter = (
    stateFilter: string | undefined,
): number[] | undefined => {
    if (!stateFilter) return undefined;

    const entries = stateFilter.split(',').map((state) => state.trim());
    // `Number('')` is 0, a valid state: an empty entry (`10,`) must not
    // silently select waiting uploads
    const states = entries.map((state) => (state === '' ? NaN : Number(state)));
    if (!states.every((state) => QUEUE_STATES.has(state))) {
        throw new BadRequestException(
            `stateFilter must be a comma-separated list of queue states: ${[
                ...QUEUE_STATES,
            ].join(', ')}`,
        );
    }
    return states;
};

/** Whether a job of the file queue processes the given ingestion job. */
const isJobOfEntry = (
    data: FileJobs[keyof FileJobs],
    queueUuid: string,
): boolean => 'queueUuid' in data && data.queueUuid === queueUuid;

/**
 * How long an upload may take. Its credentials expire after four hours, so
 * nothing can be written to its key anymore long before that.
 */
const UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const UPLOAD_CLEANUP_BATCH_SIZE = 1000;

export const DRIVE_IMPORT_DISABLED_MESSAGE =
    'Importing from Google Drive is turned off on this server. Ask its operator to set GOOGLE_DRIVE_IMPORT_ENABLED=true.';

const UPLOAD_SUPERSEDED_MESSAGE = 'The upload was started again';
const UPLOAD_CANCELED_MESSAGE = 'Cannot confirm a canceled upload';
const UPLOAD_MISSING_MESSAGE = 'File not found in storage. Upload it again.';

@Injectable()
export class QueueService implements OnModuleInit, OnModuleDestroy {
    private fileQueue!: TypedQueue<FileJobs>;

    constructor(
        @InjectRepository(IngestionJobEntity)
        private queueRepository: Repository<IngestionJobEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        private userService: UserService,
        private readonly auditService: FileAuditService,

        // Metrics for File Queue
        @InjectMetric('backend_pending_jobs')
        private pendingJobs: Gauge,
        @InjectMetric('backend_active_jobs')
        private activeJobs: Gauge,
        @InjectMetric('backend_completed_jobs')
        private completedJobs: Gauge,
        @InjectMetric('backend_failed_jobs')
        private failedJobs: Gauge,
        private readonly triggerService: TriggerService,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
    ) {}

    onModuleInit(): void {
        this.fileQueue = createQueue<FileJobs>(QueueName.FILES);
        logger.debug('File Queue initialized');
    }

    async onModuleDestroy(): Promise<void> {
        await this.fileQueue.close();
    }

    async importFromDrive(
        driveCreate: DriveCreate,
        user: UserEntity,
    ): Promise<void> {
        if (!env.GOOGLE_DRIVE_IMPORT_ENABLED) {
            throw new ForbiddenException(DRIVE_IMPORT_DISABLED_MESSAGE);
        }
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: driveCreate.missionUUID },
        });
        const creator = await this.userService.findOneByUUID(user.uuid, {}, {});

        const { id: fileId, isFolder } = getGoogleDriveInfo(
            driveCreate.driveURL,
        );

        if (fileId === null) throw new ConflictException('Invalid Drive URL');

        if (
            isFolder && // Check if backend has Service Account Key configured
            // We use fs.existsSync to be robust
            (!env.GOOGLE_KEY_FILE ||
                !fs.existsSync(env.GOOGLE_KEY_FILE) ||
                !fs.statSync(env.GOOGLE_KEY_FILE).isFile())
        ) {
            throw new BadRequestException(
                'Google Drive Folder ingestion requires a configured Service Account on the server.',
            );
        }

        const queueEntry = await this.queueRepository.save(
            this.queueRepository.create({
                identifier: fileId,
                displayName: `Google Drive File (${fileId})`,
                state: QueueState.AWAITING_PROCESSING,
                location: FileLocation.DRIVE,
                mission,
                creator,
            }),
        );

        await enqueue(this.fileQueue, FileJob.PROCESS_DRIVE_FILE, {
            queueUuid: queueEntry.uuid,
        }).catch((error: unknown) => logger.error(error));

        logger.debug('Added drive file to queue');
    }

    async recalculateHashes(): Promise<{
        success: boolean;
        fileCount: number;
    }> {
        const files = await this.fileRepository.find({
            where: [
                { activeVersion: { hash: IsNull(), state: FileState.OK } },
                { activeVersion: { hash: '', state: FileState.OK } },
            ],
            relations: {
                mission: {
                    project: true,
                },
            },
        });

        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        logger.debug(`Add ${files.length} files to queue for hash calculation`);

        for (const file of files) {
            try {
                await enqueue(this.fileQueue, FileJob.EXTRACT_HASH, {
                    fileUuid: file.uuid,
                });
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } catch (error: any) {
                logger.error(error);
            }
        }

        return { success: true, fileCount: files.length };
    }

    /**
     * Queues the recovery of the recording window for files that do not know
     * theirs yet. The nightly job in the queue consumer does the same; this is
     * the manual trigger for when a fix should not wait for the night.
     */
    async backfillRecordingTimes(): Promise<{
        success: boolean;
        fileCount: number;
    }> {
        const files = await findFilesMissingRecordingTimes(
            this.fileRepository,
            RECORDING_TIMES_BACKFILL_BATCH_SIZE,
        );

        logger.debug(
            `Add ${files.length.toString()} files to queue for recording time backfill`,
        );

        for (const file of files) {
            try {
                await enqueue(
                    this.fileQueue,
                    FileJob.RECORDING_TIMES_BACKFILL,
                    { fileUuid: file.uuid },
                    recordingTimesBackfillJobOptions(file.uuid),
                );
            } catch (error: unknown) {
                logger.error(error);
            }
        }

        return { success: true, fileCount: files.length };
    }

    /**
     * Moves the object of an upload from the key the uploader can write to
     * the key its version is served from, and confirms the version. From here
     * on, its content is final.
     *
     * All of it holds the lock of the file, so it cannot overlap with a
     * cancel, with a retry, or with the confirm of another attempt.
     */
    private async sealUpload(
        upload: UploadEntity,
        version: FileVersionEntity,
        md5: string,
    ): Promise<void> {
        // Committed on its own: it has to survive a crash right after the move.
        if (await this.dataStorage.getFileInfo(upload.uuid)) {
            await this.fileRepository.manager.update(
                UploadEntity,
                { uuid: upload.uuid, sealedAt: IsNull() },
                { sealStartedAt: new Date() },
            );
        }

        await this.fileRepository.manager.transaction(async (manager) => {
            if ((await lockFile(manager, version.fileUuid)) === undefined) {
                throw new ConflictException(UPLOAD_CANCELED_MESSAGE);
            }
            const current = await findNewestUpload(manager, version.uuid);
            if (current?.uuid !== upload.uuid) {
                throw new ConflictException(UPLOAD_SUPERSEDED_MESSAGE);
            }
            // a confirm that is repeated does not change what was recorded
            if (current.sealedAt) return;

            if (await this.dataStorage.getFileInfo(upload.uuid)) {
                await this.assertUnconfirmed(manager, version);
                await this.dataStorage.moveFile(upload.uuid, version.uuid);
            } else if (!current.sealStartedAt) {
                throw new ConflictException(UPLOAD_MISSING_MESSAGE);
            }
            // else: moved by a confirm that failed before recording it
            const info = await this.dataStorage.getFileInfo(version.uuid);
            if (!info) throw new ConflictException(UPLOAD_MISSING_MESSAGE);

            await manager.update(
                UploadEntity,
                { uuid: upload.uuid },
                { sealedAt: new Date() },
            );
            const confirmed = await confirmVersion(manager, version, {
                size: info.size,
                // replaced by the one the content has when it is read
                hash: md5,
            });
            if (!confirmed) {
                throw new ConflictException(UPLOAD_CANCELED_MESSAGE);
            }
        });
    }

    /** The content of a confirmed version is never written again. */
    private async assertUnconfirmed(
        manager: EntityManager,
        { uuid }: FileVersionEntity,
    ): Promise<void> {
        const version = await manager.findOneBy(FileVersionEntity, { uuid });
        if (
            version?.state !== FileState.UPLOADING &&
            version?.state !== FileState.ERROR
        ) {
            throw new ConflictException(UPLOAD_CANCELED_MESSAGE);
        }
    }

    /**
     * Deletes what is left under the keys of old uploads: the ones never
     * confirmed, and anything written after a confirm.
     */
    @Cron(CronExpression.EVERY_DAY_AT_4AM)
    async cleanupUploads(): Promise<void> {
        const createdAt = LessThan(new Date(Date.now() - UPLOAD_MAX_AGE_MS));
        let failed = 0;
        for (;;) {
            const uploads = await this.fileRepository.manager.find(
                UploadEntity,
                {
                    where: { createdAt },
                    order: { createdAt: 'ASC', uuid: 'ASC' },
                    skip: failed,
                    take: UPLOAD_CLEANUP_BATCH_SIZE,
                },
            );
            if (uploads.length === 0) return;
            for (const upload of uploads) {
                if (!(await this.cleanupUpload(upload))) failed++;
            }
        }
    }

    private async cleanupUpload({
        uuid,
        sealedAt,
    }: UploadEntity): Promise<boolean> {
        try {
            if (sealedAt && (await this.dataStorage.getFileInfo(uuid))) {
                logger.error(
                    `SECURITY: something was written to the key of upload ${uuid} after it was confirmed, removing it`,
                );
            }
            await this.dataStorage.deleteFile(uuid);
            await this.fileRepository.manager.delete(UploadEntity, { uuid });
            return true;
        } catch (error: unknown) {
            logger.error(`Cleaning up upload ${uuid} failed: ${String(error)}`);
            return false;
        }
    }

    async confirmUpload(
        uuid: string,
        md5: string,
        actor: UserEntity,
        source: FileSource | string = FileSource.WEB_INTERFACE,
        action?: ActionEntity,
    ): Promise<void> {
        const manager = this.fileRepository.manager;
        const upload = await findUpload(manager, uuid);
        // the file as of the version that was uploaded, current or not
        const file = await findFileOfVersion(
            manager,
            upload?.version?.uuid ?? uuid,
        );
        const version = file?.activeVersion;
        if (!version) throw new NotFoundException('Upload not found');

        if (file.state === FileState.CANCELED) {
            throw new ConflictException(UPLOAD_CANCELED_MESSAGE);
        }
        const newest = await findNewestUpload(manager, version.uuid);
        if (newest && newest.uuid !== upload?.uuid) {
            throw new ConflictException(UPLOAD_SUPERSEDED_MESSAGE);
        }

        let job = await this.queueRepository.findOne({
            where: { identifier: version.uuid },
            relations: {
                mission: {
                    project: true,
                },
            },
        });

        job ??= await this.queueRepository.save(
            this.queueRepository.create({
                identifier: version.uuid,
                displayName: file.filename,
                state: QueueState.AWAITING_UPLOAD,
                location: FileLocation.S3,
                mission: file.mission,
                creator: actor,
            } as IngestionJobEntity),
        );

        // a confirm whose answer the client never received is sent again
        if (
            job.state === QueueState.AWAITING_PROCESSING &&
            (await this.isIngestionQueued(job.uuid))
        ) {
            return;
        }

        if (
            job.state !== QueueState.AWAITING_UPLOAD &&
            job.state !== QueueState.ERROR
        ) {
            if (job.state >= QueueState.PROCESSING) return;
            logger.warn(
                // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                `Resuming upload for job ${job.uuid} in state ${job.state} `,
            );
        }

        if (upload) {
            await this.sealUpload(upload, version, md5);
        } else {
            await this.confirmUnsealedUpload(version, md5);
        }

        job.state = QueueState.AWAITING_PROCESSING;
        await this.queueRepository.save(job);

        const versionNumber = version.versionNumber;

        // Added before the ingestion: a confirm that is sent again only gets
        // here while the ingestion is not queued. The queue consumer adds the
        // trigger of a later version once that version is current.
        if (versionNumber === 1) {
            await this.triggerService.addFileEvent(
                file.uuid,
                TriggerEvent.UPLOAD,
                fileUploadTriggerJobOptions(uuid),
            );
        }

        await this.queueIngestion(job, md5);

        logger.debug(`Confirmed upload for ${uuid}, job ${job.uuid} queued.`);

        await this.auditService.log(
            FileEventType.UPLOAD_COMPLETED,
            {
                fileUuid: file.uuid,
                filename: file.filename,
                ...(job.mission?.uuid ? { missionUuid: job.mission.uuid } : {}),
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                ...(actor ? { actor } : {}),
                ...(action ? { action } : {}),
                details: { origin: FileOrigin.UPLOAD, source, versionNumber },
            },
            true,
        );

        // The very first upload is the file being created, not a new version
        // superseding an earlier one, so only follow-ups are recorded here.
        if (versionNumber > 1) {
            await this.auditService.log(
                FileEventType.VERSION_UPLOADED,
                {
                    fileUuid: file.uuid,
                    filename: file.filename,
                    ...(job.mission?.uuid
                        ? { missionUuid: job.mission.uuid }
                        : {}),
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                    ...(actor ? { actor } : {}),
                    ...(action ? { action } : {}),
                    details: {
                        source,
                        versionNumber,
                        versionUuid: version.uuid,
                    },
                },
                true,
            );
        }
    }

    /**
     * Confirms an upload that was reserved before attempts had a key of their
     * own: its object was uploaded straight to the key it is served from.
     */
    private async confirmUnsealedUpload(
        version: FileVersionEntity,
        md5: string,
    ): Promise<void> {
        const fileInfo = await this.dataStorage
            .getFileInfo(version.uuid)
            .catch((error: unknown): void => {
                logger.error(
                    `Error in getFileInfo for ${version.uuid}: ${error instanceof Error ? error.message : String(error)}`,
                    error,
                );
                throw new ConflictException(UPLOAD_MISSING_MESSAGE);
            });

        // the object never arrived: the client has to upload it again, so
        // this is a conflict with the file's state, not a server error
        if (!fileInfo) {
            logger.warn(
                `Upload confirmed for ${version.uuid}, but no object found`,
            );
            throw new ConflictException(UPLOAD_MISSING_MESSAGE);
        }

        if (version.state === FileState.OK) return;
        const confirmed = await confirmVersion(
            this.fileRepository.manager,
            version,
            { size: fileInfo.size, hash: md5 },
        );
        if (!confirmed) throw new ConflictException(UPLOAD_CANCELED_MESSAGE);
    }

    /**
     * Whether the ingestion of a job waits for or runs in the worker. A
     * finished one is removed, so that the id is free to queue it again.
     */
    private async isIngestionQueued(jobUuid: string): Promise<boolean> {
        const queued = await this.fileQueue.getJob(ingestionJobId(jobUuid));
        if (!queued) return false;
        const state = await queued.getState();
        if (PENDING_JOB_STATES.has(state)) return true;
        // A job stopped while it runs stays locked until its worker is done
        // with it, and only then can it be replaced.
        try {
            await queued.remove();
        } catch (error) {
            logger.debug(
                `Ingestion job of ${jobUuid} is still locked: ${String(error)}`,
            );
            throw new ConflictException(
                'The stopped processing of this file is still finishing, try again shortly',
            );
        }
        return false;
    }

    private async queueIngestion(
        job: IngestionJobEntity,
        md5: string,
    ): Promise<void> {
        if (await this.isIngestionQueued(job.uuid)) return;
        await enqueue(
            this.fileQueue,
            FileJob.PROCESS_S3_FILE,
            { queueUuid: job.uuid, md5 },
            // a job is added only once per id, also when confirms overlap
            { jobId: ingestionJobId(job.uuid) },
        );
    }

    async active(
        startDate: Date,
        stateFilter: string,
        userUUID: string,
        skip: number,
        take: number,
    ): Promise<[IngestionJobEntity[], number]> {
        // @ts-ignore
        const user = await this.userService.findOneByUUID(userUUID);
        const states = parseQueueStateFilter(stateFilter);

        // Inner joins drop the jobs of deleted missions: their files are gone
        // and their entries can neither be opened nor deleted.
        const query = this.queueRepository
            .createQueryBuilder('ingestion_job')
            .innerJoinAndSelect('ingestion_job.mission', 'mission')
            .innerJoinAndSelect('mission.project', 'project')
            .leftJoinAndSelect('ingestion_job.creator', 'creator')
            .where('ingestion_job.updatedAt > :startDate', { startDate })
            .skip(skip)
            .take(take)
            .orderBy('ingestion_job.createdAt', 'DESC');

        if (states) {
            query.andWhere('ingestion_job.state IN (:...states)', { states });
        }
        if (!isAdmin(user)) addAccessConstraints(query, userUUID);
        return await query.getManyAndCount();
    }

    async delete(
        missionUUID: string,
        queueUUID: string,
    ): Promise<DeleteMissionResponseDto> {
        const queue = await this.queueRepository.findOneOrFail({
            where: { uuid: queueUUID, mission: { uuid: missionUUID } },
            relations: {
                mission: {
                    project: true,
                },
            },
        });

        if (
            queue.state >= QueueState.PROCESSING &&
            queue.state < QueueState.COMPLETED
        ) {
            throw new ConflictException('Cannot delete file while processing');
        }

        const waitingJobs = await this.fileQueue.getWaiting();
        const jobToRemove = waitingJobs.find((job) =>
            isJobOfEntry(job.data, queueUUID),
        );
        if (jobToRemove) await jobToRemove.remove();

        await this.queueRepository.remove(queue);

        // Only an upload that never finished goes with it. What was confirmed
        // is deleted through the file, never through its queue entry.
        const file = await findFileOfVersion(
            this.fileRepository.manager,
            queue.identifier,
        );
        if (file?.activeVersion && file.mission?.uuid === missionUUID) {
            await cancelVersion(
                this.fileRepository.manager,
                file.activeVersion,
            );
            // and one nobody will read anymore is not going to become current
            await failVersion(
                this.fileRepository.manager,
                file.activeVersion,
                'Processing was canceled',
            );
        }
        return { success: true };
    }

    async cancelProcessing(
        queueUUID: string,
        missionUUID: string,
    ): Promise<CancelProcessingResponseDto> {
        const queue = await this.queueRepository.findOneOrFail({
            where: { uuid: queueUUID, mission: { uuid: missionUUID } },
            relations: {
                mission: {
                    project: true,
                },
            },
        });

        if (queue.state >= QueueState.PROCESSING) {
            throw new ConflictException('File is not in processing state');
        }

        const waitingJobs = await this.fileQueue.getWaiting();
        const jobToRemove = waitingJobs.find((job) =>
            isJobOfEntry(job.data, queueUUID),
        );
        if (jobToRemove) await jobToRemove.remove();

        queue.state = QueueState.CANCELED;
        await this.queueRepository.save(queue);

        const file = await findFileOfVersion(
            this.fileRepository.manager,
            queue.identifier,
        );
        if (file?.activeVersion) {
            await failVersion(
                this.fileRepository.manager,
                file.activeVersion,
                'Processing was canceled',
            );
        }

        return {};
    }

    async stopJob(queueUUID: string): Promise<void> {
        const queue = await this.queueRepository.findOneOrFail({
            where: { uuid: queueUUID },
        });

        // We can only stop active jobs
        if (queue.state !== QueueState.PROCESSING) {
            throw new ConflictException('Job is not processing');
        }

        // To stop a job we need to find the active job in the queue
        const activeJobs = await this.fileQueue.getActive();
        const jobToStop = activeJobs.find((job) =>
            isJobOfEntry(job.data, queueUUID),
        );

        if (jobToStop) {
            // The worker holds the lock of the job; token '0' fails it
            // without that lock.
            await jobToStop.moveToFailed(new Error('Stopped by user'), '0');
            queue.state = QueueState.ERROR;
            await this.queueRepository.save(queue);
        } else {
            throw new ConflictException(
                'Job not found in active queue, state might be desynced',
            );
        }
    }

    /**
     * Updates Prometheus metrics for File Queue
     */
    @Cron(CronExpression.EVERY_SECOND)
    async checkQueueState(): Promise<void> {
        const jobsCount = await this.fileQueue.getJobCounts(
            'waiting',
            'delayed',
            'active',
            'completed',
            'failed',
        );
        const label = { queue: 'fileQueue' };

        this.pendingJobs.set(label, jobsCount.waiting + jobsCount.delayed);
        this.activeJobs.set(label, jobsCount.active);
        this.completedJobs.set(label, jobsCount.completed);
        this.failedJobs.set(label, jobsCount.failed);
    }
}

export default QueueService;
