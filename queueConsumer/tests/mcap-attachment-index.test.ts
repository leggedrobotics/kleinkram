import { McapIndexedReader, McapWriter, TempBuffer } from '@mcap/core';
import { readAttachmentIndex } from '../src/file-processor/handlers/mcap-attachments';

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
        const buffer = await writeMcap(ATTACHMENTS);
        const reader = await McapIndexedReader.Initialize({ readable: buffer });
        // A name that was not valid UTF-8 reaches us with replacement
        // characters, so its length no longer matches the record.
        const garbled = {
            attachmentIndexes: reader.attachmentIndexes.map((index) => ({
                ...index,
                name: '�',
            })),
            statistics: reader.statistics,
        } as unknown as McapIndexedReader;

        const { attachments } = await readAttachmentIndex(garbled, buffer);

        const data = await buffer.read(
            attachments[0]?.dataOffset ?? 0n,
            attachments[0]?.dataSize ?? 0n,
        );
        expect(data).toEqual(ATTACHMENTS[0]?.data);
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
});
