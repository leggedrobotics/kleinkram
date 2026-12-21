import {
    IngestionJobEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { AccessGroupRights } from '@kleinkram/shared';
import { randomUUID } from 'node:crypto';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import {
    createMissionUsingPost,
    createProjectUsingPost,
    getAuthHeaders,
} from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const ENTRIES = 3;

async function setupMissionWithEntries(
    creator: UserEntity,
    reader: UserEntity,
): Promise<string> {
    const suffix = `${String(Date.now())}_${String(
        Math.floor(Math.random() * 100_000),
    )}`;
    const projectUuid = await createProjectUsingPost(
        {
            name: `queue_list_${suffix}`,
            description: 'Queue list test project',
            requiredMetadataTypes: [],
            accessGroups: [
                { userUuid: reader.uuid, rights: AccessGroupRights.READ },
            ],
        },
        creator,
    );
    const missionUuid = await createMissionUsingPost(
        {
            name: `queue_list_mission_${suffix}`,
            projectUUID: projectUuid,
            metadata: {},
            ignoreMissingMetadata: true,
        },
        creator,
    );

    const repository = database.getRepository(IngestionJobEntity);
    for (let index = 0; index < ENTRIES; index++) {
        await repository.save(
            repository.create({
                identifier: randomUUID(),
                displayName: `queued_${String(index)}.bag`,
                mission: { uuid: missionUuid },
                creator: { uuid: creator.uuid },
            }),
        );
    }
    return missionUuid;
}

async function fetchPage(
    user: UserEntity,
    take: number,
): Promise<{ data: unknown[]; count: number }> {
    const startDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const response = await fetch(
        `${DEFAULT_URL}/files/queue?startDate=${startDate}&skip=0&take=${String(take)}`,
        { headers: getAuthHeaders(user) },
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { data: unknown[]; count: number };
}

describe('File Queue List', () => {
    setupDatabaseHooks();

    test('should report the total number of entries when an admin reads one page', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: reader } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        await setupMissionWithEntries(admin, reader);

        const page = await fetchPage(admin, 2);

        expect(page.data).toHaveLength(2);
        expect(page.count).toBe(ENTRIES);
    }, 30_000);

    test('should report the total number of accessible entries when a user reads one page', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: reader } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        await setupMissionWithEntries(admin, reader);

        const page = await fetchPage(reader, 2);

        expect(page.data).toHaveLength(2);
        expect(page.count).toBe(ENTRIES);
    }, 30_000);

    test('if the mission of an entry was deleted, should leave the entry out when an admin lists the queue', async () => {
        const { user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        );
        const { user: reader } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        await setupMissionWithEntries(admin, reader);
        const deletedMissionUuid = await setupMissionWithEntries(admin, reader);
        await database
            .getRepository(MissionEntity)
            .softDelete(deletedMissionUuid);

        const page = await fetchPage(admin, 10);

        expect(page.count).toBe(ENTRIES);
        expect(page.data).toHaveLength(ENTRIES);
        for (const entry of page.data as { mission: { uuid: string } }[]) {
            expect(entry.mission.uuid).not.toBe(deletedMissionUuid);
        }
    }, 30_000);
});
