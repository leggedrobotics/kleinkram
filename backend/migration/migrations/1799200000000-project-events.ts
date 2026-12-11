import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the history of projects, missions and their metadata. The table starts
 * empty: the history begins with this version.
 *
 * Creating the table and its indexes is instant. The foreign keys only lock
 * `user`, `apikey`, `project` and `mission` briefly against writes, as the
 * new table has no rows to check.
 */
export class ProjectEvents1799200000000 implements MigrationInterface {
    name = 'ProjectEvents1799200000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TYPE "public"."project_event_type_enum" AS ENUM('PROJECT_CREATED', 'PROJECT_RENAMED', 'PROJECT_UPDATED', 'PROJECT_VISIBILITY_CHANGED', 'PROJECT_README_CHANGED', 'PROJECT_DELETED', 'MISSION_CREATED', 'MISSION_RENAMED', 'MISSION_MOVED', 'MISSION_DELETED', 'MISSION_METADATA_CHANGED', 'METADATA_TYPE_CREATED', 'METADATA_TYPE_UPDATED', 'METADATA_TYPE_DELETED', 'CATEGORY_CREATED', 'CATEGORY_UPDATED')`,
        );
        await queryRunner.query(
            `CREATE TABLE "project_event" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "type" "public"."project_event_type_enum" NOT NULL, "details" jsonb NOT NULL DEFAULT '{}', "ipAddress" character varying(64), "userAgent" character varying(512), "projectName" character varying NOT NULL, "missionName" character varying, "credentialKind" "public"."audit_credential_kind", "apiKeyUuid" uuid, "apiKeyName" character varying(100), "actorUuid" uuid, "projectUuid" uuid, "missionUuid" uuid, "previousProjectUuid" uuid, CONSTRAINT "PK_377fdbab745ca0c3f5689118bdf" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_4a23fbaaf9d43784cbe41aca20" ON "project_event"  ("createdAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_76f6755a1a95571e178b4da3ba" ON "project_event"  ("actorUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_8eb876db92f7f7e7ee07a4517c" ON "project_event"  ("apiKeyUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_0f1810dcfb9a644d48aba7d0aa" ON "project_event"  ("previousProjectUuid") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_7f67db5b48958324e371f5a460" ON "project_event"  ("missionUuid", "createdAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_9da93f43d623a751c129ba9186" ON "project_event"  ("projectUuid", "createdAt") `,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" ADD CONSTRAINT "FK_76f6755a1a95571e178b4da3ba2" FOREIGN KEY ("actorUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" ADD CONSTRAINT "FK_8eb876db92f7f7e7ee07a4517cf" FOREIGN KEY ("apiKeyUuid") REFERENCES "apikey"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" ADD CONSTRAINT "FK_d74189c14d50c3bd8563bbe6532" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" ADD CONSTRAINT "FK_20064e2bbbf8c553d74634ba29f" FOREIGN KEY ("missionUuid") REFERENCES "mission"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" ADD CONSTRAINT "FK_0f1810dcfb9a644d48aba7d0aa2" FOREIGN KEY ("previousProjectUuid") REFERENCES "project"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "project_event" DROP CONSTRAINT "FK_0f1810dcfb9a644d48aba7d0aa2"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" DROP CONSTRAINT "FK_20064e2bbbf8c553d74634ba29f"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" DROP CONSTRAINT "FK_d74189c14d50c3bd8563bbe6532"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" DROP CONSTRAINT "FK_8eb876db92f7f7e7ee07a4517cf"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_event" DROP CONSTRAINT "FK_76f6755a1a95571e178b4da3ba2"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_9da93f43d623a751c129ba9186"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_7f67db5b48958324e371f5a460"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_0f1810dcfb9a644d48aba7d0aa"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_8eb876db92f7f7e7ee07a4517c"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_76f6755a1a95571e178b4da3ba"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_4a23fbaaf9d43784cbe41aca20"`,
        );
        await queryRunner.query(`DROP TABLE "project_event"`);
        await queryRunner.query(`DROP TYPE "public"."project_event_type_enum"`);
    }
}
