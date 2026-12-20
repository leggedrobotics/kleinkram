import {
    AssumeRoleCommand,
    AssumeRoleCommandInput,
    STSClient,
} from '@aws-sdk/client-sts';
import environment from '@backend-common/environment';
import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { resolveInternalS3Endpoint } from './storage-config.factory';
import { StorageCredentials } from './types';

/**
 * Where temporary credentials are requested: SeaweedFS and MinIO answer STS
 * on their S3 endpoint, AWS on the STS endpoint of the region, which the SDK
 * picks when no endpoint is given.
 */
export const stsEndpoint = (): string | undefined => {
    if (environment.S3_STS_ENDPOINT !== undefined) {
        return environment.S3_STS_ENDPOINT;
    }
    if (environment.S3_STS_ROLE_ARN !== undefined) return undefined;
    return resolveInternalS3Endpoint();
};

/**
 * What an upload may do, multipart uploads included (boto3 and the AWS SDK
 * switch to them above 8 MB). In IAM, `s3:PutObject` covers creating,
 * uploading and completing parts; SeaweedFS checks each of them as an action
 * of its own.
 */
const uploadActions = (): string[] => [
    's3:PutObject',
    ...(environment.STORAGE_BACKEND === 'seaweedfs'
        ? [
              's3:CreateMultipartUpload',
              's3:UploadPart',
              's3:CompleteMultipartUpload',
          ]
        : []),
    's3:AbortMultipartUpload',
    's3:ListMultipartUploadParts',
];

/**
 * The `AssumeRole` request for credentials that can upload exactly one
 * object. Without `S3_STS_ROLE_ARN` the role is left out, which SeaweedFS and
 * MinIO take as the role of the calling user.
 */
export const assumeRoleInput = (
    filename: string,
    bucketName: string,
): AssumeRoleCommandInput => {
    const policy = {
        Version: '2012-10-17',
        Statement: [
            {
                Effect: 'Allow',
                Action: uploadActions(),
                // this one object, nothing that shares its prefix
                Resource: [`arn:aws:s3:::${bucketName}/${filename}`],
            },
        ],
    };
    return {
        RoleArn: environment.S3_STS_ROLE_ARN,
        RoleSessionName: `UploadSession-${crypto.randomUUID()}`,
        Policy: JSON.stringify(policy),
        DurationSeconds: environment.S3_UPLOAD_CREDENTIALS_TTL_SECONDS,
    } as AssumeRoleCommandInput;
};

@Injectable()
export class StorageAuthService {
    private readonly stsClient: STSClient;
    private readonly logger = new Logger(StorageAuthService.name);

    constructor() {
        this.stsClient = new STSClient({
            endpoint: stsEndpoint(),
            region: environment.S3_REGION,
            credentials: {
                accessKeyId: environment.S3_ACCESS_KEY,
                secretAccessKey: environment.S3_SECRET_KEY,
            },
            // Force AWS Signature V4 without payload signing to match SeaweedFS STS implementation expectations
            systemClockOffset: 0,
        });
    }

    async generateTemporaryCredential(
        filename: string,
        bucketName: string,
    ): Promise<StorageCredentials> {
        const command = new AssumeRoleCommand(
            assumeRoleInput(filename, bucketName),
        );

        try {
            const response = await this.stsClient.send(command);

            if (!response.Credentials) {
                throw new Error(
                    'STS AssumeRole response did not include credentials.',
                );
            }

            return {
                accessKey: response.Credentials.AccessKeyId ?? '',
                secretKey: response.Credentials.SecretAccessKey ?? '',
                sessionToken: response.Credentials.SessionToken ?? '',
                region: environment.S3_REGION,
            };
        } catch (error: unknown) {
            this.logger.error(
                'Failed to generate temporary STS credential',
                error instanceof Error ? error.message : error,
            );
            throw error;
        }
    }
}
