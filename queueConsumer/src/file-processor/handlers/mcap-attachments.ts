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

const MAX_INT64 = (1n << 63n) - 1n;
// opcode u8, record length u64, log time u64, create time u64
const FIXED_HEAD = 1 + 8 + 8 + 8;
const U32 = 4;
const U64 = 8;
const CRC = 4;
const ATTACHMENT_OPCODE = 0x09;

const utf8Length = (text: string): number =>
    new TextEncoder().encode(text).length;

/** A time Postgres `bigint` can hold, null otherwise. */
const storableTime = (value: bigint): bigint | null =>
    value > MAX_INT64 ? null : value;

/**
 * Where an attachment's data starts.
 *
 * The index repeats the name and media type, which gives the offset counted
 * from the front; the data size gives it counted from the end of the record.
 * They disagree when a name is not valid UTF-8 (the reader decoded it with
 * replacement characters) or when a later version of the format added fields;
 * then the record's own head decides. Undefined when that does not check out
 * either.
 */
async function dataOffsetOf(
    readable: IReadable,
    index: McapIndexedReader['attachmentIndexes'][number],
): Promise<bigint | undefined> {
    const fromEnd = index.offset + index.length - BigInt(CRC) - index.dataSize;
    const fromFront =
        index.offset +
        BigInt(
            FIXED_HEAD +
                U32 +
                utf8Length(index.name) +
                U32 +
                utf8Length(index.mediaType) +
                U64,
        );
    if (fromFront === fromEnd) return fromEnd;

    const head = await readable.read(index.offset, BigInt(FIXED_HEAD + U32));
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (view.getUint8(0) !== ATTACHMENT_OPCODE) return undefined;
    const nameLength = view.getUint32(FIXED_HEAD, true);
    const mediaTypeAt = index.offset + BigInt(FIXED_HEAD + U32 + nameLength);
    const mediaTypeHead = await readable.read(mediaTypeAt, BigInt(U32));
    const mediaTypeLength = new DataView(
        mediaTypeHead.buffer,
        mediaTypeHead.byteOffset,
        mediaTypeHead.byteLength,
    ).getUint32(0, true);
    const dataSizeAt = mediaTypeAt + BigInt(U32 + mediaTypeLength);
    const dataOffset = dataSizeAt + BigInt(U64);
    return dataOffset + index.dataSize + BigInt(CRC) <=
        index.offset + index.length
        ? dataOffset
        : undefined;
}

/**
 * The attachments the summary section of an MCAP indexes, in file order. It
 * reads the summary the reader already holds, plus a few bytes of a record in
 * the rare case its offsets have to be checked.
 */
export async function readAttachmentIndex(
    reader: McapIndexedReader,
    readable: IReadable,
): Promise<AttachmentIndex> {
    // eslint-disable-next-line unicorn/no-array-sort -- sorts a copy; the target has no toSorted
    const indexes = [...reader.attachmentIndexes].sort((a, b) =>
        Number(a.offset - b.offset),
    );
    const attachments: AttachmentRow[] = [];
    for (const index of indexes) {
        const dataOffset = await dataOffsetOf(readable, index);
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
    const counted = reader.statistics?.attachmentCount;
    const missing =
        counted === undefined ? 0 : counted - reader.attachmentIndexes.length;
    return { attachments, unindexedCount: missing > 0 ? missing : null };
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
