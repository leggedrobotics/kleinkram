import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    FileCopyJob,
    fileCopyTriggerJobId,
} from '@kleinkram/backend-common/services/file-copy';
import { FileEventType, FileState, TriggerEvent } from '@kleinkram/shared';
import { InjectQueue } from '@nestjs/bull';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { IsNull, Repository } from 'typeorm';
import { toStateComment } from '../file-processor/helper/state-comment';
import logger from '../logger';

/**
 * Copies the data of a file that the API accepted for copying (see
 * `POST /files/copy`).
 *
 * A job can run more than once, also at the same time: Bull runs it again if
 * its worker died or lost its lock. Copying the object twice is harmless; what
 * must happen once is bound to the update from `UPLOADING` to `OK`, which only
 * one run can make.
 */
@Injectable()
export class FileCopyService {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly auditService: FileAuditService,
        @InjectQueue('trigger-queue')
        private readonly triggerQueue: Queue,
    ) {}

    /** Throws if the attempt failed and the job should be tried again. */
    async copy(job: FileCopyJob, isLastAttempt: boolean): Promise<void> {
        try {
            await this.attempt(job);
        } catch (error: unknown) {
            logger.warn(
                `Copying file ${job.sourceUuid} to ${job.copyUuid} failed: ${String(error)}`,
            );
            if (isLastAttempt) {
                await this.fail(
                    job,
                    toStateComment('Copying the data failed', error),
                );
                await this.removeObjectOfDeletedCopy(job);
            }
            throw error;
        }
    }

    /** Marks the copy as `ERROR`, unless it was finished or deleted. */
    async fail(job: FileCopyJob, stateComment: string): Promise<void> {
        await this.fileRepository.update(
            {
                uuid: job.copyUuid,
                state: FileState.UPLOADING,
                deletedAt: IsNull(),
            },
            { state: FileState.ERROR, stateComment, copySourceUuid: null },
        );
    }

    private async attempt(job: FileCopyJob): Promise<void> {
        const { copyUuid, sourceUuid } = job;
        const copy = await this.fileRepository.findOne({
            where: { uuid: copyUuid },
            select: { uuid: true, state: true },
        });
        if (!copy) {
            // also cleans up after a run that died before it could
            await this.removeObjectOfDeletedCopy(job);
            return;
        }
        if (copy.state !== FileState.UPLOADING) {
            await this.resumeFinishedCopy(job);
            return;
        }

        // not worth another attempt: deleted data does not come back
        if (!(await this.dataStorage.getFileInfo(sourceUuid))) {
            await this.fail(
                job,
                'The original was deleted or its data is missing, nothing was copied',
            );
            return;
        }
        await this.dataStorage.copyFile(sourceUuid, copyUuid);

        if (!(await this.finish(job))) {
            logger.warn(
                `Copy ${copyUuid} was deleted or changed while its data was copied`,
            );
            await this.removeObjectOfDeletedCopy(job);
            return;
        }
        await this.addUploadTrigger(copyUuid);
        await this.updateTags(copyUuid);
    }

    /**
     * Marks the copy as `OK` and writes its audit event, both or none.
     *
     * @returns whether this run finished the copy.
     */
    private async finish(job: FileCopyJob): Promise<boolean> {
        return this.fileRepository.manager.transaction(async (manager) => {
            const update = await manager.update(
                FileEntity,
                {
                    uuid: job.copyUuid,
                    state: FileState.UPLOADING,
                    // an update by criteria also matches soft-deleted rows
                    deletedAt: IsNull(),
                },
                {
                    state: FileState.OK,
                    stateComment: null,
                    copySourceUuid: null,
                },
            );
            if (!update.affected) return false;

            await this.auditService.logInTransaction(
                manager,
                FileEventType.CREATED,
                {
                    fileUuid: job.copyUuid,
                    actor: { uuid: job.actorUuid } as UserEntity,
                    details: {
                        copiedFrom: job.sourceUuid,
                        fromMission: job.sourceMissionUuid,
                    },
                },
                true,
            );
            return true;
        });
    }

    /**
     * The state was changed by an earlier run of this job, or by something
     * else (e.g. the API that could not queue it). Only a finished copy has a
     * `CREATED` event. Its worker may have died before it added the trigger;
     * adding it again has no effect if it did not.
     */
    private async resumeFinishedCopy(job: FileCopyJob): Promise<void> {
        const finished = await this.fileRepository.manager.exists(
            FileEventEntity,
            {
                where: {
                    file: { uuid: job.copyUuid },
                    type: FileEventType.CREATED,
                },
            },
        );
        if (finished) await this.addUploadTrigger(job.copyUuid);
    }

    private async addUploadTrigger(copyUuid: string): Promise<void> {
        await this.triggerQueue.add(
            'fileEvent',
            { fileUuid: copyUuid, event: TriggerEvent.UPLOAD },
            { jobId: fileCopyTriggerJobId(copyUuid) },
        );
    }

    /** Best effort: the nightly storage reconciliation repairs the tags. */
    private async updateTags(copyUuid: string): Promise<void> {
        try {
            const copy = await this.fileRepository.findOne({
                where: { uuid: copyUuid },
                relations: { mission: { project: true } },
            });
            if (!copy?.mission?.project) return;
            await this.dataStorage.addTags(copyUuid, {
                filename: copy.filename,
                missionUuid: copy.mission.uuid,
                projectUuid: copy.mission.project.uuid,
            });
        } catch (error: unknown) {
            logger.warn(
                `Setting the storage tags of copy ${copyUuid} failed: ${String(error)}`,
            );
        }
    }

    /**
     * Deletes the object if the copy is deleted. In every other case the
     * object stays: it may belong to a copy that an earlier run finished.
     */
    private async removeObjectOfDeletedCopy(job: FileCopyJob): Promise<void> {
        const exists = await this.fileRepository.exists({
            where: { uuid: job.copyUuid },
        });
        if (exists) return;
        await this.dataStorage.deleteFile(job.copyUuid);
    }
}
