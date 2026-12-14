import {
    decodeSbpPosLlh,
    SBP_FIX_MODES,
    scanSbpFrames,
} from '@kleinkram/shared';
import type { GeoPoint } from 'src/components/inspect-file/viewers/common/geo';
import {
    fetchByteRange,
    fetchSampledWindows,
    MAX_TRACK_POINTS,
    thin,
} from './log-preview';

/** Read in full; a larger file is sampled across its length. */
const SBP_HEAD_BYTES = 4 * 1024 * 1024;

/** Track colors by fix mode, from the least to the most precise. */
export const SBP_FIX_MODE_COLORS: ReadonlyMap<number, string> = new Map([
    [1, '#e53935'], // SPP
    [6, '#8e24aa'], // SBAS
    [2, '#fb8c00'], // DGNSS
    [3, '#1e88e5'], // float RTK
    [4, '#2e7d32'], // fixed RTK
    [5, '#757575'], // dead reckoning
]);

export const sbpFixModeName = (mode: number): string =>
    SBP_FIX_MODES.get(mode) ?? `Mode ${String(mode)}`;

export interface SbpTrackPoint extends GeoPoint {
    fixMode: number;
    color: string;
}

export interface SbpSummary {
    /** MSG_POS_LLH solutions read, by fix mode. */
    fixModes: Map<number, number>;
    positions: number;
    /** Bytes read in full from the start of the file. */
    scannedBytes: number;
    /** The rest of the file was sampled, not read. */
    truncated: boolean;
    track: SbpTrackPoint[];
}

const readPositions = (
    bytes: Uint8Array,
    contiguous: boolean,
    final: boolean,
): SbpTrackPoint[] => {
    const points: SbpTrackPoint[] = [];
    for (const frame of scanSbpFrames(bytes, { final }).frames) {
        const position = decodeSbpPosLlh(bytes, frame);
        if (!position) continue;
        points.push({
            lat: position.lat,
            lon: position.lon,
            fixMode: position.fixMode,
            color: SBP_FIX_MODE_COLORS.get(position.fixMode) ?? '#000000',
            gapBefore: !contiguous && points.length === 0,
        });
    }
    return points;
};

/**
 * The receiver's own solution (MSG_POS_LLH) of an SBP log, read without
 * downloading it: the first 4 MB whole, a larger file in windows sampled
 * across its length. The message counts are stored at ingestion.
 */
export async function loadSbpSummary(
    url: string,
    size: number,
): Promise<SbpSummary | undefined> {
    const head = await fetchByteRange(url, 0, SBP_HEAD_BYTES);
    if (!head) return undefined;
    const truncated = head.length < size;
    const { endOffset } = scanSbpFrames(head, { final: !truncated });

    const parts: SbpTrackPoint[][] = [readPositions(head, true, !truncated)];
    if (truncated)
        for (const window of await fetchSampledWindows(url, endOffset, size))
            parts.push(readPositions(window.bytes, window.contiguous, true));

    const track = parts.flat();
    if (track[0]) track[0].gapBefore = false;
    const fixModes = new Map<number, number>();
    for (const point of track)
        fixModes.set(point.fixMode, (fixModes.get(point.fixMode) ?? 0) + 1);

    return {
        fixModes,
        positions: track.length,
        scannedBytes: head.length,
        truncated,
        track: thin(track, MAX_TRACK_POINTS),
    };
}
