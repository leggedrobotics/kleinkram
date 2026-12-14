import {
    IReadable,
    McapIndexedReader,
    McapWriter,
    TempBuffer,
} from '@mcap/core';
import {
    AttachmentIndexSource,
    MAX_ATTACHMENT_HEADS,
    readAttachmentIndex,
    tryReadAttachmentIndex,
} from '../src/file-processor/handlers/mcap-attachments';

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

interface Attachment {
    name: string;
    mediaType: string;
    data: Uint8Array;
    logTime?: bigint;
    createTime?: bigint;
}

async function writeMcap(
    attachments: Attachment[],
    options: { useAttachmentIndex?: boolean } = {},
): Promise<TempBuffer> {
    const buffer = new TempBuffer();
    const writer = new McapWriter({
        writable: buffer,
        useAttachmentIndex: options.useAttachmentIndex ?? true,
    });
    await writer.start({ profile: '', library: 'test' });
    for (const attachment of attachments) {
        await writer.addAttachment({
            name: attachment.name,
            mediaType: attachment.mediaType,
            data: attachment.data,
            logTime: attachment.logTime ?? 1n,
            createTime: attachment.createTime ?? 0n,
        });
    }
    await writer.end();
    return buffer;
}

/** Replaces the attachment index of an opened file. */
const withIndexes = (
    reader: McapIndexedReader,
    attachmentIndexes: McapIndexedReader['attachmentIndexes'],
): AttachmentIndexSource => ({
    attachmentIndexes,
    statistics: reader.statistics,
    footer: reader.footer,
});

/**
 * Answers like S3: a range that starts past the end fails, one that runs past
 * it comes back short. Records every read.
 */
class StorageLike implements IReadable {
    readonly reads: { offset: bigint; length: bigint }[] = [];
    failAt: bigint | undefined;

    constructor(private readonly buffer: TempBuffer) {}

    async size(): Promise<bigint> {
        return this.buffer.size();
    }

    async read(offset: bigint, length: bigint): Promise<Uint8Array> {
        this.reads.push({ offset, length });
        const size = await this.buffer.size();
        if (offset >= size || offset === this.failAt)
            throw new Error('Read failed: Requested Range Not Satisfiable');
        if (offset + length > size)
            return this.buffer.read(offset, size - offset);
        return this.buffer.read(offset, length);
    }
}

const ATTACHMENTS: Attachment[] = [
    {
        name: 'calibration/cam0.yaml',
        mediaType: 'application/yaml',
        data: encode('camera_matrix: [1, 0, 0]\n'),
        createTime: 1_789_718_908_000_000_000n,
    },
    {
        name: 'notes/résumé.txt',
        mediaType: 'text/plain',
        data: encode('non-ASCII name'),
    },
    { name: 'report.json', mediaType: '', data: encode('{"ok": true}') },
];

describe('MCAP attachment index', () => {
    it('should list every attachment in file order with offsets that point at its data', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });

        const { attachments, unindexedCount } = await readAttachmentIndex(
            reader,
            buffer,
        );

        expect(unindexedCount).toBeNull();
        expect(attachments.map((a) => [a.ordinal, a.name])).toEqual([
            [0, 'calibration/cam0.yaml'],
            [1, 'notes/résumé.txt'],
            [2, 'report.json'],
        ]);
        for (const [index, attachment] of attachments.entries()) {
            const data = await buffer.read(
                attachment.dataOffset,
                attachment.dataSize,
            );
            expect(data).toEqual(ATTACHMENTS[index]?.data);
            expect(attachment.dataOffset + attachment.dataSize + 4n).toBe(
                attachment.recordOffset + attachment.recordLength,
            );
        }
    });

    it('should store an unknown create time as null and a known one as is', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });

        const { attachments } = await readAttachmentIndex(reader, buffer);

        expect(attachments[0]?.createTime).toBe(1_789_718_908_000_000_000n);
        expect(attachments[1]?.createTime).toBeNull();
        expect(attachments[1]?.logTime).toBe(1n);
    });

    it('should take the data offset from the record when the indexed name does not match its bytes', async () => {
        const data = encode('raw');
        const buffer = await writeMcap([
            { name: 'ab', mediaType: 'text/plain', data },
        ]);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        // Two bytes that are not valid UTF-8 reach us as two replacement
        // characters, longer than the bytes in the record.
        const garbled = withIndexes(
            reader,
            reader.attachmentIndexes.map((index) => ({
                ...index,
                name: '\uFFFD\uFFFD',
            })),
        );

        const { attachments } = await readAttachmentIndex(garbled, buffer);

        expect(attachments).toHaveLength(1);
        expect(
            await buffer.read(
                attachments[0]?.dataOffset ?? 0n,
                attachments[0]?.dataSize ?? 0n,
            ),
        ).toEqual(data);
    });

    it('should skip an index entry that points at bytes other than its record', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        // Lengths that agree with each other, at an offset inside the data.
        const shifted = {
            attachmentIndexes: reader.attachmentIndexes.map((index) => ({
                ...index,
                offset: index.offset + 8n,
            })),
            statistics: reader.statistics,
            footer: reader.footer,
        } as unknown as McapIndexedReader;

        const { attachments } = await readAttachmentIndex(shifted, buffer);

        expect(attachments).toEqual([]);
    });

    it('if the summary leaves out the attachment index, should count the attachments it misses', async () => {
        const buffer = await writeMcap(ATTACHMENTS, {
            useAttachmentIndex: false,
        });
        const reader = await McapIndexedReader.Initialize({ readable: buffer });

        const { attachments, unindexedCount } = await readAttachmentIndex(
            reader,
            buffer,
        );

        expect(attachments).toEqual([]);
        expect(unindexedCount).toBe(ATTACHMENTS.length);
    });

    it('should drop NUL characters, which Postgres text cannot hold', async () => {
        const buffer = await writeMcap([
            { name: 'a\0b', mediaType: 'text/\0plain', data: encode('x') },
        ]);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });

        const { attachments } = await readAttachmentIndex(reader, buffer);

        expect(attachments[0]?.name).toBe('ab');
        expect(attachments[0]?.mediaType).toBe('text/plain');
        expect(attachments[0]?.dataSize).toBe(1n);
    });
    it('should skip an index entry that reaches past the data section without reading it', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const storage = new StorageLike(buffer);
        const first = reader.attachmentIndexes[0];
        const rest = reader.attachmentIndexes.slice(1);
        const size = await buffer.size();
        const outside = [
            { ...first, offset: size },
            { ...first, offset: size + 1000n },
            { ...first, offset: (1n << 63n) + 5n },
            { ...first, offset: reader.footer.summaryStart - 20n },
        ];

        const { attachments, unindexedCount } = await readAttachmentIndex(
            withIndexes(reader, [...outside, ...rest]),
            storage,
        );

        expect(attachments.map((a) => a.name)).toEqual([
            'notes/résumé.txt',
            'report.json',
        ]);
        expect(unindexedCount).toBe(outside.length);
        expect(storage.reads).toHaveLength(rest.length);
    });

    it('should skip an index entry whose record claims more data than the file holds', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const first = reader.attachmentIndexes[0];
        const huge = 1n << 40n;

        const { attachments } = await readAttachmentIndex(
            withIndexes(reader, [
                {
                    ...first,
                    length: first.length + huge,
                    dataSize: first.dataSize + huge,
                },
            ]),
            buffer,
        );

        expect(attachments).toEqual([]);
    });

    it('should skip an index entry whose head comes back shorter than requested', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const first = reader.attachmentIndexes[0];
        const short: IReadable = {
            size: async () => buffer.size(),
            read: async (offset, length) => buffer.read(offset, length - 1n),
        };

        const { attachments, unindexedCount } = await readAttachmentIndex(
            withIndexes(reader, [first]),
            short,
        );

        expect(attachments).toEqual([]);
        expect(unindexedCount).toBe(ATTACHMENTS.length);
    });

    it('if storage fails while reading a head, should leave the attachment index unread', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const storage = new StorageLike(buffer);
        storage.failAt = reader.attachmentIndexes[1]?.offset;

        await expect(readAttachmentIndex(reader, storage)).rejects.toThrow(
            'Range Not Satisfiable',
        );
        await expect(
            tryReadAttachmentIndex(reader, storage, 'test.mcap'),
        ).resolves.toBeUndefined();
    });
    it('should not read a head longer than the indexed name and media type', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const storage = new StorageLike(buffer);
        const first = reader.attachmentIndexes[0];

        const { attachments, unindexedCount } = await readAttachmentIndex(
            withIndexes(reader, [{ ...first, name: '' }]),
            storage,
        );

        expect(attachments).toEqual([]);
        expect(unindexedCount).toBe(ATTACHMENTS.length);
        expect(storage.reads).toEqual([]);
    });

    it('should list a record once when the index has several entries for it', async () => {
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const storage = new StorageLike(buffer);
        const first = reader.attachmentIndexes[0];
        const copies = Array.from({ length: 50 }, () => ({ ...first }));

        const { attachments, unindexedCount } = await readAttachmentIndex(
            withIndexes(reader, [...copies, ...reader.attachmentIndexes]),
            storage,
        );

        expect(attachments.map((a) => a.name)).toEqual(
            ATTACHMENTS.map((a) => a.name),
        );
        expect(unindexedCount).toBe(copies.length);
        expect(storage.reads).toHaveLength(ATTACHMENTS.length);
    });

    it('if the index has more entries than the limit, should read the limit and count the rest', async () => {
        const extra = 5;
        const buffer = await writeMcap(
            Array.from(
                { length: MAX_ATTACHMENT_HEADS + extra },
                (_, index) => ({
                    name: `frame-${String(index)}.txt`,
                    mediaType: 'text/plain',
                    data: encode(String(index)),
                }),
            ),
        );
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        const storage = new StorageLike(buffer);

        const { attachments, unindexedCount } = await readAttachmentIndex(
            reader,
            storage,
        );

        expect(attachments).toHaveLength(MAX_ATTACHMENT_HEADS);
        expect(attachments.at(-1)?.name).toBe(
            `frame-${String(MAX_ATTACHMENT_HEADS - 1)}.txt`,
        );
        expect(unindexedCount).toBe(extra);
        expect(storage.reads).toHaveLength(MAX_ATTACHMENT_HEADS);
    });
});
