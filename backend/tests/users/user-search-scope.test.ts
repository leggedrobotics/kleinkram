import type { UserSearchResultsDto } from '@kleinkram/api-dto';
import { UserEntity } from '@kleinkram/backend-common';
import { DEFAULT_URL } from '../auth/utilities';
import { createAccessGroupUsingPost, HeaderCreator } from '../utils/api-calls';
import {
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const EMAIL_LOOKUPS_PER_WINDOW = 60;

const createUser = async (
    domain: 'leggedrobotics.com' | 'third-party.com',
): Promise<UserEntity> => {
    const id = crypto.randomUUID().slice(0, 8);
    const email = `scope${id}@${domain}`;
    const uuid = await mockDatabaseUser(email, `Scope ${id}`);
    const user = await getUserFromDatabase(uuid);
    // the email column is not selected by default
    user.email = email;
    return user;
};

const search = async (
    requester: UserEntity,
    term: string,
    page = '',
): Promise<{ status: number; body: UserSearchResultsDto }> => {
    const headers = new HeaderCreator(requester);
    const response = await fetch(
        `${DEFAULT_URL}/users/search?search=${encodeURIComponent(term)}${page}`,
        { headers: headers.getHeaders() },
    );
    return {
        status: response.status,
        body: (await response.json()) as UserSearchResultsDto,
    };
};

const foundUuids = (body: UserSearchResultsDto): string[] =>
    body.users.map((user) => user.uuid);

describe('User Search Scope', () => {
    setupDatabaseHooks();

    test('if an external user shares no group or project with a user, should not find them by name', async () => {
        const external = await createUser('third-party.com');
        const stranger = await createUser('leggedrobotics.com');

        const { status, body } = await search(external, stranger.name);

        expect(status).toBe(200);
        expect(foundUuids(body)).not.toContain(stranger.uuid);
    });

    test('should let an external user find a user of a shared custom group by name', async () => {
        const creator = await createUser('leggedrobotics.com');
        const external = await createUser('third-party.com');
        const colleague = await createUser('third-party.com');
        await createAccessGroupUsingPost(
            { name: `scope_team_${crypto.randomUUID().slice(0, 8)}` },
            creator,
            [creator, external, colleague],
        );

        const { body } = await search(external, colleague.name);

        expect(foundUuids(body)).toContain(colleague.uuid);
    });

    test('should not match part of an email address', async () => {
        const internal = await createUser('leggedrobotics.com');
        const other = await createUser('leggedrobotics.com');
        const localPart = other.email?.split('@')[0] ?? '';

        const { body } = await search(internal, localPart.slice(0, 9));

        expect(foundUuids(body)).not.toContain(other.uuid);
    });

    test('if an exact email match fills a page of one, should show the name matches on the next page only', async () => {
        const internal = await createUser('leggedrobotics.com');
        const target = await createUser('leggedrobotics.com');
        const email = target.email ?? '';
        const namesake = await mockDatabaseUser(
            `namesake${crypto.randomUUID().slice(0, 8)}@leggedrobotics.com`,
            `Alias ${email}`,
        );

        const first = await search(internal, email, '&skip=0&take=1');
        const second = await search(internal, email, '&skip=1&take=1');

        expect(foundUuids(first.body)).toEqual([target.uuid]);
        expect(foundUuids(second.body)).toEqual([namesake]);
        expect(first.body.count).toBe(2);
    });

    test('if a user looks up too many email addresses, should answer 429', async () => {
        const external = await createUser('third-party.com');

        for (let index = 0; index < EMAIL_LOOKUPS_PER_WINDOW; index++) {
            const { status } = await search(
                external,
                `nobody${index.toString()}@nowhere.example`,
            );
            expect(status).toBe(200);
        }
        const { status } = await search(external, 'one.more@nowhere.example');

        expect(status).toBe(429);
    });
});
