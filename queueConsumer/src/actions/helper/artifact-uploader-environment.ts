import type { StorageCredentials } from '@kleinkram/backend-common/modules/storage/types';

/**
 * The key of an action's artifact archive in the artifacts bucket. The
 * uploader derives the same name from `KLEINKRAM_ACTION_UUID`, and its
 * credentials are scoped to exactly this key.
 */
export const artifactObjectName = (actionUuid: string): string =>
    `${actionUuid}.tar.gz`;

/**
 * The environment of the artifact uploader container, as `KEY=value` lines.
 */
export const artifactUploaderEnvironment = ({
    actionUuid,
    s3Endpoint,
    bucketName,
    credentials,
}: {
    actionUuid: string;
    s3Endpoint: string;
    bucketName: string;
    credentials: StorageCredentials;
}): string[] => [
    `KLEINKRAM_ACTION_UUID=${actionUuid}`,
    `S3_ENDPOINT=${s3Endpoint}`,
    `S3_ACCESS_KEY=${credentials.accessKey}`,
    `S3_SECRET_KEY=${credentials.secretKey}`,
    `S3_SESSION_TOKEN=${credentials.sessionToken}`,
    `S3_REGION=${credentials.region}`,
    `S3_ARTIFACTS_BUCKET_NAME=${bucketName}`,
];
