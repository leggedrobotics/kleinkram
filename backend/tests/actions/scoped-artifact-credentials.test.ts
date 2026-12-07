import {
    AbortMultipartUploadCommand,
    CompletedPart,
    CompleteMultipartUploadCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
    UploadPartCommand,
} from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import environment from '../../../packages/backend-common/src/environment';
import { StorageAuthService } from '../../../packages/backend-common/src/modules/storage/storage-auth.service';
import { StorageCredentials } from '../../../packages/backend-common/src/modules/storage/types';

const ENDPOINT = 'http://localhost:9000';
const DENIED = /Access ?Denied|Forbidden/i;
const MIB = 1024 * 1024;

const client = (credentials: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
}): S3Client =>
    new S3Client({
        endpoint: ENDPOINT,
        region: environment.S3_REGION ?? 'us-east-1',
        credentials,
        forcePathStyle: true,
    });

const scopedClient = (credentials: StorageCredentials): S3Client =>
    client({
        accessKeyId: credentials.accessKey,
        secretAccessKey: credentials.secretKey,
        sessionToken: credentials.sessionToken,
    });

/**
 * The queue consumer hands the artifact uploader credentials for the archive
 * of one action (`<action uuid>.tar.gz` in the artifacts bucket).
 */
describe('Scoped artifact credentials', () => {
    const artifactsBucket = environment.S3_ARTIFACTS_BUCKET_NAME;
    const dataBucket = environment.S3_DATA_BUCKET_NAME;

    let moduleReference: TestingModule;
    let authService: StorageAuthService;
    let admin: S3Client;

    let artifactKey: string;
    let otherArtifactKey: string;
    let credentials: StorageCredentials;
    let uploader: S3Client;

    beforeAll(async () => {
        process.env.S3_ENDPOINT_INTERNAL = ENDPOINT;

        moduleReference = await Test.createTestingModule({
            imports: [ConfigModule.forRoot()],
            providers: [StorageAuthService],
        }).compile();
        authService = moduleReference.get(StorageAuthService);

        admin = client({
            accessKeyId: environment.S3_ACCESS_KEY,
            secretAccessKey: environment.S3_SECRET_KEY,
        });
    });

    beforeEach(async () => {
        artifactKey = `${randomUUID()}.tar.gz`;
        otherArtifactKey = `${randomUUID()}.tar.gz`;
        await admin.send(
            new PutObjectCommand({
                Bucket: artifactsBucket,
                Key: otherArtifactKey,
                Body: Buffer.from('artifacts of another action'),
            }),
        );

        credentials = await authService.generateTemporaryCredential(
            artifactKey,
            artifactsBucket,
        );
        uploader = scopedClient(credentials);
    });

    afterEach(async () => {
        for (const [bucket, key] of [
            [artifactsBucket, artifactKey],
            [artifactsBucket, otherArtifactKey],
            [artifactsBucket, `${artifactKey}-sibling`],
            [artifactsBucket, `nested/${artifactKey}`],
            [dataBucket, artifactKey],
        ] as const) {
            await admin
                .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
                .catch(() => null);
        }
        uploader.destroy();
    });

    afterAll(async () => {
        admin.destroy();
        await moduleReference.close();
    });

    it('should issue a temporary key with a session token', () => {
        expect(credentials.accessKey).not.toBe(environment.S3_ACCESS_KEY);
        expect(credentials.secretKey).not.toBe(environment.S3_SECRET_KEY);
        expect(credentials.sessionToken.length).toBeGreaterThan(0);
    });

    it('should upload the archive in a single request', async () => {
        await uploader.send(
            new PutObjectCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
                Body: Buffer.from('small archive'),
            }),
        );

        const head = await admin.send(
            new HeadObjectCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
            }),
        );
        expect(head.ContentLength).toBe('small archive'.length);
    });

    it('should upload an archive larger than 8 MB in parts', async () => {
        const { UploadId: uploadId } = await uploader.send(
            new CreateMultipartUploadCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
            }),
        );
        expect(uploadId).toBeDefined();

        const parts = [Buffer.alloc(5 * MIB, 1), Buffer.alloc(4 * MIB, 2)];
        const uploaded: CompletedPart[] = [];
        for (const [index, body] of parts.entries()) {
            const { ETag: entityTag } = await uploader.send(
                new UploadPartCommand({
                    Bucket: artifactsBucket,
                    Key: artifactKey,
                    UploadId: uploadId,
                    PartNumber: index + 1,
                    Body: body,
                }),
            );
            uploaded.push({ ETag: entityTag, PartNumber: index + 1 });
        }

        await uploader.send(
            new CompleteMultipartUploadCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
                UploadId: uploadId,
                MultipartUpload: { Parts: uploaded },
            }),
        );

        const head = await admin.send(
            new HeadObjectCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
            }),
        );
        expect(head.ContentLength).toBe(9 * MIB);
    });

    it('should abort a multipart upload of the archive', async () => {
        const { UploadId: uploadId } = await uploader.send(
            new CreateMultipartUploadCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
            }),
        );

        await expect(
            uploader.send(
                new AbortMultipartUploadCommand({
                    Bucket: artifactsBucket,
                    Key: artifactKey,
                    UploadId: uploadId,
                }),
            ),
        ).resolves.toBeDefined();
    });

    it('should not read the archive or another object', async () => {
        await uploader.send(
            new PutObjectCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
                Body: Buffer.from('archive'),
            }),
        );

        for (const key of [artifactKey, otherArtifactKey]) {
            await expect(
                uploader.send(
                    new GetObjectCommand({ Bucket: artifactsBucket, Key: key }),
                ),
            ).rejects.toThrow(DENIED);
            await expect(
                uploader.send(
                    new HeadObjectCommand({
                        Bucket: artifactsBucket,
                        Key: key,
                    }),
                ),
            ).rejects.toThrow();
        }
    });

    it('should not list a bucket', async () => {
        for (const bucket of [artifactsBucket, dataBucket]) {
            await expect(
                uploader.send(new ListObjectsV2Command({ Bucket: bucket })),
            ).rejects.toThrow(DENIED);
        }
    });

    it('should not delete the archive or another object', async () => {
        await uploader.send(
            new PutObjectCommand({
                Bucket: artifactsBucket,
                Key: artifactKey,
                Body: Buffer.from('archive'),
            }),
        );

        for (const key of [artifactKey, otherArtifactKey]) {
            await expect(
                uploader.send(
                    new DeleteObjectCommand({
                        Bucket: artifactsBucket,
                        Key: key,
                    }),
                ),
            ).rejects.toThrow(DENIED);
        }

        const other = await admin.send(
            new HeadObjectCommand({
                Bucket: artifactsBucket,
                Key: otherArtifactKey,
            }),
        );
        expect(other.ContentLength).toBeGreaterThan(0);
    });

    it('should not write any key but the archive', async () => {
        const outside: [string, string][] = [
            [artifactsBucket, otherArtifactKey],
            [artifactsBucket, `${artifactKey}-sibling`],
            [artifactsBucket, `nested/${artifactKey}`],
            [dataBucket, artifactKey],
        ];

        for (const [bucket, key] of outside) {
            await expect(
                uploader.send(
                    new PutObjectCommand({
                        Bucket: bucket,
                        Key: key,
                        Body: Buffer.from('outside the archive'),
                    }),
                ),
            ).rejects.toThrow(DENIED);
            await expect(
                uploader.send(
                    new CreateMultipartUploadCommand({
                        Bucket: bucket,
                        Key: key,
                    }),
                ),
            ).rejects.toThrow(DENIED);
        }

        const other = await admin.send(
            new GetObjectCommand({
                Bucket: artifactsBucket,
                Key: otherArtifactKey,
            }),
        );
        expect(await other.Body?.transformToString()).toBe(
            'artifacts of another action',
        );
    });
});
