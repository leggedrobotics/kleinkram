import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Metadata types become fields of one project (#853), so the same name can
 * have another datatype in another project (#1395).
 *
 * Until now a metadata type was global: any project could use it, and
 * `metadata_type_projects_project` only listed the projects that *require*
 * it. Each type is split into one row per project that uses it (has values
 * for it or requires it):
 *
 * - the project with the most values keeps the original row and uuid, so
 *   links and scripts that use the uuid keep working for the largest user;
 * - every other project gets a copy with a new uuid, and its values are
 *   moved to the copy;
 * - `required` comes from the old join table;
 * - types no project uses are deleted.
 *
 * Names are unique per project ignoring case. Two global types could only
 * clash in one project if their names differed in case only (`robot` and
 * `Robot`); the one with fewer values in that project is renamed to
 * `<name> (<datatype>, <uuid prefix>)` instead of failing the deploy.
 *
 * `down` restores the global model, but keeps the copies: they can't be
 * merged back without losing which value belonged to which copy.
 */
export class ProjectScopedMetadataTypes1796400000000 implements MigrationInterface {
    name = 'ProjectScopedMetadataTypes1796400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "metadata_type" ADD "projectUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type" ADD "required" boolean NOT NULL DEFAULT false`,
        );

        // which project uses which type, with how many values
        await queryRunner.query(`
            CREATE TEMPORARY TABLE "metadata_type_usage" AS
            SELECT "typeUuid", "projectUuid",
                   SUM("valueCount")::bigint AS "valueCount",
                   bool_or("required") AS "required",
                   ROW_NUMBER() OVER (
                       PARTITION BY "typeUuid"
                       ORDER BY SUM("valueCount") DESC, bool_or("required") DESC, "projectUuid"
                   ) AS "rank",
                   uuid_generate_v4() AS "copyUuid"
            FROM (
                SELECT metadata."metadataTypeUuid" AS "typeUuid",
                       mission."projectUuid", COUNT(*) AS "valueCount",
                       false AS "required"
                FROM "metadata" metadata
                JOIN "mission" mission ON mission.uuid = metadata."missionUuid"
                GROUP BY 1, 2
                UNION ALL
                SELECT "metadataTypeUuid", "projectUuid", 0, true
                FROM "metadata_type_projects_project"
            ) usage
            GROUP BY "typeUuid", "projectUuid"
        `);

        // the largest user keeps the original row
        await queryRunner.query(`
            UPDATE "metadata_type" type
            SET "projectUuid" = usage."projectUuid", "required" = usage."required"
            FROM "metadata_type_usage" usage
            WHERE usage."typeUuid" = type.uuid AND usage."rank" = 1
        `);

        // every other project gets a copy ...
        await queryRunner.query(`
            INSERT INTO "metadata_type"
                ("uuid", "createdAt", "updatedAt", "deletedAt", "name",
                 "description", "datatype", "projectUuid", "required")
            SELECT usage."copyUuid", type."createdAt", type."updatedAt",
                   type."deletedAt", type."name", type."description",
                   type."datatype", usage."projectUuid", usage."required"
            FROM "metadata_type_usage" usage
            JOIN "metadata_type" type ON type.uuid = usage."typeUuid"
            WHERE usage."rank" > 1
        `);

        // ... and its values move to the copy
        await queryRunner.query(`
            UPDATE "metadata" metadata
            SET "metadataTypeUuid" = usage."copyUuid"
            FROM "mission" mission, "metadata_type_usage" usage
            WHERE mission.uuid = metadata."missionUuid"
              AND usage."typeUuid" = metadata."metadataTypeUuid"
              AND usage."projectUuid" = mission."projectUuid"
              AND usage."rank" > 1
        `);

        // types no project uses
        await queryRunner.query(
            `DELETE FROM "metadata_type" WHERE "projectUuid" IS NULL`,
        );

        // names that differ only in case would clash within a project
        await queryRunner.query(`
            WITH ranked AS (
                SELECT type.uuid,
                       ROW_NUMBER() OVER (
                           PARTITION BY type."projectUuid", lower(type.name)
                           ORDER BY (SELECT COUNT(*) FROM "metadata" metadata
                                     WHERE metadata."metadataTypeUuid" = type.uuid) DESC,
                                    type.required DESC, type."createdAt", type.uuid
                       ) AS "rank"
                FROM "metadata_type" type
                WHERE type."deletedAt" IS NULL
            )
            UPDATE "metadata_type" type
            SET "name" = type.name || ' (' || lower(type.datatype::text) || ', ' || left(type.uuid::text, 8) || ')'
            FROM ranked
            WHERE ranked.uuid = type.uuid AND ranked."rank" > 1
        `);

        await queryRunner.query(`DROP TABLE "metadata_type_usage"`);

        await queryRunner.query(
            `ALTER TABLE "metadata_type" ALTER COLUMN "projectUuid" SET NOT NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type" ADD CONSTRAINT "FK_b4c0a9a5709fee0dbdb8923edd2" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        // TypeORM can't express an index on lower(name); the entity marks it
        // `synchronize: false`
        await queryRunner.query(
            `CREATE UNIQUE INDEX "IDX_metadata_type_project_lower_name" ON "metadata_type" ("projectUuid", lower("name")) WHERE "deletedAt" IS NULL`,
        );

        await queryRunner.query(`DROP TABLE "metadata_type_projects_project"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "metadata_type_projects_project" ("metadataTypeUuid" uuid NOT NULL, "projectUuid" uuid NOT NULL, CONSTRAINT "PK_be034e1437943f2c3490487e8e7" PRIMARY KEY ("metadataTypeUuid", "projectUuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_73bb2002ab8c2ba8dc7aa14679" ON "metadata_type_projects_project" ("metadataTypeUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_e423fdd0306df87f53849ae4be" ON "metadata_type_projects_project" ("projectUuid") `,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type_projects_project" ADD CONSTRAINT "FK_73bb2002ab8c2ba8dc7aa14679e" FOREIGN KEY ("metadataTypeUuid") REFERENCES "metadata_type"("uuid") ON DELETE CASCADE ON UPDATE CASCADE`,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type_projects_project" ADD CONSTRAINT "FK_e423fdd0306df87f53849ae4be5" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE CASCADE ON UPDATE CASCADE`,
        );
        await queryRunner.query(`
            INSERT INTO "metadata_type_projects_project" ("metadataTypeUuid", "projectUuid")
            SELECT uuid, "projectUuid" FROM "metadata_type" WHERE required
        `);

        await queryRunner.query(
            `DROP INDEX "public"."IDX_metadata_type_project_lower_name"`,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type" DROP CONSTRAINT "FK_b4c0a9a5709fee0dbdb8923edd2"`,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type" DROP COLUMN "required"`,
        );
        await queryRunner.query(
            `ALTER TABLE "metadata_type" DROP COLUMN "projectUuid"`,
        );
    }
}
