import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { lockFile } from '@kleinkram/backend-common/entities/file/file-version.transitions';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    enqueue,
    QueueName,
    TriggerJob,
    TriggerJobs,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { fileCopyTriggerJobOptions } from '@kleinkram/backend-common/queues/job-options';
import { FileCopyJob } from '@kleinkram/backend-common/services/file-copy';
import { FileEventType, FileState, TriggerEvent } from '@kleinkram/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { toStateComment } from '../file-processor/helper/state-comment';
import logger from '../logger';

/** The only version of a copy has the uuid of the file. */
const uploadingVersionOf = (job: FileCopyJob) => ({
    uuid: job.copyUuid,
    state: FileState.UPLOADING,
    // an update by criteria also matches soft-deleted rows
    deletedAt: IsNull(),
});

/**
 * Copies the data of a file that the API accepted for copying (see
 * `POST /files/copy`).
 *
 * A job can run more than once, also at the same time: BullMQ runs it again if
 * its worker died or lost its lock. Copying the object twice is harmless; what
 * must happen once is bound to the update from `UPLOADING` to `OK`, which only
 * one run can make.
 *
 * Objects are never removed here. The object of a deleted copy goes with the
 * other objects of deleted files once their grace period is over.
 */
@Injectable()
export class FileCopyService {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly auditService: FileAuditService,
        @InjectQueue(QueueName.TRIGGERS)
        private readonly triggerQueue: TypedQueue<TriggerJobs>,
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
            }
            throw error;
        }
    }

    /** Marks the copy as `ERROR`, unless it was finished or deleted. */
    async fail(job: FileCopyJob, stateComment: string): Promise<void> {
        await this.fileRepository.manager.update(
            FileVersionEntity,
            uploadingVersionOf(job),
            {
                state: FileState.ERROR,
                stateComment,
                copySourceVersionUuid: null,
            },
        );
    }

    private async attempt(job: FileCopyJob): Promise<void> {
        const { copyUuid, sourceVersionUuid } = job;
        const copy = await this.fileRepository.findOne({
            where: { uuid: copyUuid },
        });
        if (!copy) return; // deleted
        if (copy.state !== FileState.UPLOADING) {
            await this.resumeFinishedCopy(job);
            return;
        }

        // not worth another attempt: deleted data does not come back
        if (!(await this.dataStorage.getFileInfo(sourceVersionUuid))) {
            await this.fail(
                job,
                'The data of the original is missing, nothing was copied',
            );
            return;
        }
        await this.dataStorage.copyFile(sourceVersionUuid, copyUuid);

        if (!(await this.finish(job))) {
            logger.warn(
                `Copy ${copyUuid} was deleted or changed while its data was copied`,
            );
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
            if ((await lockFile(manager, job.copyUuid)) === undefined) {
                return false; // deleted
            }
            const update = await manager.update(
                FileVersionEntity,
                uploadingVersionOf(job),
                {
                    state: FileState.OK,
                    stateComment: null,
                    copySourceVersionUuid: null,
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
        await enqueue(
            this.triggerQueue,
            TriggerJob.FILE_EVENT,
            { fileUuid: copyUuid, event: TriggerEvent.UPLOAD },
            fileCopyTriggerJobOptions(copyUuid),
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
}
