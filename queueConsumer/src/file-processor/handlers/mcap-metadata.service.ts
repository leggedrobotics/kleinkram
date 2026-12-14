import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import environment from '@kleinkram/backend-common/environment';
import { UniversalHttpReader } from '@kleinkram/shared';
import { IReadable, McapIndexedReader } from '@mcap/core';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fsPromises from 'node:fs/promises';
import { Repository } from 'typeorm';
import { AbstractMetadataService } from './abstract-metadata.service';
import { ExtractedTopicInfo } from './file-handler.interface';
import {
    AttachmentIndex,
    readAttachmentIndex,
    tryReadAttachmentIndex,
} from './mcap-attachments';
import { getDurationSeconds, RecordingTimes, toRecordingTimes } from './time';
import { mcapTopicStats, TopicStatsByName } from './topic-stats';

class LocalFileReader implements IReadable {
    constructor(
        private handle: fsPromises.FileHandle,

        private _size: number,
    ) {}
    async size(): Promise<bigint> {
        return new Promise((resolve) => {
            resolve(BigInt(this._size));
        });
    }
    async read(offset: bigint, length: bigint): Promise<Uint8Array> {
        const buffer = new Uint8Array(Number(length));
        await this.handle.read(buffer, 0, Number(length), Number(offset));
        return buffer;
    }
}

/**
 * A reader for the summary section of a stored MCAP. The indexed reader
 * fetches the summary, not the messages, so all its reads together finish
 * within {@link environment.MCAP_SUMMARY_READ_TIMEOUT_MS} however large the
 * recording is; a summary that takes longer is not one to keep waiting for.
 */
async function openSummaryReader(
    presignedUrl: string,
    headers: Record<string, string>,
): Promise<UniversalHttpReader> {
    const fileReader = new UniversalHttpReader(presignedUrl, headers, {
        signal: AbortSignal.timeout(environment.MCAP_SUMMARY_READ_TIMEOUT_MS),
    });
    await fileReader.init();
    return fileReader;
}

@Injectable()
export class McapMetadataService extends AbstractMetadataService {
    constructor(
        @InjectRepository(TopicEntity) topicRepo: Repository<TopicEntity>,
        @InjectRepository(FileEntity) fileRepo: Repository<FileEntity>,
        @InjectRepository(FileEventEntity)
        fileEventRepo: Repository<FileEventEntity>,
    ) {
        super(topicRepo, fileRepo, fileEventRepo);
    }

    async extractFromUrl(
        presignedUrl: string,
        targetEntity: FileEntity,
        headers: Record<string, string> = {},
        actor?: UserEntity,
    ): Promise<void> {
        const startTime = Date.now();
        const fileReader = await openSummaryReader(presignedUrl, headers);
        await this.processReader(fileReader, targetEntity, startTime, actor);
    }

    async extractFromLocalFile(
        filePath: string,
        targetEntity: FileEntity,
        actor?: UserEntity,
    ): Promise<void> {
        const startTime = Date.now();
        const handle = await fsPromises.open(filePath, 'r');
        try {
            const stat = await handle.stat();
            const fileReader = new LocalFileReader(handle, stat.size);
            await this.processReader(
                fileReader,
                targetEntity,
                startTime,
                actor,
            );
        } finally {
            await handle.close();
        }
    }

    /**
     * Reads only the recording window of a stored MCAP.
     *
     * The indexed reader fetches the summary section instead of the message
     * data, so this stays cheap enough to run over every existing file during
     * a backfill.
     */
    async probeRecordingTimesFromUrl(
        presignedUrl: string,
        headers: Record<string, string> = {},
    ): Promise<RecordingTimes> {
        const fileReader = await openSummaryReader(presignedUrl, headers);
        const reader = await McapIndexedReader.Initialize({
            readable: fileReader,
        });

        return toRecordingTimes(
            reader.statistics?.messageStartTime,
            reader.statistics?.messageEndTime,
        );
    }

    /**
     * Reads the per-topic statistics of a stored MCAP from its summary
     * section, without touching the messages.
     */
    async probeTopicStatsFromUrl(
        presignedUrl: string,
        headers: Record<string, string> = {},
    ): Promise<TopicStatsByName> {
        const fileReader = await openSummaryReader(presignedUrl, headers);
        const reader = await McapIndexedReader.Initialize({
            readable: fileReader,
        });
        return mcapTopicStats(reader);
    }

    /**
     * Reads the attachment index of a stored MCAP from its summary section,
     * without touching the messages.
     */
    async probeAttachmentIndexFromUrl(
        presignedUrl: string,
        headers: Record<string, string> = {},
    ): Promise<AttachmentIndex> {
        const fileReader = await openSummaryReader(presignedUrl, headers);
        const reader = await McapIndexedReader.Initialize({
            readable: fileReader,
        });
        return readAttachmentIndex(reader, fileReader);
    }

    private async processReader(
        readable: IReadable,
        targetEntity: FileEntity,
        startTime: number,
        actor?: UserEntity,
    ): Promise<void> {
        const reader = await McapIndexedReader.Initialize({ readable });
        const rawTopics: ExtractedTopicInfo[] = [];
        const durationSec = getDurationSeconds(
            reader.statistics?.messageStartTime,
            reader.statistics?.messageEndTime,
        );

        if (reader.statistics) {
            for (const [channelId, count] of reader.statistics
                .channelMessageCounts) {
                const channel = reader.channelsById.get(channelId);
                if (channel) {
                    rawTopics.push({
                        name: channel.topic,
                        type:
                            channel.schemaId > 0
                                ? (reader.schemasById.get(channel.schemaId)
                                      ?.name ?? 'unknown')
                                : 'unknown',
                        nrMessages: count,
                        frequency:
                            durationSec > 0 ? Number(count) / durationSec : 0,
                    });
                }
            }
        } else {
            for (const channel of reader.channelsById.values()) {
                rawTopics.push({
                    name: channel.topic,
                    type:
                        reader.schemasById.get(channel.schemaId)?.name ??
                        'unknown',
                    nrMessages: 0n,
                    frequency: 0,
                });
            }
        }

        // The MCAP header only carries the profile and the writing library,
        // never a timestamp; the recording window lives in the statistics
        // record of the summary section.
        const recordingTimes = toRecordingTimes(
            reader.statistics?.messageStartTime,
            reader.statistics?.messageEndTime,
        );

        await this.finishExtraction(
            targetEntity,
            rawTopics,
            mcapTopicStats(reader),
            Number(await readable.size()),
            recordingTimes,
            'mcap_indexed_reader',
            startTime,
            actor,
            await tryReadAttachmentIndex(
                reader,
                readable,
                `${targetEntity.filename} (${targetEntity.uuid})`,
            ),
        );
    }
}
