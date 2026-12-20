import { Logger } from '@nestjs/common';
import { S3CompatibleAdapter } from './s3-compatible-adapter';
import { renameInFiler } from './seaweedfs-filer';
import { StorageAuthService } from './storage-auth.service';
import { S3ClientContainer } from './storage-config.factory';
import { StorageMetricsService } from './storage-metrics.service';
import { StorageSystemMetrics } from './types';

const logger = new Logger('SeaweedFsAdapter');

/**
 * A bucket on SeaweedFS. Its filer renames objects without copying them and
 * reports the capacity of the whole SeaweedFS instance.
 */
export class SeaweedFsAdapter extends S3CompatibleAdapter {
    override readonly canRenameWithoutCopy = true;

    constructor(
        bucketName: string,
        clients: S3ClientContainer,
        authService: StorageAuthService,
        private readonly metricsService: StorageMetricsService,
    ) {
        super(bucketName, clients, authService);
    }

    override async capacity(): Promise<StorageSystemMetrics> {
        return this.metricsService.getSystemMetrics();
    }

    protected override async rename(
        sourceObjectName: string,
        targetObjectName: string,
    ): Promise<boolean> {
        return renameInFiler(
            this.bucketName,
            sourceObjectName,
            targetObjectName,
        ).catch((error: unknown) => {
            logger.warn(
                `Renaming ${sourceObjectName} in the SeaweedFS filer failed, ` +
                    `copying it instead: ${String(error)}`,
            );
            return false;
        });
    }
}
