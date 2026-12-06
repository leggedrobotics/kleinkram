import { MigrationInterface, QueryRunner } from 'typeorm';

interface OffendingTrigger {
    uuid: string;
    missionUuid: string | null;
    projectUuid: string | null;
    deletedAt: Date | null;
}

/**
 * Every `action_trigger` row belongs to exactly one mission or one project
 * (`CHK_action_trigger_one_scope`).
 *
 * Rows that break the rule are not changed: the migration fails and lists
 * them, so the operator decides whether such a trigger belongs to its mission,
 * its project, or nowhere. Soft-deleted rows count too, since the constraint
 * covers them.
 *
 * Takes an ACCESS EXCLUSIVE lock on `action_trigger` and scans it once, so
 * reads and writes of triggers wait until the migration transaction commits.
 */
export class ActionTriggerOneScope1796800000000 implements MigrationInterface {
    name = 'ActionTriggerOneScope1796800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        // taken before the check, so no row breaking the rule can be written
        // between the check and the constraint
        await queryRunner.query(
            `LOCK TABLE "action_trigger" IN ACCESS EXCLUSIVE MODE`,
        );

        const offending = (await queryRunner.query(
            `SELECT "uuid", "missionUuid", "projectUuid", "deletedAt"
               FROM "action_trigger"
              WHERE num_nonnulls("missionUuid", "projectUuid") <> 1
              ORDER BY "createdAt"`,
        )) as OffendingTrigger[];

        if (offending.length > 0) {
            const lines = offending.map((trigger) => {
                const scope =
                    trigger.missionUuid === null
                        ? 'neither missionUuid nor projectUuid'
                        : `both missionUuid ${trigger.missionUuid} and projectUuid ${trigger.projectUuid ?? ''}`;
                const deleted =
                    trigger.deletedAt === null ? '' : ' (soft-deleted)';
                return `  - ${trigger.uuid}: ${scope}${deleted}`;
            });
            throw new Error(
                [
                    `${offending.length.toString()} row(s) in "action_trigger" must have exactly one of "missionUuid" and "projectUuid" set:`,
                    ...lines,
                    'Set exactly one of the two columns on each of these triggers, or delete them, then run the migrations again.',
                ].join('\n'),
            );
        }

        await queryRunner.query(
            `ALTER TABLE "action_trigger" ADD CONSTRAINT "CHK_action_trigger_one_scope" CHECK (num_nonnulls("missionUuid", "projectUuid") = 1)`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "action_trigger" DROP CONSTRAINT "CHK_action_trigger_one_scope"`,
        );
    }
}
