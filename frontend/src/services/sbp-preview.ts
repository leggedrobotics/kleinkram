import {
    decodeSbpPosLlh,
    SBP_FIX_MODES,
    sbpObsSignalCount,
    sbpPosLlhFixMode,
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
    /** MSG_POS_LLH solutions read by fix mode, those without a fix included. */
    fixModes: Map<number, number>;
    positions: number;
    /** MSG_OBS read, and how many of them carry at least one signal. */
    observations: number;
    observationsWithSignals: number;
    /** Bytes read in full from the start of the file. */
    scannedBytes: number;
    /** Parts of the file were skipped: the solutions are a sample. */
    truncated: boolean;
    track: SbpTrackPoint[];
}

interface SbpRead {
    fixModes: Map<number, number>;
    solutions: number;
    observations: number;
    observationsWithSignals: number;
    points: SbpTrackPoint[];
    /** The last solution read had no usable position. */
    gap: boolean;
}

const readSolutions = (
    bytes: Uint8Array,
    contiguous: boolean,
    final: boolean,
    into: SbpRead,
): void => {
    // A solution without a usable position breaks the line on the map.
    if (!contiguous) into.gap = true;
    for (const frame of scanSbpFrames(bytes, { final }).frames) {
        const signals = sbpObsSignalCount(frame);
        if (signals !== undefined) {
            into.observations += 1;
            if (signals > 0) into.observationsWithSignals += 1;
            continue;
        }
        const fixMode = sbpPosLlhFixMode(bytes, frame);
        if (fixMode === undefined) continue;
        into.fixModes.set(fixMode, (into.fixModes.get(fixMode) ?? 0) + 1);
        into.solutions += 1;
        const position = decodeSbpPosLlh(bytes, frame);
        if (!position) {
            into.gap = true;
            continue;
        }
        into.points.push({
            lat: position.lat,
            lon: position.lon,
            fixMode: position.fixMode,
            color: SBP_FIX_MODE_COLORS.get(position.fixMode) ?? '#000000',
            gapBefore: into.gap,
        });
        into.gap = false;
    }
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
    const headOnly = head.length < size;
    const { endOffset } = scanSbpFrames(head, { final: !headOnly });

    const read: SbpRead = {
        fixModes: new Map(),
        solutions: 0,
        observations: 0,
        observationsWithSignals: 0,
        points: [],
        gap: false,
    };
    readSolutions(head, true, !headOnly, read);
    const windows = headOnly
        ? await fetchSampledWindows(url, endOffset, size)
        : [];
    for (const window of windows)
        readSolutions(window.bytes, window.contiguous, true, read);
    const truncated =
        headOnly &&
        (windows.length === 0 || windows.some((window) => !window.contiguous));

    const track = read.points;
    if (track[0]) track[0].gapBefore = false;

    return {
        fixModes: read.fixModes,
        positions: read.solutions,
        observations: read.observations,
        observationsWithSignals: read.observationsWithSignals,
        scannedBytes: head.length,
        truncated,
        track: thin(track, MAX_TRACK_POINTS),
    };
}
