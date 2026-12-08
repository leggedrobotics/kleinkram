import environment from '@kleinkram/backend-common/environment';
import { seaweedfsCapacity } from '@kleinkram/backend-common/modules/storage/seaweedfs-capacity';
import { parsePrometheusMetrics } from '@kleinkram/backend-common/modules/storage/storage-metrics.service';

const GIB = 1024 * 1024 * 1024;

/** Disk and volume metrics of a SeaweedFS whose `-dir` sits on a share that other data fills up. */
function metricsText({
    diskAll,
    diskFree,
    maxVolumes,
    volumeCount,
    volumeSizes,
}: {
    diskAll: number;
    diskFree: number;
    maxVolumes?: number;
    volumeCount?: number;
    volumeSizes?: Record<string, number>;
}): string {
    const lines = [
        '# HELP SeaweedFS_volumeServer_resource Resource usage',
        '# TYPE SeaweedFS_volumeServer_resource gauge',
        `SeaweedFS_volumeServer_resource{name="/data",type="all"} ${String(diskAll)}`,
        `SeaweedFS_volumeServer_resource{name="/data",type="free"} ${String(diskFree)}`,
        `SeaweedFS_volumeServer_resource{name="/data",type="used"} ${String(diskAll - diskFree)}`,
    ];
    if (maxVolumes !== undefined) {
        lines.push(`SeaweedFS_volumeServer_max_volumes ${String(maxVolumes)}`);
    }
    if (volumeCount !== undefined) {
        lines.push(
            `SeaweedFS_volumeServer_volumes{collection="data",type="volume"} ${String(volumeCount)}`,
        );
    }
    for (const [collection, size] of Object.entries(volumeSizes ?? {})) {
        lines.push(
            `SeaweedFS_volumeServer_total_disk_size{collection="${collection}",type="normal"} ${String(size)}`,
            `SeaweedFS_volumeServer_total_disk_size{collection="${collection}",type="deleted_bytes"} ${String(size / 10)}`,
        );
    }
    return lines.join('\n');
}

describe('SeaweedFS Storage Capacity', () => {
    it('should read a metric without labels', () => {
        const metrics = parsePrometheusMetrics(
            'SeaweedFS_volumeServer_max_volumes 85\n',
        );

        expect(metrics.SeaweedFS_volumeServer_max_volumes).toEqual([
            { labels: {}, value: 85 },
        ]);
    });

    it('should count only its own volumes as used and its volume slots as capacity on a shared disk', () => {
        const metrics = parsePrometheusMetrics(
            metricsText({
                diskAll: 53.69e12,
                diskFree: 4.16e12,
                maxVolumes: 85,
                volumeSizes: { data: 16.13e9, dbdumps: 1.33e9 },
            }),
        );

        expect(seaweedfsCapacity(metrics, 1024)).toEqual({
            usedBytes: 17.46e9,
            totalBytes: 85 * GIB,
            usedInodes: 0,
            totalInodes: 0,
        });
    });

    it('if the disk has less free space than the free volume slots, should cap the capacity at the free disk space', () => {
        const metrics = parsePrometheusMetrics(
            metricsText({
                diskAll: 53.69e12,
                diskFree: 4.16e12,
                maxVolumes: 2000,
                volumeSizes: { data: 49.4e12 },
            }),
        );

        expect(seaweedfsCapacity(metrics, 30_720)?.totalBytes).toBe(
            49.4e12 + 4.16e12,
        );
    });

    it('if no volume size limit is given, should limit the capacity by the disk only', () => {
        const metrics = parsePrometheusMetrics(
            metricsText({
                diskAll: 53.69e12,
                diskFree: 4.16e12,
                maxVolumes: 85,
                volumeSizes: { data: 16.13e9, dbdumps: 1.33e9 },
            }),
        );

        expect(seaweedfsCapacity(metrics, undefined)).toEqual({
            usedBytes: 17.46e9,
            totalBytes: 17.46e9 + 4.16e12,
            usedInodes: 0,
            totalInodes: 0,
        });
    });

    it('if the volumes hold more than the volume slots allow, should report the capacity as full', () => {
        const metrics = parsePrometheusMetrics(
            metricsText({
                diskAll: 1e12,
                diskFree: 0.5e12,
                maxVolumes: 10,
                volumeSizes: { data: 20 * GIB },
            }),
        );

        expect(seaweedfsCapacity(metrics, 1024)).toMatchObject({
            usedBytes: 20 * GIB,
            totalBytes: 20 * GIB,
        });
    });

    it('if volumes written under a larger size limit fill more than their slots, should still count the free slots as capacity', () => {
        const metrics = parsePrometheusMetrics(
            metricsText({
                diskAll: 1e12,
                diskFree: 0.5e12,
                maxVolumes: 85,
                volumeCount: 4,
                volumeSizes: { data: 120 * GIB },
            }),
        );

        expect(seaweedfsCapacity(metrics, 1024)?.totalBytes).toBe(
            (120 + 81) * GIB,
        );
    });

    it('if a sample is not a number, should leave it out of the sums', () => {
        const metrics = parsePrometheusMetrics(
            `${metricsText({ diskAll: 1000, diskFree: 200 })}\nSeaweedFS_volumeServer_resource{name="/other",type="free"} NaN`,
        );

        expect(seaweedfsCapacity(metrics, 1024)).toMatchObject({
            usedBytes: 800,
            totalBytes: 1000,
        });
    });

    it('if the lines end in CRLF, should still read them', () => {
        const metrics = parsePrometheusMetrics(
            'SeaweedFS_volumeServer_max_volumes 85\r\n',
        );

        expect(metrics.SeaweedFS_volumeServer_max_volumes).toEqual([
            { labels: {}, value: 85 },
        ]);
    });

    it('if the volume sizes are missing, should report the usage of the disk', () => {
        const metrics = parsePrometheusMetrics(
            metricsText({ diskAll: 1000, diskFree: 200 }),
        );

        expect(seaweedfsCapacity(metrics, 1024)).toMatchObject({
            usedBytes: 800,
            totalBytes: 1000,
        });
    });

    it('if there are no disk metrics, should return undefined', () => {
        const metrics = parsePrometheusMetrics(
            'SeaweedFS_volumeServer_max_volumes 85\n',
        );

        expect(seaweedfsCapacity(metrics, 1024)).toBeUndefined();
    });
});

describe('SeaweedFS Volume Size Limit Setting', () => {
    const original = process.env.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB;

    afterEach(() => {
        if (original === undefined) {
            delete process.env.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB;
        } else {
            process.env.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB = original;
        }
    });

    it('if unset, should be undefined', () => {
        delete process.env.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB;

        expect(environment.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB).toBeUndefined();
    });

    it('if set to a positive whole number, should return it', () => {
        process.env.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB = '1024';

        expect(environment.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB).toBe(1024);
    });

    it.each(['0', '-1', '1024.5', '1024MiB', 'abc', 'Infinity'])(
        'if set to %s, should throw',
        (value) => {
            process.env.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB = value;

            expect(() => environment.SEAWEEDFS_VOLUME_SIZE_LIMIT_MB).toThrow(
                'SEAWEEDFS_VOLUME_SIZE_LIMIT_MB',
            );
        },
    );
});
