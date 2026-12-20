import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateMultipartUploadCommand,
    HeadObjectCommand,
    UploadPartCopyCommand,
} from '@aws-sdk/client-s3';
import { S3CompatibleAdapter } from '@kleinkram/backend-common/modules/storage/s3-compatible-adapter';

const GIB = 1024 ** 3;

/** A bucket whose source object has `size` bytes; `part` copies one part. */
const setup = (
    size: number,
    part: (partNumber: number) => Promise<unknown>,
) => {
    const sent: string[] = [];
    const send = jest.fn(async (command: unknown) => {
        if (command instanceof HeadObjectCommand) {
            return { ContentLength: size };
        }
        if (command instanceof CreateMultipartUploadCommand) {
            return { UploadId: 'upload' };
        }
        if (command instanceof UploadPartCopyCommand) {
            const number = command.input.PartNumber ?? 0;
            const result = await part(number);
            sent.push(`part ${number.toString()}`);
            return result;
        }
        if (command instanceof CopyObjectCommand) sent.push('copy');
        if (command instanceof CompleteMultipartUploadCommand) {
            sent.push('complete');
        }
        if (command instanceof AbortMultipartUploadCommand) sent.push('abort');
        return {};
    });
    // only the parts `copyFile` uses
    const bucket = Object.assign(
        Object.create(S3CompatibleAdapter.prototype) as object,
        { bucketName: 'data', clients: { internal: { send } } },
    ) as unknown as S3CompatibleAdapter;
    return { bucket, sent };
};

const copied = { CopyPartResult: { ETag: 'etag' } };

describe('Storage Copy', () => {
    test('should copy a small object in one request', async () => {
        const { bucket, sent } = setup(GIB, () => Promise.resolve(copied));

        await bucket.copyFile('source', 'target');

        expect(sent).toEqual(['copy']);
    });

    test('should copy a large object in parts', async () => {
        const { bucket, sent } = setup(6 * GIB, () => Promise.resolve(copied));

        await bucket.copyFile('source', 'target');

        expect(sent).toHaveLength(13);
        expect(sent.at(-1)).toBe('complete');
    });

    test('should abort only after every running part is done', async () => {
        const { bucket, sent } = setup(6 * GIB, async (partNumber) => {
            if (partNumber === 1) throw new Error('slow down');
            await new Promise((resolve) => setTimeout(resolve, 20));
            return copied;
        });

        await expect(bucket.copyFile('source', 'target')).rejects.toThrow(
            'slow down',
        );

        expect(sent).toEqual(['part 2', 'part 3', 'part 4', 'abort']);
    });
});
