import {
    decodeSbpGpsTime,
    decodeSbpPosLlh,
    gpsToUnixMs,
    hasSbpFrame,
    SbpClock,
    sbpCrc16,
    sbpMessageName,
    sbpObsSignalCount,
    sbpPosLlhFixMode,
    scanSbpFrames,
} from '@kleinkram/shared';
import {
    gpsTimeFrame,
    heartbeatFrame,
    posLlhFrame,
    sbpFrame,
} from './sbp-fixtures';

/** Written by libsbp 6 (`MsgPosLLH(...).to_binary()` and friends). */
const LIBSBP_POS_LLH = Buffer.from(
    '550a02000022583ceb0c63ee5a423eb04740857cd0b35915214000000000008879400c00190011045c73',
    'hex',
);
const LIBSBP_GPS_TIME = Buffer.from(
    '55020100000b2709583ceb0c0000000001d66c',
    'hex',
);
const LIBSBP_OBS = Buffer.from('554a0000000b583ceb0c0000000027091014c3', 'hex');

describe('SBP frames', () => {
    it('should compute the CRC-16/XMODEM check value', () => {
        expect(sbpCrc16(Buffer.from('123456789'))).toBe(0x31_c3);
    });

    it('should encode frames exactly as libsbp does', () => {
        expect(posLlhFrame(216_743_000, 47.3769, 8.5417, 4)).toEqual(
            LIBSBP_POS_LLH,
        );
        expect(gpsTimeFrame(2343, 216_743_000)).toEqual(LIBSBP_GPS_TIME);
    });

    it('should decode the frames libsbp writes', () => {
        const bytes = Buffer.concat([
            LIBSBP_GPS_TIME,
            LIBSBP_POS_LLH,
            LIBSBP_OBS,
        ]);
        const { frames, endOffset } = scanSbpFrames(bytes);
        expect(frames.map((frame) => sbpMessageName(frame.type))).toEqual([
            'MSG_GPS_TIME',
            'MSG_POS_LLH',
            'MSG_OBS',
        ]);
        expect(endOffset).toBe(bytes.length);
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        expect(decodeSbpGpsTime(bytes, frames[0]!)).toEqual({
            week: 2343,
            towMs: 216_743_000,
        });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        expect(decodeSbpPosLlh(bytes, frames[1]!)).toEqual({
            towMs: 216_743_000,
            lat: 47.3769,
            lon: 8.5417,
            height: 408.5,
            horizontalAccuracy: 0.012,
            verticalAccuracy: 0.025,
            satellites: 17,
            fixMode: 4,
        });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        expect(decodeSbpGpsTime(bytes, frames[2]!)).toEqual({
            week: 2343,
            towMs: 216_743_000,
        });
    });

    it('should skip a frame whose CRC does not check', () => {
        const broken = Buffer.from(LIBSBP_POS_LLH);
        broken[10] ^= 0xff;
        const bytes = Buffer.concat([broken, LIBSBP_GPS_TIME]);
        const { frames } = scanSbpFrames(bytes);
        expect(frames.map((frame) => frame.type)).toEqual([0x01_02]);
        expect(frames[0]?.offset).toBe(broken.length);
    });

    it('should resync after junk and in a file that starts mid-frame', () => {
        const bytes = Buffer.concat([
            LIBSBP_POS_LLH.subarray(17),
            Buffer.from([0x55, 0x55, 0x01, 0x02, 0x55]),
            LIBSBP_GPS_TIME,
            heartbeatFrame(),
        ]);
        const { frames } = scanSbpFrames(bytes, { final: true });
        expect(frames.map((frame) => frame.type)).toEqual([0x01_02, 0xff_ff]);
    });

    it('should hold back a frame cut by the end of the bytes', () => {
        const bytes = Buffer.concat([LIBSBP_GPS_TIME, LIBSBP_POS_LLH]);
        const cut = bytes.subarray(0, -5);
        const open = scanSbpFrames(cut);
        expect(open.frames).toHaveLength(1);
        expect(open.endOffset).toBe(LIBSBP_GPS_TIME.length);
        // At the end of the stream, the cut frame is junk and the scan goes on.
        const final = scanSbpFrames(cut, { final: true });
        expect(final.frames).toHaveLength(1);
        expect(final.endOffset).toBe(cut.length);
    });

    it('should read frames with an empty payload', () => {
        const empty = sbpFrame(0x00_68, Buffer.alloc(0));
        const bytes = Buffer.concat([empty, empty, LIBSBP_GPS_TIME]);
        const { frames } = scanSbpFrames(bytes);
        expect(frames.map((frame) => frame.payloadLength)).toEqual([0, 0, 11]);
    });

    it('should name an unlisted message type by its number', () => {
        expect(sbpMessageName(0x12_34)).toBe('0x1234');
        expect(sbpMessageName(0x02_0a)).toBe('MSG_POS_LLH');
    });

    it('should tell SBP from other bytes', () => {
        expect(hasSbpFrame(LIBSBP_GPS_TIME)).toBe(true);
        expect(hasSbpFrame(Buffer.from('#ROSBAG V2.0\nUUUUUUUUUUUU'))).toBe(
            false,
        );
        expect(hasSbpFrame(Buffer.alloc(0))).toBe(false);
    });

    it('should not decode a position without a fix', () => {
        const bytes = posLlhFrame(1000, 0, 0, 0);
        const { frames } = scanSbpFrames(bytes);
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        expect(decodeSbpPosLlh(bytes, frames[0]!)).toBeUndefined();
    });

    it('should read the fix mode of a position without a fix', () => {
        const bytes = Buffer.concat([
            posLlhFrame(1000, 0, 0, 0),
            heartbeatFrame(),
        ]);
        const { frames } = scanSbpFrames(bytes);
        expect(frames.map((frame) => sbpPosLlhFixMode(bytes, frame))).toEqual([
            0,
            undefined,
        ]);
    });

    it('should count the signals of an observation message', () => {
        const bytes = Buffer.concat([
            sbpFrame(0x00_4a, Buffer.alloc(11)),
            sbpFrame(0x00_4a, Buffer.alloc(11 + 3 * 17)),
            heartbeatFrame(),
        ]);
        const { frames } = scanSbpFrames(bytes);
        expect(frames.map((frame) => sbpObsSignalCount(frame))).toEqual([
            0,
            3,
            undefined,
        ]);
    });
});

const timesOf = (bytes: Buffer): (number | undefined)[] => {
    const clock = new SbpClock();
    return scanSbpFrames(bytes).frames.map((frame) =>
        clock.timeOf(bytes, frame),
    );
};

describe('SBP clock', () => {
    const WEEK_MS = 604_800_000;
    it('should combine a time of week with the week of the last GPS time', () => {
        const bytes = Buffer.concat([
            posLlhFrame(999, 47, 8),
            gpsTimeFrame(2343, 1000),
            posLlhFrame(1100, 47, 8),
            heartbeatFrame(),
        ]);
        expect(timesOf(bytes)).toEqual([
            undefined,
            gpsToUnixMs(2343, 1000),
            gpsToUnixMs(2343, 1100),
            undefined,
        ]);
    });

    it('should move to the next week when the time of week wraps', () => {
        const bytes = Buffer.concat([
            gpsTimeFrame(2343, WEEK_MS - 200),
            posLlhFrame(WEEK_MS - 100, 47, 8),
            posLlhFrame(0, 47, 8),
            posLlhFrame(100, 47, 8),
        ]);
        expect(timesOf(bytes)).toEqual([
            gpsToUnixMs(2343, WEEK_MS - 200),
            gpsToUnixMs(2343, WEEK_MS - 100),
            gpsToUnixMs(2344, 0),
            gpsToUnixMs(2344, 100),
        ]);
    });

    it('should place a late message before the wrap in the previous week', () => {
        const bytes = Buffer.concat([
            gpsTimeFrame(2344, 0),
            posLlhFrame(WEEK_MS - 100, 47, 8),
        ]);
        expect(timesOf(bytes)[1]).toBe(gpsToUnixMs(2343, WEEK_MS - 100));
    });

    it('should ignore a GPS time the receiver marks as not valid', () => {
        const bytes = Buffer.concat([
            gpsTimeFrame(2343, 1000, 0),
            posLlhFrame(1100, 47, 8),
        ]);
        expect(timesOf(bytes)).toEqual([undefined, undefined]);
    });
});
