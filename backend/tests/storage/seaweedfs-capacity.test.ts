import { seaweedfsCapacity } from '@kleinkram/backend-common/modules/storage/seaweedfs-capacity';
import { parsePrometheusMetrics } from '@kleinkram/backend-common/modules/storage/storage-metrics.service';

const GIB = 1024 * 1024 * 1024;

/** Disk and volume metrics of a SeaweedFS whose `-dir` sits on a share that other data fills up. */
function metricsText({
    diskAll,
    diskFree,
    maxVolumes,
    volumeSizes,
}: {
    diskAll: number;
    diskFree: number;
    maxVolumes?: number;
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
