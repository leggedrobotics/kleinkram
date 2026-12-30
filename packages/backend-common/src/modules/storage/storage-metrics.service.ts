import {
    credentials,
    loadPackageDefinition,
    ServiceClientConstructor,
    ServiceError,
} from '@grpc/grpc-js';
import { fromJSON } from '@grpc/proto-loader';
import {
    Injectable,
    InternalServerErrorException,
    Logger,
} from '@nestjs/common';
import { filerGrpcAddress } from './seaweedfs-filer';
import { StorageSystemMetrics } from './types';

const DEADLINE_MS = 2000;
/**
 * SeaweedFS's own figures trail by a volume heartbeat, so figures this young
 * are as good as a new call; `weed mount` refreshes its `df` at the same pace.
 */
const REFRESH_AFTER_MS = 20_000;
/**
 * How long the last figures stand in while SeaweedFS cannot be reached. The
 * limit keeps old figures from approving uploads onto a disk that has filled
 * up since.
 */
const KEEP_FOR_MS = 5 * 60_000;
/**
 * How long a failed call stands for SeaweedFS's answer while there are no
 * usable figures, so that uploads do not each wait for the deadline when the
 * filer is down or absent.
 */
const RETRY_AFTER_MS = 30_000;

/** The part of SeaweedFS's `filer.proto` that the storage capacity needs. */
const FILER_PROTO: Parameters<typeof fromJSON>[0] = {
    nested: {
        // The package name is part of the gRPC method path.
        // eslint-disable-next-line @typescript-eslint/naming-convention
        filer_pb: {
            nested: {
                SeaweedFiler: {
                    methods: {
                        Statistics: {
                            requestType: 'StatisticsRequest',
                            responseType: 'StatisticsResponse',
                            comment: '',
                        },
                    },
                },
                StatisticsRequest: {
                    fields: {
                        replication: { type: 'string', id: 1 },
                        collection: { type: 'string', id: 2 },
                        ttl: { type: 'string', id: 3 },
                        diskType: { type: 'string', id: 4 },
                    },
                },
                StatisticsResponse: {
                    fields: {
                        totalSize: { type: 'uint64', id: 4 },
                        usedSize: { type: 'uint64', id: 5 },
                        fileCount: { type: 'uint64', id: 6 },
                    },
                },
            },
        },
    },
};

export interface FilerStatistics {
    totalSize: number;
    usedSize: number;
}

type StatisticsCall = (
    request: Record<string, never>,
    options: { deadline: number },
    callback: (error: ServiceError | null, response?: FilerStatistics) => void,
) => void;

/**
 * The storage figures of this SeaweedFS as SeaweedFS computes them itself:
 * used is the size of its volumes, and total is its volume slots
 * (`-volume.max` × `-master.volumeSizeLimitMB`), capped at the used space plus
 * the free space on the disks. The master knows its own size limit and slot
 * count, so they need no configuration here.
 */
export function capacityFromStatistics(
    statistics: FilerStatistics,
): StorageSystemMetrics {
    const usedBytes = statistics.usedSize;
    return {
        usedBytes,
        // Volumes written under a larger size limit can hold more than their
        // slots; the bar then reads full rather than over 100%.
        totalBytes: Math.max(statistics.totalSize, usedBytes),
        usedInodes: 0,
        totalInodes: 0,
    };
}

@Injectable()
export class StorageMetricsService {
    private statistics?: StatisticsCall;
    private last?: { metrics: StorageSystemMetrics; at: number };
    private refreshing?: Promise<StorageSystemMetrics>;
    private failedAt?: number;

    /**
     * Answers from the last figures and refreshes them in the background, so
     * an upload request waits for SeaweedFS only when there are no usable
     * figures at all, and then at most once per `RETRY_AFTER_MS`.
     */
    async getSystemMetrics(): Promise<StorageSystemMetrics> {
        const last = this.last;
        const age = last ? this.now() - last.at : Infinity;
        if (last && age < REFRESH_AFTER_MS) return last.metrics;

        if (last && age < KEEP_FOR_MS) {
            this.refresh().catch((error: unknown) => {
                Logger.warn(
                    `Refreshing the storage figures failed, keeping the last ones: ${String(error)}`,
                    'StorageMetricsService',
                );
            });
            return last.metrics;
        }

        if (
            this.failedAt !== undefined &&
            this.now() - this.failedAt < RETRY_AFTER_MS
        ) {
            throw new InternalServerErrorException(
                'Failed to fetch storage metrics',
            );
        }

        try {
            return await this.refresh();
        } catch (error) {
            throw new InternalServerErrorException(
                'Failed to fetch storage metrics',
                { cause: error as Error },
            );
        }
    }

    protected now(): number {
        return Date.now();
    }

    /** Callers that ask while a call is under way share it. */
    private refresh(): Promise<StorageSystemMetrics> {
        this.refreshing ??= this.fetchStatistics()
            .then((statistics) => {
                const metrics = capacityFromStatistics(statistics);
                this.last = { metrics, at: this.now() };
                this.failedAt = undefined;
                return metrics;
            })
            .catch((error: unknown) => {
                this.failedAt = this.now();
                throw error;
            })
            .finally(() => {
                this.refreshing = undefined;
            });
        return this.refreshing;
    }

    private fetchStatistics(): Promise<FilerStatistics> {
        const statistics = this.statisticsCall();
        return new Promise((resolve, reject) => {
            statistics(
                {},
                { deadline: Date.now() + DEADLINE_MS },
                (error, response) => {
                    if (error || !response) {
                        reject(error ?? new Error('empty response'));
                        return;
                    }
                    resolve(response);
                },
            );
        });
    }

    private statisticsCall(): StatisticsCall {
        if (!this.statistics) {
            const definition = fromJSON(FILER_PROTO, {
                longs: Number,
                defaults: true,
            });
            const filerPb = loadPackageDefinition(definition).filer_pb as {
                SeaweedFiler: ServiceClientConstructor;
            };
            const client = new filerPb.SeaweedFiler(
                filerGrpcAddress(),
                credentials.createInsecure(),
            );
            this.statistics = (client.Statistics as StatisticsCall).bind(
                client,
            );
        }
        return this.statistics;
    }
}
