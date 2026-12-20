import { isAdmin, keyScopeAllowsMission } from '@/endpoints/auth/key-scope';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { creatorRights } from '@/services/file-guard.service';
import { TriggerService } from '@/services/trigger.service';
import { TemporaryFileAccessesDto, UpdateFile } from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { redis } from '@kleinkram/backend-common/consts';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { ApiKeyEntity } from '@kleinkram/backend-common/entities/auth/api-key.entity';
import { CategoryEntity } from '@kleinkram/backend-common/entities/category/category.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    buildFile,
    findFileOfVersion,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    cancelVersion,
    copyAttachmentIndex,
    copyTopic,
    lockFile,
    reserveVersion,
    schedulePurgeOfFiles,
    setKeepForever,
    VersionConflictError,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@kleinkram/backend-common/entities/file/ingestion-job.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';
import {
    findNewestUpload,
    resolveUploadedVersionUuid,
    uploadsToVersionKey,
} from '@kleinkram/backend-common/entities/file/upload.helpers';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import env from '@kleinkram/backend-common/environment';
import { ActionDispatcherService } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import {
    StorageCredentials,
    StoragePort,
} from '@kleinkram/backend-common/modules/storage/types';
import {
    FILE_COPY_QUEUE,
    FileCopyJob,
    fileCopyJobId,
    fileCopyJobOptions,
} from '@kleinkram/backend-common/services/file-copy';
import {
    lockMissionsOfFiles,
    recomputeMissionRecordingRange,
    recomputeRecordingRangeOfFiles,
} from '@kleinkram/backend-common/services/mission-recording-range';
import { MissionAccessViewEntity } from '@kleinkram/backend-common/viewEntities/mission-access-view.entity';
import { ProjectAccessViewEntity } from '@kleinkram/backend-common/viewEntities/project-access-view.entity';
import {
    AccessGroupRights,
    ActionTriggerSource,
    FILE_TYPE_EXTENSIONS,
    FileEventType,
    FileOrigin,
    FileState,
    FileType,
    RECOVER_MCAP_TEMPLATE_NAME,
    RECOVER_MCAP_TEMPLATE_UUID,
    TriggerEvent,
} from '@kleinkram/shared';
import {
    getFileNameValidationError,
    splitFileName,
} from '@kleinkram/validation';
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    OnModuleInit,
    UnsupportedMediaTypeException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import Queue from 'bull';
import { Counter } from 'prom-client';
import {
    DataSource,
    EntityManager,
    In,
    IsNull,
    MoreThan,
    MoreThanOrEqual,
    QueryFailedError,
    Repository,
} from 'typeorm';
import logger from '../logger';
import { clearReadmeMarks } from './mission-readme-mark';
import { updateStorageTags } from './storage-tags';

const FILE_EXTENSION_TO_FILE_TYPE_MAP: ReadonlyMap<string, FileType> = new Map(
    Object.entries(FILE_TYPE_EXTENSIONS).flatMap(([type, extensions]) =>
        extensions.map((extension) => [extension, type as FileType] as const),
    ),
);

/**
 * While Redis is away, adding a job waits for it, for minutes or longer. The
 * caller waits for the ids of the copies, so give up earlier.
 */
const QUEUE_COPY_TIMEOUT_MS = 10_000;

const withTimeout = async <T>(
    promise: Promise<T>,
    timeoutMs: number,
): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            reject(new Error(`no answer within ${timeoutMs.toString()} ms`));
        }, timeoutMs);
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
};

@Injectable()
export class FileLifecycleService implements OnModuleInit {
    private fileCleanupQueue!: Queue.Queue;
    private fileCopyQueue!: Queue.Queue<FileCopyJob>;

    constructor(
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(CategoryEntity)
        private categoryRepository: Repository<CategoryEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: StoragePort,
        private readonly dataSource: DataSource,
        private readonly auditService: FileAuditService,
        private readonly triggerService: TriggerService,
        private readonly missionGuardService: MissionGuardService,
        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,
        private readonly actionDispatcher: ActionDispatcherService,
        @InjectMetric('backend_storage_check_skipped_total')
        private readonly storageCheckSkipped: Counter,
    ) {}

    onModuleInit(): void {
        this.fileCleanupQueue = new Queue('file-cleanup', {
            redis,
        });
        this.fileCopyQueue = new Queue<FileCopyJob>(FILE_COPY_QUEUE, {
            redis,
        });
    }

    async update(
        uuid: string,
        file: UpdateFile,
        actor?: UserEntity,
        action?: ActionEntity,
        apiKey?: ApiKeyEntity,
    ): Promise<FileEntity | null> {
        logger.debug(`Updating file with uuid: ${uuid}`);

        const databaseFile = await this.fileRepository.findOneOrFail({
            where: { uuid },
            relations: { mission: { project: true } },
        });

        if (!databaseFile.mission) throw new Error('Mission not found!');
        if (!databaseFile.mission.project)
            throw new Error('Project not found!');

        const oldFilename = databaseFile.filename;
        const isRenamed = file.filename !== oldFilename;

        // names from before the naming rules are kept until they are changed
        if (isRenamed) {
            const nameError = getFileNameValidationError(file.filename);
            if (nameError) throw new BadRequestException(nameError);
        }

        // validate file ending
        const validExtensions = [...FILE_EXTENSION_TO_FILE_TYPE_MAP.entries()]
            .filter(([, type]) => type === databaseFile.type)
            .map(([extension]) => extension);

        if (
            !validExtensions.some((extension) =>
                file.filename.endsWith(extension),
            )
        ) {
            throw new BadRequestException(
                `File ending must be one of: ${validExtensions.join(', ')}`,
            );
        }

        databaseFile.filename = file.filename;

        // Handle Mission Move via Update
        let oldMissionUuid: string | undefined;
        if (
            file.missionUuid &&
            file.missionUuid !== databaseFile.mission.uuid
        ) {
            // An API key is scoped to a single mission and the guard of this
            // route only ever validates the key against the file it addresses.
            // Authorizing the target mission through the rights of the key
            // owner would let a key move files out of its own scope, so keys
            // may not move files at all (as for `PATCH /files`).
            if (apiKey) {
                throw new ForbiddenException(
                    'API keys cannot move files between missions',
                );
            }

            // The route guard only asks for Write on the file. A move takes the
            // file out of its mission and creates it in the target, so it needs
            // the rights of `PATCH /files`: Delete on the source, whoever
            // created the file, and Create on the target.
            if (
                !actor ||
                !(await this.missionGuardService.canAccessMission(
                    actor,
                    databaseFile.mission.uuid,
                    AccessGroupRights.DELETE,
                ))
            ) {
                throw new ForbiddenException(
                    'You do not have permission to move files out of this mission',
                );
            }
            if (
                !(await this.missionGuardService.canAccessMission(
                    actor,
                    file.missionUuid,
                    AccessGroupRights.CREATE,
                ))
            ) {
                throw new ForbiddenException(
                    'You do not have permission to move files into the target mission',
                );
            }

            oldMissionUuid = databaseFile.mission.uuid;
            const newMission = await this.missionRepository.findOneOrFail({
                where: { uuid: file.missionUuid },
                relations: {
                    project: true,
                },
            });
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (newMission) databaseFile.mission = newMission;
        }

        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (file.categories) {
            databaseFile.categories = await this.categoryRepository.find({
                where: { uuid: In(file.categories) },
            });
        }

        const { mission, categories } = databaseFile;
        await this.dataSource
            .transaction(async (manager) => {
                const currentMissions = await lockMissionsOfFiles(manager, [
                    uuid,
                ]);
                // Only what was edited. Saving the whole file would also write
                // back what it was loaded with.
                await manager.update(
                    FileEntity,
                    { uuid },
                    {
                        filename: file.filename,
                        mission: { uuid: mission.uuid },
                    },
                );
                if (oldMissionUuid !== undefined) {
                    // Locks both missions in uuid order, which the mark is
                    // then cleared under; see `moveFiles`.
                    await recomputeMissionRecordingRange(manager, [
                        ...currentMissions,
                        oldMissionUuid,
                        mission.uuid,
                    ]);
                    await clearReadmeMarks(manager, [uuid]);
                }
                if (categories) {
                    const relation = manager
                        .createQueryBuilder()
                        .relation(FileEntity, 'categories')
                        .of(uuid);
                    const before = await relation.loadMany<CategoryEntity>();
                    await relation.addAndRemove(
                        categories
                            .filter(
                                (category) =>
                                    !before.some(
                                        (b) => b.uuid === category.uuid,
                                    ),
                            )
                            .map((category) => category.uuid),
                        before
                            .filter(
                                (b) =>
                                    !categories.some(
                                        (category) => category.uuid === b.uuid,
                                    ),
                            )
                            .map((b) => b.uuid),
                    );
                }
            })
            .catch((error: unknown) => {
                // a file of the same name already exists in the mission
                throw this.toConflictOnDuplicateName(
                    error,
                    databaseFile.mission,
                );
            });

        // Log Rename Event
        if (isRenamed) {
            await this.auditService.log(
                FileEventType.RENAMED,
                {
                    fileUuid: databaseFile.uuid,
                    filename: databaseFile.filename,
                    missionUuid: databaseFile.mission.uuid,
                    ...(actor ? { actor } : {}),
                    ...(action ? { action } : {}),
                    details: { oldFilename, newFilename: file.filename },
                },
                true,
            );
            await this.triggerService.addFileEvent(
                databaseFile.uuid,
                TriggerEvent.RENAME,
            );
        }

        // Log Move Event (if done via update)
        if (oldMissionUuid) {
            await this.auditService.log(
                FileEventType.MOVED,
                {
                    fileUuid: databaseFile.uuid,
                    filename: databaseFile.filename,
                    missionUuid: databaseFile.mission.uuid,
                    ...(actor ? { actor } : {}),
                    details: {
                        fromMission: oldMissionUuid,
                        toMission: file.missionUuid,
                    },
                },
                true,
            );
            await this.triggerService.addFileEvent(
                databaseFile.uuid,
                TriggerEvent.MOVE,
            );
        }

        // the update is saved: tags are best effort from here on
        await updateStorageTags(this.dataStorage, databaseFile, {
            // @ts-expect-error
            projectUuid: databaseFile.mission.project.uuid,
            missionUuid: databaseFile.mission.uuid,
            filename: databaseFile.filename,
        });
        return this.fileRepository.findOne({
            where: { uuid },
            relations: {
                mission: {
                    project: true,
                },
            },
        });
    }

    /**
     * Loads and validates the files and the target mission of a move or copy.
     *
     * Every file must exist. `renames` may give a file a new name in the
     * target mission; the extension must stay the same. No resulting name may
     * clash with a file of the target mission or with another file of the
     * request. Nothing is changed here: a failed check throws before any file
     * is touched.
     */
    private async prepareTransfer(
        fileUUIDs: string[],
        missionUUID: string,
        renames: Record<string, string>,
        { skipFilesInTarget }: { skipFilesInTarget: boolean },
    ): Promise<{
        targetMission: MissionEntity;
        files: FileEntity[];
        targetNames: Map<string, string>;
    }> {
        const uniqueFileUuids = [...new Set(fileUUIDs)];

        const targetMission = await this.missionRepository.findOne({
            where: { uuid: missionUUID },
            relations: { project: true },
        });
        if (!targetMission) {
            throw new NotFoundException('Target mission not found');
        }

        const unknownRenames = Object.keys(renames).filter(
            (uuid) => !uniqueFileUuids.includes(uuid),
        );
        if (unknownRenames.length > 0) {
            throw new BadRequestException(
                `Renames name files that are not part of the request: ${unknownRenames.join(', ')}`,
            );
        }

        const loaded = await this.fileRepository.find({
            where: { uuid: In(uniqueFileUuids) },
            relations: { mission: true },
        });
        if (loaded.length !== uniqueFileUuids.length) {
            const found = new Set(loaded.map((file) => file.uuid));
            const missing = uniqueFileUuids.filter((uuid) => !found.has(uuid));
            throw new NotFoundException(
                `Files not found: ${missing.join(', ')}`,
            );
        }
        // keep the order of the request
        const byUuid = new Map(loaded.map((file) => [file.uuid, file]));
        const files = uniqueFileUuids
            .map((uuid) => {
                const file = byUuid.get(uuid);
                // never skip a file silently: the request would report success
                if (!file) {
                    throw new NotFoundException(`Files not found: ${uuid}`);
                }
                return file;
            })
            .filter(
                (file) =>
                    !skipFilesInTarget || file.mission?.uuid !== missionUUID,
            );

        const renameByUuid = new Map(Object.entries(renames));
        const targetNames = new Map<string, string>();
        for (const file of files) {
            const newName = renameByUuid.get(file.uuid);
            if (newName === undefined || newName === file.filename) {
                targetNames.set(file.uuid, file.filename);
                continue;
            }
            const nameError = getFileNameValidationError(newName);
            if (nameError) {
                throw new BadRequestException(`"${newName}": ${nameError}`);
            }
            if (
                splitFileName(newName).extension.toLowerCase() !==
                splitFileName(file.filename).extension.toLowerCase()
            ) {
                throw new BadRequestException(
                    `"${newName}" must keep the extension of "${file.filename}"`,
                );
            }
            targetNames.set(file.uuid, newName);
        }

        const names = [...targetNames.values()];
        const duplicatesInRequest = names.filter(
            (name, index) => names.indexOf(name) !== index,
        );
        const existingInTarget = await this.findExistingFilenames(
            missionUUID,
            names,
        );
        // A file that keeps its name in its own mission does not clash with
        // itself (copy into the source mission needs a rename anyway).
        const conflicts = [
            ...new Set([...duplicatesInRequest, ...existingInTarget]),
        ];
        conflicts.sort();
        if (conflicts.length > 0) {
            throw new ConflictException(
                `Mission "${targetMission.name}" already contains a file ` +
                    `named ${conflicts.join(', ')}. Rename or skip the ` +
                    'conflicting files. No file was changed.',
            );
        }

        return { targetMission, files, targetNames };
    }

    /**
     * Returns the subset of `filenames` that exist in the mission.
     */
    async findExistingFilenames(
        missionUUID: string,
        filenames: string[],
    ): Promise<string[]> {
        if (filenames.length === 0) return [];
        const existing = await this.fileRepository.find({
            select: { uuid: true, filename: true },
            where: {
                mission: { uuid: missionUUID },
                filename: In([...new Set(filenames)]),
            },
        });
        return [...new Set(existing.map((file) => file.filename))];
    }

    /**
     * Moves files into another mission, which may belong to another project.
     *
     * The move is all-or-nothing, see `prepareTransfer` for the checks.
     * Files that already live in the target mission stay where they are.
     */
    async moveFiles(
        fileUUIDs: string[],
        missionUUID: string,
        actor?: UserEntity,
        action?: ActionEntity,
        renames: Record<string, string> = {},
    ): Promise<void> {
        const { targetMission, files, targetNames } =
            await this.prepareTransfer(fileUUIDs, missionUUID, renames, {
                skipFilesInTarget: true,
            });
        if (files.length === 0) return;

        const previous = new Map(
            files.map((file) => [
                file.uuid,
                { missionUuid: file.mission?.uuid, filename: file.filename },
            ]),
        );

        try {
            await this.dataSource.transaction(async (manager) => {
                const currentMissions = await lockMissionsOfFiles(
                    manager,
                    files.map((file) => file.uuid),
                );
                for (const file of files) {
                    file.mission = targetMission;
                    file.filename = targetNames.get(file.uuid) ?? file.filename;
                }
                for (const { uuid, filename } of files) {
                    // not the whole file, see `update`
                    await manager.update(
                        FileEntity,
                        { uuid },
                        { filename, mission: { uuid: targetMission.uuid } },
                    );
                }
                // Locks the source and target missions in uuid order. The marks
                // are cleared after it, under those locks, so that two moves
                // in opposite directions take the missions in the same order.
                await recomputeMissionRecordingRange(manager, [
                    targetMission.uuid,
                    ...currentMissions,
                    ...[...previous.values()].map(
                        (before) => before.missionUuid,
                    ),
                ]);
                await clearReadmeMarks(
                    manager,
                    files.map((file) => file.uuid),
                );
            });
        } catch (error: unknown) {
            throw this.toConflictOnDuplicateName(error, targetMission);
        }

        // The files are moved. Audit events, triggers and storage tags are
        // follow-up work: a failure there must not report the move as failed.
        await Promise.all(
            files.map(async (file) => {
                const before = previous.get(file.uuid);
                try {
                    await this.auditService.log(
                        FileEventType.MOVED,
                        {
                            fileUuid: file.uuid,
                            filename: file.filename,
                            missionUuid: missionUUID,
                            ...(actor ? { actor } : {}),
                            ...(action ? { action } : {}),
                            details: {
                                fromMission: before?.missionUuid,
                                toMission: missionUUID,
                            },
                        },
                        true,
                    );
                    await this.triggerService.addFileEvent(
                        file.uuid,
                        TriggerEvent.MOVE,
                    );
                    if (before && before.filename !== file.filename) {
                        await this.auditService.log(
                            FileEventType.RENAMED,
                            {
                                fileUuid: file.uuid,
                                filename: file.filename,
                                missionUuid: missionUUID,
                                ...(actor ? { actor } : {}),
                                ...(action ? { action } : {}),
                                details: {
                                    oldFilename: before.filename,
                                    newFilename: file.filename,
                                },
                            },
                            true,
                        );
                        await this.triggerService.addFileEvent(
                            file.uuid,
                            TriggerEvent.RENAME,
                        );
                    }
                    await this.dataStorage.addTags(file.storageUuid, {
                        filename: file.filename,
                        missionUuid: missionUUID,
                        projectUuid: targetMission.project?.uuid ?? '',
                    });
                } catch (error) {
                    logger.error(
                        `Moved file ${file.uuid}, but updating its events or ` +
                            `storage tags failed: ${String(error)}`,
                    );
                }
            }),
        );
    }

    /**
     * Copies files into another mission, which may belong to another project.
     * The originals stay where they are. The data is copied inside the storage
     * bucket; nothing is downloaded.
     *
     * Returns as soon as the copies are created: they are `UPLOADING` until
     * the queue consumer copied their data and then `OK`, or `ERROR`.
     *
     * A copy is a file of its own with a single version, the active version of
     * its original. It keeps the name (or the name from `renames`), the dates,
     * the hash and the topics. Categories belong to a project and are
     * only kept when the copy stays in the same project.
     */
    async copyFiles(
        fileUUIDs: string[],
        missionUUID: string,
        actor: UserEntity,
        renames: Record<string, string> = {},
    ): Promise<string[]> {
        const { targetMission, files, targetNames } =
            await this.prepareTransfer(fileUUIDs, missionUUID, renames, {
                skipFilesInTarget: false,
            });

        const notReady = files.filter((file) => file.state !== FileState.OK);
        if (notReady.length > 0) {
            throw new ConflictException(
                `Only files in state OK can be copied: ${notReady
                    .map((file) => `${file.filename} (${file.state})`)
                    .join(', ')}`,
            );
        }

        const sources = await this.fileRepository.find({
            where: { uuid: In(files.map((file) => file.uuid)) },
            relations: {
                activeVersion: { topics: true },
                categories: true,
                mission: { project: true },
            },
        });
        const sourceByUuid = new Map(sources.map((file) => [file.uuid, file]));

        let copies: FileEntity[];
        try {
            copies = await this.dataSource.transaction(async (manager) => {
                const created: FileEntity[] = [];
                for (const file of files) {
                    const source = sourceByUuid.get(file.uuid) ?? file;
                    const sameProject =
                        source.mission?.project?.uuid !== undefined &&
                        source.mission.project.uuid ===
                            targetMission.project?.uuid;

                    const copy = buildFile({
                        filename: targetNames.get(file.uuid) ?? file.filename,
                        mission: targetMission,
                        creator: actor,
                        date: source.date,
                        recordingStartDate: source.recordingStartDate ?? null,
                        recordingEndDate: source.recordingEndDate ?? null,
                        recordingDurationSeconds:
                            source.recordingDurationSeconds ?? null,
                        recordingTimesCheckedAt:
                            source.recordingTimesCheckedAt ?? null,
                        topicStatsVersion: source.topicStatsVersion,
                        attachmentIndexVersion: source.attachmentIndexVersion,
                        attachmentIndexFailures: source.attachmentIndexFailures,
                        unindexedAttachmentCount:
                            source.unindexedAttachmentCount ?? null,
                        size: source.size,
                        type: source.type,
                        // OK only once the queue consumer copied the data
                        state: FileState.UPLOADING,
                        ...(source.hash ? { hash: source.hash } : {}),
                        ...(source.origin ? { origin: source.origin } : {}),
                        categories: sameProject ? source.categories : [],
                    });
                    // so that a lost job can be queued again, and the source
                    // object is not removed before it is copied
                    const copyVersion = copy.activeVersion;
                    if (!copyVersion)
                        throw new Error('The copy has no version');
                    copyVersion.copySourceVersionUuid = source.storageUuid;
                    const saved = await insertFile(manager, copy);
                    if (source.topics && source.topics.length > 0) {
                        await manager.save(
                            TopicEntity,
                            source.topics.map((topic) =>
                                copyTopic(manager, topic, saved.storageUuid),
                            ),
                        );
                    }
                    await copyAttachmentIndex(
                        manager,
                        source.storageUuid,
                        saved.storageUuid,
                    );
                    created.push(saved);
                }
                await recomputeMissionRecordingRange(manager, [
                    targetMission.uuid,
                ]);
                return created;
            });
        } catch (error: unknown) {
            throw this.toConflictOnDuplicateName(error, targetMission);
        }

        await this.queueCopies(
            copies.map((copy, index) => {
                const { uuid, mission, storageUuid } = files[index];
                // the version the copy was described from, which may not be
                // the current one anymore when the data is copied
                const source = sourceByUuid.get(uuid);
                return {
                    copyUuid: copy.uuid,
                    sourceUuid: uuid,
                    sourceVersionUuid: source?.storageUuid ?? storageUuid,
                    ...(mission ? { sourceMissionUuid: mission.uuid } : {}),
                    actorUuid: actor.uuid,
                };
            }),
        );
        return copies.map((copy) => copy.uuid);
    }

    /**
     * Hands the copies to the queue consumer, which copies the data. A copy
     * that cannot be queued is marked as ERROR, so it is visible in the target
     * mission instead of waiting for a job that never runs. Should a job be
     * queued late nevertheless, it leaves a copy that is not `UPLOADING` alone.
     */
    private async queueCopies(jobs: FileCopyJob[]): Promise<void> {
        const results = await Promise.allSettled(
            jobs.map((job) =>
                withTimeout(
                    this.fileCopyQueue.add(
                        job,
                        fileCopyJobOptions(job.copyUuid),
                    ),
                    QUEUE_COPY_TIMEOUT_MS,
                ),
            ),
        );
        const notQueued: string[] = [];
        for (const [index, result] of results.entries()) {
            if (result.status === 'fulfilled') continue;
            const { copyUuid, sourceUuid } = jobs[index];
            notQueued.push(copyUuid);
            logger.error(
                `Queueing the copy of file ${sourceUuid} to ${copyUuid} failed: ${String(result.reason)}`,
            );
        }
        if (notQueued.length === 0) return;

        // The copies exist and the caller needs their ids, so a failure here
        // must not fail the request. The sweep of lost copies finds copies
        // without a job later.
        await this.fileRepository.manager
            .update(
                FileVersionEntity,
                {
                    // a copy has a single version, with the uuid of the file
                    uuid: In(notQueued),
                    state: FileState.UPLOADING,
                    deletedAt: IsNull(),
                },
                {
                    state: FileState.ERROR,
                    copySourceVersionUuid: null,
                    stateComment:
                        'The copy could not be queued. Delete it and copy the file again.',
                },
            )
            .catch((error: unknown) => {
                logger.error(
                    `Marking copies that were not queued failed: ${String(error)}`,
                );
            });
    }

    /**
     * A unique-name violation means a file with the same name was added to the
     * target mission after `prepareTransfer` checked it.
     */
    private toConflictOnDuplicateName(
        error: unknown,
        targetMission: MissionEntity | undefined,
    ): unknown {
        if (
            error instanceof QueryFailedError &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            error.driverError.code === '23505'
        ) {
            return new ConflictException(
                `Mission "${targetMission?.name ?? ''}" already contains a ` +
                    'file with the same name. No file was changed.',
            );
        }
        return error;
    }

    async deleteFile(
        uuid: string,
        actor?: UserEntity,
        action?: ActionEntity,
    ): Promise<void> {
        if (!uuid) throw new BadRequestException('UUID is required');

        logger.debug(`Deleting file with uuid: ${uuid}`);

        const file = await this.fileRepository.findOne({
            where: { uuid },
            relations: {
                mission: true,
            },
        });

        if (file) {
            await this.auditService.log(
                FileEventType.DELETED,
                {
                    fileUuid: uuid,
                    filename: file.filename,
                    missionUuid: file.mission?.uuid ?? '',
                    ...(actor ? { actor } : {}),
                    ...(action ? { action } : {}),
                    details: { snapshot: 'File deleted' },
                },
                true,
            );
        }

        await this.fileRepository.manager.transaction(
            async (transactionalEntityManager) => {
                // [Existing Deletion Logic]
                const fileToDelete =
                    await transactionalEntityManager.findOneOrFail(FileEntity, {
                        where: { uuid },
                    });
                await transactionalEntityManager.softDelete(FileEntity, {
                    uuid: fileToDelete.uuid,
                });
                await clearReadmeMarks(transactionalEntityManager, [
                    fileToDelete.uuid,
                ]);
                await schedulePurgeOfFiles(transactionalEntityManager, [
                    fileToDelete.uuid,
                ]);
                await recomputeRecordingRangeOfFiles(
                    transactionalEntityManager,
                    [fileToDelete.uuid],
                );
            },
        );

        logger.debug(`File with uuid ${uuid} deleted`);
    }

    /**
     * Starts the `recover-mcap` system action on a corrupted MCAP file. The
     * action uploads what it could rebuild as a new version of the file; the
     * corrupted version stays in the file's history.
     */
    async recoverMcap(uuid: string, user: UserEntity): Promise<string> {
        const file = await this.fileRepository.findOneOrFail({
            where: { uuid },
            relations: { mission: true },
        });

        if (!file.mission) {
            throw new BadRequestException(
                'File is not associated with a mission',
            );
        }

        if (file.type !== FileType.MCAP) {
            throw new BadRequestException(
                'Recovery is only supported for MCAP files',
            );
        }

        if (
            file.state !== FileState.CORRUPTED &&
            file.state !== FileState.ERROR
        ) {
            throw new BadRequestException(
                `Only corrupted files can be recovered, this one is ${file.state}`,
            );
        }

        // Seeded by a migration. Only the platform-owned row qualifies, not a
        // same-named template a user made.
        const template = await this.actionTemplateRepository.findOne({
            where: { uuid: RECOVER_MCAP_TEMPLATE_UUID, isArchived: false },
        });
        if (!template) {
            throw new BadRequestException(
                `This deployment has no \`${RECOVER_MCAP_TEMPLATE_NAME}\` action template. Ask an administrator to install it.`,
            );
        }

        await this.keepCorruptedVersion(file);

        const actionUUID = await this.actionDispatcher.dispatch(
            template.uuid,
            file.mission,
            user,
            ActionTriggerSource.MANUAL,
            undefined,
            { fileUuid: file.uuid },
        );

        const action = await this.dataSource
            .getRepository(ActionEntity)
            .findOneBy({ uuid: actionUUID });

        await this.auditService.log(
            FileEventType.RECOVERY_TRIGGERED,
            {
                fileUuid: file.uuid,
                filename: file.filename,
                missionUuid: file.mission.uuid,
                actor: user,
                ...(action ? { action } : {}),
                details: {
                    triggeredBy: ActionTriggerSource.MANUAL,
                    actionUuid: actionUUID,
                    templateName: template.name,
                },
            },
            true,
        );

        return actionUUID;
    }

    /**
     * The recovery uploads its result as a new version. Raw recordings are
     * never deleted automatically, so the corrupted version is kept forever
     * instead of expiring with the version retention. This happens before
     * the dispatch: if it fails, the recovery does not start.
     */
    private async keepCorruptedVersion(file: FileEntity): Promise<void> {
        if (!file.activeVersion) return;
        try {
            await setKeepForever(
                this.dataSource.manager,
                file.activeVersion,
                true,
            );
        } catch (error) {
            if (error instanceof VersionConflictError) {
                throw new ConflictException(error.message);
            }
            throw error;
        }
    }

    async isUploading(userUUID: string): Promise<boolean> {
        return this.fileRepository
            .findOne({
                where: {
                    versions: {
                        state: FileState.UPLOADING,
                        createdAt: MoreThan(
                            new Date(Date.now() - 12 * 60 * 60 * 1000),
                        ),
                    },
                    creator: { uuid: userUUID },
                },
            })
            .then((r) => !!r);
    }

    /** Reuses the first version of a file whose upload was canceled. */
    private async retryFirstVersion(
        manager: EntityManager,
        file: FileEntity,
        user: UserEntity,
    ): Promise<FileVersionEntity> {
        await lockFile(manager, file.uuid);
        const { affected } = await manager.update(
            FileVersionEntity,
            { uuid: file.storageUuid, state: FileState.CANCELED },
            {
                state: FileState.UPLOADING,
                stateComment: null,
                date: new Date(),
                size: 0,
                hash: '',
                origin: FileOrigin.UPLOAD,
                author: { uuid: user.uuid },
            },
        );
        if (affected !== 1 || !file.activeVersion) {
            throw new VersionConflictError(
                'An upload for this file is already in progress',
            );
        }
        // The canceled upload left no content, so whoever uploads it now
        // creates the file.
        await manager.update(
            FileEntity,
            { uuid: file.uuid },
            { creator: { uuid: user.uuid } },
        );
        return file.activeVersion;
    }

    private async canReplaceContent(
        file: FileEntity,
        user: UserEntity,
        apiKey?: ApiKeyEntity,
    ): Promise<boolean> {
        const missionUuid = file.mission?.uuid;
        if (missionUuid === undefined) return false;
        if (apiKey) {
            return this.missionGuardService.canKeyAccessMission(
                apiKey,
                missionUuid,
                AccessGroupRights.WRITE,
            );
        }
        return this.missionGuardService.canAccessMission(
            user,
            missionUuid,
            file.creator?.uuid === user.uuid
                ? creatorRights(AccessGroupRights.WRITE)
                : AccessGroupRights.WRITE,
        );
    }

    /**
     * Free space of the data storage, or undefined when the storage has no
     * capacity of its own or cannot tell. The upload check is advisory: the
     * storage refuses writes itself once its disk is full, so without its
     * figures the upload goes ahead. A capacity of zero is a storage that
     * reports no figures, not a full one.
     */
    private async freeStorageBytes(): Promise<number | undefined> {
        let reason: string;
        try {
            const metrics = await this.dataStorage.capacity();
            if (!metrics) return undefined;
            if (metrics.totalBytes > 0) {
                return metrics.totalBytes - metrics.usedBytes;
            }
            reason = 'the storage reports a capacity of 0 bytes';
        } catch (error) {
            reason = String(error);
        }
        this.storageCheckSkipped.inc();
        Logger.warn(
            `Skipping the storage check of an upload: ${reason}`,
            'FileLifecycleService',
        );
        return undefined;
    }

    async getTemporaryAccess(
        filenames: string[],
        missionUUID: string,
        userUUID: string,
        action?: ActionEntity,
        uploadSource = 'Web Interface',
        fileSizes?: number[],
        asNewVersion = false,
        apiKey?: ApiKeyEntity,
    ): Promise<TemporaryFileAccessesDto> {
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                project: true,
            },
        });
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUUID },
        });

        if (fileSizes && fileSizes.length > 0) {
            const freeBytes = await this.freeStorageBytes();
            const totalRequestedSize = fileSizes.reduce(
                (sum, size) => sum + size,
                0,
            );
            if (freeBytes !== undefined && totalRequestedSize > freeBytes) {
                throw new HttpException(
                    'Insufficient storage space on the server',
                    HttpStatus.INSUFFICIENT_STORAGE,
                );
            }
        }

        // Only DB rows are created inside the transaction. Credentials are
        // issued after commit, so a rollback never leaves valid credentials
        // behind and the STS calls don't hold a DB connection.
        const reservedVersions: FileVersionEntity[] = [];
        const toVersionKey = uploadsToVersionKey(this.dataStorage);
        const retriedVersionKeys: string[] = [];
        const entries = await this.dataSource.transaction(async (manager) => {
            // Deduplicate filenames to avoid self-collisions
            const uniqueFilenames = [...new Set(filenames)];
            const credentials: {
                bucket: string | null;
                fileName: string;
                fileUUID: string | null;
                objectKey: string | null;
                accessCredentials: StorageCredentials | null;
                error?: string | null;
            }[] = [];

            const invalidFiles: { filename: string; error: string }[] = [];

            // Check for existing files first to avoid transaction abortion on duplicate key error
            const existingFiles = await manager.find(FileEntity, {
                where: {
                    filename: In(uniqueFilenames),
                    mission: {
                        uuid: missionUUID,
                    },
                },
                relations: { mission: true, creator: true },
            });

            for (const filename of uniqueFilenames) {
                const emptyCredentials: {
                    bucket: string | null;
                    fileName: string;
                    fileUUID: string | null;
                    objectKey: string | null;
                    accessCredentials: StorageCredentials | null;
                    error: string | null;
                    queueUUID?: string;
                } = {
                    bucket: null,
                    fileName: filename,

                    fileUUID: null,
                    objectKey: null,

                    accessCredentials: null,

                    error: null,
                };

                // eslint-disable-next-line @typescript-eslint/naming-convention
                const supported_file_endings = [
                    ...FILE_EXTENSION_TO_FILE_TYPE_MAP.keys(),
                ];

                if (
                    !supported_file_endings.some((ending) =>
                        filename.endsWith(ending),
                    )
                ) {
                    emptyCredentials.error = 'Invalid file ending';
                    credentials.push(emptyCredentials);
                    continue;
                }

                const matchingFileType = supported_file_endings.find((ending) =>
                    filename.endsWith(ending),
                );
                if (matchingFileType === undefined)
                    throw new UnsupportedMediaTypeException();
                const fileType: FileType | undefined =
                    FILE_EXTENSION_TO_FILE_TYPE_MAP.get(matchingFileType);
                if (fileType === undefined)
                    throw new UnsupportedMediaTypeException();

                const existingFile = existingFiles.find(
                    (f) => f.filename === filename,
                );

                // A canceled upload is resumed in place: the same version is
                // reused, so no extra version is piled up by CLI retries.
                const isRetry = existingFile?.state === FileState.CANCELED;
                const wantsNewVersion =
                    asNewVersion && existingFile !== undefined && !isRetry;

                // Adding files takes CREATE, changing what an existing file
                // contains takes the same rights as renaming it.
                if (
                    wantsNewVersion &&
                    !(await this.canReplaceContent(existingFile, user, apiKey))
                ) {
                    throw new ForbiddenException(
                        `You do not have permission to upload a new version of ${filename}`,
                    );
                }

                if (existingFile && !isRetry && !wantsNewVersion) {
                    invalidFiles.push({
                        filename,
                        error: 'File already exists',
                    });
                    continue;
                }

                try {
                    // Use a nested transaction (savepoint) for each file
                    await manager.transaction(async (nestedManager) => {
                        let file: FileEntity;
                        let version: FileVersionEntity;
                        if (wantsNewVersion) {
                            file = existingFile;
                            version = await reserveVersion(
                                nestedManager,
                                existingFile.uuid,
                                {
                                    type: fileType,
                                    author: user,
                                    uploadedByAction: action !== undefined,
                                },
                            );
                        } else if (isRetry) {
                            file = existingFile;
                            version = await this.retryFirstVersion(
                                nestedManager,
                                existingFile,
                                user,
                            );
                        } else {
                            file = await insertFile(
                                nestedManager,
                                buildFile({
                                    filename,
                                    mission,
                                    creator: user,
                                    date: new Date(),
                                    size: 0,
                                    type: fileType,
                                    state: FileState.UPLOADING,
                                    origin: FileOrigin.UPLOAD,
                                }),
                            );
                            // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
                            version = file.activeVersion!;
                        }

                        // The file row of a new upload is not committed
                        // yet, so the event has to be written in its savepoint.
                        await this.auditService.logInTransaction(
                            nestedManager,
                            FileEventType.UPLOAD_STARTED,
                            {
                                fileUuid: file.uuid,
                                filename: file.filename,
                                missionUuid: missionUUID,
                                actor: user,
                                ...(action ? { action } : {}),
                                details: {
                                    origin: FileOrigin.UPLOAD,
                                    source: uploadSource,
                                    versionNumber: version.versionNumber,
                                },
                            },
                            true,
                        );

                        // The uploader only ever gets access to one key,
                        // `objectKey`: the key of this attempt, which the
                        // confirm renames, or the key of the version, which
                        // it can only create. Clients confirm or cancel the
                        // upload with `fileUUID`.
                        const upload = await nestedManager.save(
                            UploadEntity,
                            nestedManager.create(UploadEntity, {
                                file,
                                version,
                            }),
                        );
                        reservedVersions.push(version);
                        if (toVersionKey && isRetry) {
                            retriedVersionKeys.push(version.uuid);
                        }

                        credentials.push({
                            bucket: env.S3_DATA_BUCKET_NAME,
                            fileUUID: upload.uuid,
                            objectKey: toVersionKey
                                ? version.uuid
                                : upload.uuid,
                            fileName: filename,
                            accessCredentials: null,
                        });
                    });
                } catch (error: unknown) {
                    if (
                        error instanceof QueryFailedError &&
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                        error.driverError.code === '23505'
                    ) {
                        invalidFiles.push({
                            filename,
                            error: 'File already exists',
                        });
                    } else if (error instanceof VersionConflictError) {
                        invalidFiles.push({ filename, error: error.message });
                    } else {
                        throw error;
                    }
                }
            }

            if (invalidFiles.length > 0) {
                logger.warn(
                    `getTemporaryAccess: user="${userUUID}" mission="${missionUUID}" ` +
                        `denied upload for ${invalidFiles.length.toString()} already-existing file(s): ` +
                        invalidFiles.map((f) => `"${f.filename}"`).join(', '),
                );
                throw new ConflictException({
                    message: 'Files already exist',
                    errors: invalidFiles,
                });
            }

            return credentials;
        });

        try {
            // an object a canceled attempt left would make the retry's create fail
            for (const key of retriedVersionKeys) {
                await this.dataStorage.deleteFile(key);
            }
            for (const entry of entries) {
                if (entry.objectKey === null) continue;
                entry.accessCredentials =
                    await this.dataStorage.generateTemporaryCredential(
                        entry.objectKey,
                        { createOnly: toVersionKey },
                    );
            }
        } catch (error: unknown) {
            // Mark the reserved files as canceled so a retry can reuse them
            // instead of hitting "File already exists". Only touch rows still
            // UPLOADING: a reused file may have been confirmed meanwhile by a
            // previous uploader holding older credentials.
            for (const version of reservedVersions) {
                await cancelVersion(this.fileRepository.manager, version);
            }
            throw error;
        }

        return {
            // TODO: fix typing
            // @ts-ignore
            data: entries,
            count: entries.length,
            skip: 0,
            take: entries.length,
        };
    }

    async cancelUpload(
        uuids: string[],
        missionUUID: string,
        userUUID: string,
    ): Promise<void> {
        const canCancelUpload = await this.hasMissionRights(
            userUUID,
            missionUUID,
            AccessGroupRights.CREATE,
        );
        if (!canCancelUpload) {
            logger.debug(`User ${userUUID} can't cancel upload`);
            return;
        }
        // the right to upload covers one's own uploads; as with deleting a
        // file, those of others need Delete rights
        const canCancelOthers = await this.hasMissionRights(
            userUUID,
            missionUUID,
            AccessGroupRights.DELETE,
        );

        await Promise.all(
            uuids.map(async (uuid) => {
                const manager = this.fileRepository.manager;
                const versionUuid = await resolveUploadedVersionUuid(
                    manager,
                    uuid,
                );
                const file = await findFileOfVersion(manager, versionUuid);
                const version = file?.activeVersion;
                if (!version || file.mission?.uuid !== missionUUID) return;

                if (
                    !canCancelOthers &&
                    !(await manager.existsBy(FileVersionEntity, {
                        uuid: version.uuid,
                        author: { uuid: userUUID },
                    }))
                ) {
                    throw new ForbiddenException(
                        'Only the uploader or users with Delete rights can cancel this upload',
                    );
                }

                // A copy in progress is not an upload. A canceled file can be
                // reused by a new upload, which the copy would overwrite.
                if (
                    versionUuid === uuid &&
                    version.state === FileState.UPLOADING &&
                    (await this.fileCopyQueue.getJob(fileCopyJobId(uuid)))
                ) {
                    return;
                }

                await this.dataSource.transaction(async (transaction) => {
                    await lockFile(transaction, file.uuid);
                    // an attempt that was retried cannot cancel the retry
                    const newest = await findNewestUpload(
                        transaction,
                        versionUuid,
                    );
                    if (versionUuid !== uuid && newest?.uuid !== uuid) return;
                    await cancelVersion(transaction, version);
                });
            }),
        );
    }

    private async hasMissionRights(
        userUUID: string,
        missionUUID: string,
        rights: AccessGroupRights,
    ): Promise<boolean> {
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: userUUID },
        });
        if (isAdmin(user)) {
            return true;
        }
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUUID },
            relations: {
                project: true,
            },
        });

        if (mission.project === undefined) {
            logger.error(
                `Project of mission ${mission.uuid} is undefined, skipping`,
            );
            return false;
        }
        if (
            !keyScopeAllowsMission(mission.project.uuid, mission.uuid, rights)
        ) {
            return false;
        }

        const canAccessProject = await this.dataSource.manager.exists(
            ProjectAccessViewEntity,
            {
                where: {
                    projectUuid: mission.project.uuid,
                    userUuid: userUUID,
                    rights: MoreThanOrEqual(rights),
                },
            },
        );
        if (canAccessProject) {
            return true;
        }
        return await this.dataSource.manager.exists(MissionAccessViewEntity, {
            where: {
                missionUuid: missionUUID,
                userUuid: userUUID,
                rights: MoreThanOrEqual(rights),
            },
        });
    }

    async deleteMultiple(
        fileUUIDs: string[],
        missionUUID: string,
    ): Promise<void> {
        if (fileUUIDs.length === 0) return;

        const uniqueFilesUuids = [...new Set(fileUUIDs)];

        await this.fileRepository.manager.transaction(
            async (transactionalEntityManager) => {
                const files = await transactionalEntityManager.find(
                    FileEntity,
                    {
                        where: {
                            uuid: In(uniqueFilesUuids),
                            mission: { uuid: missionUUID },
                        },
                    },
                );

                const uniqueDatabaseFilesUuids = [
                    ...new Set(files.map((f) => f.uuid)),
                ];
                if (
                    uniqueDatabaseFilesUuids.length !== uniqueFilesUuids.length
                ) {
                    throw new NotFoundException(
                        'Some files not found, aborting',
                    );
                }

                // Delete potentially running ingestion jobs. Jobs for versions
                // past the first are keyed by the version uuid, so those have
                // to be collected as well.
                const versions = await transactionalEntityManager.find(
                    FileVersionEntity,
                    {
                        where: { fileUuid: In(uniqueDatabaseFilesUuids) },
                        withDeleted: true,
                        select: { uuid: true },
                    },
                );
                const versionUuids = versions.map((version) => version.uuid);

                await transactionalEntityManager.softDelete(
                    IngestionJobEntity,
                    {
                        identifier: In([
                            ...uniqueDatabaseFilesUuids,
                            ...versionUuids,
                        ]),
                    },
                );

                await transactionalEntityManager.softDelete(
                    FileEntity,
                    uniqueDatabaseFilesUuids,
                );
                await clearReadmeMarks(
                    transactionalEntityManager,
                    uniqueDatabaseFilesUuids,
                );
                await schedulePurgeOfFiles(
                    transactionalEntityManager,
                    uniqueDatabaseFilesUuids,
                );
                await recomputeRecordingRangeOfFiles(
                    transactionalEntityManager,
                    uniqueDatabaseFilesUuids,
                );
            },
        );
    }

    async reextractMissingTopics(): Promise<number> {
        const filesToFix = await this.fileRepository
            .createQueryBuilder('file')
            .leftJoin('file.activeVersion', 'activeVersion')
            .leftJoin('activeVersion.topics', 'topic')
            .where('activeVersion.type = :type', { type: FileType.BAG })
            .andWhere('activeVersion.state = :state', { state: FileState.OK })
            .andWhere('topic.uuid IS NULL')
            .select(['file.uuid', 'file.filename'])
            .getMany();

        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        logger.debug(`Found ${filesToFix.length} bag files missing topics.`);

        for (const file of filesToFix) {
            await this.fileCleanupQueue.add('extract-topics-repair', {
                fileUuid: file.uuid,
                filename: file.filename,
            });
        }

        return filesToFix.length;
    }
}
