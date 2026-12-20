import { STSClient } from '@aws-sdk/client-sts';
import environment from '@kleinkram/backend-common/environment';
import {
    assumeRoleInput,
    StorageAuthService,
    stsEndpoint,
} from '@kleinkram/backend-common/modules/storage/storage-auth.service';
import { resolveInternalS3Endpoint } from '@kleinkram/backend-common/modules/storage/storage-config.factory';

const VARIABLES = [
    'DEV',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'STORAGE_BACKEND',
    'S3_ENDPOINT',
    'S3_ENDPOINT_INTERNAL',
    'S3_REGION',
    'S3_STS_ROLE_ARN',
    'S3_STS_ENDPOINT',
    'S3_UPLOAD_CREDENTIALS_TTL_SECONDS',
] as const;

const ROLE = 'arn:aws:iam::123456789012:role/kleinkram-upload';

describe('Storage Backend Configuration', () => {
    const saved = Object.fromEntries(
        VARIABLES.map((name) => [name, process.env[name]]),
    );

    beforeEach(() => {
        for (const name of VARIABLES) Reflect.deleteProperty(process.env, name);
        process.env.S3_ENDPOINT = 'https://s3.example.org';
        // development adds port 9000 to the external endpoint
        process.env.DEV = 'false';
    });

    afterAll(() => {
        for (const name of VARIABLES) {
            const value = saved[name];
            if (value === undefined) Reflect.deleteProperty(process.env, name);
            else process.env[name] = value;
        }
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('environment', () => {
        it('should default to SeaweedFS in us-east-1 with 4 h credentials', () => {
            expect(environment.STORAGE_BACKEND).toBe('seaweedfs');
            expect(environment.S3_REGION).toBe('us-east-1');
            expect(environment.S3_UPLOAD_CREDENTIALS_TTL_SECONDS).toBe(14_400);
        });

        it('if STORAGE_BACKEND is unknown, should throw', () => {
            process.env.STORAGE_BACKEND = 'gcs';

            expect(() => environment.STORAGE_BACKEND).toThrow(
                'has to be "seaweedfs" or "s3"',
            );
        });

        it('if the credential lifetime is outside what STS accepts, should throw', () => {
            process.env.S3_UPLOAD_CREDENTIALS_TTL_SECONDS = '600';

            expect(() => environment.S3_UPLOAD_CREDENTIALS_TTL_SECONDS).toThrow(
                'from 900 to 43200',
            );
        });
    });

    describe('internal S3 endpoint', () => {
        it('should default to SeaweedFS on port 9000', () => {
            expect(resolveInternalS3Endpoint()).toBe('http://seaweedfs:9000');
        });

        it('if a SeaweedFS host has no port, should add port 9000', () => {
            process.env.S3_ENDPOINT_INTERNAL = 'storage';

            expect(resolveInternalS3Endpoint()).toBe('http://storage:9000');
        });

        it('if the backend is s3 and no internal endpoint is set, should use the external one', () => {
            process.env.STORAGE_BACKEND = 's3';

            expect(resolveInternalS3Endpoint()).toBe('https://s3.example.org');
        });

        it('if the backend is s3, should keep the internal endpoint without adding a port', () => {
            process.env.STORAGE_BACKEND = 's3';
            process.env.S3_ENDPOINT_INTERNAL =
                'https://s3.eu-central-1.amazonaws.com';

            expect(resolveInternalS3Endpoint()).toBe(
                'https://s3.eu-central-1.amazonaws.com',
            );
        });
    });

    describe('temporary credentials', () => {
        it('without a role, should ask the S3 endpoint and leave the role out', () => {
            expect(stsEndpoint()).toBe('http://seaweedfs:9000');
            expect(assumeRoleInput('key', 'data').RoleArn).toBeUndefined();
        });

        it('with a role, should ask the STS endpoint of the region for that role', () => {
            process.env.S3_STS_ROLE_ARN = ROLE;

            expect(stsEndpoint()).toBeUndefined();
            expect(assumeRoleInput('key', 'data').RoleArn).toBe(ROLE);
        });

        it('if an STS endpoint is set, should ask it', () => {
            process.env.S3_STS_ROLE_ARN = ROLE;
            process.env.S3_STS_ENDPOINT = 'https://sts.example.org';

            expect(stsEndpoint()).toBe('https://sts.example.org');
        });

        it('should scope the credentials to one object for the configured lifetime', () => {
            process.env.S3_UPLOAD_CREDENTIALS_TTL_SECONDS = '3600';

            const input = assumeRoleInput('upload-key', 'data');

            expect(input.DurationSeconds).toBe(3600);
            expect(JSON.parse(input.Policy ?? '{}')).toMatchObject({
                Statement: [{ Resource: ['arn:aws:s3:::data/upload-key'] }],
            });
        });

        it('if the backend is s3, should allow only the upload actions IAM knows', () => {
            process.env.STORAGE_BACKEND = 's3';

            const policy = JSON.parse(
                assumeRoleInput('key', 'data').Policy ?? '{}',
            ) as { Statement: { Action: string[] }[] };

            expect(policy.Statement[0]?.Action).toEqual([
                's3:PutObject',
                's3:AbortMultipartUpload',
                's3:ListMultipartUploadParts',
            ]);
        });

        it('if the credentials may only create the object, should allow writing it only with If-None-Match', () => {
            process.env.STORAGE_BACKEND = 's3';

            const policy = JSON.parse(
                assumeRoleInput('key', 'data', true).Policy ?? '{}',
            ) as {
                Statement: {
                    Action: string[];
                    Resource: string[];
                    Condition?: object;
                }[];
            };

            expect(policy.Statement).toEqual([
                {
                    Effect: 'Allow',
                    Action: ['s3:PutObject'],
                    Resource: ['arn:aws:s3:::data/key'],
                    Condition: { Null: { 's3:if-none-match': 'false' } },
                },
                {
                    Effect: 'Allow',
                    Action: ['s3:PutObject'],
                    Resource: ['arn:aws:s3:::data/key'],
                    Condition: {
                        Bool: { 's3:ObjectCreationOperation': 'false' },
                    },
                },
                {
                    Effect: 'Allow',
                    Action: [
                        's3:AbortMultipartUpload',
                        's3:ListMultipartUploadParts',
                    ],
                    Resource: ['arn:aws:s3:::data/key'],
                },
            ]);
        });

        it('should hand out the region with the credentials', async () => {
            process.env.S3_REGION = 'eu-central-1';
            process.env.S3_ACCESS_KEY = 'key';
            process.env.S3_SECRET_KEY = 'a-secret-that-is-not-a-placeholder';
            jest.spyOn(STSClient.prototype, 'send').mockResolvedValue({
                Credentials: {
                    AccessKeyId: 'a',
                    SecretAccessKey: 's',
                    SessionToken: 't',
                },
            } as never);

            const credentials =
                await new StorageAuthService().generateTemporaryCredential(
                    'key',
                    'data',
                );

            expect(credentials).toEqual({
                accessKey: 'a',
                secretKey: 's',
                sessionToken: 't',
                region: 'eu-central-1',
                createOnly: false,
            });
        });
    });
});
