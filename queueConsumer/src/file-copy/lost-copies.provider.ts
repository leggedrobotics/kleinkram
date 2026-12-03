import { redis } from '@kleinkram/backend-common/consts';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import {
    FILE_COPY_QUEUE,
    FileCopyJob,
} from '@kleinkram/backend-common/services/file-copy';
import { InjectQueue } from '@nestjs/bull';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { Redis } from 'ioredis';
import Redlock from 'redlock';
import { Repository } from 'typeorm';
import logger from '../logger';
import { requeueLostCopies } from './lost-copies';

@Injectable()
export class LostCopiesProvider implements OnModuleInit {
    private redlock!: Redlock;

    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @InjectQueue(FILE_COPY_QUEUE)
        private readonly fileCopyQueue: Queue<FileCopyJob>,
    ) {}

    onModuleInit(): void {
        this.redlock = new Redlock([new Redis(redis)], { retryCount: 0 });
    }

    @Cron(CronExpression.EVERY_10_MINUTES)
    async requeueLostCopies(): Promise<void> {
        await this.redlock
            .using(['lock:requeue-lost-copies'], 10_000, async () => {
                const result = await requeueLostCopies(
                    this.fileRepository.manager,
                    this.fileCopyQueue,
                    logger,
                ).catch((error: unknown) => {
                    logger.error(
                        `Looking for lost copies failed: ${String(error)}`,
                    );
                });
                if (result && result.requeued + result.failed > 0) {
                    logger.warn(
                        `Copies without a job: ${result.requeued.toString()} queued again, ${result.failed.toString()} marked as failed`,
                    );
                }
            })
            .catch(() => {
                // another queue consumer instance holds the lock
                logger.debug("Couldn't acquire lock for lost copies");
            });
    }
}
