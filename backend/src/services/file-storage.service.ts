import { McapAttachmentsDto, StorageOverviewDto } from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    isConfirmed,
    resolveFileUuid,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { McapAttachmentEntity } from '@kleinkram/backend-common/entities/file/mcap-attachment.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import {
    OPAQUE_CONTENT_TYPE,
    contentDisposition,
} from '@kleinkram/backend-common/modules/storage/response-headers';
import {
    IStorageBucket,
    StorageItem,
} from '@kleinkram/backend-common/modules/storage/types';
import { FileEventType, FileState } from '@kleinkram/shared';
import {
    BadRequestException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import logger from '../logger';

/** Objects `recomputeFileSizes` asks the storage about at the same time. */
const SIZE_CHECKS = 50;

/**
 * Superseded versions are downloaded under a suffixed name so that several
 * versions of the same file do not overwrite each other on disk.
 */
export const downloadFilename = (
    file: FileEntity,
    version?: FileVersionEntity,
): string => {
    if (!version || version.uuid === file.activeVersionUuid)
        return file.filename;

    const extensionAt = file.filename.lastIndexOf('.');
    const suffix = `.v${version.versionNumber.toString()}`;
    return extensionAt <= 0
        ? `${file.filename}${suffix}`
        : `${file.filename.slice(0, extensionAt)}${suffix}${file.filename.slice(extensionAt)}`;
};

@Injectable()
export class FileStorageService {
    constructor(
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly auditService: FileAuditService,
    ) {}

    /**
     * Builds a presigned download url for a file.
     *
     * Without `versionUuid` the active version is served. `versionUuid` picks
     * one specific - possibly superseded - version of the *same* file; it is
     * checked against the file so that an access check on the file uuid cannot
     * be sidestepped by naming a version of some other file.
     *
     * Returns the link and the uuid of the version it serves.
     */
    async generateDownload(
        uuid: string,
        expires: boolean,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        preview_only: boolean,
        actor?: UserEntity,
        action?: ActionEntity,
        versionUuid?: string,
    ): Promise<{ url: string; versionUuid: string }> {
        // verify that an uuid is provided
        if (!uuid || uuid === '')
            throw new BadRequestException('UUID is required');

        const file = await this.fileRepository.findOneOrFail({
            where: {
                uuid: await resolveFileUuid(this.fileRepository.manager, uuid),
            },
            relations: {
                mission: true,
            },
        });

        const version = versionUuid
            ? await this.resolveVersion(file, versionUuid)
            : undefined;
        const storageUuid = version?.uuid ?? file.storageUuid;

        const stats = await this.dataStorage.getFileInfo(storageUuid);

        // verify that the file exists in storage
        if (!stats) throw new NotFoundException('File not found');

        // TODO: find a better solution to avoid leaking download links without logging
        //    we use that to preview the messages without spamming the audit log
        if (!preview_only) {
            await this.auditService.log(
                FileEventType.DOWNLOADED,
                {
                    fileUuid: file.uuid,
                    filename: file.filename,
                    missionUuid: file.mission?.uuid ?? '',
                    details: {
                        expiresIn: expires ? '4 hours' : '1 week',
                        versionNumber:
                            version?.versionNumber ??
                            file.activeVersion?.versionNumber ??
                            1,
                    },
                    ...(actor ? { actor } : {}),
                    ...(action ? { action } : {}),
                },
                true,
            );
        }

        // A link that pins no content type leaves the storage to sniff one from
        // the object's first bytes, so a file that happens to start with
        // `<!DOCTYPE html>` comes back as text/html and renders — scripts and
        // all — on the storage origin. Both headers are therefore set for
        // previews too: the frontend reads a preview through `fetch()`, which
        // neither of them affects, and nothing else should render these bytes.
        const url = await this.dataStorage.getPresignedDownloadUrl(
            storageUuid,
            expires ? 4 * 60 * 60 : 604_800,
            {
                contentType: OPAQUE_CONTENT_TYPE,
                contentDisposition: contentDisposition(
                    downloadFilename(file, version),
                ),
            },
        );
        return { url, versionUuid: storageUuid };
    }

    /**
     * The attachments indexed for a version of an MCAP file, the active
     * version unless `versionUuid` names another one of the same file.
     */
    async getAttachments(
        uuid: string,
        versionUuid?: string,
    ): Promise<McapAttachmentsDto> {
        const file = await this.fileRepository.findOneOrFail({
            where: {
                uuid: await resolveFileUuid(this.fileRepository.manager, uuid),
            },
        });
        const version = versionUuid
            ? await this.resolveVersion(file, versionUuid)
            : file.activeVersion;
        if (!version)
            throw new NotFoundException(`File ${file.uuid} has no content`);

        const attachments = await this.fileRepository.manager.find(
            McapAttachmentEntity,
            {
                where: { fileVersionUuid: version.uuid },
                order: { ordinal: 'ASC' },
            },
        );
        return {
            versionUuid: version.uuid,
            indexed: version.attachmentIndexVersion > 0,
            unindexedCount: version.unindexedAttachmentCount ?? null,
            attachments: attachments.map((attachment) => ({
                ordinal: attachment.ordinal,
                name: attachment.name,
                mediaType: attachment.mediaType,
                recordOffset: attachment.recordOffset.toString(),
                recordLength: attachment.recordLength.toString(),
                dataOffset: attachment.dataOffset.toString(),
                size: attachment.dataSize.toString(),
                logTime: attachment.logTime?.toString() ?? null,
                createTime: attachment.createTime?.toString() ?? null,
            })),
        };
    }

    private async resolveVersion(
        file: FileEntity,
        versionUuid: string,
    ): Promise<FileVersionEntity> {
        const version = await this.fileRepository.manager.findOne(
            FileVersionEntity,
            { where: { uuid: versionUuid, fileUuid: file.uuid } },
        );

        // what is still being uploaded was not checked by anyone
        if (!version || !isConfirmed(version))
            throw new NotFoundException(
                `File ${file.uuid} has no version ${versionUuid}`,
            );

        return version;
    }

    async getStorage(): Promise<StorageOverviewDto> {
        const metrics = await this.dataStorage.getSystemMetrics?.();
        if (!metrics) {
            return {
                usedBytes: 0,
                totalBytes: 0,
                usedInodes: 0,
                totalInodes: 0,
            };
        }

        return metrics;
    }

    /**
     * Rewrites the tags of every object. The nightly storage reconciliation
     * in the queue consumer does the same automatically (and only for
     * objects whose tags drifted); this is the manual version.
     */
    async renameTags(): Promise<void> {
        const filesList = await this.dataStorage.listFiles();

        // the listing is complete (not just the first 1000 objects), so the
        // objects are tagged a few at a time instead of all at once
        for (let start = 0; start < filesList.length; start += 20) {
            await this.renameTagsOf(filesList.slice(start, start + 20));
        }
    }

    private async renameTagsOf(filesList: StorageItem[]): Promise<void> {
        await Promise.all(
            filesList.map(async (file: StorageItem): Promise<void> => {
                if (!file.name) {
                    logger.debug(`Filename is empty: ${JSON.stringify(file)}`);
                    return;
                }
                const fileEntity = await this.fileRepository.findOne({
                    where: {
                        uuid: await resolveFileUuid(
                            this.fileRepository.manager,
                            file.name,
                        ),
                    },
                    relations: {
                        mission: {
                            project: true,
                        },
                    },
                });
                if (fileEntity === null) {
                    logger.error(`File ${file.name} not found in database`);
                    return;
                }

                await this.dataStorage.removeTags(file.name);

                if (fileEntity.mission === undefined)
                    throw new Error('Mission not found!');
                if (fileEntity.mission.project === undefined)
                    throw new Error('Project not found!');

                await this.dataStorage.addTags(file.name, {
                    projectUuid: fileEntity.mission.project.uuid,
                    missionUuid: fileEntity.mission.uuid,
                    filename: fileEntity.filename,
                });
            }),
        ).catch((error: unknown) => {
            logger.error(error);
        });
    }

    async recomputeFileSizes(): Promise<void> {
        const files = await this.fileRepository.find({
            where: {
                activeVersion: {
                    state: In([FileState.OK, FileState.FOUND]),
                },
            },
        });
        for (let start = 0; start < files.length; start += SIZE_CHECKS) {
            await Promise.all(
                files
                    .slice(start, start + SIZE_CHECKS)
                    .map((file) => this.recomputeFileSize(file)),
            );
        }
    }

    private async recomputeFileSize(file: FileEntity): Promise<void> {
        const stats = await this.dataStorage.getFileInfo(file.storageUuid);
        if (!stats) {
            logger.error(
                `File ${file.uuid} not found in storage, setting state to LOST`,
            );
        }
        // only what was checked: an ingestion may change the rest meanwhile
        await this.fileRepository.manager.update(
            FileVersionEntity,
            {
                uuid: file.storageUuid,
                state: In([FileState.OK, FileState.FOUND]),
            },
            stats ? { size: stats.size } : { state: FileState.LOST },
        );
    }
}
