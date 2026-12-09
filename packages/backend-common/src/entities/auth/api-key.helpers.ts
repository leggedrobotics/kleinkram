import { createHash, randomInt } from 'node:crypto';

/**
 * Prefix of an API key, which says what kind of key it is when it turns up in
 * a log, a repository or a support request.
 */
export enum ApiKeyPrefix {
    ACTION = 'kka',
    /** Reserved for personal keys; nothing issues them yet. */
    PERSONAL = 'kkp',
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** 30 base62 characters carry about 178 bits of entropy. */
const RANDOM_LENGTH = 30;
const CHECKSUM_LENGTH = 6;

/**
 * Also published in the docs, for secret scanners. No `\b`: `_` is a word
 * character, so a key glued to a name such as `token_kka_…` has no word
 * boundary in front of it.
 */
export const API_KEY_REGEX_SOURCE = 'kk[ap]_[0-9A-Za-z]{36}';

const API_KEY_FORMAT = new RegExp(
    `^(?<prefix>kka|kkp)_(?<random>[0-9A-Za-z]{${RANDOM_LENGTH.toString()}})(?<sum>[0-9A-Za-z]{${CHECKSUM_LENGTH.toString()}})$`,
);

/**
 * Keys issued before keys had a prefix: a UUIDv4 from Postgres. They expire
 * with their action, so this branch can go once no instance still has one.
 */
const LEGACY_KEY_FORMAT =
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) {
        crc = crc & 1 ? 0xed_b8_83_20 ^ (crc >>> 1) : crc >>> 1;
    }
    return crc >>> 0;
});

// `zlib.crc32` needs Node 22.2, and the engines field allows any Node 22.
const crc32 = (text: string): number => {
    let crc = 0xff_ff_ff_ff;
    for (const byte of Buffer.from(text, 'utf8')) {
        crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
    }
    return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

/** CRC32 of the random part as 6 base62 characters (62^6 > 2^32). */
const checksum = (randomPart: string): string => {
    let value = crc32(randomPart);
    let encoded = '';
    for (let index = 0; index < CHECKSUM_LENGTH; index++) {
        encoded = (BASE62[value % 62] ?? '0') + encoded;
        value = Math.floor(value / 62);
    }
    return encoded;
};

/**
 * Whether `value` looks like a key Kleinkram issued: a prefixed key with a
 * valid checksum, or a legacy UUID key. The checksum only catches typos and
 * look-alike strings before the database is asked; it is not a secret.
 */
export const isWellFormedApiKey = (value: unknown): value is string => {
    // cookie-parser turns a `j:`-prefixed cookie into an object or array
    if (typeof value !== 'string') return false;
    if (LEGACY_KEY_FORMAT.test(value)) return true;
    const parts = API_KEY_FORMAT.exec(value)?.groups;
    return parts?.random !== undefined && checksum(parts.random) === parts.sum;
};

/**
 * The SHA-256 digest stored for a key and used to look it up. A fast hash is
 * enough: the keys are random, so there is nothing to guess, and the digest
 * has to be deterministic to serve as the index key.
 *
 * Legacy UUID keys are lowercased first, the form Postgres stored them in.
 */
export const apiKeyDigest = (key: string): Buffer =>
    createHash('sha256')
        .update(LEGACY_KEY_FORMAT.test(key) ? key.toLowerCase() : key, 'utf8')
        .digest();

/** What the UI shows for a key: its prefix and last four characters. */
export const apiKeyDisplayHint = (key: string): string => {
    const prefix = API_KEY_FORMAT.exec(key)?.groups?.prefix;
    return `${prefix === undefined ? '' : `${prefix}_`}…${key.slice(-4)}`;
};

export interface IssuedApiKey {
    /** Handed to the client once and never stored. */
    plaintext: string;
    keyDigest: Buffer;
    displayHint: string;
}

/** Creates a new random key and what the database keeps of it. */
export const issueApiKey = (prefix: ApiKeyPrefix): IssuedApiKey => {
    let randomPart = '';
    for (let index = 0; index < RANDOM_LENGTH; index++) {
        randomPart += BASE62[randomInt(BASE62.length)];
    }
    const plaintext = `${prefix}_${randomPart}${checksum(randomPart)}`;
    return {
        plaintext,
        keyDigest: apiKeyDigest(plaintext),
        displayHint: apiKeyDisplayHint(plaintext),
    };
};

/**
 * Replaces every prefixed API key in `text` with its prefix and `***`, so a
 * key that is not known to the caller is masked as well.
 */
export const maskApiKeys = (text: string): string =>
    text.replaceAll(
        new RegExp(API_KEY_REGEX_SOURCE, 'g'),
        (key) => `${key.slice(0, 4)}***`,
    );
