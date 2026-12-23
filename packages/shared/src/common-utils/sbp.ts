import { gpsToUnixMs } from './novatel-log';

/**
 * Swift Binary Protocol (SBP), the log format of Swift Navigation receivers
 * (Piksi, Duro). A file is a plain stream of frames, without header or index:
 *
 *     0x55, msg_type u16, sender u16, length u8, payload, CRC-16 u16
 *
 * all little-endian. The CRC covers msg_type to the end of the payload.
 */

export const SBP_PREAMBLE = 0x55;
/** Preamble, type, sender and length. */
const HEADER_BYTES = 6;
const CRC_BYTES = 2;
/** The largest frame: the length is one byte. */
export const SBP_MAX_FRAME_BYTES = HEADER_BYTES + 255 + CRC_BYTES;

export const SBP_MSG_OBS = 0x00_4a;
export const SBP_MSG_GPS_TIME = 0x01_02;
export const SBP_MSG_GPS_TIME_GNSS = 0x01_04;
export const SBP_MSG_POS_LLH = 0x02_0a;

/** Ephemeris messages by constellation. */
export const SBP_EPHEMERIS_TYPES: ReadonlyMap<number, string> = new Map([
    [0x00_8a, 'GPS'],
    [0x00_8b, 'GLONASS'],
    [0x00_8c, 'SBAS'],
    [0x00_8d, 'Galileo'],
    [0x00_8e, 'QZSS'],
    [0x00_89, 'BeiDou'],
]);

/** Names of the current (non-deprecated) messages a receiver logs. */
export const SBP_MESSAGE_NAMES: ReadonlyMap<number, string> = new Map([
    [0x00_17, 'MSG_THREAD_STATE'],
    [0x00_1d, 'MSG_UART_STATE'],
    [0x00_2b, 'MSG_MASK_SATELLITE'],
    [0x00_2d, 'MSG_TRACKING_IQ'],
    [0x00_2e, 'MSG_ACQ_SV_PROFILE'],
    [0x00_2f, 'MSG_ACQ_RESULT'],
    [0x00_41, 'MSG_TRACKING_STATE'],
    [0x00_44, 'MSG_BASE_POS_LLH'],
    [0x00_48, 'MSG_BASE_POS_ECEF'],
    [0x00_4a, 'MSG_OBS'],
    [0x00_51, 'MSG_SPECAN'],
    [0x00_61, 'MSG_MEASUREMENT_STATE'],
    [0x00_68, 'MSG_SET_TIME'],
    [0x00_69, 'MSG_ALMANAC'],
    [0x00_72, 'MSG_ALMANAC_GPS'],
    [0x00_73, 'MSG_ALMANAC_GLO'],
    [0x00_75, 'MSG_GLO_BIASES'],
    [0x00_89, 'MSG_EPHEMERIS_BDS'],
    [0x00_8a, 'MSG_EPHEMERIS_GPS'],
    [0x00_8b, 'MSG_EPHEMERIS_GLO'],
    [0x00_8c, 'MSG_EPHEMERIS_SBAS'],
    [0x00_8d, 'MSG_EPHEMERIS_GAL'],
    [0x00_8e, 'MSG_EPHEMERIS_QZSS'],
    [0x00_90, 'MSG_IONO'],
    [0x00_94, 'MSG_GROUP_DELAY'],
    [0x00_96, 'MSG_GNSS_CAPB'],
    [0x00_97, 'MSG_SV_AZ_EL'],
    [0x00_b5, 'MSG_DEVICE_MONITOR'],
    [0x00_bd, 'MSG_NETWORK_BANDWIDTH_USAGE'],
    [0x00_be, 'MSG_CELL_MODEM_STATUS'],
    [0x00_bf, 'MSG_FRONT_END_GAIN'],
    [0x01_01, 'MSG_EXT_EVENT'],
    [0x01_02, 'MSG_GPS_TIME'],
    [0x01_03, 'MSG_UTC_TIME'],
    [0x01_04, 'MSG_GPS_TIME_GNSS'],
    [0x01_05, 'MSG_UTC_TIME_GNSS'],
    [0x01_20, 'MSG_TEL_SV'],
    [0x02_08, 'MSG_DOPS'],
    [0x02_09, 'MSG_POS_ECEF'],
    [0x02_0a, 'MSG_POS_LLH'],
    [0x02_0b, 'MSG_BASELINE_ECEF'],
    [0x02_0c, 'MSG_BASELINE_NED'],
    [0x02_0d, 'MSG_VEL_ECEF'],
    [0x02_0e, 'MSG_VEL_NED'],
    [0x02_0f, 'MSG_BASELINE_HEADING'],
    [0x02_10, 'MSG_AGE_CORRECTIONS'],
    [0x02_11, 'MSG_POS_LLH_COV'],
    [0x02_12, 'MSG_VEL_NED_COV'],
    [0x02_13, 'MSG_VEL_BODY'],
    [0x02_14, 'MSG_POS_ECEF_COV'],
    [0x02_15, 'MSG_VEL_ECEF_COV'],
    [0x02_17, 'MSG_PROTECTION_LEVEL'],
    [0x02_18, 'MSG_POS_LLH_ACC'],
    [0x02_1c, 'MSG_VEL_COG'],
    [0x02_20, 'MSG_ORIENT_QUAT'],
    [0x02_21, 'MSG_ORIENT_EULER'],
    [0x02_22, 'MSG_ANGULAR_RATE'],
    [0x02_23, 'MSG_ORIENT_QUAT_COV'],
    [0x02_29, 'MSG_POS_ECEF_GNSS'],
    [0x02_2a, 'MSG_POS_LLH_GNSS'],
    [0x02_2d, 'MSG_VEL_ECEF_GNSS'],
    [0x02_2e, 'MSG_VEL_NED_GNSS'],
    [0x02_31, 'MSG_POS_LLH_COV_GNSS'],
    [0x02_32, 'MSG_VEL_NED_COV_GNSS'],
    [0x02_34, 'MSG_POS_ECEF_COV_GNSS'],
    [0x02_35, 'MSG_VEL_ECEF_COV_GNSS'],
    [0x02_3a, 'MSG_UTC_LEAP_SECOND'],
    [0x02_44, 'MSG_REFERENCE_FRAME_PARAM'],
    [0x02_45, 'MSG_POSE_RELATIVE'],
    [0x04_00, 'MSG_NDB_EVENT'],
    [0x04_01, 'MSG_LOG'],
    [0x04_02, 'MSG_FWD'],
    [0x05_dd, 'MSG_SSR_ORBIT_CLOCK'],
    [0x05_de, 'MSG_SSR_ORBIT_CLOCK_BOUNDS'],
    [0x05_df, 'MSG_SSR_ORBIT_CLOCK_BOUNDS_DEGRADATION'],
    [0x05_e1, 'MSG_SSR_CODE_BIASES'],
    [0x05_e6, 'MSG_SSR_PHASE_BIASES'],
    [0x05_ec, 'MSG_SSR_CODE_PHASE_BIASES_BOUNDS'],
    [0x05_f8, 'MSG_SSR_TILE_DEFINITION'],
    [0x05_fc, 'MSG_SSR_GRIDDED_CORRECTION'],
    [0x05_fd, 'MSG_SSR_STEC_CORRECTION'],
    [0x05_fe, 'MSG_SSR_GRIDDED_CORRECTION_BOUNDS'],
    [0x06_05, 'MSG_SSR_SATELLITE_APC'],
    [0x06_40, 'MSG_OSR'],
    [0x08_00, 'MSG_USER_DATA'],
    [0x09_00, 'MSG_IMU_RAW'],
    [0x09_01, 'MSG_IMU_AUX'],
    [0x09_02, 'MSG_MAG_RAW'],
    [0x09_03, 'MSG_ODOMETRY'],
    [0x09_04, 'MSG_WHEELTICK'],
    [0x09_05, 'MSG_IMU_COMP'],
    [0x7f_08, 'MSG_LINUX_CPU_STATE'],
    [0x7f_09, 'MSG_LINUX_MEM_STATE'],
    [0x7f_0a, 'MSG_LINUX_SYS_STATE'],
    [0xff_00, 'MSG_STARTUP'],
    [0xff_02, 'MSG_DGNSS_STATUS'],
    [0xff_03, 'MSG_INS_STATUS'],
    [0xff_04, 'MSG_CSAC_TELEMETRY'],
    [0xff_05, 'MSG_CSAC_TELEMETRY_LABELS'],
    [0xff_06, 'MSG_INS_UPDATES'],
    [0xff_07, 'MSG_GNSS_TIME_OFFSET'],
    [0xff_08, 'MSG_PPS_TIME'],
    [0xff_09, 'MSG_SENSOR_AID_EVENT'],
    [0xff_0a, 'MSG_GROUP_META'],
    [0xff_0e, 'MSG_SOLN_META'],
    [0xff_fd, 'MSG_STATUS_JOURNAL'],
    [0xff_fe, 'MSG_STATUS_REPORT'],
    [0xff_ff, 'MSG_HEARTBEAT'],
]);

/** The message type as libsbp writes it, e.g. `0x020A`. */
export const sbpTypeLabel = (type: number): string =>
    `0x${type.toString(16).toUpperCase().padStart(4, '0')}`;

/** The libsbp name of a message type, or its number for one not listed. */
export const sbpMessageName = (type: number): string =>
    SBP_MESSAGE_NAMES.get(type) ?? sbpTypeLabel(type);

/** Fix mode of a solution, `flags & 7` of MSG_POS_LLH and friends. */
export const SBP_FIX_MODES: ReadonlyMap<number, string> = new Map([
    [0, 'No fix'],
    [1, 'SPP'],
    [2, 'DGNSS'],
    [3, 'Float RTK'],
    [4, 'Fixed RTK'],
    [5, 'Dead reckoning'],
    [6, 'SBAS'],
]);

const CRC_TABLE = ((): Uint16Array => {
    const table = new Uint16Array(256);
    for (let byte = 0; byte < 256; byte++) {
        let crc = byte << 8;
        for (let bit = 0; bit < 8; bit++)
            crc = crc & 0x80_00 ? ((crc << 1) ^ 0x10_21) & 0xff_ff : crc << 1;
        table[byte] = crc & 0xff_ff;
    }
    return table;
})();

/** CRC-16/XMODEM: polynomial 0x1021, starting from 0, not reflected. */
export const sbpCrc16 = (
    bytes: Uint8Array,
    start = 0,
    end = bytes.length,
): number => {
    let crc = 0;
    for (let index = start; index < end; index++) {
        const byte = bytes[index] ?? 0;
        crc =
            ((crc << 8) ^ (CRC_TABLE[((crc >> 8) ^ byte) & 0xff] ?? 0)) &
            0xff_ff;
    }
    return crc;
};

export interface SbpFrame {
    type: number;
    sender: number;
    /** Offset of the preamble. */
    offset: number;
    payloadOffset: number;
    payloadLength: number;
}

/**
 * The frame at `at`, `'short'` if the bytes end before it does, or undefined
 * if there is none (no preamble, or a bad CRC).
 */
const readFrameAt = (
    bytes: Uint8Array,
    at: number,
): SbpFrame | 'short' | undefined => {
    if (bytes[at] !== SBP_PREAMBLE) return undefined;
    if (at + HEADER_BYTES > bytes.length) return 'short';
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const payloadLength = bytes[at + 5]!;
    const end = at + HEADER_BYTES + payloadLength + CRC_BYTES;
    if (end > bytes.length) return 'short';
    const crcAt = end - CRC_BYTES;
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const crc = bytes[crcAt]! | (bytes[crcAt + 1]! << 8);
    if (crc !== sbpCrc16(bytes, at + 1, crcAt)) return undefined;
    return {
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        type: bytes[at + 1]! | (bytes[at + 2]! << 8),
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        sender: bytes[at + 3]! | (bytes[at + 4]! << 8),
        offset: at,
        payloadOffset: at + HEADER_BYTES,
        payloadLength,
    };
};

export interface SbpScanResult {
    frames: SbpFrame[];
    /**
     * Where the scan stopped: the bytes from here may hold a frame cut by
     * the end of `bytes`, to be read again with what follows.
     */
    endOffset: number;
}

/**
 * Every frame whose CRC checks, resynchronizing one byte on: the bytes may
 * start mid-frame, and a payload may contain 0x55. With `final`, the bytes
 * are the end of the stream, so nothing is held back for a next read.
 */
export const scanSbpFrames = (
    bytes: Uint8Array,
    { final = false }: { final?: boolean } = {},
): SbpScanResult => {
    const frames: SbpFrame[] = [];
    let at = 0;
    while (at < bytes.length) {
        const preamble = bytes.indexOf(SBP_PREAMBLE, at);
        if (preamble === -1) return { frames, endOffset: bytes.length };
        const frame = readFrameAt(bytes, preamble);
        if (frame === 'short') {
            if (!final) return { frames, endOffset: preamble };
            at = preamble + 1;
        } else if (frame === undefined) {
            at = preamble + 1;
        } else {
            frames.push(frame);
            at = preamble + HEADER_BYTES + frame.payloadLength + CRC_BYTES;
        }
    }
    return { frames, endOffset: bytes.length };
};

/** True if the bytes hold at least one frame whose CRC checks. */
export const hasSbpFrame = (bytes: Uint8Array): boolean => {
    for (
        let at = bytes.indexOf(SBP_PREAMBLE);
        at !== -1;
        at = bytes.indexOf(SBP_PREAMBLE, at + 1)
    ) {
        const frame = readFrameAt(bytes, at);
        if (frame !== undefined && frame !== 'short') return true;
    }
    return false;
};

const payloadView = (bytes: Uint8Array, frame: SbpFrame): DataView =>
    new DataView(
        bytes.buffer,
        bytes.byteOffset + frame.payloadOffset,
        frame.payloadLength,
    );

export interface SbpGpsTime {
    week: number;
    /** Time of week in milliseconds. */
    towMs: number;
}

/**
 * The GPS time a message carries in full: MSG_GPS_TIME(_GNSS) and the
 * header of MSG_OBS. Undefined for other messages and for a time the
 * receiver marks as not valid yet.
 */
export const decodeSbpGpsTime = (
    bytes: Uint8Array,
    frame: SbpFrame,
): SbpGpsTime | undefined => {
    const view = payloadView(bytes, frame);
    if (
        (frame.type === SBP_MSG_GPS_TIME ||
            frame.type === SBP_MSG_GPS_TIME_GNSS) &&
        frame.payloadLength >= 11
    ) {
        // wn u16, tow u32, ns_residual s32, flags u8
        if ((view.getUint8(10) & 0x7) === 0) return undefined;
        return {
            week: view.getUint16(0, true),
            towMs: view.getUint32(2, true),
        };
    }
    if (frame.type === SBP_MSG_OBS && frame.payloadLength >= 11) {
        // header.t: tow u32, ns_residual s32, wn u16
        const week = view.getUint16(8, true);
        if (week === 0) return undefined;
        return { week, towMs: view.getUint32(0, true) };
    }
    return undefined;
};

/**
 * Navigation and orientation messages, which start with the time of week
 * of their solution (`tow` u32, ms) and carry no week.
 */
const startsWithTow = (type: number): boolean =>
    (type >= 0x02_08 && type <= 0x02_35) || type === 0x02_45;

const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * Places messages on the calendar as they are read in order. Most messages
 * only carry the time of week; the week is the one of the last full GPS
 * time, moved on or back by one when the time of week wraps around.
 */
export class SbpClock {
    private week: number | undefined;
    private towMs = 0;

    /** Unix ms (UTC) of the message, if it carries a usable time. */
    timeOf(bytes: Uint8Array, frame: SbpFrame): number | undefined {
        const full = decodeSbpGpsTime(bytes, frame);
        if (full) {
            this.week = full.week;
            this.towMs = full.towMs;
            return gpsToUnixMs(full.week, full.towMs);
        }
        if (
            this.week === undefined ||
            !startsWithTow(frame.type) ||
            frame.payloadLength < 4
        )
            return undefined;
        const towMs = payloadView(bytes, frame).getUint32(0, true);
        if (towMs >= WEEK_MS) return undefined;
        const step = towMs - this.towMs;
        if (step < -WEEK_MS / 2) this.week++;
        else if (step > WEEK_MS / 2) this.week--;
        this.towMs = towMs;
        return gpsToUnixMs(this.week, towMs);
    }
}

export interface SbpPosition {
    /** Time of week in milliseconds. */
    towMs: number;
    lat: number;
    lon: number;
    height: number;
    /** 1-sigma accuracies in meters as the receiver reports them. */
    horizontalAccuracy: number;
    verticalAccuracy: number;
    satellites: number;
    /** `flags & 7`, see {@link SBP_FIX_MODES}. */
    fixMode: number;
}

/** MSG_OBS: a header of 11 bytes, then 17 bytes per observed signal. */
const OBS_HEADER_BYTES = 11;
const OBS_SIGNAL_BYTES = 17;

/**
 * Signals a MSG_OBS carries, 0 while the receiver tracks no satellite;
 * undefined for another message.
 */
export const sbpObsSignalCount = (frame: SbpFrame): number | undefined =>
    frame.type === SBP_MSG_OBS && frame.payloadLength >= OBS_HEADER_BYTES
        ? Math.floor(
              (frame.payloadLength - OBS_HEADER_BYTES) / OBS_SIGNAL_BYTES,
          )
        : undefined;

const isPosLlh = (frame: SbpFrame): boolean =>
    frame.type === SBP_MSG_POS_LLH && frame.payloadLength >= 34;

/** The fix mode of a MSG_POS_LLH, 0 included; undefined for another message. */
export const sbpPosLlhFixMode = (
    bytes: Uint8Array,
    frame: SbpFrame,
): number | undefined =>
    isPosLlh(frame) ? payloadView(bytes, frame).getUint8(33) & 0x7 : undefined;

/** MSG_POS_LLH, or undefined for another message or one without a fix. */
export const decodeSbpPosLlh = (
    bytes: Uint8Array,
    frame: SbpFrame,
): SbpPosition | undefined => {
    if (!isPosLlh(frame)) return undefined;
    // tow u32, lat f64, lon f64, height f64, h_accuracy u16 (mm),
    // v_accuracy u16 (mm), n_sats u8, flags u8
    const view = payloadView(bytes, frame);
    const fixMode = view.getUint8(33) & 0x7;
    const lat = view.getFloat64(4, true);
    const lon = view.getFloat64(12, true);
    if (
        fixMode === 0 ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
    )
        return undefined;
    return {
        towMs: view.getUint32(0, true),
        lat,
        lon,
        height: view.getFloat64(20, true),
        horizontalAccuracy: view.getUint16(28, true) / 1000,
        verticalAccuracy: view.getUint16(30, true) / 1000,
        satellites: view.getUint8(32),
        fixMode,
    };
};
