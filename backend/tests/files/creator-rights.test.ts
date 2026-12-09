import {
    FileEntity,
    GroupMembershipEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { AccessGroupRights, FileType } from '@kleinkram/shared';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createAccessGroupUsingPost,
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const jsonHeaders = (user: UserEntity): Record<string, string> => ({
    ...getAuthHeaders(user),
    // eslint-disable-next-line @typescript-eslint/naming-convention
    'Content-Type': 'application/json',
});

let counter = 0;
const unique = (label: string): string =>
    `${label}_${String(Date.now())}_${String(++counter)}`;

/** A project with one mission; `uploader` gets `rights` unless undefined. */
async function createMission(
    owner: UserEntity,
    uploader: UserEntity,
    rights: AccessGroupRights | undefined,
): Promise<string> {
    const projectUuid = await createProjectUsingPost(
        {
            name: unique('creator_rights_project'),
            description: 'Creator rights test project',
            requiredMetadataTypes: [],
            accessGroups:
                rights === undefined
                    ? []
                    : [{ userUuid: uploader.uuid, rights }],
        },
        owner,
    );
    return createMissionUsingPost(
        {
            name: unique('creator_rights_mission'),
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        owner,
    );
}

async function createFile(
    missionUuid: string,
    creator: UserEntity,
): Promise<FileEntity> {
    return insertFile(
        database.getRepository(FileEntity).manager,
        buildFile({
            filename: `${unique('own')}.bag`,
            mission: { uuid: missionUuid },
            creator: { uuid: creator.uuid },
            date: new Date(),
            type: FileType.BAG,
            size: 1024,
        }),
    );
}

const readFile = (user: UserEntity, file: FileEntity): Promise<number> =>
    fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
        headers: getAuthHeaders(user),
    }).then((response) => response.status);

const renameFile = (user: UserEntity, file: FileEntity): Promise<number> =>
    fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
        method: 'PUT',
        headers: jsonHeaders(user),
        body: JSON.stringify({
            uuid: file.uuid,
            filename: `renamed_${file.filename}`,
            date: file.date,
            categories: [],
        }),
    }).then((response) => response.status);

const deleteFile = (user: UserEntity, file: FileEntity): Promise<number> =>
    fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
        method: 'DELETE',
        headers: getAuthHeaders(user),
    }).then((response) => response.status);

const fileExists = (file: FileEntity): Promise<boolean> =>
    database.getRepository(FileEntity).existsBy({ uuid: file.uuid });

/*
 * The uploaders are external users: every internal user is a member of the
 * affiliation group, which new projects grant Create to.
 */
describe('Creator rights on files', () => {
    setupDatabaseHooks();

    test('should let a creator with Create rename and delete their own file', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: uploader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const missionUuid = await createMission(
            owner,
            uploader,
            AccessGroupRights.CREATE,
        );
        const file = await createFile(missionUuid, uploader);

        expect(await renameFile(uploader, file)).toBeLessThan(300);
        expect(await deleteFile(uploader, file)).toBeLessThan(300);
        expect(await fileExists(file)).toBe(false);
    }, 30_000);

    test('should not let a user with Create rename or delete the file of another user', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: uploader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const missionUuid = await createMission(
            owner,
            uploader,
            AccessGroupRights.CREATE,
        );
        const file = await createFile(missionUuid, owner);

        expect(await renameFile(uploader, file)).toBe(403);
        expect(await deleteFile(uploader, file)).toBe(403);
        expect(await fileExists(file)).toBe(true);
    }, 30_000);

    test('if the creator has no access to the project, they can neither read, rename nor delete their file', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: uploader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const missionUuid = await createMission(owner, uploader, undefined);
        const file = await createFile(missionUuid, uploader);

        expect(await readFile(uploader, file)).toBe(403);
        expect(await renameFile(uploader, file)).toBe(403);
        expect(await deleteFile(uploader, file)).toBe(403);
        expect(await fileExists(file)).toBe(true);
    }, 30_000);

    test('if the creator only has Read, they can read but neither rename nor delete their file', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: uploader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const missionUuid = await createMission(
            owner,
            uploader,
            AccessGroupRights.READ,
        );
        const file = await createFile(missionUuid, uploader);

        expect(await readFile(uploader, file)).toBe(200);
        expect(await renameFile(uploader, file)).toBe(403);
        expect(await deleteFile(uploader, file)).toBe(403);
        expect(await fileExists(file)).toBe(true);
    }, 30_000);

    test('if the group that gave the creator Create expired, they cannot delete their file', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: uploader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const groupUuid = await createAccessGroupUsingPost(
            { name: unique('creator_rights_group') },
            owner,
            [uploader],
        );
        const projectUuid = await createProjectUsingPost(
            {
                name: unique('creator_rights_project'),
                description: 'Creator rights test project',
                requiredMetadataTypes: [],
                accessGroups: [
                    {
                        accessGroupUUID: groupUuid,
                        rights: AccessGroupRights.CREATE,
                    },
                ],
            },
            owner,
        );
        const missionUuid = await createMissionUsingPost(
            {
                name: unique('creator_rights_mission'),
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        const file = await createFile(missionUuid, uploader);

        await database.getRepository(GroupMembershipEntity).update(
            {
                accessGroup: { uuid: groupUuid },
                user: { uuid: uploader.uuid },
            },
            { expirationDate: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        );

        expect(await deleteFile(uploader, file)).toBe(403);
        expect(await fileExists(file)).toBe(true);
    }, 30_000);
});

type Move = (
    user: UserEntity,
    file: FileEntity,
    targetMissionUuid: string,
) => Promise<number>;

const moves: [string, Move][] = [
    [
        'PUT /files/:uuid',
        (user, file, targetMissionUuid) =>
            fetch(`${DEFAULT_URL}/files/${file.uuid}`, {
                method: 'PUT',
                headers: jsonHeaders(user),
                body: JSON.stringify({
                    uuid: file.uuid,
                    filename: file.filename,
                    date: file.date,
                    missionUuid: targetMissionUuid,
                    categories: [],
                }),
            }).then((response) => response.status),
    ],
    [
        'PATCH /files',
        (user, file, targetMissionUuid) =>
            fetch(`${DEFAULT_URL}/files`, {
                method: 'PATCH',
                headers: jsonHeaders(user),
                body: JSON.stringify({
                    fileUUIDs: [file.uuid],
                    missionUUID: targetMissionUuid,
                }),
            }).then((response) => response.status),
    ],
];

async function missionOf(file: FileEntity): Promise<string | undefined> {
    const stored = await database.getRepository(FileEntity).findOneOrFail({
        where: { uuid: file.uuid },
        relations: { mission: true },
    });
    return stored.mission?.uuid;
}

describe.each(moves)('Moving a file with %s', (_, move) => {
    setupDatabaseHooks();

    test('should move a file with Delete on the source and Create on the target', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: mover } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const source = await createMission(
            owner,
            mover,
            AccessGroupRights.DELETE,
        );
        const target = await createMission(
            owner,
            mover,
            AccessGroupRights.CREATE,
        );
        const file = await createFile(source, owner);

        expect(await move(mover, file, target)).toBeLessThan(300);
        expect(await missionOf(file)).toBe(target);
    }, 30_000);

    test('if the user only has Write on the source, the file stays', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: mover } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const source = await createMission(
            owner,
            mover,
            AccessGroupRights.WRITE,
        );
        const target = await createMission(
            owner,
            mover,
            AccessGroupRights.CREATE,
        );
        const file = await createFile(source, owner);

        expect(await move(mover, file, target)).toBe(403);
        expect(await missionOf(file)).toBe(source);
    }, 30_000);

    test('if the creator only has Create on the source, their own file stays', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: uploader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const source = await createMission(
            owner,
            uploader,
            AccessGroupRights.CREATE,
        );
        const target = await createMission(
            owner,
            uploader,
            AccessGroupRights.CREATE,
        );
        const file = await createFile(source, uploader);

        expect(await move(uploader, file, target)).toBe(403);
        expect(await missionOf(file)).toBe(source);
    }, 30_000);

    test('if the user only has Read on the target, the file stays', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: mover } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const source = await createMission(
            owner,
            mover,
            AccessGroupRights.DELETE,
        );
        const target = await createMission(
            owner,
            mover,
            AccessGroupRights.READ,
        );
        const file = await createFile(source, owner);

        expect(await move(mover, file, target)).toBe(403);
        expect(await missionOf(file)).toBe(source);
    }, 30_000);
});

const moveAll = (
    user: UserEntity,
    files: FileEntity[],
    targetMissionUuid: string,
): Promise<number> =>
    fetch(`${DEFAULT_URL}/files`, {
        method: 'PATCH',
        headers: jsonHeaders(user),
        body: JSON.stringify({
            fileUUIDs: files.map((file) => file.uuid),
            missionUUID: targetMissionUuid,
        }),
    }).then((response) => response.status);

describe('Moving files of several missions with PATCH /files', () => {
    setupDatabaseHooks();

    test('should move the files if the user has Delete on every source', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: mover } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const first = await createMission(
            owner,
            mover,
            AccessGroupRights.DELETE,
        );
        const second = await createMission(
            owner,
            mover,
            AccessGroupRights.DELETE,
        );
        const target = await createMission(
            owner,
            mover,
            AccessGroupRights.CREATE,
        );
        const files = [
            await createFile(first, owner),
            await createFile(second, mover),
        ];

        expect(await moveAll(mover, files, target)).toBeLessThan(300);
        expect(await missionOf(files[0])).toBe(target);
        expect(await missionOf(files[1])).toBe(target);
    }, 30_000);

    test('if one source mission lacks Delete, no file moves, also not the own one', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: mover } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const first = await createMission(
            owner,
            mover,
            AccessGroupRights.DELETE,
        );
        const second = await createMission(
            owner,
            mover,
            AccessGroupRights.CREATE,
        );
        const target = await createMission(
            owner,
            mover,
            AccessGroupRights.CREATE,
        );
        const files = [
            await createFile(first, owner),
            await createFile(second, mover),
        ];

        expect(await moveAll(mover, files, target)).toBe(403);
        expect(await missionOf(files[0])).toBe(first);
        expect(await missionOf(files[1])).toBe(second);
    }, 30_000);
});

const reserve = (
    user: UserEntity,
    missionUuid: string,
    filename: string,
): Promise<number> =>
    fetch(`${DEFAULT_URL}/files/temporaryAccess`, {
        method: 'POST',
        headers: jsonHeaders(user),
        body: JSON.stringify({
            filenames: [filename],
            missionUUID: missionUuid,
        }),
    }).then((response) => response.status);

describe('Retrying a canceled first upload', () => {
    setupDatabaseHooks();

    test('should make the user who uploads again the creator of the file', async () => {
        const { user: owner } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: first } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const { user: second } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const projectUuid = await createProjectUsingPost(
            {
                name: unique('creator_rights_project'),
                description: 'Creator rights test project',
                requiredMetadataTypes: [],
                accessGroups: [
                    { userUuid: first.uuid, rights: AccessGroupRights.CREATE },
                    { userUuid: second.uuid, rights: AccessGroupRights.CREATE },
                ],
            },
            owner,
        );
        const missionUuid = await createMissionUsingPost(
            {
                name: unique('creator_rights_mission'),
                projectUUID: projectUuid,
                metadata: {},
                ignoreMissingMetadata: true,
            },
            owner,
        );
        const filename = `${unique('retry')}.yaml`;

        expect(await reserve(first, missionUuid, filename)).toBe(201);
        const repository = database.getRepository(FileEntity);
        const reserved = await repository.findOneByOrFail({ filename });
        const cancel = await fetch(`${DEFAULT_URL}/files/uploads`, {
            method: 'DELETE',
            headers: jsonHeaders(first),
            body: JSON.stringify({
                uuids: [reserved.activeVersionUuid ?? reserved.uuid],
                missionUuid,
            }),
        });
        expect(cancel.status).toBe(200);

        expect(await reserve(second, missionUuid, filename)).toBe(201);
        const retried = await repository.findOneOrFail({
            where: { filename },
            relations: { creator: true },
        });
        expect(retried.creator?.uuid).toBe(second.uuid);
    }, 30_000);
});
