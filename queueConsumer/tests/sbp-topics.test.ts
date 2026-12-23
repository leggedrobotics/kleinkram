import { gpsToUnixMs } from '@kleinkram/shared';
import { readSbpTopics } from '../src/file-processor/handlers/sbp-topics';
import {
    gpsTimeFrame,
    heartbeatFrame,
    pieces,
    posLlhFrame,
} from './sbp-fixtures';

const WEEK = 2343;
const START_MS = 216_743_000;
const WEEK_MS = 604_800_000;

/**
 * Two minutes of a receiver log: GPS_TIME and POS_LLH at 10 Hz with a 30 s
 * gap in the positions, a heartbeat every second, and two heartbeats before
 * the receiver knows the time.
 */
const receiverLog = (): Buffer => {
    const parts: Buffer[] = [heartbeatFrame(), heartbeatFrame()];
    for (let tenth = 0; tenth < 1200; tenth++) {
        const ms = START_MS + tenth * 100;
        const second = Math.floor(tenth / 10);
        parts.push(gpsTimeFrame(WEEK, ms));
        if (second < 40 || second >= 70)
            parts.push(posLlhFrame(ms, 47.3769, 8.5417, 4));
        if (tenth % 10 === 0) parts.push(heartbeatFrame());
    }
    return Buffer.concat(parts);
};

describe('SBP topics', () => {
    it('should store one topic per message type with counts, rate and coverage', async () => {
        const bytes = receiverLog();
        // windows far smaller than the file, so frames are cut at their ends
        const result = await readSbpTopics(pieces(bytes, 1000), {
            windowBytes: 4099,
        });

        const counts = Object.fromEntries(
            result.topics.map((topic) => [
                topic.name,
                [topic.type, Number(topic.nrMessages)],
            ]),
        );
        expect(counts).toEqual({
            MSG_HEARTBEAT: ['SBP 0xFFFF', 122],
            MSG_GPS_TIME: ['SBP 0x0102', 1200],
            MSG_POS_LLH: ['SBP 0x020A', 900],
        });

        const position = result.stats.get('MSG_POS_LLH');
        expect(position?.frequency).toBeCloseTo(899 / 119.9, 1);
        expect(position?.coverage).toHaveLength(2);
        expect(position?.coverage[0]?.[1]).toBeLessThan(41_000);
        expect(position?.coverage[1]?.[0]).toBeGreaterThan(69_000);
        // heartbeats carry no time
        expect(result.stats.get('MSG_HEARTBEAT')).toBeUndefined();
    });

    it('should take the recording window from the GPS time, 18 s behind UTC', async () => {
        const result = await readSbpTopics(pieces(receiverLog(), 65_536));
        const start = new Date(gpsToUnixMs(WEEK, START_MS));
        expect(start.toISOString()).toBe('2024-12-03T12:12:05.000Z');
        expect(result.recordingTimes.startDate).toEqual(start);
        expect(result.recordingTimes.endDate).toEqual(
            new Date(gpsToUnixMs(WEEK, START_MS + 119_900)),
        );
    });

    it('should carry positions over the end of a GPS week', async () => {
        const bytes = Buffer.concat([
            gpsTimeFrame(WEEK, WEEK_MS - 1000),
            posLlhFrame(WEEK_MS - 1000, 47, 8),
            posLlhFrame(WEEK_MS - 500, 47, 8),
            posLlhFrame(0, 47, 8),
            posLlhFrame(500, 47, 8),
        ]);
        const result = await readSbpTopics(pieces(bytes, 64));
        expect(result.recordingTimes.startDate).toEqual(
            new Date(gpsToUnixMs(WEEK, WEEK_MS - 1000)),
        );
        expect(result.recordingTimes.endDate).toEqual(
            new Date(gpsToUnixMs(WEEK + 1, 500)),
        );
    });

    it('if the receiver never has a valid time, should keep the topics without a window', async () => {
        const bytes = Buffer.concat([
            gpsTimeFrame(WEEK, START_MS, 0),
            posLlhFrame(START_MS, 47, 8),
            heartbeatFrame(),
        ]);
        const result = await readSbpTopics(pieces(bytes, 1024));
        expect(result.topics.map((topic) => topic.name)).toEqual([
            'MSG_GPS_TIME',
            'MSG_POS_LLH',
            'MSG_HEARTBEAT',
        ]);
        expect(result.recordingTimes).toEqual({});
    });

    it('should read a file without any GPS time with topics but no window', async () => {
        const bytes = Buffer.concat([heartbeatFrame(), heartbeatFrame()]);
        const result = await readSbpTopics(pieces(bytes, 1024));
        expect(result.topics).toEqual([
            expect.objectContaining({ name: 'MSG_HEARTBEAT', nrMessages: 2n }),
        ]);
        expect(result.recordingTimes).toEqual({});
    });

    it('should read a frame left cut at the very end as junk', async () => {
        const last = gpsTimeFrame(WEEK, START_MS);
        const bytes = Buffer.concat([heartbeatFrame(), last.subarray(0, -3)]);
        const result = await readSbpTopics(pieces(bytes, 4), {
            windowBytes: 8,
        });
        expect(result.topics.map((topic) => topic.name)).toEqual([
            'MSG_HEARTBEAT',
        ]);
    });
});
