import { MigrationInterface, QueryRunner } from 'typeorm';

const MOVED_COLUMNS = [
    'date',
    'recordingStartDate',
    'recordingEndDate',
    'recordingTimesCheckedAt',
    'topicStatsVersion',
    'size',
    'type',
    'state',
    'stateComment',
    'hash',
    'origin',
];
/** The enum types are the same ones, under another name. */
const ENUM_COLUMNS = new Set(['type', 'state', 'origin']);

const list = (columns: string[]): string =>
    columns.map((column) => `"${column}"`).join(', ');

const toVersion = (source: string, column: string): string =>
    ENUM_COLUMNS.has(column)
        ? `${source}."${column}"::text::"public"."file_version_entity_${column}_enum"`
        : `${source}."${column}"`;

const toFile = (source: string, column: string): string =>
    ENUM_COLUMNS.has(column)
        ? `${source}."${column}"::text::"public"."file_entity_${column}_enum"`
        : `${source}."${column}"`;

/**
 * Splits `file_entity` into the file and its versions. Every existing file
 * becomes the file plus a first version of the same uuid, so file links, API
 * ids and the names of the stored objects all stay what they are.
 *
 * Nothing is dropped. The columns that moved stay for the release that is
 * still running, and triggers copy what it writes to the first version, so
 * the order of deployment and migration does not matter. A later migration
 * removes them.
 */
export class AddFileVersions1796200000000 implements MigrationInterface {
    name = 'AddFileVersions1796200000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const name of ENUM_COLUMNS) {
            const [{ labels }]: { labels: string }[] = await queryRunner.query(
                `SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) AS labels
                 FROM pg_enum WHERE enumtypid = '"public"."file_entity_${name}_enum"'::regtype`,
            );
            await queryRunner.query(
                `CREATE TYPE "public"."file_version_entity_${name}_enum" AS ENUM(${labels})`,
            );
        }

        await queryRunner.query(`
            CREATE TABLE "file_version_entity" (
                "uuid" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
                "deletedAt" TIMESTAMP,
                "fileUuid" uuid NOT NULL,
                "versionNumber" integer NOT NULL DEFAULT '1',
                "date" TIMESTAMP NOT NULL,
                "recordingStartDate" TIMESTAMP,
                "recordingEndDate" TIMESTAMP,
                "recordingTimesCheckedAt" TIMESTAMP,
                "topicStatsVersion" integer NOT NULL DEFAULT '0',
                "size" bigint NOT NULL,
                "type" "public"."file_version_entity_type_enum" NOT NULL,
                "state" "public"."file_version_entity_state_enum" NOT NULL DEFAULT 'OK',
                "stateComment" text,
                "hash" character varying,
                "origin" "public"."file_version_entity_origin_enum",
                "uploadedByAction" boolean NOT NULL DEFAULT false,
                "inactiveSince" TIMESTAMP,
                "keepForever" boolean NOT NULL DEFAULT false,
                "purgeAfter" TIMESTAMP,
                "purgedAt" TIMESTAMP,
                "authorUuid" uuid,
                CONSTRAINT "PK_file_version_entity" PRIMARY KEY ("uuid")
            )
        `);
        // deletedAt is not copied: a deleted file hides its versions
        await queryRunner.query(`
            INSERT INTO "file_version_entity"
                ("uuid", "fileUuid", "createdAt", "updatedAt", "authorUuid", ${list(MOVED_COLUMNS)})
            SELECT f."uuid", f."uuid", f."createdAt", f."updatedAt", f."creatorUuid",
                   ${MOVED_COLUMNS.map((column) => toVersion('f', column)).join(', ')}
            FROM "file_entity" f
        `);
        await queryRunner.query(
            `ALTER TABLE "file_entity" ADD "activeVersionUuid" uuid`,
        );
        await queryRunner.query(
            `UPDATE "file_entity" SET "activeVersionUuid" = "uuid"`,
        );
        for (const column of ['date', 'size', 'type']) {
            await queryRunner.query(
                `ALTER TABLE "file_entity" ALTER COLUMN "${column}" DROP NOT NULL`,
            );
        }

        await queryRunner.query(
            `CREATE INDEX "IDX_c2cc560353e6f938554a7ded5f" ON "file_version_entity" ("deletedAt")`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "unique_file_version_number" ON "file_version_entity" ("fileUuid", "versionNumber") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD CONSTRAINT "FK_e99a5ae00a8d9b9d443e19881c3" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD CONSTRAINT "FK_d5a8548e97064b6d707db149e75" FOREIGN KEY ("authorUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_entity" ADD CONSTRAINT "FK_237e9065a8118df0853e308424d" FOREIGN KEY ("activeVersionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED`,
        );

        // Topics and uploads get a column of their own for the version. The
        // uuids are the same: the first version has the uuid of its file.
        await queryRunner.query(
            `ALTER TABLE "topic" ADD "fileVersionUuid" uuid`,
        );
        await queryRunner.query(
            `UPDATE "topic" SET "fileVersionUuid" = "fileUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" DROP CONSTRAINT "FK_fb4c54e905bdc7895aeba9618b9"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" ADD CONSTRAINT "FK_f6e034f8bfd13df9df40da281d0" FOREIGN KEY ("fileVersionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(`ALTER TABLE "upload" ADD "versionUuid" uuid`);
        await queryRunner.query(
            `UPDATE "upload" SET "versionUuid" = "fileUuid"`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_85727a3cfd180b48a1a855505b" ON "upload" ("versionUuid", "createdAt")`,
        );
        await queryRunner.query(
            `ALTER TABLE "upload" ADD CONSTRAINT "FK_a67e94bf286e04ea2b6b53df21d" FOREIGN KEY ("versionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );

        await this.createCompatibilityTriggers(queryRunner);
        await this.createInvariantTriggers(queryRunner);
    }

    /**
     * Copy what the previous release writes to where this one reads.
     *
     * Always to the first version, even if another one is current: the columns
     * and the object the previous release works with, the one named after the
     * file, are those of the first version. A size, hash or state it writes
     * describes those bytes and not the ones of the current version.
     */
    private async createCompatibilityTriggers(
        queryRunner: QueryRunner,
    ): Promise<void> {
        await queryRunner.query(`
            CREATE FUNCTION "sync_legacy_file"() RETURNS trigger AS $$
            BEGIN
                IF TG_OP = 'INSERT' THEN
                    INSERT INTO "file_version_entity"
                        ("uuid", "fileUuid", "createdAt", "updatedAt", "authorUuid", ${list(MOVED_COLUMNS)})
                    VALUES (NEW."uuid", NEW."uuid", NEW."createdAt", NEW."updatedAt", NEW."creatorUuid",
                        ${MOVED_COLUMNS.map((column) => toVersion('NEW', column)).join(', ')});
                    UPDATE "file_entity" SET "activeVersionUuid" = NEW."uuid"
                    WHERE "uuid" = NEW."uuid";
                ELSE
                    -- only what changed: the rest may be older than the version
                    UPDATE "file_version_entity" v
                    SET ${MOVED_COLUMNS.map(
                        (column) =>
                            `"${column}" = CASE WHEN NEW."${column}" IS DISTINCT FROM OLD."${column}" THEN ${toVersion('NEW', column)} ELSE v."${column}" END`,
                    ).join(', ')}
                    WHERE "uuid" = NEW."uuid";
                END IF;
                RETURN NULL;
            END
            $$ LANGUAGE plpgsql
        `);
        // this release always inserts files with their version
        await queryRunner.query(`
            CREATE TRIGGER "sync_legacy_file_insert" AFTER INSERT ON "file_entity"
            FOR EACH ROW WHEN (NEW."activeVersionUuid" IS NULL AND NEW."type" IS NOT NULL)
            EXECUTE FUNCTION "sync_legacy_file"()
        `);
        // and never writes these columns
        await queryRunner.query(`
            CREATE TRIGGER "sync_legacy_file_update"
            AFTER UPDATE OF ${list(MOVED_COLUMNS)} ON "file_entity"
            FOR EACH ROW WHEN (NEW."type" IS NOT NULL)
            EXECUTE FUNCTION "sync_legacy_file"()
        `);
        for (const [table, column] of [
            ['topic', 'fileVersionUuid'],
            ['upload', 'versionUuid'],
        ] as const) {
            await queryRunner.query(`
                CREATE FUNCTION "sync_legacy_${table}"() RETURNS trigger AS $$
                BEGIN
                    NEW."${column}" := NEW."fileUuid";
                    RETURN NEW;
                END
                $$ LANGUAGE plpgsql
            `);
            await queryRunner.query(`
                CREATE TRIGGER "sync_legacy_${table}" BEFORE INSERT ON "${table}"
                FOR EACH ROW WHEN (NEW."${column}" IS NULL AND NEW."fileUuid" IS NOT NULL)
                EXECUTE FUNCTION "sync_legacy_${table}"()
            `);
        }
    }

    /**
     * The current version of a file is a version of that file, and cannot be
     * deleted while the file exists. Checked when a transaction commits.
     */
    private async createInvariantTriggers(
        queryRunner: QueryRunner,
    ): Promise<void> {
        await queryRunner.query(`
            CREATE FUNCTION "check_current_version"() RETURNS trigger AS $$
            DECLARE
                file_uuid uuid;
            BEGIN
                IF TG_TABLE_NAME = 'file_entity' THEN
                    file_uuid := NEW."uuid";
                ELSE
                    file_uuid := NEW."fileUuid";
                END IF;
                IF EXISTS (
                    SELECT 1 FROM "file_entity" f
                    LEFT JOIN "file_version_entity" v ON v."uuid" = f."activeVersionUuid"
                    WHERE f."uuid" = file_uuid
                      AND f."deletedAt" IS NULL
                      AND f."activeVersionUuid" IS NOT NULL
                      AND (v."uuid" IS NULL OR v."fileUuid" <> f."uuid" OR v."deletedAt" IS NOT NULL)
                ) THEN
                    RAISE EXCEPTION 'File % has no valid current version', file_uuid
                        USING ERRCODE = 'integrity_constraint_violation';
                END IF;
                RETURN NULL;
            END
            $$ LANGUAGE plpgsql
        `);
        await queryRunner.query(`
            CREATE CONSTRAINT TRIGGER "check_current_version"
            AFTER INSERT OR UPDATE OF "activeVersionUuid", "deletedAt" ON "file_entity"
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW EXECUTE FUNCTION "check_current_version"()
        `);
        await queryRunner.query(`
            CREATE CONSTRAINT TRIGGER "check_current_version"
            AFTER UPDATE OF "deletedAt", "fileUuid" ON "file_version_entity"
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW EXECUTE FUNCTION "check_current_version"()
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Without versions, the object of a file is found by the uuid of the
        // file and there is no place for a second one. Refuse instead of
        // losing track of uploaded data; removing it is the operator's call.
        const [blocking]: { count: string }[] = await queryRunner.query(`
            SELECT COUNT(DISTINCT f."uuid")::text AS count
            FROM "file_entity" f
            LEFT JOIN "file_version_entity" v
                ON v."fileUuid" = f."uuid" AND v."deletedAt" IS NULL
            WHERE f."activeVersionUuid" IS DISTINCT FROM f."uuid"
               OR v."versionNumber" > 1
        `);
        const blockingCount = Number(blocking?.count ?? '0');
        if (blockingCount > 0) {
            throw new Error(
                `Cannot revert ${this.name}: ${String(blockingCount)} file(s) have more than ` +
                    `one version. Remove those files or versions first, then retry the rollback.`,
            );
        }

        for (const table of ['file_entity', 'file_version_entity']) {
            await queryRunner.query(
                `DROP TRIGGER "check_current_version" ON "${table}"`,
            );
        }
        await queryRunner.query(`DROP FUNCTION "check_current_version"`);
        await queryRunner.query(
            `DROP TRIGGER "sync_legacy_file_insert" ON "file_entity"`,
        );
        await queryRunner.query(
            `DROP TRIGGER "sync_legacy_file_update" ON "file_entity"`,
        );
        await queryRunner.query(`DROP FUNCTION "sync_legacy_file"`);
        for (const table of ['topic', 'upload']) {
            await queryRunner.query(
                `DROP TRIGGER "sync_legacy_${table}" ON "${table}"`,
            );
            await queryRunner.query(`DROP FUNCTION "sync_legacy_${table}"`);
        }

        await queryRunner.query(`
            UPDATE "file_entity" f
            SET ${MOVED_COLUMNS.map((column) => `"${column}" = ${toFile('v', column)}`).join(', ')}
            FROM "file_version_entity" v
            WHERE v."uuid" = f."uuid"
        `);
        for (const column of ['date', 'size', 'type']) {
            await queryRunner.query(
                `ALTER TABLE "file_entity" ALTER COLUMN "${column}" SET NOT NULL`,
            );
        }

        await queryRunner.query(
            `ALTER TABLE "upload" DROP CONSTRAINT "FK_a67e94bf286e04ea2b6b53df21d"`,
        );
        await queryRunner.query(`DROP INDEX "IDX_85727a3cfd180b48a1a855505b"`);
        await queryRunner.query(
            `ALTER TABLE "upload" DROP COLUMN "versionUuid"`,
        );

        await queryRunner.query(
            `ALTER TABLE "topic" DROP CONSTRAINT "FK_f6e034f8bfd13df9df40da281d0"`,
        );
        // topics of versions that were discarded and have no file uuid
        await queryRunner.query(`
            DELETE FROM "topic" t
            USING "file_version_entity" v
            WHERE v."uuid" = t."fileVersionUuid" AND v."uuid" <> v."fileUuid"
        `);
        await queryRunner.query(
            `UPDATE "topic" SET "fileUuid" = "fileVersionUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" DROP COLUMN "fileVersionUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" ADD CONSTRAINT "FK_fb4c54e905bdc7895aeba9618b9" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );

        await queryRunner.query(`SET CONSTRAINTS ALL IMMEDIATE`);
        await queryRunner.query(
            `ALTER TABLE "file_entity" DROP CONSTRAINT "FK_237e9065a8118df0853e308424d"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_entity" DROP COLUMN "activeVersionUuid"`,
        );
        await queryRunner.query(`DROP TABLE "file_version_entity"`);
        for (const name of ENUM_COLUMNS) {
            await queryRunner.query(
                `DROP TYPE "public"."file_version_entity_${name}_enum"`,
            );
        }
    }
}
