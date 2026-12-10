import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds the file a mission shows as its README. Every mission starts without
 * one, so the file called README.md stays the README.
 *
 * The nullable column without a default only touches the catalog. Adding the
 * foreign key checks the column, which is empty, and briefly locks `mission`
 * and `file_entity` against writes. The index is partial and starts empty.
 */
export class AddMissionReadmeFile1798600000000 implements MigrationInterface {
    name = 'AddMissionReadmeFile1798600000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "mission" ADD COLUMN IF NOT EXISTS "readmeFileUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "mission" ADD CONSTRAINT "FK_d0fe84eddce590a62dc46856243" FOREIGN KEY ("readmeFileUuid") REFERENCES "file_entity"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_mission_readme_file" ON "mission" ("readmeFileUuid") WHERE "readmeFileUuid" IS NOT NULL`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_mission_readme_file"`);
        await queryRunner.query(
            `ALTER TABLE "mission" DROP CONSTRAINT "FK_d0fe84eddce590a62dc46856243"`,
        );
        await queryRunner.query(
            `ALTER TABLE "mission" DROP COLUMN "readmeFileUuid"`,
        );
    }
}
