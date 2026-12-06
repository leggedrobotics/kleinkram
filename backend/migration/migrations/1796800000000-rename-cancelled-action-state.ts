import { MigrationInterface, QueryRunner } from 'typeorm';

const ACTION_STATE_ENUMS = [
    'action_state_enum',
    'action_state_transition_state_enum',
];

const CAUSE_CODE_COLUMNS: [table: string, column: string][] = [
    ['action', 'state_cause_code'],
    ['action_state_transition', 'causeCode'],
];

/**
 * Spells the action state `CANCELED` and the cause `CANCELED_BY_USER` like
 * `FileState.CANCELED` and `QueueState.CANCELED`.
 *
 * `RENAME VALUE` changes only the enum's catalog entry: no table is rewritten,
 * and rows, indexes and views keep pointing at the same value. Each rename is
 * skipped when the old value is missing, so `up` and `down` also run where
 * the value was already renamed by hand. The cause codes are plain varchar
 * columns and are rewritten with an `UPDATE` that scans `action` and
 * `action_state_transition` and locks only the canceled rows.
 */
export class RenameCancelledActionState1796800000000 implements MigrationInterface {
    name = 'RenameCancelledActionState1796800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await this.rename(queryRunner, 'CANCELLED', 'CANCELED');
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await this.rename(queryRunner, 'CANCELED', 'CANCELLED');
    }

    private async rename(
        queryRunner: QueryRunner,
        from: string,
        to: string,
    ): Promise<void> {
        for (const enumName of ACTION_STATE_ENUMS) {
            const rows: unknown[] = await queryRunner.query(
                `SELECT 1 FROM "pg_enum" "e"
                 JOIN "pg_type" "t" ON "t"."oid" = "e"."enumtypid"
                 JOIN "pg_namespace" "n" ON "n"."oid" = "t"."typnamespace"
                 WHERE "n"."nspname" = 'public' AND "t"."typname" = $1 AND "e"."enumlabel" = $2`,
                [enumName, from],
            );
            if (rows.length === 0) continue;
            await queryRunner.query(
                `ALTER TYPE "public"."${enumName}" RENAME VALUE '${from}' TO '${to}'`,
            );
        }

        for (const [table, column] of CAUSE_CODE_COLUMNS) {
            await queryRunner.query(
                `UPDATE "${table}" SET "${column}" = $1 WHERE "${column}" = $2`,
                [`${to}_BY_USER`, `${from}_BY_USER`],
            );
        }
    }
}
