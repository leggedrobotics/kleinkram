import { GroupMembershipEntity, UserEntity } from '@kleinkram/backend-common';
import { IsNull } from 'typeorm';
import {
    createAccessGroupUsingPost,
    HeaderCreator,
} from '../../utils/api-calls';
import { database } from '../../utils/database-utilities';
import { setupDatabaseHooks } from '../../utils/test-helpers';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../utilities';

// Each round races two requests once; several rounds make it unlikely that
// a missing lock goes unnoticed because the requests happened to run apart.
const ROUNDS = 5;

const request = async (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<number> => {
    const headers = new HeaderCreator(user);
    headers.addHeader('Content-Type', 'application/json');
    const response = await fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: headers.getHeaders(),
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.status;
};

const demote = (user: UserEntity, groupUuid: string): Promise<number> =>
    request(
        user,
        'PUT',
        `/access-groups/${groupUuid}/users/${user.uuid}/permissions`,
        {
            canEditGroup: false,
        },
    );

/** A group with exactly two editors: the creator and `secondEditor`. */
const createGroupWithTwoEditors = async (
    name: string,
    creator: UserEntity,
    secondEditor: UserEntity,
): Promise<string> => {
    const groupUuid = await createAccessGroupUsingPost({ name }, creator, [
        creator,
        secondEditor,
    ]);
    await database.getRepository(GroupMembershipEntity).update(
        {
            accessGroup: { uuid: groupUuid },
            user: { uuid: secondEditor.uuid },
        },
        { canEditGroup: true },
    );
    return groupUuid;
};

const countEditors = (groupUuid: string): Promise<number> =>
    database.getRepository(GroupMembershipEntity).count({
        where: { accessGroup: { uuid: groupUuid }, canEditGroup: true },
    });

describe('Last group editor', () => {
    setupDatabaseHooks();

    test('if both editors demote themselves at once, one demotion fails and one editor stays', async () => {
        const { user: first } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: second } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        for (let round = 0; round < ROUNDS; round++) {
            const groupUuid = await createGroupWithTwoEditors(
                `concurrent_demote_${round.toString()}`,
                first,
                second,
            );

            const statuses = await Promise.all([
                demote(first, groupUuid),
                demote(second, groupUuid),
            ]);

            expect(statuses).toEqual(expect.arrayContaining([200, 409]));
            expect(await countEditors(groupUuid)).toBe(1);
        }
    });

    test('if one editor leaves while the other demotes themselves, one request fails and one editor stays', async () => {
        const { user: first } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: second } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        for (let round = 0; round < ROUNDS; round++) {
            const groupUuid = await createGroupWithTwoEditors(
                `concurrent_leave_demote_${round.toString()}`,
                first,
                second,
            );

            const statuses = await Promise.all([
                request(first, 'DELETE', `/access-groups/${groupUuid}/users`, {
                    userUuids: [first.uuid],
                }),
                demote(second, groupUuid),
            ]);

            expect(statuses.filter((status) => status === 409)).toHaveLength(1);
            expect(await countEditors(groupUuid)).toBe(1);
        }
    });

    test('if both editors set their own expiration date in the past at once, one request fails and one active editor stays', async () => {
        const { user: first } = await generateAndFetchDatabaseUser(
            'internal',
            'user',
        );
        const { user: second } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const expireDate = new Date(Date.now() - 60_000).toISOString();
        const expireSelf = (
            user: UserEntity,
            groupUuid: string,
        ): Promise<number> =>
            request(
                user,
                'PUT',
                `/access-groups/${groupUuid}/users/${user.uuid}/expiration`,
                { expireDate },
            );

        for (let round = 0; round < ROUNDS; round++) {
            const groupUuid = await createGroupWithTwoEditors(
                `concurrent_expire_${round.toString()}`,
                first,
                second,
            );

            const statuses = await Promise.all([
                expireSelf(first, groupUuid),
                expireSelf(second, groupUuid),
            ]);

            expect(statuses).toEqual(expect.arrayContaining([200, 409]));
            expect(
                await database.getRepository(GroupMembershipEntity).count({
                    where: {
                        accessGroup: { uuid: groupUuid },
                        canEditGroup: true,
                        expirationDate: IsNull(),
                    },
                }),
            ).toBe(1);
        }
    });
});
