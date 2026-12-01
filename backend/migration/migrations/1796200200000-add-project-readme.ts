import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddProjectReadme1796200200000 implements MigrationInterface {
    name = 'AddProjectReadme1796200200000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "project_readme" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "deletedAt" TIMESTAMP, "version" integer NOT NULL, "content" text NOT NULL, "projectUuid" uuid NOT NULL, "authorUuid" uuid NOT NULL, CONSTRAINT "PK_71bd72e80b901c13841084e0433" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_9969808c839b110870ae410b65" ON "project_readme"  ("deletedAt") `,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "unique_project_readme_version" ON "project_readme"  ("projectUuid", "version") WHERE "deletedAt" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_readme" ADD CONSTRAINT "FK_34130da5f5fd2ae96cc4279f658" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_readme" ADD CONSTRAINT "FK_4c1075f0e951e9a8579f12fbce6" FOREIGN KEY ("authorUuid") REFERENCES "user"("uuid") ON DELETE NO ACTION ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "project_readme" DROP CONSTRAINT "FK_4c1075f0e951e9a8579f12fbce6"`,
        );
        await queryRunner.query(
            `ALTER TABLE "project_readme" DROP CONSTRAINT "FK_34130da5f5fd2ae96cc4279f658"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."unique_project_readme_version"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_9969808c839b110870ae410b65"`,
        );
        await queryRunner.query(`DROP TABLE "project_readme"`);
    }
}
