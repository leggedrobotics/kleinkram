import { AuthHeader } from '@/endpoints/auth/parameter-decorator';
import type { EmailLookupLimiter } from '@/services/email-lookup-limiter.service';
import { UserService } from '@/services/user.service';
import {
    ApiKeyEntity,
    MissionAccessViewEntity,
    ProjectAccessViewEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { UserRole } from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';
import {
    database,
    getUserFromDatabase,
    mockDatabaseUser,
} from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

const userService = (): UserService =>
    new UserService(
        database.getRepository(UserEntity),
        database.getRepository(ProjectAccessViewEntity),
        database.getRepository(ApiKeyEntity),
        database.getRepository(MissionAccessViewEntity),
        {} as EmailLookupLimiter,
        {} as ConfigService,
    );

const claimAs = (user: UserEntity): Promise<unknown> =>
    userService().claimAdmin({ user } as AuthHeader);

describe('Claim admin', () => {
    setupDatabaseHooks();

    test('if several users claim admin at once on an instance without one, should make only one of them admin', async () => {
        const users: UserEntity[] = [];
        for (const index of [1, 2, 3, 4, 5]) {
            users.push(
                await getUserFromDatabase(
                    await mockDatabaseUser(
                        `claim-${index.toString()}@leggedrobotics.com`,
                        `Claimer ${index.toString()}`,
                        UserRole.USER,
                    ),
                ),
            );
        }
        expect(
            await database
                .getRepository(UserEntity)
                .count({ where: { role: UserRole.ADMIN } }),
        ).toBe(0);

        const results = await Promise.allSettled(
            users.map((user) => claimAs(user)),
        );

        expect(
            results.filter((result) => result.status === 'fulfilled'),
        ).toHaveLength(1);
        expect(
            await database
                .getRepository(UserEntity)
                .count({ where: { role: UserRole.ADMIN } }),
        ).toBe(1);
    });
});
