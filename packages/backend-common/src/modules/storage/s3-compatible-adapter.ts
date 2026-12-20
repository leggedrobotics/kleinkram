import {
    _Object,
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CopyObjectCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    DeleteObjectTaggingCommand,
    GetBucketLifecycleConfigurationCommand,
    GetObjectCommand,
    GetObjectTaggingCommand,
    HeadObjectCommand,
    LifecycleRule,
    ListObjectsV2Command,
    NotFound,
    PutBucketCorsCommand,
    PutBucketLifecycleConfigurationCommand,
    PutObjectCommand,
    PutObjectTaggingCommand,
    UploadPartCopyCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Logger } from '@nestjs/common';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { toObjectTagValue } from './object-tags';
import { StorageAuthService } from './storage-auth.service';
import {
    metadataRequestOptions,
    S3ClientContainer,
} from './storage-config.factory';
import {
    PresignedResponseHeaders,
    StorageCredentials,
    StorageItem,
    StorageItemStat,
    StoragePort,
    StorageSystemMetrics,
} from './types';

/** S3 copies objects up to 5 GiB in one request, larger ones in parts. */
const SINGLE_COPY_LIMIT_BYTES = 5 * 1024 ** 3;
const COPY_PART_SIZE_BYTES = 512 * 1024 ** 2;
const COPY_PART_CONCURRENCY = 4;

/**
 * Upper bound for a single copy request (a whole object or one part). Only
 * there so a dead connection cannot block a copy forever.
 */
const COPY_REQUEST_TIMEOUT_MS = 60 * 60 * 1000;

const copyRequestOptions = (): { abortSignal: AbortSignal } => ({
    abortSignal: AbortSignal.timeout(COPY_REQUEST_TIMEOUT_MS),
});

/**
 * A bucket on any storage that speaks the S3 API. Backends with features
 * beyond it, such as a rename without copying, extend this class.
 */
export class S3CompatibleAdapter implements StoragePort {
    readonly canRenameWithoutCopy: boolean = false;

    constructor(
        protected readonly bucketName: string,
        protected readonly clients: S3ClientContainer,
        private readonly authService: StorageAuthService,
    ) {}

    private async generatePresignedUrl(
        objectName: string,
        expirySeconds: number,
        isInternal: boolean,
        responseHeaders?: PresignedResponseHeaders,
    ): Promise<string> {
        const command = new GetObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
            ResponseContentType: responseHeaders?.contentType,
            ResponseContentDisposition: responseHeaders?.contentDisposition,
        });
        const client = isInternal
            ? this.clients.internal
            : this.clients.external;
        return getSignedUrl(client, command, {
            expiresIn: expirySeconds,
        });
    }

    async getPresignedDownloadUrl(
        objectName: string,
        expirySeconds: number,
        responseHeaders?: PresignedResponseHeaders,
    ): Promise<string> {
        return this.generatePresignedUrl(
            objectName,
            expirySeconds,
            false,
            responseHeaders,
        );
    }

    async getInternalPresignedDownloadUrl(
        objectName: string,
        expirySeconds: number,
        responseHeaders?: PresignedResponseHeaders,
    ): Promise<string> {
        return this.generatePresignedUrl(
            objectName,
            expirySeconds,
            true,
            responseHeaders,
        );
    }

    async downloadFile(
        objectName: string,
        destinationPath: string,
    ): Promise<void> {
        const command = new GetObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
        });
        const response = await this.clients.internal.send(command);
        if (response.Body instanceof Readable) {
            await pipeline(response.Body, createWriteStream(destinationPath));
        } else {
            throw new TypeError('S3 body is not a readable stream');
        }
    }

    async getFileStream(objectName: string): Promise<Readable> {
        const command = new GetObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
        });
        const response = await this.clients.internal.send(command);
        if (response.Body instanceof Readable) {
            return response.Body;
        }
        throw new TypeError('S3 body is not a readable stream');
    }

    /**
     * Lists every object of the bucket. `ListObjectsV2` returns at most
     * 1000 objects per call, so this follows the continuation token until
     * the listing is complete; callers rely on a complete listing (e.g. to
     * find files whose object is missing).
     */
    async listFiles(): Promise<StorageItem[]> {
        const items: StorageItem[] = [];
        let continuationToken: string | undefined;
        do {
            const response = await this.clients.internal.send(
                new ListObjectsV2Command({
                    Bucket: this.bucketName,
                    ContinuationToken: continuationToken,
                }),
                metadataRequestOptions(),
            );
            for (const item of response.Contents ?? ([] as _Object[])) {
                items.push({
                    name: item.Key ?? '',
                    lastModified: item.LastModified ?? new Date(),
                    etag: item.ETag ?? '',
                    size: item.Size ?? 0,
                });
            }
            continuationToken = response.IsTruncated
                ? response.NextContinuationToken
                : undefined;
        } while (continuationToken);
        return items;
    }

    async getFileInfo(
        objectName: string,
    ): Promise<StorageItemStat | undefined> {
        const command = new HeadObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
        });
        try {
            const response = await this.clients.internal.send(
                command,
                metadataRequestOptions(),
            );
            return {
                size: response.ContentLength ?? 0,
                etag: response.ETag ?? '',
                lastModified: response.LastModified ?? new Date(),
                metaData: response.Metadata ?? {},
            };
        } catch (error: unknown) {
            let statusCode: number | undefined;
            let errorCode: string | undefined;

            if (typeof error === 'object' && error !== null) {
                const errorObject = error as Record<string, unknown>;
                if (typeof errorObject.name === 'string') {
                    errorCode = errorObject.name;
                } else if (typeof errorObject.Code === 'string') {
                    errorCode = errorObject.Code;
                }

                if (
                    typeof errorObject.$metadata === 'object' &&
                    errorObject.$metadata !== null
                ) {
                    const metadata = errorObject.$metadata as Record<
                        string,
                        unknown
                    >;
                    if (typeof metadata.httpStatusCode === 'number') {
                        statusCode = metadata.httpStatusCode;
                    }
                }
            }

            if (
                error instanceof NotFound ||
                statusCode === 404 ||
                errorCode === 'NotFound' ||
                errorCode === 'NoSuchKey'
            ) {
                return undefined;
            }
            throw error;
        }
    }

    async uploadFile(
        objectName: string,
        filePath: string,
        metaData?: Record<string, string>,
    ): Promise<void> {
        const command = new PutObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
            Body: createReadStream(filePath),
            Metadata: metaData,
        });
        await this.clients.internal.send(command);
    }

    async uploadContent(objectName: string, content: Buffer): Promise<void> {
        const command = new PutObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
            Body: content,
        });
        await this.clients.internal.send(command);
    }

    async deleteFile(objectName: string): Promise<void> {
        const command = new DeleteObjectCommand({
            Bucket: this.bucketName,
            Key: objectName,
        });
        await this.clients.internal.send(command, metadataRequestOptions());
    }

    async copyFile(
        sourceObjectName: string,
        targetObjectName: string,
    ): Promise<void> {
        const copySource = `${this.bucketName}/${encodeURIComponent(sourceObjectName)}`;
        const info = await this.getFileInfo(sourceObjectName);
        if (!info) {
            throw new Error(`Object ${sourceObjectName} not found`);
        }

        if (info.size <= SINGLE_COPY_LIMIT_BYTES) {
            await this.clients.internal.send(
                new CopyObjectCommand({
                    Bucket: this.bucketName,
                    Key: targetObjectName,
                    CopySource: copySource,
                }),
                copyRequestOptions(),
            );
            return;
        }

        const { UploadId: uploadId } = await this.clients.internal.send(
            new CreateMultipartUploadCommand({
                Bucket: this.bucketName,
                Key: targetObjectName,
            }),
            metadataRequestOptions(),
        );
        if (!uploadId) throw new Error('S3 returned no multipart upload id');

        const ranges: { partNumber: number; start: number; end: number }[] = [];
        for (
            let start = 0, partNumber = 1;
            start < info.size;
            start += COPY_PART_SIZE_BYTES, partNumber++
        ) {
            const end = Math.min(start + COPY_PART_SIZE_BYTES, info.size) - 1;
            ranges.push({ partNumber, start, end });
        }

        try {
            const parts: { ETag: string; PartNumber: number }[] = [];
            for (
                let index = 0;
                index < ranges.length;
                index += COPY_PART_CONCURRENCY
            ) {
                const batch = ranges.slice(
                    index,
                    index + COPY_PART_CONCURRENCY,
                );
                // wait for every part, also if one fails: a part that is
                // stored after the abort below would be left behind
                const results = await Promise.allSettled(
                    batch.map(async ({ partNumber, start, end }) => {
                        const result = await this.clients.internal.send(
                            new UploadPartCopyCommand({
                                Bucket: this.bucketName,
                                Key: targetObjectName,
                                UploadId: uploadId,
                                PartNumber: partNumber,
                                CopySource: copySource,
                                CopySourceRange: `bytes=${String(start)}-${String(end)}`,
                            }),
                            copyRequestOptions(),
                        );
                        const entityTag = result.CopyPartResult?.ETag;
                        if (!entityTag) {
                            throw new Error('S3 returned no part ETag');
                        }
                        return { ETag: entityTag, PartNumber: partNumber };
                    }),
                );
                for (const result of results) {
                    if (result.status === 'rejected') throw result.reason;
                    parts.push(result.value);
                }
            }

            await this.clients.internal.send(
                new CompleteMultipartUploadCommand({
                    Bucket: this.bucketName,
                    Key: targetObjectName,
                    UploadId: uploadId,
                    MultipartUpload: { Parts: parts },
                }),
                copyRequestOptions(),
            );
        } catch (error) {
            await this.clients.internal
                .send(
                    new AbortMultipartUploadCommand({
                        Bucket: this.bucketName,
                        Key: targetObjectName,
                        UploadId: uploadId,
                    }),
                    metadataRequestOptions(),
                )
                .catch((abortError: unknown) => {
                    Logger.warn(
                        `Aborting the multipart copy to ${targetObjectName} failed: ${String(abortError)}`,
                    );
                });
            throw error;
        }
    }

    async configureBucket(): Promise<void> {
        try {
            await this.applyCorsRule();
        } catch (error) {
            Logger.warn(
                `Failed to configure CORS for S3 bucket ${this.bucketName}: ${String(error)}`,
                'StorageSetup',
            );
        }
        try {
            await this.applyMultipartUploadLifecycleRule();
        } catch (error) {
            Logger.warn(
                `Failed to configure Lifecycle for S3 bucket ${this.bucketName}: ${String(error)}`,
                'StorageSetup',
            );
        }
    }

    private async applyCorsRule(): Promise<void> {
        await this.clients.internal.send(
            new PutBucketCorsCommand({
                Bucket: this.bucketName,
                CORSConfiguration: {
                    CORSRules: [
                        {
                            AllowedHeaders: ['*'],
                            AllowedMethods: [
                                'GET',
                                'PUT',
                                'POST',
                                'DELETE',
                                'HEAD',
                            ],
                            AllowedOrigins: ['*'],
                            ExposeHeaders: [
                                'Content-Range',
                                'Content-Length',
                                'ETag',
                                'Accept-Ranges',
                                'Content-Disposition',
                            ],
                            MaxAgeSeconds: 3000,
                        },
                    ],
                },
            }),
            metadataRequestOptions(),
        );
    }

    /**
     * Adds a rule that aborts multipart uploads after a day to the lifecycle
     * rules of the bucket, keeping the rules configured elsewhere (e.g.
     * transitions or expirations set through IaC).
     */
    private async applyMultipartUploadLifecycleRule(): Promise<void> {
        let existingRules: LifecycleRule[] = [];
        try {
            const response = await this.clients.internal.send(
                new GetBucketLifecycleConfigurationCommand({
                    Bucket: this.bucketName,
                }),
                metadataRequestOptions(),
            );
            existingRules = response.Rules ?? [];
        } catch (error: unknown) {
            if (!(
                typeof error === 'object' &&
                error !== null &&
                'name' in error &&
                (error as Error).name === 'NoSuchLifecycleConfiguration'
            )) {
                throw error;
            }
        }

        const ruleId = 'AbortIncompleteMultipartUpload';
        if (existingRules.some((rule) => rule.ID === ruleId)) return;

        existingRules.push({
            ID: ruleId,
            Status: 'Enabled',
            Filter: {}, // all objects
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
        });
        await this.clients.internal.send(
            new PutBucketLifecycleConfigurationCommand({
                Bucket: this.bucketName,
                LifecycleConfiguration: { Rules: existingRules },
            }),
            metadataRequestOptions(),
        );
    }

    /** The storage has no capacity of its own to report. */
    capacity(): Promise<StorageSystemMetrics | null> {
        return Promise.resolve(null);
    }

    async moveFile(
        sourceObjectName: string,
        targetObjectName: string,
    ): Promise<void> {
        if (!(await this.rename(sourceObjectName, targetObjectName))) {
            await this.copyFile(sourceObjectName, targetObjectName);
            await this.deleteFile(sourceObjectName);
        }
        if ((await this.getFileInfo(targetObjectName)) === undefined) {
            throw new Error(
                `Object ${targetObjectName} is missing after moving it`,
            );
        }
    }

    /**
     * Renames an object without copying its content, where the backend can.
     *
     * @returns false when the object has to be copied instead
     */
    protected rename(
        _sourceObjectName: string,
        _targetObjectName: string,
    ): Promise<boolean> {
        return Promise.resolve(false);
    }

    async getTags(objectName: string): Promise<Record<string, string>> {
        const command = new GetObjectTaggingCommand({
            Bucket: this.bucketName,
            Key: objectName,
        });
        const response = await this.clients.internal.send(
            command,
            metadataRequestOptions(),
        );
        const tags: Record<string, string> = {};
        if (response.TagSet) {
            for (const tag of response.TagSet) {
                if (tag.Key && tag.Value) {
                    tags[tag.Key] = tag.Value;
                }
            }
        }
        return tags;
    }

    async addTags(
        objectName: string,
        tags: Record<string, string>,
    ): Promise<void> {
        const command = new PutObjectTaggingCommand({
            Bucket: this.bucketName,
            Key: objectName,
            Tagging: {
                TagSet: Object.entries(tags).map(([key, value]) => ({
                    Key: key,
                    Value: toObjectTagValue(value),
                })),
            },
        });
        await this.clients.internal.send(command, metadataRequestOptions());
    }

    async removeTags(objectName: string): Promise<void> {
        const command = new DeleteObjectTaggingCommand({
            Bucket: this.bucketName,
            Key: objectName,
        });
        await this.clients.internal.send(command, metadataRequestOptions());
    }

    async generateTemporaryCredential(
        filename: string,
        options?: { createOnly?: boolean },
    ): Promise<StorageCredentials> {
        return this.authService.generateTemporaryCredential(
            filename,
            this.bucketName,
            options?.createOnly ?? false,
        );
    }
}
