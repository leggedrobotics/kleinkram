import { gpsToUnixMs, novatelCrc32 } from '@kleinkram/shared';
import { Readable } from 'node:stream';
import {
    readLogTopics,
    TEXT_LOG_TOPIC_TYPE,
} from '../src/file-processor/handlers/log-topics';

const WEEK = 2343;
const START_MS = 216_743_000;
const startDate = new Date(gpsToUnixMs(WEEK, START_MS));

const withCrc = (frame: Buffer): Buffer => {
    const crc = Buffer.alloc(4);
    crc.writeUInt32LE(novatelCrc32(frame));
    return Buffer.concat([frame, crc]);
};

const longFrame = (id: number, body: Buffer, milliseconds: number): Buffer => {
    const header = Buffer.alloc(28);
    header.set([0xaa, 0x44, 0x12, 28]);
    header.writeUInt16LE(id, 4);
    header.writeUInt16LE(body.length, 8);
    header.writeUInt8(180, 13); // FINESTEERING
    header.writeUInt16LE(WEEK, 14);
    header.writeUInt32LE(milliseconds, 16);
    return withCrc(Buffer.concat([header, body]));
};

const shortFrame = (id: number, body: Buffer, milliseconds: number): Buffer => {
    const header = Buffer.alloc(12);
    header.set([0xaa, 0x44, 0x13, body.length]);
    header.writeUInt16LE(id, 4);
    header.writeUInt16LE(WEEK, 6);
    header.writeUInt32LE(milliseconds, 8);
    return withCrc(Buffer.concat([header, body]));
};

const asciiFrame = (content: string): Buffer => {
    const crc = novatelCrc32(Buffer.from(content))
        .toString(16)
        .padStart(8, '0');
    return Buffer.from(`#${content}*${crc}\r\n`);
};

const asciiBestpos = (milliseconds: number): Buffer =>
    asciiFrame(
        `BESTPOSA,COM1,0,72.5,FINESTEERING,${String(WEEK)},${(milliseconds / 1000).toFixed(3)},02000020,cdba,16809;SOL_COMPUTED,PPP,46.94156186,7.13903077,141.2731,47.6000,WGS84,0.0291,0.0274,0.0512,"TSTR",3.000,0.000,38,33,33,30,00,00,7f,37`,
    );

/**
 * Two minutes of a receiver log: RAWIMUSX at 10 Hz, BESTPOS at 1 Hz in
 * binary and ASCII, an RXCONFIG dump without time, and a 30 s stretch in
 * the middle where the IMU stopped.
 */
const receiverLog = (): Buffer => {
    const parts: Buffer[] = [
        // anchors the abbreviated lines, which are only trusted after a CRC frame
        longFrame(42, Buffer.alloc(72), START_MS),
        Buffer.from('<RXCONFIG FILE 337 35.5 SATTIME 0 0.000 0a000000\r\n'),
        Buffer.from('<     ADJUST1PPS FILE 337 35.5 SATTIME 0 0.000\r\n'),
    ];
    for (let tenth = 0; tenth < 1200; tenth++) {
        const ms = START_MS + tenth * 100;
        const second = Math.floor(tenth / 10);
        if (second < 40 || second >= 70)
            parts.push(shortFrame(1462, Buffer.alloc(40, tenth % 251), ms));
        if (tenth % 10 === 0) {
            parts.push(longFrame(42, Buffer.alloc(72), ms), asciiBestpos(ms));
        }
    }
    return Buffer.concat(parts);
};

/** The bytes as a stream of `size`-byte pieces, as a download arrives. */
const pieces = (bytes: Buffer, size: number): AsyncIterable<Uint8Array> => {
    const chunks: Buffer[] = [];
    for (let at = 0; at < bytes.length; at += size)
        chunks.push(bytes.subarray(at, at + size));
    return Readable.from(chunks);
};

describe('Log topics', () => {
    test('should store one topic per NovAtel message type with its rate and coverage', async () => {
        const log = receiverLog();
        // Small windows, so plenty of frames are cut and read again.
        const result = await readLogTopics(pieces(log, 1000), {
            windowBytes: 7000,
        });

        expect(result.format).toBe('novatel');
        const byName = new Map(result.topics.map((t) => [t.name, t]));
        expect(new Set(byName.keys())).toEqual(
            new Set(['BESTPOS', 'RAWIMUSX', 'RXCONFIG']),
        );
        expect(byName.get('RAWIMUSX')).toMatchObject({
            type: 'binary · short',
            nrMessages: 900n,
        });
        // Binary and ASCII frames of one log are one topic.
        expect(byName.get('BESTPOS')).toMatchObject({
            type: 'binary, ASCII',
            nrMessages: 241n,
        });
        expect(byName.get('RXCONFIG')).toMatchObject({
            type: 'abbrev. ASCII',
            nrMessages: 1n,
        });

        expect(result.recordingTimes.startDate).toEqual(startDate);
        expect(result.recordingTimes.endDate).toEqual(
            new Date(startDate.getTime() + 119_900),
        );

        const imu = result.stats.get('RAWIMUSX');
        expect(imu?.frequency).toBeCloseTo(900 / 119.9, 1);
        // the IMU pause shows as a hole in its coverage
        expect(imu?.coverage).toHaveLength(2);
        expect(imu?.coverage[0]?.[1]).toBeLessThan(41_000);
        expect(imu?.coverage[1]?.[0]).toBeGreaterThan(69_000);
        expect(result.stats.get('BESTPOS')?.coverage).toHaveLength(1);
        // no time, so no statistics
        expect(result.stats.has('RXCONFIG')).toBe(false);
    });

    test('should give the same result whatever the window size', async () => {
        const log = receiverLog();
        const small = await readLogTopics(pieces(log, 333), {
            windowBytes: 4096,
        });
        const whole = await readLogTopics(pieces(log, log.length));
        expect(small.topics).toEqual(whole.topics);
    });

    test('should keep an abbreviated line that a window end cuts in two', async () => {
        const log = receiverLog();
        // the anchor frame is 104 bytes, so a 130-byte window ends inside the
        // RXCONFIG line that follows it
        const result = await readLogTopics(pieces(log, 10), {
            windowBytes: 130,
        });
        expect(result.topics.map((topic) => topic.name)).toContain('RXCONFIG');
    });

    test('should store one topic per level of a text log, tracebacks belonging to their entry', async () => {
        const text = [
            'starting planner',
            '2024-12-03 13:12:05.100 INFO  [planner] goal accepted',
            '2024-12-03 13:12:06.000 WARN  [planner] costmap stale',
            '2024-12-03 13:12:07.250 ERROR [planner] failed to reach goal',
            'Traceback (most recent call last):',
            '  File "planner.py", line 12, in plan',
            '',
            '2024-12-03 13:12:08.000 INFO  [planner] replanning',
            '\u001B[33m2024-12-03 13:14:05.000 [WARN] coloured\u001B[0m',
            '2024-12-03 13:14:06.000 plain entry without a level',
            '',
        ].join('\r\n');

        const result = await readLogTopics(pieces(Buffer.from(text), 7));

        expect(result.format).toBe('text');
        const counts = Object.fromEntries(
            result.topics.map((t) => [t.name, Number(t.nrMessages)]),
        );
        expect(counts).toEqual({
            'no level': 2,
            INFO: 2,
            WARN: 2,
            ERROR: 1,
        });
        expect(result.topics.every((t) => t.type === TEXT_LOG_TOPIC_TYPE)).toBe(
            true,
        );
        expect(result.recordingTimes).toEqual({
            startDate: new Date('2024-12-03T13:12:05.100Z'),
            endDate: new Date('2024-12-03T13:14:06.000Z'),
            durationSeconds: 120.9,
        });
        expect(result.stats.get('ERROR')?.firstSeen).toEqual(
            new Date('2024-12-03T13:12:07.250Z'),
        );
        // Entries are events: two warnings two minutes apart stay apart,
        // where a stream at that rate would cover the whole log.
        expect(result.stats.get('WARN')?.coverage).toEqual([
            [900, 900],
            [119_900, 119_900],
        ]);
    });

    test('should read ROS timestamps and time zones', async () => {
        const text = [
            '[ INFO] [1733231525.500000000]: up',
            '2024-12-03T14:12:06+01:00 [error] boom',
        ].join('\n');
        const result = await readLogTopics(pieces(Buffer.from(text), 64));
        expect(result.recordingTimes).toEqual({
            startDate: new Date(1_733_231_525_500),
            endDate: new Date('2024-12-03T13:12:06Z'),
            durationSeconds: 0.5,
        });
    });

    test('should count a bare ROS time stamp as an entry of its own', async () => {
        const text = [
            '[ INFO] [1733231525.500000000]: up',
            '  continued',
            '[1733231526.000000000] no level here',
        ].join('\n');
        const result = await readLogTopics(pieces(Buffer.from(text), 16));
        const counts = Object.fromEntries(
            result.topics.map((t) => [t.name, Number(t.nrMessages)]),
        );
        expect(counts).toEqual({ INFO: 1, 'no level': 1 });
    });

    test('should read a line longer than it keeps, and the lines after it', async () => {
        const text = `${'x'.repeat(3_000_000)}\n2024-12-03 13:12:05.000 ERROR boom\n`;
        const result = await readLogTopics(pieces(Buffer.from(text), 65_536));
        const counts = Object.fromEntries(
            result.topics.map((t) => [t.name, Number(t.nrMessages)]),
        );
        expect(counts).toEqual({ 'no level': 1, ERROR: 1 });
    });

    test('should store nothing for a log of an unknown format', async () => {
        const bytes = Buffer.alloc(4096);
        for (let index = 0; index < bytes.length; index++)
            bytes[index] = (index * 7919) % 256;
        const source = pieces(
            Buffer.concat(Array.from({ length: 64 }, () => bytes)),
            512,
        );
        const result = await readLogTopics(source);
        // only the sample was read; the rest of the file is let go
        expect((source as Readable).destroyed).toBe(true);
        expect(result).toEqual({
            format: 'unknown',
            topics: [],
            stats: new Map(),
            recordingTimes: {},
        });
    });
});
