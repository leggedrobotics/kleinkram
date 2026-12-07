import { MigrationInterface, QueryRunner } from 'typeorm';

const TRIGGER_TYPES = ['WEBHOOK', 'TIME', 'FILE', 'CORRUPTED_FILE'];
const TRIGGER_SOURCES = ['MANUAL', 'CRON', 'WEBHOOK', 'FILE_EVENT'];
const NEW_VALUE = 'ACTION_COMPLETED';

const asEnumLiteral = (values: string[]): string =>
    values.map((value) => `'${value}'`).join(', ');

/**
 * Triggers that start an action when another action in the same mission
 * finishes.
 *
 * - `ACTION_COMPLETED` becomes a trigger type and an action trigger source.
 * - An action records the action whose completion started it
 *   (`upstreamActionUuid`) and how many actions came before it in the chain
 *   (`pipelineDepth`).
 *
 * Every step ends in the same state wherever it runs (`IF NOT EXISTS`, fixed
 * constraint names).
 *
 * Cost: the enum values and the two columns only change the catalog. Adding
 * the foreign key scans the `action` table once while it holds a
 * `SHARE ROW EXCLUSIVE` lock, so actions cannot be submitted or change state
 * during that scan, which grows with the number of actions.
 */
export class ActionCompletedTrigger1797300000000 implements MigrationInterface {
    name = 'ActionCompletedTrigger1797300000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TYPE "public"."action_trigger_type_enum" ADD VALUE IF NOT EXISTS '${NEW_VALUE}'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."action_triggersource_enum" ADD VALUE IF NOT EXISTS '${NEW_VALUE}'`,
        );

        await queryRunner.query(
            `ALTER TABLE "action" ADD COLUMN IF NOT EXISTS "upstreamActionUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" ADD COLUMN IF NOT EXISTS "pipelineDepth" integer NOT NULL DEFAULT '0'`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" DROP CONSTRAINT IF EXISTS "FK_db658190b7e30c2b1dc65bba855"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" ADD CONSTRAINT "FK_db658190b7e30c2b1dc65bba855" FOREIGN KEY ("upstreamActionUuid") REFERENCES "action"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "action" DROP CONSTRAINT "FK_db658190b7e30c2b1dc65bba855"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" DROP COLUMN "pipelineDepth"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" DROP COLUMN "upstreamActionUuid"`,
        );

        // Postgres cannot drop an enum value, so both enums are recreated
        // without it; the triggers and actions that use it cannot be kept
        // as they are.
        await queryRunner.query(
            `DELETE FROM "action_trigger" WHERE "type" = '${NEW_VALUE}'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."action_trigger_type_enum" RENAME TO "action_trigger_type_enum_old"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."action_trigger_type_enum" AS ENUM(${asEnumLiteral(TRIGGER_TYPES)})`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ALTER COLUMN "type" TYPE "public"."action_trigger_type_enum" USING "type"::"text"::"public"."action_trigger_type_enum"`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."action_trigger_type_enum_old"`,
        );

        await queryRunner.query(
            `UPDATE "action" SET "triggerSource" = 'MANUAL' WHERE "triggerSource" = '${NEW_VALUE}'`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."action_triggersource_enum" RENAME TO "action_triggersource_enum_old"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."action_triggersource_enum" AS ENUM(${asEnumLiteral(TRIGGER_SOURCES)})`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" ALTER COLUMN "triggerSource" DROP DEFAULT`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" ALTER COLUMN "triggerSource" TYPE "public"."action_triggersource_enum" USING "triggerSource"::"text"::"public"."action_triggersource_enum"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" ALTER COLUMN "triggerSource" SET DEFAULT 'MANUAL'`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."action_triggersource_enum_old"`,
        );
    }
}
