import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'node:fs';
import { Repository } from 'typeorm';
import { AbstractMetadataService } from './abstract-metadata.service';
import { readLogTopics } from './log-topics';

/**
 * Stores the message types of a NovAtel log, or the levels of a text log, as
 * the topics of the file, with their statistics and the recording window.
 *
 * A log has no index, so the whole file is read once, front to back.
 */
@Injectable()
export class LogMetadataService extends AbstractMetadataService {
    constructor(
        @InjectRepository(TopicEntity) topicRepo: Repository<TopicEntity>,
        @InjectRepository(FileEntity) fileRepo: Repository<FileEntity>,
        @InjectRepository(FileEventEntity)
        fileEventRepo: Repository<FileEventEntity>,
    ) {
        super(topicRepo, fileRepo, fileEventRepo);
    }

    async extractFromLocalFile(
        filePath: string,
        targetEntity: FileEntity,
    ): Promise<void> {
        const { size } = await fs.promises.stat(filePath);
        await this.extract(fs.createReadStream(filePath), size, targetEntity);
    }

    async extractFromUrl(
        presignedUrl: string,
        targetEntity: FileEntity,
    ): Promise<void> {
        const response = await fetch(presignedUrl);
        if (!response.ok || !response.body) {
            throw new Error(
                `Download failed with HTTP ${String(response.status)}`,
            );
        }
        await this.extract(
            // A web stream of the fetch body is async iterable in Node.
            response.body as unknown as AsyncIterable<Uint8Array>,
            Number(response.headers.get('content-length') ?? targetEntity.size),
            targetEntity,
        );
    }

    private async extract(
        source: AsyncIterable<Uint8Array>,
        size: number,
        targetEntity: FileEntity,
    ): Promise<void> {
        const startTime = Date.now();
        const { format, topics, stats, recordingTimes } =
            await readLogTopics(source);
        await this.finishExtraction(
            targetEntity,
            topics,
            stats,
            size,
            recordingTimes,
            `log_scan_${format}`,
            startTime,
        );
    }
}
