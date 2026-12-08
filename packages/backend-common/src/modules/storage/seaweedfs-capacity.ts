import { MetricPoint, PrometheusMetrics } from './storage-metrics.service';
import { StorageSystemMetrics } from './types';

const BYTES_PER_MIB = 1024 * 1024;

function pointsOf(
    metrics: PrometheusMetrics,
    name: string,
): MetricPoint[] | undefined {
    return metrics[name] as MetricPoint[] | undefined;
}

function sumOf(
    metrics: PrometheusMetrics,
    name: string,
    type?: string,
): number | undefined {
    const points = pointsOf(metrics, name)?.filter(
        (point) =>
            Number.isFinite(point.value) &&
            (type === undefined || point.labels.type === type),
    );
    if (!points || points.length === 0) return undefined;
    return points.reduce((sum, point) => sum + point.value, 0);
}

/**
 * Storage of this SeaweedFS instance, from its Prometheus metrics.
 *
 * The file system under `-dir` can be shared with other data (another
 * instance on the same NAS share, for example), so its usage only bounds the
 * free space. What this instance holds is the size of its own volumes, and
 * what it can take in total is limited by its volume slots
 * (`-volume.max` × `-master.volumeSizeLimitMB`) and the free space on disk,
 * whichever is smaller. Volumes written under a larger size limit stay as
 * large as they are, so the slots still free count on top of them.
 *
 * The slots count only when the size limit is given, which an operator sets
 * together with a fixed `-volume.max`. With `-volume.max=0` SeaweedFS derives
 * the slot count from the free disk space, so the disk alone limits the
 * capacity.
 *
 * @returns undefined when the metrics carry no disk figures at all
 */
export function seaweedfsCapacity(
    metrics: PrometheusMetrics,
    volumeSizeLimitMib: number | undefined,
): StorageSystemMetrics | undefined {
    const diskTotal =
        sumOf(metrics, 'seaweedfs_master_disk_total_bytes') ??
        sumOf(metrics, 'SeaweedFS_volumeServer_resource', 'all');
    const diskFree =
        sumOf(metrics, 'seaweedfs_master_disk_free_bytes') ??
        sumOf(metrics, 'SeaweedFS_volumeServer_resource', 'free');
    if (diskTotal === undefined && diskFree === undefined) return undefined;

    const total = diskTotal ?? 0;
    const free = diskFree ?? 0;
    const volumesSize = sumOf(
        metrics,
        'SeaweedFS_volumeServer_total_disk_size',
        'normal',
    );
    if (volumesSize === undefined) {
        return {
            usedBytes: total - free,
            totalBytes: total,
            usedInodes: 0,
            totalInodes: 0,
        };
    }

    const maxVolumes = sumOf(metrics, 'SeaweedFS_volumeServer_max_volumes');
    const volumeCount = sumOf(
        metrics,
        'SeaweedFS_volumeServer_volumes',
        'volume',
    );
    let volumeSlotsBytes = Infinity;
    if (
        volumeSizeLimitMib !== undefined &&
        maxVolumes !== undefined &&
        maxVolumes > 0
    ) {
        const volumeBytes = volumeSizeLimitMib * BYTES_PER_MIB;
        const freeSlots = Math.max(maxVolumes - (volumeCount ?? maxVolumes), 0);
        volumeSlotsBytes = Math.max(
            maxVolumes * volumeBytes,
            volumesSize + freeSlots * volumeBytes,
        );
    }
    const capacity = Math.min(volumeSlotsBytes, volumesSize + free);

    return {
        usedBytes: volumesSize,
        totalBytes: Math.max(capacity, volumesSize),
        usedInodes: 0,
        totalInodes: 0,
    };
}
