import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import {
    FileCopyJobs,
    QueueName,
    TypedQueue,
} from '@kleinkram/backend-common/queues/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import logger from '../logger';
import { requeueLostCopies } from './lost-copies';

@Injectable()
export class LostCopiesProvider {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @InjectQueue(QueueName.FILE_COPIES)
        private readonly fileCopyQueue: TypedQueue<FileCopyJobs>,
    ) {}

    async requeueLostCopies(): Promise<void> {
        const result = await requeueLostCopies(
            this.fileRepository.manager,
            this.fileCopyQueue,
            logger,
        ).catch((error: unknown) => {
            logger.error(`Looking for lost copies failed: ${String(error)}`);
        });
        if (result && result.requeued + result.failed > 0) {
            logger.warn(
                `Copies without a job: ${result.requeued.toString()} queued again, ${result.failed.toString()} marked as failed`,
            );
        }
    }
}
