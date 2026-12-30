import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { saveVersionContent } from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { TopicEntity } from '@kleinkram/backend-common/entities/topic/topic.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { ATTACHMENT_INDEX_VERSION } from '@kleinkram/backend-common/services/attachment-index-backfill';
import { TOPIC_STATS_VERSION } from '@kleinkram/backend-common/services/topic-stats-backfill';
import { FileEventType, FileState } from '@kleinkram/shared';
import { Repository } from 'typeorm';
import logger from '../../logger';
import { toStateComment } from '../helper/state-comment';
import { ExtractedTopicInfo } from './file-handler.interface';
import { AttachmentIndex, replaceAttachmentIndex } from './mcap-attachments';
import { RecordingTimes } from './time';
import { TopicStatsByName, topicStatsColumns } from './topic-stats';

export abstract class AbstractMetadataService {
    constructor(
        protected readonly topicRepo: Repository<TopicEntity>,
        protected readonly fileRepo: Repository<FileEntity>,
        protected readonly fileEventRepo: Repository<FileEventEntity>,
    ) {}

    /**
     * Common logic to finalize metadata extraction.
     * Handles deduplication, saving entities, and logging the timed event.
     *
     * `topicStats` replaces the whole-recording frequency of every topic it
     * knows, with null where the topic has no rate; it is keyed by topic
     * name, so it already spans every channel of a topic.
     *
     * `attachmentIndex` is given for MCAP files only.
     */
    protected async finishExtraction(
        targetEntity: FileEntity,
        rawTopics: ExtractedTopicInfo[],
        topicStats: TopicStatsByName,
        fileSize: number,
        recordingTimes: RecordingTimes,
        method: string,
        startTime: number,
        actor?: UserEntity,
        attachmentIndex?: AttachmentIndex,
    ): Promise<void> {
        try {
            // Deduplicate topics and sum counts
            const uniqueTopicsMap = new Map<string, ExtractedTopicInfo>();

            for (const t of rawTopics) {
                if (!t.name) continue;
                const topicFrequency = this.normalizeFrequency(t.frequency);
                if (uniqueTopicsMap.has(t.name)) {
                    const existing = uniqueTopicsMap.get(t.name);
                    if (existing === undefined) continue;
                    existing.nrMessages = existing.nrMessages + t.nrMessages;
                    existing.frequency = existing.frequency + topicFrequency;
                } else {
                    uniqueTopicsMap.set(t.name, {
                        ...t,
                        frequency: topicFrequency,
                    });
                }
            }

            const uniqueTopics = [...uniqueTopicsMap.values()];

            // Save Topics
            if (uniqueTopics.length > 0) {
                const topicEntities = uniqueTopics.map((t) => {
                    const stats = topicStats.get(t.name);
                    return this.topicRepo.create({
                        name: t.name,
                        type: t.type,
                        nrMessages: t.nrMessages,
                        // With stats, a topic without a rate stores null;
                        // without, the whole-recording rate stays.
                        frequency: stats
                            ? (stats.frequency ?? null)
                            : this.normalizeFrequency(t.frequency),
                        ...topicStatsColumns(stats),
                        fileVersionUuid: targetEntity.storageUuid,
                    });
                });
                await this.topicRepo.save(topicEntities, { chunk: 100 });
            }

            // The extraction result describes the version that was read, and
            // writing the file row here would undo a version uploaded while
            // this job was running.
            applyRecordingTimes(targetEntity, recordingTimes);
            targetEntity.topicStatsVersion = TOPIC_STATS_VERSION;
            if (attachmentIndex) {
                await this.fileRepo.manager.transaction((manager) =>
                    replaceAttachmentIndex(
                        manager,
                        targetEntity.storageUuid,
                        attachmentIndex,
                    ),
                );
                targetEntity.attachmentIndexVersion = ATTACHMENT_INDEX_VERSION;
                targetEntity.unindexedAttachmentCount =
                    attachmentIndex.unindexedCount;
            }
            targetEntity.state = FileState.OK;
            targetEntity.stateComment = null;
            targetEntity.size = fileSize;
            await saveVersionContent(this.fileRepo.manager, targetEntity);

            // Calculate Duration
            const durationMs = Date.now() - startTime;

            // Create Event
            await this.fileEventRepo.save(
                this.fileEventRepo.create({
                    file: targetEntity,
                    ...(targetEntity.mission
                        ? { mission: targetEntity.mission }
                        : {}),
                    ...(actor ? { actor } : {}),
                    type: FileEventType.TOPICS_EXTRACTED,
                    filenameSnapshot: targetEntity.filename,
                    details: {
                        topicCount: uniqueTopics.length,
                        method,
                        extractedAt: new Date(),
                        durationMs,
                        ...(recordingTimes.startDate
                            ? {
                                  recordingStartDate:
                                      recordingTimes.startDate.toISOString(),
                              }
                            : {}),
                        ...(recordingTimes.endDate
                            ? {
                                  recordingEndDate:
                                      recordingTimes.endDate.toISOString(),
                              }
                            : {}),
                    },
                }),
            );
        } catch (error: unknown) {
            logger.error(
                `Metadata extraction finalize failed for ${targetEntity.filename}: ${String(error)}`,
            );
            targetEntity.state = FileState.CONVERSION_ERROR;
            targetEntity.stateComment = toStateComment(
                'Failed to save the extracted metadata',
                error,
            );
            await saveVersionContent(this.fileRepo.manager, targetEntity);
            throw error;
        }
    }

    private normalizeFrequency(value: number): number {
        if (!Number.isFinite(value)) return 0;
        if (value < 0) return 0;
        return value;
    }
}

/**
 * The columns the extracted recording bounds are written to.
 *
 * `date` is what older clients sort and filter by, so it follows the
 * recording start as soon as we know it; without a start it keeps the upload
 * time the file was created with rather than being cleared. Bounds we do not
 * know are left out entirely, so that a later pass can still fill them in.
 */
export function recordingTimeColumns(
    recordingTimes: RecordingTimes,
): Partial<
    Pick<
        FileVersionEntity,
        | 'date'
        | 'recordingStartDate'
        | 'recordingEndDate'
        | 'recordingDurationSeconds'
    >
> {
    return {
        ...(recordingTimes.startDate
            ? {
                  date: recordingTimes.startDate,
                  recordingStartDate: recordingTimes.startDate,
              }
            : {}),
        ...(recordingTimes.endDate
            ? { recordingEndDate: recordingTimes.endDate }
            : {}),
        ...(recordingTimes.durationSeconds === undefined
            ? {}
            : { recordingDurationSeconds: recordingTimes.durationSeconds }),
    };
}

/**
 * Copies the extracted recording bounds onto the file.
 */
export function applyRecordingTimes(
    file: FileEntity,
    recordingTimes: RecordingTimes,
): void {
    Object.assign(file, recordingTimeColumns(recordingTimes));
}
