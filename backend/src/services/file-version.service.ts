import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { isConfirmed } from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    cancelVersion,
    completeRestore,
    deleteVersion,
    reserveRestore,
    setKeepForever,
    VersionConflictError,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { FileEventType, TriggerEvent } from '@kleinkram/shared';
import {
    ConflictException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import logger from '../logger';
import { TriggerService } from './trigger.service';

@Injectable()
export class FileVersionService {
    constructor(
        private readonly dataSource: DataSource,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly auditService: FileAuditService,
        private readonly triggerService: TriggerService,
    ) {}

    /**
     * Makes the content of an older version current again, as a new version.
     * Nothing is replaced: the versions in between stay available.
     */
    async restore(
        fileUuid: string,
        versionUuid: string,
        actor: UserEntity,
        action?: ActionEntity,
    ): Promise<void> {
        const { file, version } = await this.load(fileUuid, versionUuid);
        const restored = await this.orConflict(
            reserveRestore(this.dataSource.manager, version, {
                author: actor,
                uploadedByAction: action !== undefined,
            }),
        );

        try {
            await this.copyContent(file, version, restored);
        } catch (error) {
            await cancelVersion(this.dataSource.manager, restored);
            throw error;
        }
        if (
            !(await completeRestore(this.dataSource.manager, version, restored))
        ) {
            throw new ConflictException('The restore was canceled');
        }

        await this.log(FileEventType.VERSION_RESTORED, file, actor, action, {
            versionNumber: restored.versionNumber,
            restoredVersionNumber: version.versionNumber,
        });
        // content written by an action starts no further actions
        if (!action) {
            await this.triggerService.addFileEvent(
                fileUuid,
                TriggerEvent.NEW_VERSION,
            );
        }
    }

    async setKeepForever(
        fileUuid: string,
        versionUuid: string,
        keepForever: boolean,
    ): Promise<void> {
        const { version } = await this.load(fileUuid, versionUuid);
        await this.orConflict(
            setKeepForever(this.dataSource.manager, version, keepForever),
        );
    }

    async delete(
        fileUuid: string,
        versionUuid: string,
        actor: UserEntity,
        action?: ActionEntity,
    ): Promise<void> {
        const { file, version } = await this.load(fileUuid, versionUuid);
        await this.orConflict(deleteVersion(this.dataSource.manager, version));
        await this.log(FileEventType.VERSION_DELETED, file, actor, action, {
            versionNumber: version.versionNumber,
            reason: 'user',
        });
    }

    /** The access check is on the file, so the version has to be one of it. */
    private async load(
        fileUuid: string,
        versionUuid: string,
    ): Promise<{ file: FileEntity; version: FileVersionEntity }> {
        const file = await this.dataSource.manager.findOne(FileEntity, {
            where: { uuid: fileUuid },
            relations: { mission: { project: true } },
        });
        const version = await this.dataSource.manager.findOneBy(
            FileVersionEntity,
            { uuid: versionUuid, fileUuid },
        );
        if (!file || !version || !isConfirmed(version)) {
            throw new NotFoundException(
                `File ${fileUuid} has no version ${versionUuid}`,
            );
        }
        return { file, version };
    }

    private async copyContent(
        file: FileEntity,
        source: FileVersionEntity,
        target: FileVersionEntity,
    ): Promise<void> {
        const original = await this.dataStorage.getFileInfo(source.uuid);
        if (!original) {
            throw new NotFoundException(
                `The data of version ${source.uuid} was not found`,
            );
        }
        await this.dataStorage.copyFile(source.uuid, target.uuid);
        const copy = await this.dataStorage.getFileInfo(target.uuid);
        if (copy?.size !== original.size) {
            throw new Error(`Copying version ${source.uuid} failed`);
        }
        try {
            await this.dataStorage.addTags(target.uuid, {
                filename: file.filename,
                missionUuid: file.mission?.uuid ?? '',
                projectUuid: file.mission?.project?.uuid ?? '',
            });
        } catch (error) {
            // tags are best effort, the nightly check repairs them
            logger.error(`Tagging ${target.uuid} failed: ${String(error)}`);
        }
    }

    private async orConflict<T>(transition: Promise<T>): Promise<T> {
        try {
            return await transition;
        } catch (error) {
            throw error instanceof VersionConflictError
                ? new ConflictException(error.message)
                : error;
        }
    }

    private log(
        type: FileEventType,
        file: FileEntity,
        actor: UserEntity,
        action: ActionEntity | undefined,
        details: Record<string, unknown>,
    ): Promise<void> {
        return this.auditService.log(
            type,
            {
                fileUuid: file.uuid,
                filename: file.filename,
                missionUuid: file.mission?.uuid ?? '',
                actor,
                ...(action ? { action } : {}),
                details,
            },
            true,
        );
    }
}
