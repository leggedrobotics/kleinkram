import { IngestionJobEntity, UserEntity } from '@kleinkram/backend-common';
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
): Promise<void> {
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
}

async function fetchFirstPage(
    user: UserEntity,
): Promise<{ data: unknown[]; count: number }> {
    const startDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const response = await fetch(
        `${DEFAULT_URL}/files/queue?startDate=${startDate}&skip=0&take=2`,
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

        const page = await fetchFirstPage(admin);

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

        const page = await fetchFirstPage(reader);

        expect(page.data).toHaveLength(2);
        expect(page.count).toBe(ENTRIES);
    }, 30_000);
});
