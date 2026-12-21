import { AuthAuditService } from '@/services/auth-audit.service';
import {
    AccessGroupEntity,
    AccountEntity,
    AffiliationGroupService,
    ALL_ENTITIES,
    GroupMembershipEntity,
    loadAccessConfig,
    UserEntity,
} from '@kleinkram/backend-common';
import { AuthEventEntity } from '@kleinkram/backend-common/entities/auth/auth-event.entity';
import { SessionEntity } from '@kleinkram/backend-common/entities/auth/session.entity';
import { Providers, SessionKind, UserRole } from '@kleinkram/shared';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import jwt from 'jsonwebtoken';
import * as crypto from 'node:crypto';

import { createNewUser } from '@/services/auth.service';
import { SessionService } from '@/services/session.service';
import { signingKey } from '@/services/signing-keys';
import path from 'node:path';
import process from 'node:process';
import {
    DataSource,
    EntityManager,
    EntitySubscriberInterface,
    EventSubscriber,
    InsertEvent,
} from 'typeorm';

/** The access config used by local development and the test stack. */
export const DEV_ACCESS_CONFIG_PATH = path.join(
    __dirname,
    '../../access_config.dev.json',
);

const databasePort = process.env.DB_PORT;

/** The session `getJwtToken` signs tokens for, by user uuid. */
const testSessions = new Map<string, string>();

/**
 * Starts a session for every user a test inserts, so that `getJwtToken` can
 * sign an access token for that session without the test logging in.
 */
@EventSubscriber()
class TestSessionSubscriber implements EntitySubscriberInterface<UserEntity> {
    listenTo() {
        return UserEntity;
    }

    async afterInsert(event: InsertEvent<UserEntity>): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (event.entity?.uuid === undefined) return;
        await startTestSession(event.entity, event.manager);
    }
}

/**
 * Starts a new session for `user`, which `getJwtToken` signs tokens for from
 * then on: a sign-in without the OAuth round trip.
 */
export const startTestSession = async (
    user: Pick<UserEntity, 'uuid'>,
    manager: EntityManager = database.manager,
): Promise<void> => {
    const sessionService = new SessionService(
        manager.getRepository(SessionEntity),
        new JwtService({ secret: signingKey('access-token') }),
        new ConfigService(),
        new AuthAuditService(manager.getRepository(AuthEventEntity)),
    );
    const { session } = await sessionService.create(user, {
        kind: SessionKind.WEB,
        name: 'test session',
    });
    testSessions.set(user.uuid, session.uuid);
};

export const database = new DataSource({
    type: 'postgres',
    host: 'localhost',
    port: Number.parseInt(databasePort ?? '5432', 10),
    ssl: process.env.DB_SSL === 'true',
    username: process.env.DB_USER ?? '',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_DATABASE ?? '',
    synchronize: true,
    entities: ALL_ENTITIES,
    subscribers: [TestSessionSubscriber],
});

export const clearAllData = async () => {
    let retries = 3;
    while (retries > 0) {
        try {
            const entities = database.entityMetadatas;

            // filter out the tables that should not be cleared (e.g. views)
            const tablesToClear = entities
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                .filter((entity) => entity.tableName !== undefined)
                .filter((entity) => !entity.tableName.includes('view'))
                .filter((entity) => !entity.tableName.includes('materialized'))
                .map((entity) => `"${entity.tableName}"`)
                .join(', ');

            await database.query(`TRUNCATE ${tablesToClear} CASCADE;`);
            return;
        } catch (error: unknown) {
            retries--;
            if (retries === 0) {
                const message =
                    error instanceof Error ? error.message : String(error);
                throw new Error(`ERROR: Cleaning test database: ${message}`);
            }
            // Wait for a short time before retrying
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
};

export const mockDatabaseUser = async (
    email: string,
    username = 'Test User',
    role: UserRole = UserRole.USER,
): Promise<string> => {
    const config = loadAccessConfig(DEV_ACCESS_CONFIG_PATH);
    const accessGroupRepository = database.getRepository(AccessGroupEntity);
    const groupMembershipRepository = database.getRepository(
        GroupMembershipEntity,
    );
    const affiliationGroupService = new AffiliationGroupService(
        accessGroupRepository,
        groupMembershipRepository,
    );

    await affiliationGroupService.upsertAccessGroups(config);
    await affiliationGroupService.createPublicAccessGroup();

    const userRepository = database.getRepository(UserEntity);
    const accountRepository = database.getRepository(AccountEntity);

    // hash the email to create a unique oauthID
    const hash = crypto.createHash('sha256');
    hash.update(email);
    const oauthID = hash.digest('hex');

    await createNewUser(
        config,
        userRepository,
        accountRepository,
        affiliationGroupService,
        {
            oauthID,
            provider: Providers.GOOGLE,
            email: email,
            username: username,
            picture: 'https://example.com/picture.jpg',
        },
    );

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (role) {
        const user = await userRepository.findOneOrFail({
            where: { email: email },
        });

        user.role = role;
        await userRepository.save(user);
    }

    const user = await userRepository.findOneOrFail({
        where: { email: email },
    });
    return user.uuid;
};

/**
 * An access token for the session the test database started when `user` was
 * inserted (see `TestSessionSubscriber`).
 */
export const getJwtToken = (user: Pick<UserEntity, 'uuid'>): string => {
    const sid = testSessions.get(user.uuid);
    if (sid === undefined) {
        throw new Error(
            `User ${user.uuid} has no test session: insert the user through the test database (e.g. mockDatabaseUser).`,
        );
    }
    return jwt.sign({ uuid: user.uuid, sid }, signingKey('access-token'), {
        algorithm: 'HS256',
    });
};

export const getUserFromDatabase = async (uuid: string) => {
    const userRepository = database.getRepository(UserEntity);
    return await userRepository.findOneOrFail({
        where: { uuid: uuid },
    });
};
