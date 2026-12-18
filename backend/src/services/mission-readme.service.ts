import { MissionReadmeDto, UpdateMissionReadmeDto } from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    confirmVersion,
    lockFile,
    reserveVersion,
    settleVersion,
    VersionConflictError,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    FileEventType,
    FileOrigin,
    FileSource,
    FileState,
    FileType,
    pickReadme,
    TriggerEvent,
} from '@kleinkram/shared';
import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager, ILike, Repository } from 'typeorm';
import logger from '../logger';
import { isUniqueViolation } from './database-errors';
import { updateStorageTags } from './storage-tags';
import { TriggerService } from './trigger.service';

const NEW_README_FILENAME = 'README.md';

/** The types a file shown as the README can have. */
const README_FILE_TYPES: ReadonlySet<FileType> = new Set([
    FileType.MD,
    FileType.PDF,
]);

const README_CHANGED_MESSAGE =
    'The README was changed by someone else in the meantime';

/**
 * Saves the README of a mission, which is a file of the mission like any
 * other: a change becomes a new version of it, a first README a new file.
 */
@Injectable()
export class MissionReadmeService {
    constructor(
        @InjectRepository(MissionEntity)
        private readonly missionRepository: Repository<MissionEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly dataSource: DataSource,
        private readonly auditService: FileAuditService,
        private readonly triggerService: TriggerService,
    ) {}

    /**
     * Marks a Markdown file or PDF of the mission as its README, or with
     * null, goes back to the file called README.md.
     */
    async setReadmeFile(
        missionUuid: string,
        fileUuid: string | null,
    ): Promise<void> {
        await this.dataSource.transaction(async (manager) => {
            // File before mission, in the order a move locks them. The lock on
            // the file keeps a move from committing in between and leaving
            // the mark on a file of another mission.
            if (
                fileUuid !== null &&
                (await lockFile(manager, fileUuid)) === undefined
            ) {
                throw new NotFoundException('File not found');
            }
            const mission = await manager.findOne(MissionEntity, {
                where: { uuid: missionUuid },
                lock: { mode: 'pessimistic_write' },
                loadEagerRelations: false,
            });
            if (!mission) throw new NotFoundException('Mission not found');
            if (fileUuid !== null) {
                const file = await manager.findOne(FileEntity, {
                    where: { uuid: fileUuid, mission: { uuid: missionUuid } },
                });
                if (!file) {
                    throw new NotFoundException(
                        'The file is not in this mission',
                    );
                }
                if (!README_FILE_TYPES.has(file.type)) {
                    throw new BadRequestException(
                        'Only a Markdown file or a PDF can be the README',
                    );
                }
            }
            await manager.update(
                MissionEntity,
                { uuid: missionUuid },
                { readmeFileUuid: fileUuid },
            );
        });
    }

    async update(
        missionUuid: string,
        { content, baseVersionUuid }: UpdateMissionReadmeDto,
        author: UserEntity,
        action?: ActionEntity,
        source: FileSource = FileSource.WEB_INTERFACE,
    ): Promise<MissionReadmeDto> {
        const mission = await this.missionRepository.findOne({
            where: { uuid: missionUuid },
            relations: { project: true },
        });
        if (!mission) throw new NotFoundException('Mission not found');

        const bytes = Buffer.from(content, 'utf8');
        const versionUuid = randomUUID();

        // The object goes first: a version must never exist without it. What
        // is left behind if saving fails belongs to no version and is removed,
        // also when the upload itself failed after storage wrote the object.
        let file: FileEntity;
        let version: FileVersionEntity;
        try {
            await this.dataStorage.uploadContent(versionUuid, bytes);
            ({ file, version } = await this.dataSource.transaction((manager) =>
                this.save(
                    manager,
                    mission,
                    versionUuid,
                    bytes,
                    author,
                    baseVersionUuid,
                    action !== undefined,
                ),
            ));
        } catch (error: unknown) {
            await this.removeIfUnused(versionUuid);
            if (error instanceof VersionConflictError) {
                throw new ConflictException(error.message);
            }
            if (isUniqueViolation(error)) {
                // another README, or another version of it, was saved first
                throw new ConflictException(README_CHANGED_MESSAGE);
            }
            throw error;
        }

        // The README is saved at this point. What follows must not turn the
        // save into an error, or a retry would conflict with the saved text.
        await this.afterCommit('update the storage tags of', versionUuid, () =>
            updateStorageTags(
                this.dataStorage,
                { uuid: file.uuid, storageUuid: versionUuid },
                {
                    filename: file.filename,
                    missionUuid,
                    projectUuid: mission.project?.uuid ?? '',
                },
            ),
        );
        await this.afterCommit('log', versionUuid, () =>
            this.auditService.log(
                version.versionNumber > 1
                    ? FileEventType.VERSION_UPLOADED
                    : FileEventType.UPLOAD_COMPLETED,
                {
                    fileUuid: file.uuid,
                    filename: file.filename,
                    missionUuid,
                    actor: author,
                    ...(action ? { action } : {}),
                    details: {
                        origin: FileOrigin.UPLOAD,
                        source,
                        versionNumber: version.versionNumber,
                        versionUuid,
                        size: bytes.length,
                    },
                },
                true,
            ),
        );
        if (version.versionNumber === 1) {
            await this.afterCommit('start the triggers of', versionUuid, () =>
                this.triggerService.addFileEvent(
                    file.uuid,
                    TriggerEvent.UPLOAD,
                ),
            );
        } else if (!action) {
            // content written by an action starts no further actions
            await this.afterCommit('start the triggers of', versionUuid, () =>
                this.triggerService.addFileEvent(
                    file.uuid,
                    TriggerEvent.NEW_VERSION,
                ),
            );
        }

        return { fileUuid: file.uuid, versionUuid, filename: file.filename };
    }

    private async afterCommit(
        what: string,
        versionUuid: string,
        work: () => Promise<unknown>,
    ): Promise<void> {
        try {
            await work();
        } catch (error: unknown) {
            logger.error(
                `Could not ${what} the saved README version ${versionUuid}: ${String(error)}`,
            );
        }
    }

    /**
     * Saving may have failed after the commit, so the object is only removed
     * if no version was stored for it.
     */
    private async removeIfUnused(versionUuid: string): Promise<void> {
        try {
            const used = await this.dataSource.manager.exists(
                FileVersionEntity,
                { where: { uuid: versionUuid }, withDeleted: true },
            );
            if (!used) await this.dataStorage.deleteFile(versionUuid);
        } catch (error: unknown) {
            logger.warn(
                `Could not remove the unused object ${versionUuid}: ${String(error)}`,
            );
        }
    }

    private async save(
        manager: EntityManager,
        mission: MissionEntity,
        versionUuid: string,
        bytes: Buffer,
        author: UserEntity,
        baseVersionUuid: string | null | undefined,
        uploadedByAction: boolean,
    ): Promise<{ file: FileEntity; version: FileVersionEntity }> {
        const size = bytes.length;
        const hash = createHash('md5').update(bytes).digest('base64');
        const readme = await this.lockReadme(manager, mission.uuid);

        const current = await this.readableVersionUuid(manager, readme);
        if (baseVersionUuid !== undefined && baseVersionUuid !== current) {
            throw new ConflictException(README_CHANGED_MESSAGE);
        }

        if (!readme) {
            const file = await insertFile(
                manager,
                // the first version of a file has the uuid of the file
                buildFile({
                    uuid: versionUuid,
                    filename: NEW_README_FILENAME,
                    mission,
                    creator: author,
                    date: new Date(),
                    type: FileType.MD,
                    state: FileState.OK,
                    origin: FileOrigin.UPLOAD,
                    size,
                    hash,
                }),
            );
            if (!file.activeVersion) throw new Error('README has no content');
            return { file, version: file.activeVersion };
        }

        const version = await reserveVersion(manager, readme.uuid, {
            uuid: versionUuid,
            type: FileType.MD,
            author,
            uploadedByAction,
        });
        // there is nothing to read from it, so it is current right away
        if (
            !(await confirmVersion(manager, version, { size, hash })) ||
            !(await settleVersion(manager, version.uuid))
        ) {
            throw new ConflictException(README_CHANGED_MESSAGE);
        }
        return { file: readme, version };
    }

    /** The version people see. A broken upload counts as no README. */
    private async readableVersionUuid(
        manager: EntityManager,
        readme: FileEntity | undefined,
    ): Promise<string | null> {
        if (!readme?.activeVersionUuid) return null;
        const version = await manager.findOneBy(FileVersionEntity, {
            uuid: readme.activeVersionUuid,
            state: FileState.OK,
        });
        return version?.uuid ?? null;
    }

    /**
     * The README file, locked until the transaction ends. It is chosen like
     * the page chooses it: the marked file if it is readable, else a readable
     * README.md before one whose upload failed.
     */
    private async lockReadme(
        manager: EntityManager,
        missionUuid: string,
    ): Promise<FileEntity | undefined> {
        const mission = await manager.findOne(MissionEntity, {
            where: { uuid: missionUuid },
            select: { uuid: true, readmeFileUuid: true },
            loadEagerRelations: false,
        });
        const markedUuid = mission?.readmeFileUuid ?? undefined;
        const candidates = await manager.find(FileEntity, {
            where: {
                mission: { uuid: missionUuid },
                filename: ILike(NEW_README_FILENAME),
            },
        });
        const readme =
            pickReadme(
                candidates.filter((file) => file.state === FileState.OK),
            ) ?? pickReadme(candidates);

        // Whether the marked file is the README is only known once it is read
        // under its lock, so both files are locked first, together and in
        // uuid order: the order in which a move locks files.
        const uuids = [markedUuid, readme?.uuid].filter(
            (uuid): uuid is string => uuid !== undefined,
        );
        if (uuids.length > 0) {
            await manager.query(
                `SELECT 1 FROM "file_entity"
                 WHERE "uuid" = ANY($1::uuid[])
                 ORDER BY "uuid"
                 FOR NO KEY UPDATE`,
                [uuids],
            );
        }

        if (markedUuid !== undefined) {
            const marked = await this.readMarkedReadme(
                manager,
                missionUuid,
                markedUuid,
            );
            if (marked) return marked;
        }
        if (!readme) return undefined;

        // Read again under the lock. A move or rename may have committed
        // since, and write access was checked for this mission only.
        const current = await lockFile(manager, readme.uuid);
        if (current === undefined) return undefined;
        const locked = await manager.findOne(FileEntity, {
            where: { uuid: readme.uuid, mission: { uuid: missionUuid } },
            loadEagerRelations: false,
        });
        if (locked?.filename !== readme.filename) {
            throw new ConflictException(README_CHANGED_MESSAGE);
        }
        return locked;
    }

    /** The marked file, read under its lock, if it is the README. */
    private async readMarkedReadme(
        manager: EntityManager,
        missionUuid: string,
        fileUuid: string,
    ): Promise<FileEntity | undefined> {
        if ((await lockFile(manager, fileUuid)) === undefined) return undefined;
        const file = await manager.findOne(FileEntity, {
            where: { uuid: fileUuid, mission: { uuid: missionUuid } },
        });
        // Like the page: a marked file that is not readable (still uploading,
        // or failed) is passed over for README.md, so that what is saved is
        // the README the editor showed.
        if (file?.state !== FileState.OK || !README_FILE_TYPES.has(file.type)) {
            return undefined;
        }
        if (file.type === FileType.PDF) {
            throw new ConflictException(
                'The README of this mission is a PDF. Upload a new version of it instead.',
            );
        }
        return file;
    }
}
