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

// Name and media type of one attachment; more is not an attachment header.
const MAX_HEAD = 1 << 20;
const MIN_HEAD = FIXED_HEAD + U32 + U32 + U64;

/**
 * A reader for the record heads. Heads are a few hundred bytes scattered over
 * the file, so a reader that widens reads for streaming offers `readExact`.
 */
type AttachmentReadable = IReadable & {
    readExact?: (offset: bigint, length: bigint) => Promise<Uint8Array>;
};

/**
 * Where an attachment's data starts, after checking that the record there is
 * the attachment the index describes: the browser and the CLI later read the
 * bytes at that offset without looking at the record again.
 *
 * The data ends the record, before its CRC, so the offset is counted from the
 * end. The record's own head has to agree with it field by field, which also
 * holds for names that are not valid UTF-8. Undefined when it does not.
 *
 * Attachments live in the data section, so an entry that reaches past it is
 * rejected before any read: the index is no proof the bytes exist.
 */
async function dataOffsetOf(
    readable: AttachmentReadable,
    index: McapIndexedReader['attachmentIndexes'][number],
    dataSectionEnd: bigint,
): Promise<bigint | undefined> {
    if (index.offset < MAGIC || index.offset + index.length > dataSectionEnd)
        return undefined;
    const dataOffset =
        index.offset + index.length - BigInt(CRC) - index.dataSize;
    const headSize = Number(dataOffset - index.offset);
    if (!(headSize >= MIN_HEAD && headSize <= MAX_HEAD)) return undefined;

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
    return dataOffset;
}

/**
 * The attachments the summary section of an MCAP indexes, in file order. It
 * reads the summary the reader already holds, plus the head of each record.
 *
 * An entry that does not lead to its record is left out and counted, like an
 * attachment the index does not list: the recording itself stays readable.
 * A failed read throws.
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
    for (const index of indexes) {
        const dataOffset = await dataOffsetOf(readable, index, dataSectionEnd);
        if (dataOffset === undefined) {
            logger.warn(
                `Skipping MCAP attachment "${index.name}" at offset ${index.offset.toString()}: its record does not match the attachment index`,
            );
            continue;
        }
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
