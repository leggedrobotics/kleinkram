import { FileAuditService } from '@backend-common/audit/file-audit.service';
import { FileEventEntity } from '@backend-common/entities/file/file-event.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import environment from '@backend-common/environment';
import { FactoryProvider, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { S3CompatibleAdapter } from './s3-compatible-adapter';
import { SeaweedFsAdapter } from './seaweedfs-adapter';
import { StorageAuthService } from './storage-auth.service';
import { S3ClientContainer, S3ClientFactory } from './storage-config.factory';
import { StorageMetricsService } from './storage-metrics.service';
import { StorageSetupService } from './storage-setup.service';
import { StoragePort } from './types';

const bucketProvider = (
    token: string,
    bucketName: () => string,
): FactoryProvider<StoragePort> => ({
    provide: token,
    useFactory: (
        clients: S3ClientContainer,
        auth: StorageAuthService,
        metrics: StorageMetricsService,
    ) =>
        environment.STORAGE_BACKEND === 'seaweedfs'
            ? new SeaweedFsAdapter(bucketName(), clients, auth, metrics)
            : new S3CompatibleAdapter(bucketName(), clients, auth),
    inject: ['S3_CLIENTS', StorageAuthService, StorageMetricsService],
});

@Module({
    imports: [
        TypeOrmModule.forFeature([FileEventEntity, FileEntity, MissionEntity]),
    ],
    providers: [
        FileAuditService,
        S3ClientFactory,
        StorageMetricsService,
        StorageAuthService,
        bucketProvider(
            'DataStorageBucket',
            () => environment.S3_DATA_BUCKET_NAME,
        ),
        bucketProvider(
            'ArtifactStorageBucket',
            () => environment.S3_ARTIFACTS_BUCKET_NAME,
        ),
        bucketProvider(
            'ScriptStorageBucket',
            () => environment.S3_SCRIPTS_BUCKET_NAME,
        ),
        StorageSetupService,
    ],
    exports: [
        FileAuditService,
        'DataStorageBucket',
        'ArtifactStorageBucket',
        'ScriptStorageBucket',
    ],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class
export class StorageModule {}
