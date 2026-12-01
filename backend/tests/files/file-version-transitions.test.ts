import {
    FileEntity,
    FileVersionEntity,
    MissionEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    buildFile,
    insertFile,
    saveVersionContent,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import {
    cancelVersion,
    completeRestore,
    confirmVersion,
    deleteVersion,
    expireVersions,
    failVersion,
    purgeObjects,
    reserveRestore,
    reserveVersion,
    schedulePurgeOfFiles,
    setKeepForever,
    settleVersion,
    VersionConflictError,
} from '@kleinkram/backend-common/entities/file/file-version.transitions';
import {
    DELETED_OBJECT_GRACE_DAYS,
    FileState,
    FileType,
    VERSION_RETENTION_DAYS,
} from '@kleinkram/shared';
import { EntityManager } from 'typeorm';
import { database } from '../utils/database-utilities';
import {
    setupDatabaseHooks,
    setupTestEnvironment,
} from '../utils/test-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;
const inDays = (days: number): Date => new Date(Date.now() + days * DAY_MS);

const CONTENT = { size: 10, hash: 'hash' };

describe('File version transitions', () => {
    jest.setTimeout(120_000);
    setupDatabaseHooks();

    let manager: EntityManager;
    let mission: MissionEntity;
    let user: UserEntity;
    let files = 0;

    beforeEach(async () => {
        manager = database.manager;
        const environment = await setupTestEnvironment(
            'file-version-transitions@kleinkram.dev',
            'File Version Transitions User',
        );
        user = environment.user;
        mission = await manager.findOneByOrFail(MissionEntity, {
            uuid: environment.missionUuid,
        });
    });

    const createFile = async (): Promise<FileEntity> =>
        insertFile(
            manager,
            buildFile({
                filename: `file-${String(files++)}.yaml`,
                mission,
                creator: user,
                date: new Date(),
                type: FileType.YAML,
                state: FileState.OK,
                ...CONTENT,
            }),
        );

    const reserve = (file: FileEntity): Promise<FileVersionEntity> =>
        reserveVersion(manager, file.uuid, { type: FileType.YAML });

    const addVersion = async (file: FileEntity): Promise<FileVersionEntity> => {
        const version = await reserve(file);
        await confirmVersion(manager, version, CONTENT);
        await settleVersion(manager, version.uuid);
        return version;
    };

    const versionOf = (uuid: string): Promise<FileVersionEntity> =>
        manager
            .createQueryBuilder(FileVersionEntity, 'version')
            .addSelect('version.deletedAt')
            .withDeleted()
            .where('version.uuid = :uuid', { uuid })
            .getOneOrFail();

    const currentOf = async (file: FileEntity): Promise<string | null> => {
        const { activeVersionUuid } = await manager.findOneByOrFail(
            FileEntity,
            { uuid: file.uuid },
        );
        return activeVersionUuid ?? null;
    };

    const purge = async (now: Date): Promise<string[]> => {
        const removed: string[] = [];
        await purgeObjects(
            manager,
            (name) => {
                removed.push(name);
                return Promise.resolve();
            },
            (_, error) => {
                throw error;
            },
            now,
        );
        return removed;
    };

    const deleteFiles = async (...uuids: string[]): Promise<void> => {
        await manager.softDelete(FileEntity, uuids);
        await schedulePurgeOfFiles(manager, uuids);
    };

    const createPendingCopy = async (
        sourceVersionUuid: string,
    ): Promise<FileEntity> => {
        const copy = buildFile({
            filename: `file-${String(files++)}.yaml`,
            mission,
            creator: user,
            date: new Date(),
            type: FileType.YAML,
            state: FileState.UPLOADING,
            ...CONTENT,
        });
        if (copy.activeVersion) {
            copy.activeVersion.copySourceVersionUuid = sourceVersionUuid;
        }
        return insertFile(manager, copy);
    };

    /** The current version can be read, now and after every nightly job. */
    const expectReadable = async (file: FileEntity): Promise<void> => {
        const current = await versionOf((await currentOf(file)) ?? '');
        expect(current.fileUuid).toBe(file.uuid);
        expect(current.deletedAt).toBeNull();
        expect(current.state).toBe(FileState.OK);
        expect(current.purgedAt).toBeNull();
        await expireVersions(manager, inDays(1000));
        expect(await purge(inDays(1000))).not.toContain(current.uuid);
    };

    /** v1, v2 (current), and v3 confirmed but not read. */
    const prepare = async () => {
        const file = await createFile();
        const second = await addVersion(file);
        await manager.update(FileVersionEntity, file.uuid, {
            inactiveSince: inDays(-100),
        });
        const third = await reserve(file);
        return { file, first: await versionOf(file.uuid), second, third };
    };

    describe('becoming current', () => {
        test('should keep the current version until the new one was read', async () => {
            const file = await createFile();
            const version = await reserve(file);
            expect(await currentOf(file)).toBe(file.uuid);
            await confirmVersion(manager, version, CONTENT);
            expect(await currentOf(file)).toBe(file.uuid);
            expect(await settleVersion(manager, version.uuid)).toBe(true);
            expect(await currentOf(file)).toBe(version.uuid);
        });

        test('should not make a version current that could not be read', async () => {
            const file = await createFile();
            const version = await reserve(file);
            await confirmVersion(manager, version, CONTENT);
            await manager.update(FileVersionEntity, version.uuid, {
                state: FileState.CORRUPTED,
            });
            expect(await settleVersion(manager, version.uuid)).toBe(false);
            expect(await currentOf(file)).toBe(file.uuid);
            const unreadable = await versionOf(version.uuid);
            expect(unreadable.inactiveSince).not.toBeNull();
        });

        test('should not go back to an older version that is read late', async () => {
            const file = await createFile();
            const second = await reserve(file);
            await confirmVersion(manager, second, CONTENT);
            const third = await addVersion(file);
            expect(await settleVersion(manager, second.uuid)).toBe(false);
            expect(await currentOf(file)).toBe(third.uuid);
        });

        test('should only reserve one version at a time', async () => {
            const file = await createFile();
            const results = await Promise.allSettled(
                Array.from({ length: 5 }, () => reserve(file)),
            );
            expect(
                results.filter(({ status }) => status === 'fulfilled'),
            ).toHaveLength(1);
        });

        test('should leave a version that is not read anymore to expire', async () => {
            const file = await createFile();
            const version = await reserve(file);
            await confirmVersion(manager, version, CONTENT);
            expect(await failVersion(manager, version, 'canceled')).toBe(true);
            const failed = await versionOf(version.uuid);
            expect(failed.state).toBe(FileState.ERROR);
            expect(failed.inactiveSince).not.toBeNull();
            // the current version is never failed this way
            const current = await versionOf(file.uuid);
            expect(await failVersion(manager, current, 'x')).toBe(false);
        });
    });

    describe('retention', () => {
        test('should delete versions that are not current after the retention', async () => {
            const file = await createFile();
            const second = await addVersion(file);

            expect(
                await expireVersions(
                    manager,
                    inDays(VERSION_RETENTION_DAYS - 1),
                ),
            ).toHaveLength(0);
            const expired = await expireVersions(
                manager,
                inDays(VERSION_RETENTION_DAYS + 1),
            );
            expect(expired.map(({ uuid }) => uuid)).toEqual([file.uuid]);
            expect(await currentOf(file)).toBe(second.uuid);
            await expectReadable(file);
        });

        test('should not delete versions that are kept forever', async () => {
            const file = await createFile();
            await addVersion(file);
            const first = await versionOf(file.uuid);
            await setKeepForever(manager, first, true);
            expect(await expireVersions(manager, inDays(1000))).toHaveLength(0);
            await expect(deleteVersion(manager, first)).rejects.toThrow(
                VersionConflictError,
            );

            // the retention starts over
            await manager.update(FileVersionEntity, file.uuid, {
                inactiveSince: inDays(-100),
            });
            await setKeepForever(manager, first, false);
            expect(await expireVersions(manager)).toHaveLength(0);
            expect(await expireVersions(manager, inDays(1000))).toHaveLength(1);
        });

        test('should never delete the current version', async () => {
            const file = await createFile();
            const version = await addVersion(file);
            await expect(deleteVersion(manager, version)).rejects.toThrow(
                VersionConflictError,
            );
            await manager.update(FileVersionEntity, version.uuid, {
                inactiveSince: inDays(-100),
            });
            expect(await expireVersions(manager)).toHaveLength(0);
        });

        test('should keep the objects of deleted versions and files for a while', async () => {
            const file = await createFile();
            const second = await addVersion(file);
            await deleteVersion(manager, await versionOf(file.uuid));
            const before = inDays(DELETED_OBJECT_GRACE_DAYS - 1);
            const after = inDays(DELETED_OBJECT_GRACE_DAYS + 1);
            expect(await purge(before)).toEqual([]);
            expect(await purge(after)).toEqual([file.uuid]);
            expect(await purge(after)).toEqual([]);

            await manager.softDelete(FileEntity, { uuid: file.uuid });
            await schedulePurgeOfFiles(manager, [file.uuid]);
            expect(await purge(before)).toEqual([]);
            expect(await purge(after)).toEqual([second.uuid]);
        });

        test('should not remove the object of a file that was brought back', async () => {
            const file = await createFile();
            await manager.softDelete(FileEntity, { uuid: file.uuid });
            await schedulePurgeOfFiles(manager, [file.uuid]);
            await manager.restore(FileEntity, { uuid: file.uuid });
            expect(await purge(inDays(1000))).toEqual([]);
        });
    });

    describe('restoring', () => {
        test('should add the content of the older version as a new one', async () => {
            const file = await createFile();
            const second = await addVersion(file);
            const source = await versionOf(file.uuid);
            const restored = await reserveRestore(manager, source, {
                author: user,
            });
            expect(await completeRestore(manager, source, restored)).toBe(true);
            expect(await currentOf(file)).toBe(restored.uuid);
            const { size, hash, versionNumber } = await versionOf(
                restored.uuid,
            );
            expect({ size, hash, versionNumber }).toEqual({
                ...CONTENT,
                versionNumber: 3,
            });
            const previous = await versionOf(second.uuid);
            expect(previous.deletedAt).toBeNull();
            await expectReadable(file);
        });

        test('should not restore the current or an unreadable version', async () => {
            const file = await createFile();
            const second = await addVersion(file);
            await expect(
                reserveRestore(manager, await versionOf(second.uuid), {}),
            ).rejects.toThrow(VersionConflictError);
            await manager.update(FileVersionEntity, file.uuid, {
                state: FileState.CORRUPTED,
            });
            await expect(
                reserveRestore(manager, await versionOf(file.uuid), {}),
            ).rejects.toThrow(VersionConflictError);
        });

        test('should not expire the version that is being copied', async () => {
            const file = await createFile();
            await addVersion(file);
            await manager.update(FileVersionEntity, file.uuid, {
                inactiveSince: inDays(-100),
            });
            await reserveRestore(manager, await versionOf(file.uuid), {});
            expect(await expireVersions(manager)).toHaveLength(0);
        });
    });

    describe('overlapping', () => {
        type Prepared = Awaited<ReturnType<typeof prepare>>;

        const operations: Record<
            string,
            (prepared: Prepared) => Promise<unknown>
        > = {
            confirm: async ({ third }) => {
                const confirmed = await confirmVersion(manager, third, CONTENT);
                if (confirmed) await settleVersion(manager, third.uuid);
            },
            cancel: ({ third }) => cancelVersion(manager, third),
            fail: ({ third }) => failVersion(manager, third, 'failed'),
            settle: ({ third }) => settleVersion(manager, third.uuid),
            'save what was read': async ({ file }) => {
                const loaded = await manager.findOneByOrFail(FileEntity, {
                    uuid: file.uuid,
                });
                await saveVersionContent(manager, loaded);
            },
            rename: ({ file }) =>
                manager.update(FileEntity, file.uuid, {
                    filename: `renamed-${String(files++)}.yaml`,
                }),
            'save the whole file': async ({ file }) => {
                const loaded = await manager.findOneByOrFail(FileEntity, {
                    uuid: file.uuid,
                });
                loaded.filename = `saved-${String(files++)}.yaml`;
                await manager.save(FileEntity, loaded);
            },
            'delete the old version': ({ first }) =>
                deleteVersion(manager, first),
            'delete the previous version': ({ second }) =>
                deleteVersion(manager, second),
            'keep forever': ({ first }) => setKeepForever(manager, first, true),
            expire: () => expireVersions(manager),
            purge: () => purge(inDays(1000)),
            restore: async ({ first }) => {
                const restored = await reserveRestore(manager, first, {});
                await completeRestore(manager, first, restored);
            },
        };
        const names = Object.keys(operations);
        const pairs = names.flatMap((a, index) =>
            names.slice(index).map((b): [string, string] => [a, b]),
        );

        test.each(pairs)(
            'should keep the file readable when "%s" and "%s" overlap',
            async (a, b) => {
                for (let round = 0; round < 3; round++) {
                    const prepared = await prepare();
                    const results = await Promise.allSettled([
                        operations[a](prepared),
                        operations[b](prepared),
                    ]);
                    for (const result of results) {
                        // losing is fine, anything else is not
                        if (result.status === 'rejected') {
                            expect(result.reason).toBeInstanceOf(
                                VersionConflictError,
                            );
                        }
                    }
                    await expectReadable(prepared.file);
                }
            },
        );

        test('should never remove the object of a version that was confirmed', async () => {
            for (let round = 0; round < 10; round++) {
                const { file, third } = await prepare();
                const [confirmed, canceled] = await Promise.all([
                    confirmVersion(manager, third, CONTENT),
                    cancelVersion(manager, third),
                ]);
                expect(confirmed).not.toBe(canceled);
                const removed = await purge(new Date());
                expect(removed.includes(third.uuid)).toBe(canceled);
                await expectReadable(file);
            }
        });
    });

    describe('the source of a pending copy', () => {
        test('should keep its object until the copy ended', async () => {
            const source = await createFile();
            const copy = await createPendingCopy(source.storageUuid);
            await deleteFiles(source.uuid);

            expect(await purge(inDays(1000))).toEqual([]);

            await manager.update(FileVersionEntity, copy.uuid, {
                state: FileState.OK,
                copySourceVersionUuid: null,
            });
            expect(await purge(inDays(1000))).toEqual([source.uuid]);
        });

        test('should keep the object of a deleted version', async () => {
            const source = await createFile();
            await addVersion(source);
            await createPendingCopy(source.uuid);
            await deleteVersion(manager, await versionOf(source.uuid));

            expect(await purge(inDays(1000))).toEqual([]);
        });

        test('should not be kept for a copy that was deleted', async () => {
            const source = await createFile();
            const copy = await createPendingCopy(source.storageUuid);
            await deleteFiles(source.uuid, copy.uuid);

            expect(await purge(inDays(1000))).toContain(source.uuid);
        });

        test.each([FileState.OK, FileState.ERROR])(
            'should not be kept for a copy in state %s that was not cleared',
            async (state) => {
                const source = await createFile();
                const copy = await createPendingCopy(source.storageUuid);
                await manager.update(FileVersionEntity, copy.uuid, { state });
                await deleteFiles(source.uuid);

                expect(await purge(inDays(1000))).toEqual([source.uuid]);
            },
        );
    });

    test('should not cancel a pending copy as if it were an upload', async () => {
        const source = await createFile();
        const copy = await createPendingCopy(source.storageUuid);

        const canceled = await cancelVersion(
            manager,
            await versionOf(copy.uuid),
        );

        expect(canceled).toBe(false);
        const version = await versionOf(copy.uuid);
        expect(version.state).toBe(FileState.UPLOADING);
    });
});
