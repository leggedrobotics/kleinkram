import { addAccessConstraints } from '@/endpoints/auth/auth-helper';
import {
    CancelProcessingResponseDto,
    DeleteMissionResponseDto,
    DriveCreate,
} from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { redis } from '@kleinkram/backend-common/consts';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    activateVersion,
    findFileOfVersion,
    isPendingReplacement,
    saveActiveVersion,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    findFilesMissingRecordingTimes,
    RECORDING_TIMES_BACKFILL_JOB,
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
    UserRole,
} from '@kleinkram/shared';
import { getGoogleDriveInfo } from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
    OnModuleInit,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import Queue from 'bull';
import * as fs from 'node:fs';
import { Gauge } from 'prom-client';
import {
    FindOptionsWhere,
    In,
    IsNull,
    MoreThan,
    Not,
    Repository,
} from 'typeorm';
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

const UPLOAD_MISSING_MESSAGE = 'File not found in storage. Upload it again.';

@Injectable()
export class QueueService implements OnModuleInit {
    private fileQueue!: Queue.Queue;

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
        this.fileQueue = new Queue('file-queue', { redis });
        logger.debug('File Queue initialized');
    }

    async importFromDrive(
        driveCreate: DriveCreate,
        user: UserEntity,
    ): Promise<void> {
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

        await this.fileQueue
            .add('processDriveFile', { queueUuid: queueEntry.uuid })
            .catch((error: unknown) => logger.error(error));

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
                await this.fileQueue.add('extractHashFromS3', {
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
                await this.fileQueue.add(
                    RECORDING_TIMES_BACKFILL_JOB,
                    { fileUuid: file.uuid },
                    recordingTimesBackfillJobOptions(file.uuid),
                );
            } catch (error: unknown) {
                logger.error(error);
            }
        }

        return { success: true, fileCount: files.length };
    }

    async confirmUpload(
        uuid: string,
        md5: string,
        actor: UserEntity,
        source: FileSource | string = FileSource.WEB_INTERFACE,
    ): Promise<void> {
        // the file as of the version that was uploaded, active or not
        const file = await findFileOfVersion(this.fileRepository.manager, uuid);
        const version = file?.activeVersion;
        if (!version) throw new NotFoundException('Upload not found');

        if (file.state === FileState.CANCELED) {
            throw new ConflictException('Cannot confirm a canceled upload');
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

        const fileInfo = await this.dataStorage
            .getFileInfo(file.storageUuid)
            .catch((error: unknown): void => {
                logger.error(
                    `Error in getFileInfo for ${file.uuid}: ${error instanceof Error ? error.message : String(error)}`,
                    error,
                );
                throw new ConflictException(UPLOAD_MISSING_MESSAGE);
            });

        // the object never arrived: the client has to upload it again, so
        // this is a conflict with the file's state, not a server error
        if (!fileInfo) {
            logger.warn(
                `Upload confirmed for ${file.uuid}, but no object found`,
            );
            throw new ConflictException(UPLOAD_MISSING_MESSAGE);
        }

        if (file.state === FileState.UPLOADING) file.state = FileState.OK;
        file.size = fileInfo.size;
        file.hash = md5;
        await this.fileRepository.manager.transaction(async (manager) => {
            await saveActiveVersion(manager, file);
            await activateVersion(manager, version);
        });

        job.state = QueueState.AWAITING_PROCESSING;
        await this.queueRepository.save(job);

        await this.fileQueue.add('processS3File', {
            queueUuid: job.uuid,
            md5,
        });

        logger.debug(`Confirmed upload for ${uuid}, job ${job.uuid} queued.`);

        const versionNumber = version.versionNumber;

        await this.auditService.log(
            FileEventType.UPLOAD_COMPLETED,
            {
                fileUuid: file.uuid,
                filename: file.filename,
                ...(job.mission?.uuid ? { missionUuid: job.mission.uuid } : {}),
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                ...(actor ? { actor } : {}),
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
                    details: {
                        source,
                        versionNumber,
                        versionUuid: version.uuid,
                        size: file.size,
                    },
                },
                true,
            );
        }

        await this.triggerService.addFileEvent(file.uuid, TriggerEvent.UPLOAD);
    }

    async active(
        startDate: Date,
        stateFilter: string,
        userUUID: string,
        skip: number,
        take: number,
    ): Promise<IngestionJobEntity[]> {
        // @ts-ignore
        const user = await this.userService.findOneByUUID(userUUID);
        const where: FindOptionsWhere<IngestionJobEntity> = {
            updatedAt: MoreThan(startDate),
        };

        const states = parseQueueStateFilter(stateFilter);

        if (user.role === UserRole.ADMIN) {
            if (states) where.state = In(states);
            return await this.queueRepository.find({
                where,
                relations: {
                    mission: {
                        project: true,
                    },

                    creator: true,
                },
                skip,
                take,
                order: { createdAt: 'DESC' },
            });
        }

        const query = addAccessConstraints(
            this.queueRepository
                .createQueryBuilder('ingestion_job')
                .leftJoinAndSelect('ingestion_job.mission', 'mission')
                .leftJoinAndSelect('mission.project', 'project')
                .leftJoinAndSelect('ingestion_job.creator', 'creator')
                .where('ingestion_job.updatedAt > :startDate', { startDate }),
            userUUID,
        )
            .skip(skip)
            .take(take)
            .orderBy('ingestion_job.createdAt', 'DESC');

        if (states) {
            query.andWhere('ingestion_job.state IN (:...states)', { states });
        }
        return (await query.getMany()) as IngestionJobEntity[];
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
        const jobToRemove = waitingJobs.find(
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            (job) => job.data.queueUuid === queueUUID,
        );
        if (jobToRemove) await jobToRemove.remove();

        await this.queueRepository.remove(queue);

        const file = await findFileOfVersion(
            this.fileRepository.manager,
            queue.identifier,
        );

        if (file?.activeVersion && file.mission?.uuid === missionUUID) {
            await this.deleteVersion(file, file.activeVersion);
        }
        return { success: true };
    }

    /**
     * Deletes the object of a version. With older versions left, the file
     * goes back to the newest one of them; the file itself is only removed
     * with its last version.
     */
    private async deleteVersion(
        file: FileEntity,
        version: FileVersionEntity,
    ): Promise<void> {
        await this.dataStorage.deleteFile(version.uuid).catch(logger.log);

        await this.fileRepository.manager.transaction(async (manager) => {
            const others = await manager.find(FileVersionEntity, {
                where: { fileUuid: file.uuid, uuid: Not(version.uuid) },
                order: { versionNumber: 'DESC' },
            });
            const replacement = others.find(
                (other) => !isPendingReplacement(other),
            );
            if (!replacement) {
                await manager.delete(FileEntity, { uuid: file.uuid });
                return;
            }
            await manager.update(
                FileEntity,
                { uuid: file.uuid, activeVersionUuid: version.uuid },
                { activeVersionUuid: replacement.uuid },
            );
            await manager.softDelete(FileVersionEntity, { uuid: version.uuid });
        });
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
        const jobToRemove = waitingJobs.find(
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            (job) => job.data.queueUuid === queueUUID,
        );
        if (jobToRemove) await jobToRemove.remove();

        queue.state = QueueState.CANCELED;
        await this.queueRepository.save(queue);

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
        const jobToStop = activeJobs.find(
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            (job) => job.data.queueUuid === queueUUID,
        );

        if (jobToStop) {
            // This moves the job to failed
            await jobToStop.moveToFailed({ message: 'Stopped by user' });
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
        const jobsCount = await this.fileQueue.getJobCounts();
        const label = { queue: 'fileQueue' };

        this.pendingJobs.set(label, jobsCount.waiting + jobsCount.delayed);
        this.activeJobs.set(label, jobsCount.active);
        this.completedJobs.set(label, jobsCount.completed);
        this.failedJobs.set(label, jobsCount.failed);
    }
}

export default QueueService;
