import {
    FileType,
    LOG_SAMPLE_BYTES,
    detectLogFormat,
    hasSbpFrame,
    isPlainTextSample,
} from '@kleinkram/shared';
import * as fs from 'node:fs/promises';
import logger from '../../logger';
import { TEXT_SAMPLE_BYTES, looksLikeCsv } from './text-format.validator';

const MAGIC_NUMBERS: Partial<Record<FileType, Buffer>> = {
    [FileType.MCAP]: Buffer.from([
        0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a,
    ]), // \x89MCAP\x30\r\n
    [FileType.BAG]: Buffer.from('#ROSBAG V2.0\n'),
    [FileType.DB3]: Buffer.from('SQLite format 3\0'),
    [FileType.PDF]: Buffer.from('%PDF-'),
    [FileType.PNG]: Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]),
    [FileType.JPEG]: Buffer.from([0xff, 0xd8, 0xff]),
};

const FORMAT_SAMPLE_BYTES = 4096;

/** WebP is a RIFF container: `RIFF`, four bytes of size, then `WEBP`. */
const validateWebp = async (
    handle: fs.FileHandle,
): Promise<FileValidationResult> => {
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, 12, 0);
    if (
        bytesRead === 12 &&
        buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
        buffer.subarray(8, 12).toString('latin1') === 'WEBP'
    )
        return { valid: true };
    return { valid: false, error: 'WEBP validation failed: no WebP header' };
};

/**
 * SVG has no magic number: it is text, and an `<svg` element opens near the
 * start, after an XML declaration, comments or a doctype.
 */
const validateSvg = async (
    handle: fs.FileHandle,
): Promise<FileValidationResult> => {
    const buffer = Buffer.alloc(FORMAT_SAMPLE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, FORMAT_SAMPLE_BYTES, 0);
    if (bytesRead === 0) return { valid: false, error: 'File is empty' };
    const sample = buffer.subarray(0, bytesRead);
    const { size } = await handle.stat();
    if (!isPlainTextSample(sample, size <= bytesRead))
        return {
            valid: false,
            error: 'SVG validation failed: the file is not plain text',
        };
    if (/<svg[\s>]/i.test(sample.toString('utf8'))) return { valid: true };
    return {
        valid: false,
        error: 'SVG validation failed: no <svg> element at the start',
    };
};

const FORMAT_SPEC_URLS: Partial<Record<FileType, string>> = {
    [FileType.MCAP]: 'https://mcap.dev/spec',
    [FileType.BAG]: 'https://wiki.ros.org/Bags/Format/2.0',
};

export interface FileValidationResult {
    valid: boolean;
    /** User-facing reason, set when `valid` is false. */
    error?: string;
}

/**
 * Neither MD nor CSV has a magic number, so we check that the content is
 * text and, for CSV, that it is tabular.
 */
const validateTextFormat = async (
    handle: fs.FileHandle,
    fileType: FileType.MD | FileType.CSV,
): Promise<FileValidationResult> => {
    const buffer = Buffer.alloc(TEXT_SAMPLE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, TEXT_SAMPLE_BYTES, 0);
    if (bytesRead === 0) return { valid: false, error: 'File is empty' };

    const sample = buffer.subarray(0, bytesRead);
    const { size } = await handle.stat();
    const sampleIsCompleteFile = size <= bytesRead;

    if (!isPlainTextSample(sample, sampleIsCompleteFile))
        return {
            valid: false,
            error: `${fileType} validation failed: the file is not plain text`,
        };
    if (fileType === FileType.MD) return { valid: true };

    if (looksLikeCsv(sample, sampleIsCompleteFile)) return { valid: true };
    return {
        valid: false,
        error: 'CSV validation failed: no consistent column structure found',
    };
};

/**
 * `.log` is a catch-all extension (text logs, NovAtel receiver logs, other
 * vendors' binary formats), so no content is rejected: only an empty file is.
 * The format is detected anyway, which validates NovAtel frames by their CRC
 * and leaves a trace in the worker log of what was ingested.
 */
const validateLog = async (
    handle: fs.FileHandle,
    filePath: string,
): Promise<FileValidationResult> => {
    const buffer = Buffer.alloc(LOG_SAMPLE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, LOG_SAMPLE_BYTES, 0);
    if (bytesRead === 0) return { valid: false, error: 'File is empty' };

    const { size } = await handle.stat();
    const format = detectLogFormat(
        buffer.subarray(0, bytesRead),
        size <= bytesRead,
    );
    logger.debug(`Detected ${format} log format for ${filePath}`);
    return { valid: true };
};

/** Bytes searched for a first SBP frame. */
const SBP_SAMPLE_BYTES = 64 * 1024;

/**
 * SBP is a stream of frames without a file header, and a log may start
 * mid-frame, so one frame whose CRC checks near the start makes it SBP.
 */
const validateSbp = async (
    handle: fs.FileHandle,
): Promise<FileValidationResult> => {
    const buffer = Buffer.alloc(SBP_SAMPLE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SBP_SAMPLE_BYTES, 0);
    if (bytesRead === 0) return { valid: false, error: 'File is empty' };
    if (hasSbpFrame(buffer.subarray(0, bytesRead))) return { valid: true };
    return {
        valid: false,
        error: `SBP validation failed: no valid SBP frame in the first ${String(SBP_SAMPLE_BYTES / 1024)} KiB. See https://github.com/swift-nav/libsbp`,
    };
};

/** Formats without a magic number at offset 0, checked by their content. */
const FORMAT_VALIDATORS: Partial<
    Record<
        FileType,
        (
            handle: fs.FileHandle,
            filePath: string,
        ) => Promise<FileValidationResult>
    >
> = {
    [FileType.MD]: (handle) => validateTextFormat(handle, FileType.MD),
    [FileType.CSV]: (handle) => validateTextFormat(handle, FileType.CSV),
    [FileType.LOG]: validateLog,
    [FileType.WEBP]: validateWebp,
    [FileType.SVG]: validateSvg,
    [FileType.SBP]: validateSbp,
};

export const MagicNumberValidator = {
    async validate(
        filePath: string,
        fileType: FileType,
    ): Promise<FileValidationResult> {
        try {
            const handle = await fs.open(filePath, 'r');
            try {
                if (fileType === FileType.SVO2) {
                    // the magic number is unknown, so we just check if the file is not empty
                    const stat = await handle.stat();
                    if (stat.size > 0) return { valid: true };
                    return { valid: false, error: 'File is empty' };
                }

                if (fileType === FileType.YAML) {
                    // Basic check for YAML: readable text file
                    const buffer = Buffer.alloc(1024);
                    const { bytesRead } = await handle.read(buffer, 0, 1024, 0);
                    if (bytesRead === 0)
                        return { valid: false, error: 'File is empty' };

                    // Check for common YAML markers or just that it's not binary garbage
                    // A simple heuristic: check if it has printable characters
                    // But YAML can start with anything.
                    // Let's check if it doesn't contain too many null bytes in the first 1KB
                    const nullCount = buffer
                        .subarray(0, bytesRead)
                        .filter((b) => b === 0).length;
                    if (nullCount < bytesRead * 0.1) return { valid: true }; // Less than 10% null bytes
                    return {
                        valid: false,
                        error: `YAML validation failed: excessive null bytes (${String(nullCount)} out of ${String(bytesRead)})`,
                    };
                }

                const formatValidator = FORMAT_VALIDATORS[fileType];
                if (formatValidator)
                    return await formatValidator(handle, filePath);

                if (fileType === FileType.TUM) {
                    // TUM format: timestamp tx ty tz qx qy qz qw
                    // Check if the first non-comment line has 8 columns
                    const buffer = Buffer.alloc(4096);
                    const { bytesRead } = await handle.read(buffer, 0, 4096, 0);
                    if (bytesRead === 0)
                        return { valid: false, error: 'File is empty' };

                    const content = buffer
                        .subarray(0, bytesRead)
                        .toString('utf8');
                    const lines = content.split('\n');

                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (trimmed.length === 0 || trimmed.startsWith('#'))
                            continue;

                        const parts = trimmed.split(/\s+/);
                        if (parts.length >= 8) return { valid: true };
                        return {
                            valid: false,
                            error: `TUM validation failed: expected 8 columns, found ${String(parts.length)}`,
                        };
                    }
                    return { valid: true };
                }

                const magic = MAGIC_NUMBERS[fileType];
                if (!magic) {
                    logger.warn(
                        `No magic number defined for file type ${fileType}, skipping validation.`,
                    );
                    return { valid: true };
                }

                const buffer = Buffer.alloc(magic.length);
                const { bytesRead } = await handle.read(
                    buffer,
                    0,
                    magic.length,
                    0,
                );

                if (bytesRead < magic.length) {
                    return {
                        valid: false,
                        error: `File too small: only ${String(bytesRead)} bytes, need at least ${String(magic.length)} for ${fileType} header`,
                    };
                }

                if (buffer.equals(magic)) {
                    return { valid: true };
                }

                const specUrl = FORMAT_SPEC_URLS[fileType];

                return {
                    valid: false,
                    error: `Invalid magic number: expected ${magic.toString('hex')} but got ${buffer.toString('hex')}. This may be a split/segmented file missing its header.${specUrl ? ` See ${specUrl}` : ''}`,
                };
            } finally {
                await handle.close();
            }
        } catch (error: unknown) {
            logger.error(
                `Failed to validate magic number for ${filePath}: ${String(error)}`,
            );
            // The raw error names paths inside the worker, keep it in the log.
            return {
                valid: false,
                error: 'Validation failed: the uploaded file could not be read',
            };
        }
    },
};
