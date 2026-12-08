import { KEEP_UPDATED_AT } from '@kleinkram/backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { recomputeRecordingRangeOfFiles } from '@kleinkram/backend-common/services/mission-recording-range';
import { FileType } from '@kleinkram/shared';
import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import { IsNull, Not, Repository } from 'typeorm';
import logger from '../logger';
import { recordingTimeColumns } from './handlers/abstract-metadata.service';
import { Db3MetadataService } from './handlers/db3-metadata.service';
import { McapMetadataService } from './handlers/mcap-metadata.service';
import { RosBagMetadataService } from './handlers/rosbag-metadata.service';
import { RecordingTimes } from './handlers/time';
import { readTumRecordingTimesFromUrl } from './helper/tum-recording-times';

const PRESIGNED_URL_TTL_SECONDS = 60 * 60;

/**
 * Recovers `recordingStartDate` / `recordingEndDate` for files that were
 * ingested before those columns existed, or while the MCAP extractor still
 * looked for the recording start in a header field that does not exist (which
 * silently left every MCAP with its upload time as start date).
 */
@Injectable()
export class RecordingTimesBackfillService {
    constructor(
        @InjectRepository(FileEntity)
        private readonly fileRepo: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly mcapMetadataService: McapMetadataService,
        private readonly rosBagMetadataService: RosBagMetadataService,
        private readonly db3MetadataService: Db3MetadataService,
    ) {}

    /**
     * Fills in the recording window of a single file.
     *
     * @returns whether the file now has a recording start.
     */
    async backfillFile(fileUuid: string): Promise<boolean> {
        const file = await this.fileRepo.findOne({
            where: { uuid: fileUuid },
        });

        if (!file) {
            logger.warn(`[Backfill] File ${fileUuid} not found, skipping.`);
            return false;
        }

        if (file.recordingStartDate) return true;

        const recordingTimes =
            (await this.inheritFromRelatedFile(file)) ??
            (await this.probeRecordingTimes(file));

        // Reading the object takes long enough for the file to be renamed,
        // moved or rehashed in the meantime, so only the columns this job owns
        // are written rather than the entity we loaded before the read. The
        // `IsNull` guard makes that a no-op if another worker got there first,
        // and scoping the update to the version we probed makes it a no-op if
        // a new version was uploaded instead.
        // `updatedAt` is left alone: the backfill only recovers data the file
        // always had, and bumping it made every project with a backfilled file
        // show up as just updated.
        await this.fileRepo.manager.update(
            FileVersionEntity,
            { uuid: file.storageUuid, recordingStartDate: IsNull() },
            {
                ...recordingTimeColumns(recordingTimes ?? {}),
                recordingTimesCheckedAt: new Date(),
                ...KEEP_UPDATED_AT,
            },
        );

        // the file may have moved during the read, so its mission is looked up
        // again rather than taken from the entity loaded before
        if (recordingTimes?.startDate || recordingTimes?.endDate) {
            await recomputeRecordingRangeOfFiles(this.fileRepo.manager, [
                fileUuid,
            ]);
        }

        if (!recordingTimes?.startDate) {
            logger.debug(
                `[Backfill] No recording start found for ${file.filename} (${fileUuid})`,
            );
            return false;
        }

        logger.debug(
            `[Backfill] Recovered recording window of ${file.filename} (${fileUuid})`,
        );

        return true;
    }

    /**
     * A converted file and its source hold the same messages, so a relative
     * that already knows its window spares us reading the object at all.
     */
    private async inheritFromRelatedFile(
        file: FileEntity,
    ): Promise<RecordingTimes | undefined> {
        const related = await this.fileRepo.findOne({
            where: [
                // the file this one was converted from
                {
                    derivedFiles: { uuid: file.uuid },
                    activeVersion: { recordingStartDate: Not(IsNull()) },
                },
                // a file that was converted from this one
                {
                    parent: { uuid: file.uuid },
                    activeVersion: { recordingStartDate: Not(IsNull()) },
                },
            ],
        });

        if (!related?.recordingStartDate) return undefined;

        return {
            startDate: related.recordingStartDate,
            ...(related.recordingEndDate
                ? { endDate: related.recordingEndDate }
                : {}),
            ...(typeof related.recordingDurationSeconds === 'number'
                ? { durationSeconds: related.recordingDurationSeconds }
                : {}),
        };
    }

    private async probeRecordingTimes(
        file: FileEntity,
    ): Promise<RecordingTimes | undefined> {
        try {
            switch (file.type) {
                case FileType.MCAP: {
                    return await this.mcapMetadataService.probeRecordingTimesFromUrl(
                        await this.presignedUrl(file),
                    );
                }
                case FileType.BAG: {
                    return await this.rosBagMetadataService.probeRecordingTimesFromUrl(
                        await this.presignedUrl(file),
                    );
                }
                case FileType.DB3: {
                    return await this.probeDb3(file);
                }
                case FileType.TUM: {
                    // the ranges are read from both ends, so the size is needed
                    const size = file.size;
                    if (!size) return undefined;
                    return await readTumRecordingTimesFromUrl(
                        await this.presignedUrl(file),
                        size,
                    );
                }
                default: {
                    return undefined;
                }
            }
        } catch (error: unknown) {
            logger.error(
                `[Backfill] Failed to read recording times of ${file.filename} (${file.uuid}): ${String(error)}`,
            );
            return undefined;
        }
    }

    /**
     * sqlite cannot be read over range requests, so db3 files have to be
     * pulled down in full before they can be inspected.
     */
    private async probeDb3(file: FileEntity): Promise<RecordingTimes> {
        const workDirectory = await fsPromises.mkdtemp(
            path.join('/tmp', 'recording-times-'),
        );
        const localPath = path.join(workDirectory, `${file.uuid}.db3`);

        try {
            await this.dataStorage.downloadFile(file.storageUuid, localPath);
            return this.db3MetadataService.probeRecordingTimesFromLocalFile(
                localPath,
            );
        } finally {
            await fsPromises.rm(workDirectory, {
                recursive: true,
                force: true,
            });
        }
    }

    private async presignedUrl(file: FileEntity): Promise<string> {
        return this.dataStorage.getInternalPresignedDownloadUrl(
            file.storageUuid,
            PRESIGNED_URL_TTL_SECONDS,
        );
    }
}
