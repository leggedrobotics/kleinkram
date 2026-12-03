import { appVersion } from '@/app-version';
import { S3Client } from '@aws-sdk/client-s3';
import { CreateTemplateDto } from '@kleinkram/api-dto/types/actions/create-template.dto';
import { CreateAccessGroupDto } from '@kleinkram/api-dto/types/create-access-group.dto';
import { CreateMission } from '@kleinkram/api-dto/types/create-mission.dto';
import { CreateProject } from '@kleinkram/api-dto/types/create-project.dto';
import { CreateMetadataTypeDto } from '@kleinkram/api-dto/types/metadata/create-metadata-type.dto';
import {
    AccessGroupEntity,
    GroupMembershipEntity,
} from '@kleinkram/backend-common';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import crypto from 'node:crypto';
import * as fs from 'node:fs';
import { DEFAULT_URL } from '../auth/utilities';
import { database, getJwtToken } from './database-utilities';
import { uploadFileMultipart } from './multipart-upload';

export const getAuthHeaders = (user?: UserEntity): Record<string, string> => {
    const headers: Record<string, string> = {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'kleinkram-client-version': appVersion,
    };
    if (user) {
        headers.cookie = `authtoken=${getJwtToken(user)}`;
    }
    return headers;
};

export class HeaderCreator {
    headers: Headers;

    /**
     * Creates a HeadersBuilder instance and initializes headers.
     *
     * @param {UserEntity} user - The authenticated user whose token is used in headers.
     */
    constructor(user?: UserEntity) {
        this.headers = new Headers();

        if (user) {
            this.headers.append('cookie', `authtoken=${getJwtToken(user)}`);
        }
        // used to avoid usage of older versions of kleinkram
        this.headers.append('kleinkram-client-version', appVersion);
    }

    /**
     * Adds a custom header to the request.
     *
     * @param {string} key - The name of the header.a
     * @param {string} value - The value of the header.
     */
    addHeader(key: string, value: string): void {
        this.headers.append(key, value);
    }

    /**
     * Retrieves the headers object.
     *
     * @returns {Headers} - The Headers object containing all request headers.
     */
    getHeaders(): Headers {
        return this.headers;
    }
}

/**
 * Sends a POST request to create a new project on the backend server.
 *
 * @param {CreateProject} project - The project data to be created.
 * @param {UserEntity} user -             The authenticated user requesting the project creation.
 * @returns {Promise<string>} -     A promise that responseolves to the UUID of the created project.
 *
 * @throws {Error} -                Throws an error if the request fails or returns a non-2xx status code.
 */
export const createProjectUsingPost = async (
    project: CreateProject,
    user: UserEntity,
): Promise<string> => {
    // generate header
    const headersBuilder = new HeaderCreator(user);
    headersBuilder.addHeader('Content-Type', 'application/json');

    const response = await fetch(`${DEFAULT_URL}/projects`, {
        method: 'POST',
        headers: headersBuilder.getHeaders(),
        body: JSON.stringify(project),
        credentials: 'include',
    });

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const json = await response.json();
    console.log(`['DEBUG'] Created project:`, json);
    expect(response.status).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    return json.uuid;
};

export const createMissionUsingPost = async (
    mission: CreateMission,
    user: UserEntity,
): Promise<string> => {
    // create header
    const headersBuilder = new HeaderCreator(user);
    headersBuilder.addHeader('Content-Type', 'application/json');

    const response = await fetch(`${DEFAULT_URL}/missions`, {
        method: 'POST',
        headers: headersBuilder.getHeaders(),
        body: JSON.stringify({
            name: mission.name,
            projectUUID: mission.projectUUID,
            metadata: mission.metadata ?? {},
            ignoreMissingMetadata: mission.ignoreMissingMetadata,
        }),
        credentials: 'include',
    });

    // check if the request was successful
    expect(response.status).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const json = await response.json();
    console.log(`['DEBUG'] Created mission:`, json);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    return json.uuid;
};

/**
 *
 * Uploads a file using the API.
 *
 *
 * @param user the user that is uploading the file
 * @param filename the name of the file to upload
 * @param missionUuid the mission uuid to upload the file to
 *
 * @returns the has of the file computed using SHA-256 (and the local file)
 *
 */
export async function uploadFile(
    user: UserEntity,
    filename: string,
    missionUuid: string,
    options: { newVersion?: boolean; fixture?: string } = {},
): Promise<ArrayBuffer> {
    const response = await fetch(`${DEFAULT_URL}/files/temporaryAccess`, {
        method: 'POST',

        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',

            // eslint-disable-next-line @typescript-eslint/await-thenable
            cookie: `authtoken=${await getJwtToken(user)}`,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
        },
        body: JSON.stringify({
            filenames: [filename],
            missionUUID: missionUuid,
            newVersion: options.newVersion ?? false,
        }),
    });

    expect(response.status).toBe(201);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const json = await response.json();
    expect(json).toBeDefined();

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
    const fileresponseponse = json.data[0];

    expect(fileresponseponse).toBeDefined();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(fileresponseponse.bucket).toBe('data');
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    expect(fileresponseponse.fileUUID).toBeDefined();

    // open file from fixtures
    const filePath = `./tests/fixtures/${options.fixture ?? filename}`;
    if (!fs.existsSync(filePath)) {
        throw new Error(
            `Test data file '${filename}' not found at '${filePath}'. ` +
                `Please run 'python3 cli/tests/generate_test_data.py' to generate the required test data.`,
        );
    }
    const file = fs.readFileSync(filePath);
    const blob = new Blob([file], {
        type: 'application/octet-stream',
    });
    const fileFile = Buffer.from(await blob.arrayBuffer());
    const fileHash = await crypto.subtle.digest('SHA-256', fileFile);
    const hash = crypto.createHash('md5');
    hash.update(fileFile);

    const s3Client = new S3Client({
        endpoint: 'http://localhost:9000',
        forcePathStyle: true,
        region: 'us-east-1',
        credentials: {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            accessKeyId: fileresponseponse.accessCredentials.accessKey,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            secretAccessKey: fileresponseponse.accessCredentials.secretKey,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            sessionToken: fileresponseponse.accessCredentials.sessionToken,
        },
    });

    const responsei = await uploadFileMultipart(
        fileFile,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access
        fileresponseponse.bucket,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access
        fileresponseponse.fileUUID,
        s3Client,
    );
    expect(responsei).toBeDefined();

    // confirm upload
    // http://localhost:3000/queue/confirmUpload

    const responseConfirm = await fetch(`${DEFAULT_URL}/files/upload/confirm`, {
        method: 'POST',
        headers: {
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
            // eslint-disable-next-line @typescript-eslint/await-thenable
            cookie: `authtoken=${await getJwtToken(user)}`,
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'kleinkram-client-version': appVersion,
        },
        body: JSON.stringify({
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
            uuid: fileresponseponse.fileUUID,
            md5: hash.digest('base64'),
        }),
    });
    expect(responseConfirm.status).toBe(201);

    return fileHash;
}

/**
 * Creates a metadata field in a project; fields belong to one project.
 */
export const createMetadataTypeUsingPost = async (
    metadataType: CreateMetadataTypeDto,
    user: UserEntity,
    projectUuid: string,
): Promise<string> => {
    const headersBuilder = new HeaderCreator(user);
    headersBuilder.addHeader('Content-Type', 'application/json');

    const response = await fetch(
        `${DEFAULT_URL}/projects/${projectUuid}/metadata-types`,
        {
            method: 'POST',
            headers: headersBuilder.getHeaders(),
            body: JSON.stringify(metadataType),
        },
    );

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const json = await response.json();
    expect(response.status).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    return json.uuid;
};

/** Uuid of the project's metadata field with this name. */
export const getProjectMetadataTypeUuid = async (
    projectUuid: string,
    name: string,
    user: UserEntity,
): Promise<string> => {
    const response = await fetch(
        `${DEFAULT_URL}/projects/${projectUuid}/metadata-types`,
        { headers: new HeaderCreator(user).getHeaders() },
    );
    expect(response.status).toBe(200);
    const types = (await response.json()) as { uuid: string; name: string }[];
    const type = types.find(
        (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
    );
    if (!type) throw new Error(`project has no metadata field ${name}`);
    return type.uuid;
};

export const createAccessGroupUsingPost = async (
    accessGroup: CreateAccessGroupDto,
    creator: UserEntity,
    // accessGroupType: AccessGroupType,
    userList: UserEntity[],
): Promise<string> => {
    const headersBuilder = new HeaderCreator(creator);
    headersBuilder.addHeader('Content-Type', 'application/json');

    const response = await fetch(`${DEFAULT_URL}/access-groups`, {
        method: 'POST',
        headers: headersBuilder.getHeaders(),
        body: JSON.stringify({
            name: accessGroup.name,
        }),
    });

    // get access group
    const testAccessGroup = await database
        .getRepository(AccessGroupEntity)
        .findOneOrFail({ where: { name: accessGroup.name } });

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const groupJson = await response.json();
    expect(response.status).toBeLessThan(300);
    console.log(`['DEBUG'] Created access group:`, testAccessGroup.uuid);

    // Add users to access group directly via DB instead of API
    // (the addUserToAccessGroup endpoint has ORM transaction issues in tests)
    // Note: createAccessGroup auto-adds the creator as a member, so skip them.
    const membershipRepo = database.getRepository(GroupMembershipEntity);
    for (const user of userList) {
        if (user.uuid === creator.uuid) {
            continue; // creator is already a member
        }
        const membership = membershipRepo.create({
            accessGroup: { uuid: testAccessGroup.uuid },
            user: { uuid: user.uuid },
            canEditGroup: false,
        });
        await membershipRepo.save(membership);
        console.log(`['DEBUG'] Added user ${user.uuid} to access group via DB`);
    }

    console.log(`['DEBUG'] Users added to access group:`, groupJson);

    return testAccessGroup.uuid;
};

export const createActionUsingPost = async (
    action: CreateTemplateDto,
    user: UserEntity,
): Promise<string> => {
    // generate header
    const headersBuilder = new HeaderCreator(user);
    headersBuilder.addHeader('Content-Type', 'application/json');

    const response = await fetch(`${DEFAULT_URL}/templates`, {
        method: 'POST',
        headers: headersBuilder.getHeaders(),
        body: JSON.stringify(action),
        credentials: 'include',
    });

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const json = await response.json();
    console.log(`['DEBUG'] Created action:`, json);
    expect(response.status).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access
    return json.uuid;
};
