import { tumRecordingTimes } from '@kleinkram/shared';
import * as fsPromises from 'node:fs/promises';
import { RecordingTimes } from '../handlers/time';

/**
 * Bytes read from each end of a TUM file. A pose line is about a hundred
 * bytes, so this leaves room for a long comment header.
 */
export const TUM_PROBE_BYTES = 64 * 1024;

/**
 * The recording window of a TUM file of `size` bytes, given a way to read a
 * byte range of it (inclusive `start`, exclusive `end`).
 */
export const readTumRecordingTimes = async (
    size: number,
    readRange: (start: number, end: number) => Promise<Buffer>,
): Promise<RecordingTimes> => {
    if (size === 0) return {};
    const head = await readRange(0, Math.min(size, TUM_PROBE_BYTES));
    const tailStart = Math.max(0, size - TUM_PROBE_BYTES);
    const tail = tailStart === 0 ? head : await readRange(tailStart, size);
    return tumRecordingTimes(
        head.toString('utf8'),
        tail.toString('utf8'),
        tailStart === 0,
    );
};

export const readTumRecordingTimesFromFile = async (
    filePath: string,
): Promise<RecordingTimes> => {
    const handle = await fsPromises.open(filePath, 'r');
    try {
        const { size } = await handle.stat();
        return await readTumRecordingTimes(size, async (start, end) => {
            const buffer = Buffer.alloc(end - start);
            const { bytesRead } = await handle.read(
                buffer,
                0,
                end - start,
                start,
            );
            return buffer.subarray(0, bytesRead);
        });
    } finally {
        await handle.close();
    }
};

/** Same as {@link readTumRecordingTimesFromFile}, over HTTP range requests. */
export const readTumRecordingTimesFromUrl = async (
    url: string,
    size: number,
): Promise<RecordingTimes> =>
    readTumRecordingTimes(size, async (start, end) => {
        const response = await fetch(url, {
            headers: { Range: `bytes=${String(start)}-${String(end - 1)}` },
        });
        if (!response.ok) {
            throw new Error(`HTTP ${String(response.status)} reading ${url}`);
        }
        const body = Buffer.from(await response.arrayBuffer());
        // a server that ignores the range sends the whole object
        return response.status === 206 ? body : body.subarray(start, end);
    });
