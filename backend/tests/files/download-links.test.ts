import { appVersion } from '@/app-version';
import { sameClientCondition } from '@/routing/client-ip';
import type {
    CreatedPersonalApiKeyDto,
    DownloadLinkDto,
    FileEventDto,
    FileEventsDto,
} from '@kleinkram/api-dto';
import {
    DownloadLinkEntity,
    FileEntity,
    FileEventEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { redis } from '@kleinkram/backend-common/consts';
import {
    buildFile,
    insertFile,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    AccessGroupRights,
    FileEventType,
    FileState,
    FileType,
    UserRole,
} from '@kleinkram/shared';
import { Redis } from 'ioredis';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0';
const CURL = 'curl/8.5.0';

const send = (
    user: UserEntity,
    method: string,
    path: string,
    body?: unknown,
): Promise<Response> =>
    fetch(`${DEFAULT_URL}${path}`, {
        method,
        headers: {
            ...getAuthHeaders(user),
            // eslint-disable-next-line @typescript-eslint/naming-convention
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body ?? {}),
    });

/** Opens a link the way someone without an account would. */
const open = (url: string, userAgent = BROWSER): Promise<Response> =>
    fetch(url, {
        redirect: 'manual',
        // eslint-disable-next-line @typescript-eslint/naming-convention
        headers: { 'User-Agent': userAgent },
    });

const createLink = async (
    user: UserEntity,
    fileUuid: string,
    body: unknown = {},
): Promise<DownloadLinkDto> => {
    const response = await send(
        user,
        'POST',
        `/files/${fileUuid}/download-links`,
        body,
    );
    expect(response.status).toBe(201);
    return (await response.json()) as DownloadLinkDto;
};

const eventsOf = async (
    user: UserEntity,
    fileUuid: string,
    type: FileEventType,
): Promise<FileEventDto[]> => {
    const response = await fetch(`${DEFAULT_URL}/files/${fileUuid}/events`, {
        headers: getAuthHeaders(user),
    });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as FileEventsDto;
    return data.filter((event) => event.type === type);
};

const addFile = (
    user: UserEntity,
    missionUuid: string,
    filename: string,
): Promise<FileEntity> =>
    insertFile(
        database.manager,
        buildFile({
            filename,
            mission: { uuid: missionUuid },
            creator: { uuid: user.uuid },
            date: new Date(),
            type: FileType.MCAP,
            size: 1,
            state: FileState.OK,
        }),
    );

/** The status of revoking a link. */
const revoke = async (
    user: UserEntity,
    fileUuid: string,
    linkUuid: string,
): Promise<number> => {
    const response = await send(
        user,
        'DELETE',
        `/files/${fileUuid}/download-links/${linkUuid}`,
    );
    return response.status;
};

/** The status of opening a link. */
const openStatus = async (url: string): Promise<number> => {
    const response = await open(url);
    return response.status;
};

/** A second user with the given rights on the project of a file. */
const grant = async (
    owner: UserEntity,
    projectUuid: string,
    rights: AccessGroupRights,
): Promise<UserEntity> => {
    const { user } = await generateAndFetchDatabaseUser('external', 'user');
    const granted = await send(
        owner,
        'POST',
        `/projects/${projectUuid}/users`,
        {
            userUuid: user.uuid,
            rights,
        },
    );
    expect(granted.status).toBeLessThan(300);
    return user;
};

const firstEventOf = async (
    user: UserEntity,
    fileUuid: string,
    type: FileEventType,
): Promise<FileEventDto | undefined> => {
    const events = await eventsOf(user, fileUuid, type);
    return events.at(0);
};

const setupFile = async (
    role = UserRole.ADMIN,
): Promise<{
    user: UserEntity;
    file: FileEntity;
    projectUuid: string;
    missionUuid: string;
}> => {
    const { user, missionUuid, projectUuid } = await setupTestEnvironment(
        'download-links@leggedrobotics.com',
        'Download Links User',
        role,
    );
    const file = await addFile(user, missionUuid, 'run 1.mcap');
    return { user, file, projectUuid, missionUuid };
};

/**
 * Forgets the requests the rate limit counted, so a run does not start
 * blocked by the one before it.
 */
const resetRateLimits = async (): Promise<void> => {
    const client = new Redis(redis);
    try {
        const keys = await client.keys('{*:default}:*');
        if (keys.length > 0) await client.del(...keys);
    } finally {
        client.disconnect();
    }
};

describe('Download links', () => {
    setupDatabaseHooks();
    beforeAll(resetRateLimits);
    afterAll(resetRateLimits);

    test('should create a link that redirects to the file in the storage', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);

        expect(link.url).toMatch(/\/download\/[^/]+\/run%201\.mcap$/);
        expect(new Date(link.expiresAt).getTime()).toBeGreaterThan(
            Date.now() + 6 * 24 * 60 * 60 * 1000,
        );

        const response = await open(link.url);
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toContain(file.uuid);
        expect(response.headers.get('cache-control')).toBe('no-store');
    });

    test('should log the creation of a link with its creator', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);

        const created = await firstEventOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_CREATED,
        );
        expect(created?.actor?.uuid).toBe(user.uuid);
        expect(created?.details).toMatchObject({
            linkId: link.uuid,
            versionNumber: 1,
            expiresIn: '7 days',
        });
    });

    test('if the creation event cannot be written, should create no link', async () => {
        const { user, file } = await setupFile();
        await database.query(`
            CREATE FUNCTION fail_link_created() RETURNS trigger AS $$
            BEGIN
                IF NEW.type = 'DOWNLOAD_LINK_CREATED' THEN
                    RAISE EXCEPTION 'audit log unavailable';
                END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql`);
        await database.query(
            'CREATE TRIGGER fail_link_created BEFORE INSERT ON file_event FOR EACH ROW EXECUTE FUNCTION fail_link_created()',
        );
        try {
            const response = await send(
                user,
                'POST',
                `/files/${file.uuid}/download-links`,
            );
            expect(response.status).toBeGreaterThanOrEqual(400);
        } finally {
            await database.query(
                'DROP TRIGGER fail_link_created ON file_event',
            );
            await database.query('DROP FUNCTION fail_link_created()');
        }

        expect(
            await database
                .getRepository(DownloadLinkEntity)
                .countBy({ fileUuid: file.uuid }),
        ).toBe(0);
    });

    test('should log each use of a link with the address and client but no actor', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await open(link.url, CURL);

        const used = await firstEventOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(used?.actor).toBeUndefined();
        expect(used?.userAgent).toBe(CURL);
        expect(used?.ipAddress).toEqual(expect.any(String));
        expect(used?.details).toMatchObject({
            linkId: link.uuid,
            linkCreatedBy: user.uuid,
        });
    });

    test('if the same address uses a link again within an hour, should count the uses in one row with the first user agent', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await open(link.url);
        await open(link.url);
        await open(link.url, CURL);

        const uses = await eventsOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(uses).toHaveLength(1);
        expect(uses[0]?.userAgent).toBe(BROWSER);
        expect(uses[0]?.details.count).toBe(3);
        expect(typeof uses[0]?.details.lastUsedAt).toBe('string');
    });

    test('if the same address used a link more than an hour ago, should log the use in a new row', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await open(link.url);
        await database
            .getRepository(FileEventEntity)
            .createQueryBuilder()
            .update()
            .set({ createdAt: () => "now() - interval '61 minutes'" })
            .where('type = :type', { type: FileEventType.DOWNLOAD_LINK_USED })
            .andWhere("details ->> 'linkId' = :linkId", { linkId: link.uuid })
            .execute();
        await open(link.url);

        const uses = await eventsOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(uses).toHaveLength(2);
    });

    test('if the same client opens a link several times at once, should log one use', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await Promise.all(Array.from({ length: 5 }, () => open(link.url)));

        const uses = await eventsOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(uses).toHaveLength(1);
    });

    test('should count a use from the same IPv6 /64 or the same IPv4 address as a repeat', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await open(link.url);
        const events = database.getRepository(FileEventEntity);
        const isRepeatOf = async (
            stored: string,
            ip: string,
        ): Promise<boolean> => {
            await events
                .createQueryBuilder()
                .update()
                .set({ ipAddress: stored })
                .where("details ->> 'linkId' = :linkId", { linkId: link.uuid })
                .execute();
            const { sql, parameters } = sameClientCondition(
                '"event"."ipAddress"',
                ip,
            );
            const count = await events
                .createQueryBuilder('event')
                .where("event.details ->> 'linkId' = :linkId", {
                    linkId: link.uuid,
                })
                .andWhere(sql, parameters)
                .getCount();
            return count > 0;
        };

        expect(
            await isRepeatOf('2001:db8:1:2::5', '2001:db8:1:2:a:b:c:d'),
        ).toBe(true);
        expect(await isRepeatOf('2001:db8:1:2::5', '2001:db8:1:3::5')).toBe(
            false,
        );
        expect(await isRepeatOf('fe80::1%eth0', 'fe80::1%eth0')).toBe(true);
        expect(await isRepeatOf('fe80::1%eth0', 'fe80::2')).toBe(true);
        expect(await isRepeatOf('2001:db8:1:2::5', 'fe80::1%eth0')).toBe(false);
        expect(await isRepeatOf('192.0.2.1', '192.0.2.1')).toBe(true);
        expect(await isRepeatOf('192.0.2.1', '192.0.2.2')).toBe(false);
        expect(await isRepeatOf('192.0.2.1', '2001:db8:1:2::5')).toBe(false);
    });

    test('if a link has expired, should refuse it and log no use', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await database
            .getRepository(DownloadLinkEntity)
            .update(link.uuid, { expiresAt: new Date(Date.now() - 1000) });

        const response = await open(link.url);
        expect(response.status).toBe(410);
        expect(
            await eventsOf(user, file.uuid, FileEventType.DOWNLOAD_LINK_USED),
        ).toHaveLength(0);
    });

    test('if the file of a link is deleted, should refuse the link', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await database.getRepository(FileEntity).softDelete(file.uuid);

        const response = await open(link.url);
        expect(response.status).toBe(410);
    });

    test('if the signature of a link is changed, should not find the link', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        const forged = link.url.replace(/\.[\w-]+\//, '.AAAA/');

        const response = await open(forged);
        expect(response.status).toBe(404);
        expect(
            await database
                .getRepository(FileEventEntity)
                .countBy({ type: FileEventType.DOWNLOAD_LINK_USED }),
        ).toBe(0);
    });

    test('if the version does not belong to the file, should create no link', async () => {
        const { user, file, missionUuid } = await setupFile();
        const other = await addFile(user, missionUuid, 'run 2.mcap');

        const response = await send(
            user,
            'POST',
            `/files/${file.uuid}/download-links`,
            { versionUuid: other.uuid },
        );
        expect(response.status).toBe(404);
    });

    test('if the user cannot read the file, should create no link', async () => {
        const { file } = await setupFile();
        const { user: stranger } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );

        const response = await send(
            stranger,
            'POST',
            `/files/${file.uuid}/download-links`,
        );
        expect(response.status).toBe(403);
    });

    test('should show the creator of a link who used it, and hide it from other readers', async () => {
        const {
            user: creator,
            file,
            projectUuid,
        } = await setupFile(UserRole.USER);
        const link = await createLink(creator, file.uuid);
        await open(link.url, CURL);

        const { user: reader } = await generateAndFetchDatabaseUser(
            'external',
            'user',
        );
        const granted = await send(
            creator,
            'POST',
            `/projects/${projectUuid}/users`,
            { userUuid: reader.uuid, rights: AccessGroupRights.READ },
        );
        expect(granted.status).toBeLessThan(300);

        const seenByCreator = await firstEventOf(
            creator,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(seenByCreator?.userAgent).toBe(CURL);

        const seenByReader = await firstEventOf(
            reader,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_USED,
        );
        expect(seenByReader).toBeDefined();
        expect(seenByReader).not.toHaveProperty('userAgent');
        expect(seenByReader).not.toHaveProperty('ipAddress');
    });
    test('if the creator revokes a link, should refuse it and log the revocation', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);

        expect(await revoke(user, file.uuid, link.uuid)).toBe(200);

        expect(await openStatus(link.url)).toBe(410);
        expect(
            await eventsOf(user, file.uuid, FileEventType.DOWNLOAD_LINK_USED),
        ).toHaveLength(0);
        const revoked = await firstEventOf(
            user,
            file.uuid,
            FileEventType.DOWNLOAD_LINK_REVOKED,
        );
        expect(revoked?.actor?.uuid).toBe(user.uuid);
        expect(revoked?.details).toMatchObject({ linkId: link.uuid });
    });

    test('if a link is revoked while it is being opened, should refuse it', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        const runner = database.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
            await runner.manager.findOne(DownloadLinkEntity, {
                where: { uuid: link.uuid },
                lock: { mode: 'pessimistic_write' },
            });
            const opening = openStatus(link.url);
            // the request has passed its first check and waits for the lock
            await new Promise((resolve) => setTimeout(resolve, 500));
            await runner.manager.update(DownloadLinkEntity, link.uuid, {
                revokedAt: new Date(),
            });
            await runner.commitTransaction();

            expect(await opening).toBe(410);
        } finally {
            await runner.release();
        }
        expect(
            await eventsOf(user, file.uuid, FileEventType.DOWNLOAD_LINK_USED),
        ).toHaveLength(0);
    });

    test('if a link is revoked twice, should log one revocation', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        await revoke(user, file.uuid, link.uuid);

        expect(await revoke(user, file.uuid, link.uuid)).toBe(200);
        expect(
            await eventsOf(
                user,
                file.uuid,
                FileEventType.DOWNLOAD_LINK_REVOKED,
            ),
        ).toHaveLength(1);
    });

    test('if a link is revoked by several requests at once, should log one revocation', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);

        const statuses = await Promise.all(
            Array.from({ length: 5 }, () => revoke(user, file.uuid, link.uuid)),
        );
        expect(statuses).toEqual([200, 200, 200, 200, 200]);
        expect(
            await eventsOf(
                user,
                file.uuid,
                FileEventType.DOWNLOAD_LINK_REVOKED,
            ),
        ).toHaveLength(1);
    });

    test('if the creator revokes a link with a personal API key, should revoke it', async () => {
        const { user, file } = await setupFile();
        const link = await createLink(user, file.uuid);
        const created = await send(user, 'POST', '/api-keys', {
            name: 'revoke key',
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            rights: AccessGroupRights.READ,
            allProjects: true,
        });
        expect(created.status).toBe(201);
        const { key } = (await created.json()) as CreatedPersonalApiKeyDto;

        const response = await fetch(
            `${DEFAULT_URL}/files/${file.uuid}/download-links/${link.uuid}`,
            {
                method: 'DELETE',
                headers: {
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'x-api-key': key,
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    'kleinkram-client-version': appVersion,
                },
            },
        );
        expect(response.status).toBe(200);
        expect(await openStatus(link.url)).toBe(410);
    });

    test('if a reader revokes the link of another user, should refuse', async () => {
        const {
            user: creator,
            file,
            projectUuid,
        } = await setupFile(UserRole.USER);
        const link = await createLink(creator, file.uuid);
        const reader = await grant(
            creator,
            projectUuid,
            AccessGroupRights.READ,
        );

        expect(await revoke(reader, file.uuid, link.uuid)).toBe(403);
        expect(await openStatus(link.url)).toBe(302);
    });

    test('if a user with write access revokes the link of another user, should revoke it', async () => {
        const {
            user: creator,
            file,
            projectUuid,
        } = await setupFile(UserRole.USER);
        const link = await createLink(creator, file.uuid);
        const writer = await grant(
            creator,
            projectUuid,
            AccessGroupRights.WRITE,
        );

        expect(await revoke(writer, file.uuid, link.uuid)).toBe(200);
        expect(await openStatus(link.url)).toBe(410);
    });

    test('if the link belongs to another file, should not find it', async () => {
        const { user, file, missionUuid } = await setupFile();
        const other = await addFile(user, missionUuid, 'run 2.mcap');
        const link = await createLink(user, file.uuid);

        expect(await revoke(user, other.uuid, link.uuid)).toBe(404);
        expect(await openStatus(link.url)).toBe(302);
    });

    // last, as it blocks the address of the tests until afterAll
    test('if one address opens links more than 60 times a minute, should refuse it with a time to wait', async () => {
        const unknown = `${DEFAULT_URL}/download/${crypto.randomUUID()}.x/run.mcap`;
        let response = await open(unknown);
        for (let sent = 1; sent <= 60 && response.status !== 429; sent++)
            response = await open(unknown);

        expect(response.status).toBe(429);
        expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
        const body = (await response.json()) as { message: string };
        expect(body.message).toMatch(
            /^Too many requests from your address\. Try again in \d+ seconds?\.$/,
        );
    });
});
