import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Keeps file events when the user, file, mission or action run they name is
 * deleted: every foreign key of `file_event` becomes `ON DELETE SET NULL`, and
 * the events store the names of the mission and the action run.
 *
 * Only `actionName` is backfilled, because action runs are deleted for real.
 * Missions are soft-deleted, so the log still finds the name of the mission of
 * an older event through its row.
 *
 * Dropping the foreign keys locks `file_event` against reads and writes until
 * the migration commits: on a laptop about 15 s for 3,000,000 file events, of
 * which 300,000 came from action runs.
 */
export class FileEventKeepHistory1798800000000 implements MigrationInterface {
    name = 'FileEventKeepHistory1798800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await this.replaceForeignKeys(queryRunner, 'SET NULL', 'SET NULL');
        await queryRunner.query(
            `ALTER TABLE "file_event" ADD COLUMN IF NOT EXISTS "missionName" character varying`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ADD COLUMN IF NOT EXISTS "actionName" character varying`,
        );
        await queryRunner.query(
            `UPDATE "file_event" e SET "actionName" = t.name
             FROM "action" a JOIN "action_template" t ON t.uuid = a."templateUuid"
             WHERE e."actionUuid" = a.uuid AND e."actionName" IS NULL`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Events whose references were set to null stay, without them.
        await queryRunner.query(
            `ALTER TABLE "file_event" DROP COLUMN "actionName"`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" DROP COLUMN "missionName"`,
        );
        await this.replaceForeignKeys(queryRunner, 'NO ACTION', 'CASCADE');
    }

    private async replaceForeignKeys(
        queryRunner: QueryRunner,
        onActorDelete: string,
        onTargetDelete: string,
    ): Promise<void> {
        const keys = [
            [
                'FK_752903e26f3ab3df2bb241ff272',
                'actorUuid',
                'user',
                onActorDelete,
            ],
            [
                'FK_fbb38fb11ab9e75a08367572498',
                'fileUuid',
                'file_entity',
                onTargetDelete,
            ],
            [
                'FK_c6842eae6923ae6b85f30edcc09',
                'missionUuid',
                'mission',
                onTargetDelete,
            ],
            [
                'FK_2238e243c3519db9e8931704b23',
                'actionUuid',
                'action',
                onTargetDelete,
            ],
        ];
        for (const [name, column, table, onDelete] of keys) {
            await queryRunner.query(
                `ALTER TABLE "file_event" DROP CONSTRAINT IF EXISTS "${name}"`,
            );
            await queryRunner.query(
                `ALTER TABLE "file_event" ADD CONSTRAINT "${name}" FOREIGN KEY ("${column}") REFERENCES "${table}"("uuid") ON DELETE ${onDelete} ON UPDATE NO ACTION`,
            );
        }
    }
}
