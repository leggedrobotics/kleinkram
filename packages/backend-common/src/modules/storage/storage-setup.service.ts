import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { StoragePort } from './types';

/** Configures the buckets that browsers and clients access directly. */
@Injectable()
export class StorageSetupService implements OnModuleInit {
    constructor(
        @Inject('DataStorageBucket') private readonly data: StoragePort,
        @Inject('ArtifactStorageBucket')
        private readonly artifacts: StoragePort,
    ) {}

    async onModuleInit(): Promise<void> {
        await this.data.configureBucket();
        await this.artifacts.configureBucket();
    }
}
