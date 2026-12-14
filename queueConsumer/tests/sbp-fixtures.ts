import { sbpCrc16 } from '@kleinkram/shared';
import { Readable } from 'node:stream';

/** One SBP frame, as a receiver writes it. */
export const sbpFrame = (type: number, payload: Buffer, sender = 0): Buffer => {
    const body = Buffer.alloc(5 + payload.length);
    body.writeUInt16LE(type, 0);
    body.writeUInt16LE(sender, 2);
    body.writeUInt8(payload.length, 4);
    payload.copy(body, 5);
    const crc = Buffer.alloc(2);
    crc.writeUInt16LE(sbpCrc16(body));
    return Buffer.concat([Buffer.from([0x55]), body, crc]);
};

/** MSG_GPS_TIME; flags 0 marks the time as not valid yet. */
export const gpsTimeFrame = (
    week: number,
    towMs: number,
    flags = 1,
): Buffer => {
    const payload = Buffer.alloc(11);
    payload.writeUInt16LE(week, 0);
    payload.writeUInt32LE(towMs, 2);
    payload.writeUInt8(flags, 10);
    return sbpFrame(0x01_02, payload);
};

/** MSG_POS_LLH with fix mode `mode` (flags & 7). */
export const posLlhFrame = (
    towMs: number,
    lat: number,
    lon: number,
    mode = 4,
): Buffer => {
    const payload = Buffer.alloc(34);
    payload.writeUInt32LE(towMs, 0);
    payload.writeDoubleLE(lat, 4);
    payload.writeDoubleLE(lon, 12);
    payload.writeDoubleLE(408.5, 20);
    payload.writeUInt16LE(12, 28);
    payload.writeUInt16LE(25, 30);
    payload.writeUInt8(17, 32);
    payload.writeUInt8(mode, 33);
    return sbpFrame(0x02_0a, payload);
};

/** MSG_HEARTBEAT, a message without time. */
export const heartbeatFrame = (): Buffer =>
    sbpFrame(0xff_ff, Buffer.from([0, 0, 0, 0]));

/** The bytes as a stream of `size`-byte pieces, as a download arrives. */
export const pieces = (
    bytes: Buffer,
    size: number,
): AsyncIterable<Uint8Array> => {
    const chunks: Buffer[] = [];
    for (let at = 0; at < bytes.length; at += size)
        chunks.push(bytes.subarray(at, at + size));
    return Readable.from(chunks);
};
