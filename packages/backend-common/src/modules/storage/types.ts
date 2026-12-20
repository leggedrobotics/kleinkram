import { Stream } from 'node:stream';

export interface StorageItem {
    name: string;
    lastModified: Date;
    etag: string;
    size: number;
}

export interface StorageItemStat {
    size: number;
    etag: string;
    lastModified: Date;
    metaData: Record<string, string>;
}

export interface StorageSystemMetrics {
    usedBytes: number;
    totalBytes: number;
    usedInodes: number;
    totalInodes: number;
}

export interface StorageCredentials {
    accessKey: string;
    secretKey: string;
    sessionToken: string;
    /** Region to sign the requests made with these credentials for. */
    region: string;
    /**
     * The credentials can only create the object, so uploads must send
     * `If-None-Match: *` when they write it (`PutObject`,
     * `CompleteMultipartUpload`).
     */
    createOnly: boolean;
}

/**
 * Response headers the storage should return for a presigned GET, overriding
 * what it would otherwise infer from the object itself.
 */
export interface PresignedResponseHeaders {
    /** Pins the content type instead of letting the backend sniff one. */
    contentType?: string;
    /** Full `Content-Disposition` value, see `contentDisposition()`. */
    contentDisposition?: string;
}

/**
 * A bucket of the object storage. Each storage backend has an adapter that
 * implements it; callers never talk to the backend directly.
 */
export interface StoragePort {
    /**
     * `moveFile` renames the object without copying its content, so moving
     * costs the same for any size.
     */
    readonly canRenameWithoutCopy: boolean;

    getPresignedDownloadUrl(
        objectName: string,
        expirySeconds: number,
        responseHeaders?: PresignedResponseHeaders,
    ): Promise<string>;

    getInternalPresignedDownloadUrl(
        objectName: string,
        expirySeconds: number,
        responseHeaders?: PresignedResponseHeaders,
    ): Promise<string>;

    downloadFile(objectName: string, destinationPath: string): Promise<void>;

    getFileStream(objectName: string): Promise<Stream.Readable>;

    listFiles(): Promise<StorageItem[]>;

    getFileInfo(objectName: string): Promise<StorageItemStat | undefined>;

    /**
     * Used and total size of the storage, or null when the storage has no
     * capacity of its own, as on cloud object storage.
     */
    capacity(): Promise<StorageSystemMetrics | null>;

    uploadFile(
        objectName: string,
        filePath: string,
        metaData?: Record<string, string>,
    ): Promise<void>;

    /** Stores an object from memory, for content the server has at hand. */
    uploadContent(objectName: string, content: Buffer): Promise<void>;

    deleteFile(objectName: string): Promise<void>;

    /**
     * Lets browsers upload and download directly, and aborts multipart
     * uploads left incomplete. Keeps lifecycle rules set by others. Logs
     * what fails instead of throwing.
     */
    configureBucket(): Promise<void>;

    /**
     * Copies an object inside the bucket without downloading it. Tags are not
     * copied, set them on the copy with `addTags`.
     */
    copyFile(sourceObjectName: string, targetObjectName: string): Promise<void>;

    /**
     * Moves an object inside the bucket without downloading it. Replaces an
     * object of the target name, and throws unless the target exists after.
     */
    moveFile(sourceObjectName: string, targetObjectName: string): Promise<void>;

    getTags(objectName: string): Promise<Record<string, string>>;

    addTags(objectName: string, tags: Record<string, string>): Promise<void>;

    removeTags(objectName: string): Promise<void>;

    /**
     * Credentials that can upload exactly the object `filename`, and with
     * `createOnly` only create it, never overwrite it.
     */
    generateTemporaryCredential(
        filename: string,
        options?: { createOnly?: boolean },
    ): Promise<StorageCredentials>;
}
