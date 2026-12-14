import { McapAttachmentEntity } from '@kleinkram/backend-common/entities/file/mcap-attachment.entity';
import { IReadable, McapIndexedReader } from '@mcap/core';
import { EntityManager } from 'typeorm';
import logger from '../../logger';

/** The columns of one {@link McapAttachmentEntity}, before it has a version. */
export type AttachmentRow = Pick<
    McapAttachmentEntity,
    | 'ordinal'
    | 'name'
    | 'mediaType'
    | 'recordOffset'
    | 'recordLength'
    | 'dataOffset'
    | 'dataSize'
    | 'logTime'
    | 'createTime'
>;

export interface AttachmentIndex {
    attachments: AttachmentRow[];
    /** See `FileVersionEntity.unindexedAttachmentCount`. */
    unindexedCount: number | null;
}

/** The parts of an opened MCAP the attachment index is read from. */
export type AttachmentIndexSource = Pick<
    McapIndexedReader,
    'attachmentIndexes' | 'statistics' | 'footer'
>;

const MAX_INT64 = (1n << 63n) - 1n;
// opcode u8, record length u64, log time u64, create time u64
const FIXED_HEAD = 1 + 8 + 8 + 8;
const U32 = 4;
const U64 = 8;
const CRC = 4;
const ATTACHMENT_OPCODE = 0x09;
const MAGIC = 8n;
// opcode u8, record length u64, data section CRC u32
const DATA_END = 1n + 8n + 4n;

/** A time Postgres `bigint` can hold, null otherwise. */
const storableTime = (value: bigint): bigint | null =>
    value > MAX_INT64 ? null : value;

const MIN_HEAD = FIXED_HEAD + U32 + U32 + U64;

/**
 * The most record heads read per file. Recordings carry a handful of
 * attachments (calibration, URDF, configuration), and every head costs one
 * request to storage; the attachments past it are counted as not listed.
 */
export const MAX_ATTACHMENT_HEADS = 1000;

const utf8 = new TextEncoder();

/**
 * The largest head the record of an index entry can have. The index repeats
 * the record's name and media type, and decoding replaces every invalid UTF-8
 * sequence by a character of three bytes, so encoding them again never comes
 * out shorter than the bytes in the record.
 */
const maxHeadSize = (
    index: McapIndexedReader['attachmentIndexes'][number],
): number =>
    MIN_HEAD +
    utf8.encode(index.name).byteLength +
    utf8.encode(index.mediaType).byteLength;

/**
 * A reader for the record heads. Heads are a few hundred bytes scattered over
 * the file, so a reader that widens reads for streaming offers `readExact`.
 */
type AttachmentReadable = IReadable & {
    readExact?: (offset: bigint, length: bigint) => Promise<Uint8Array>;
};

/**
 * How many bytes the head of the record an index entry points to has, or
 * undefined when the entry cannot describe an attachment record. Decided
 * from the summary alone: the index is no proof the bytes exist.
 *
 * Attachments live in the data section, and the head is what the record
 * holds before its data and CRC.
 */
function headSizeOf(
    index: McapIndexedReader['attachmentIndexes'][number],
    dataSectionEnd: bigint,
): number | undefined {
    if (index.offset < MAGIC || index.offset + index.length > dataSectionEnd)
        return undefined;
    const headSize = Number(index.length - BigInt(CRC) - index.dataSize);
    if (!(headSize >= MIN_HEAD && headSize <= maxHeadSize(index)))
        return undefined;
    return headSize;
}

/**
 * Where an attachment's data starts, after checking that the record there is
 * the attachment the index describes: the browser and the CLI later read the
 * bytes at that offset without looking at the record again.
 *
 * The data ends the record, before its CRC, so the offset is counted from the
 * end. The record's own head has to agree with it field by field, which also
 * holds for names that are not valid UTF-8. Undefined when it does not.
 */
async function dataOffsetOf(
    readable: AttachmentReadable,
    index: McapIndexedReader['attachmentIndexes'][number],
    headSize: number,
): Promise<bigint | undefined> {
    const head = await (readable.readExact ?? readable.read).call(
        readable,
        index.offset,
        BigInt(headSize),
    );
    if (head.byteLength !== headSize) return undefined;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (view.getUint8(0) !== ATTACHMENT_OPCODE) return undefined;
    if (view.getBigUint64(1, true) !== index.length - 9n) return undefined;
    const nameLength = view.getUint32(FIXED_HEAD, true);
    const mediaTypeAt = FIXED_HEAD + U32 + nameLength;
    if (mediaTypeAt + U32 + U64 > headSize) return undefined;
    const mediaTypeLength = view.getUint32(mediaTypeAt, true);
    const dataSizeAt = mediaTypeAt + U32 + mediaTypeLength;
    if (dataSizeAt + U64 !== headSize) return undefined;
    if (view.getBigUint64(dataSizeAt, true) !== index.dataSize)
        return undefined;
    return index.offset + BigInt(headSize);
}

/**
 * The attachments the summary section of an MCAP indexes, in file order. It
 * reads the summary the reader already holds, plus the head of each record,
 * at most {@link MAX_ATTACHMENT_HEADS} of them.
 *
 * An entry that does not lead to its record, a second entry for the same
 * bytes, and the entries past the limit are left out and counted, like an
 * attachment the index does not list: the recording itself stays readable.
 * Every head read is no larger than the name and media type the summary
 * already holds for it, so a summary cannot make the worker read more than
 * a few times its own size. A failed read throws.
 */
export async function readAttachmentIndex(
    reader: AttachmentIndexSource,
    readable: AttachmentReadable,
): Promise<AttachmentIndex> {
    const dataSectionEnd = reader.footer.summaryStart - DATA_END;
    // eslint-disable-next-line unicorn/no-array-sort -- sorts a copy; the target has no toSorted
    const indexes = [...reader.attachmentIndexes].sort((a, b) =>
        Number(a.offset - b.offset),
    );
    const attachments: AttachmentRow[] = [];
    const skipped = { invalid: 0, overlapping: 0, pastLimit: 0 };
    // Records do not overlap, so an entry starting inside the last accepted
    // record points at bytes already listed.
    let acceptedEnd = 0n;
    let headsRead = 0;
    for (const index of indexes) {
        const headSize = headSizeOf(index, dataSectionEnd);
        if (headSize === undefined) {
            skipped.invalid++;
            continue;
        }
        if (index.offset < acceptedEnd) {
            skipped.overlapping++;
            continue;
        }
        if (headsRead >= MAX_ATTACHMENT_HEADS) {
            skipped.pastLimit++;
            continue;
        }
        headsRead++;
        const dataOffset = await dataOffsetOf(readable, index, headSize);
        if (dataOffset === undefined) {
            skipped.invalid++;
            continue;
        }
        acceptedEnd = index.offset + index.length;
        attachments.push({
            ordinal: attachments.length,
            // Postgres text cannot hold NUL
            name: index.name.replaceAll('\0', ''),
            mediaType: index.mediaType.replaceAll('\0', ''),
            recordOffset: index.offset,
            recordLength: index.length,
            dataOffset,
            dataSize: index.dataSize,
            logTime: storableTime(index.logTime),
            createTime:
                index.createTime === 0n ? null : storableTime(index.createTime),
        });
    }
    if (skipped.invalid + skipped.overlapping + skipped.pastLimit > 0) {
        logger.warn(
            `Left out MCAP attachment index entries: ${String(skipped.invalid)} not matching their record, ${String(skipped.overlapping)} for bytes already listed, ${String(skipped.pastLimit)} past the limit of ${String(MAX_ATTACHMENT_HEADS)}`,
        );
    }
    const held = Math.max(
        reader.statistics?.attachmentCount ?? 0,
        reader.attachmentIndexes.length,
    );
    const missing = held - attachments.length;
    return { attachments, unindexedCount: missing > 0 ? missing : null };
}

/**
 * {@link readAttachmentIndex}, or undefined when storage failed while reading
 * it. The messages and topics are what make a recording usable, so ingestion
 * stores the file without a new attachment index version, which leaves the
 * attachments to the attachment index backfill.
 */
export async function tryReadAttachmentIndex(
    reader: AttachmentIndexSource,
    readable: AttachmentReadable,
    fileLabel: string,
): Promise<AttachmentIndex | undefined> {
    try {
        return await readAttachmentIndex(reader, readable);
    } catch (error: unknown) {
        logger.warn(
            `Could not read the attachment index of ${fileLabel}, storing the file without attachments: ${String(error)}`,
        );
        return undefined;
    }
}

/** Replaces the stored attachments of a file version. */
export async function replaceAttachmentIndex(
    manager: EntityManager,
    fileVersionUuid: string,
    index: AttachmentIndex,
): Promise<void> {
    await manager.delete(McapAttachmentEntity, { fileVersionUuid });
    if (index.attachments.length === 0) return;
    await manager.save(
        McapAttachmentEntity,
        index.attachments.map((row) =>
            manager.create(McapAttachmentEntity, { ...row, fileVersionUuid }),
        ),
        { chunk: 200 },
    );
}
