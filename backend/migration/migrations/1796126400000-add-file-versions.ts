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
const MOVED_COLUMNS_SQL = MOVED_COLUMNS.map((column) => `"${column}"`).join(
    ', ',
);

/**
 * Splits `file_entity` into the file and its versions. Every existing file
 * becomes the file plus a first version of the same uuid, so file links, API
 * ids and the names of the stored objects all stay what they are.
 */
export class AddFileVersions1796126400000 implements MigrationInterface {
    name = 'AddFileVersions1796126400000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const name of ['type', 'state', 'origin']) {
            await queryRunner.query(
                `ALTER TYPE "public"."file_entity_${name}_enum" RENAME TO "file_version_entity_${name}_enum"`,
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
                CONSTRAINT "PK_file_version_entity" PRIMARY KEY ("uuid")
            )
        `);

        // deletedAt is not copied: a deleted file hides its versions
        await queryRunner.query(`
            INSERT INTO "file_version_entity"
                ("uuid", "fileUuid", "createdAt", "updatedAt", ${MOVED_COLUMNS_SQL})
            SELECT "uuid", "uuid", "createdAt", "updatedAt", ${MOVED_COLUMNS_SQL}
            FROM "file_entity"
        `);

        await queryRunner.query(
            `ALTER TABLE "file_entity" ADD "activeVersionUuid" uuid`,
        );
        await queryRunner.query(
            `UPDATE "file_entity" SET "activeVersionUuid" = "uuid"`,
        );

        await queryRunner.query(
            `CREATE INDEX "IDX_c2cc560353e6f938554a7ded5f" ON "file_version_entity" ("deletedAt")`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "unique_file_version_number" ON "file_version_entity" ("fileUuid", "versionNumber") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_version_entity" ADD CONSTRAINT "FK_e99a5ae00a8d9b9d443e19881c3" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE CASCADE`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_entity" ADD CONSTRAINT "FK_237e9065a8118df0853e308424d" FOREIGN KEY ("activeVersionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED`,
        );

        // the uuids stay valid: the first version has the uuid of its file
        await queryRunner.query(
            `ALTER TABLE "topic" DROP CONSTRAINT "FK_fb4c54e905bdc7895aeba9618b9"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" RENAME COLUMN "fileUuid" TO "fileVersionUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" ADD CONSTRAINT "FK_f6e034f8bfd13df9df40da281d0" FOREIGN KEY ("fileVersionUuid") REFERENCES "file_version_entity"("uuid") ON DELETE CASCADE`,
        );

        for (const column of MOVED_COLUMNS) {
            await queryRunner.query(
                `ALTER TABLE "file_entity" DROP COLUMN "${column}"`,
            );
        }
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

        await queryRunner.query(`
            ALTER TABLE "file_entity"
                ADD "date" TIMESTAMP,
                ADD "recordingStartDate" TIMESTAMP,
                ADD "recordingEndDate" TIMESTAMP,
                ADD "recordingTimesCheckedAt" TIMESTAMP,
                ADD "topicStatsVersion" integer NOT NULL DEFAULT '0',
                ADD "size" bigint,
                ADD "type" "public"."file_version_entity_type_enum",
                ADD "state" "public"."file_version_entity_state_enum" NOT NULL DEFAULT 'OK',
                ADD "stateComment" text,
                ADD "hash" character varying,
                ADD "origin" "public"."file_version_entity_origin_enum"
        `);
        await queryRunner.query(`
            UPDATE "file_entity" f
            SET ${MOVED_COLUMNS.map((column) => `"${column}" = v."${column}"`).join(', ')}
            FROM "file_version_entity" v
            WHERE v."uuid" = f."uuid"
        `);
        for (const column of ['date', 'size', 'type']) {
            await queryRunner.query(
                `ALTER TABLE "file_entity" ALTER COLUMN "${column}" SET NOT NULL`,
            );
        }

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
            `ALTER TABLE "topic" RENAME COLUMN "fileVersionUuid" TO "fileUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "topic" ADD CONSTRAINT "FK_fb4c54e905bdc7895aeba9618b9" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );

        // the deferred check of the update above has to run before the
        // table can be altered
        await queryRunner.query(`SET CONSTRAINTS ALL IMMEDIATE`);
        await queryRunner.query(
            `ALTER TABLE "file_entity" DROP CONSTRAINT "FK_237e9065a8118df0853e308424d"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_entity" DROP COLUMN "activeVersionUuid"`,
        );
        await queryRunner.query(`DROP TABLE "file_version_entity"`);

        for (const name of ['type', 'state', 'origin']) {
            await queryRunner.query(
                `ALTER TYPE "public"."file_version_entity_${name}_enum" RENAME TO "file_entity_${name}_enum"`,
            );
        }
    }
}
