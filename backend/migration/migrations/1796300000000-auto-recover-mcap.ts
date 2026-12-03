import { MigrationInterface, QueryRunner } from 'typeorm';

const TRIGGER_TYPES = ['WEBHOOK', 'TIME', 'FILE'];
const NEW_TRIGGER_TYPE = 'CORRUPTED_FILE';

const asEnumLiteral = (values: string[]): string =>
    values.map((value) => `'${value}'`).join(', ');

/**
 * Recovers corrupted MCAP files with the `recover-mcap` system action.
 *
 * - Triggers can belong to a whole project (`projectUuid`) instead of one
 *   mission, and get the `CORRUPTED_FILE` type.
 * - An action can name the file it works on (`fileUuid`).
 * - Projects get the `autoRecoverMcap` switch, on by default.
 * - The `recover-mcap` template is seeded like the script runner: a fixed
 *   uuid, owned by the System user and marked `isSystem`.
 * - Every existing project gets the recovery trigger.
 */
export class AutoRecoverMcap1796300000000 implements MigrationInterface {
    name = 'AutoRecoverMcap1796300000000';

    /** Matches RECOVER_MCAP_TEMPLATE_UUID in @kleinkram/shared; frozen here. */
    private static readonly TEMPLATE_UUID =
        '00000000-0000-4000-8000-0000000ec0e7';
    private static readonly TEMPLATE_NAME = 'recover-mcap';
    private static readonly IMAGE = 'rslethz/action:recover-mcap-latest';

    /** Matches RECOVER_MCAP_TRIGGER_NAME in @kleinkram/shared; frozen here. */
    private static readonly TRIGGER_NAME = 'Auto-recover MCAP';

    /** The System user, see SeedScriptRunnerTemplate1790081400000. */
    private static readonly SYSTEM_USER_UUID =
        '00000000-0000-4000-8000-000000000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Recreate the enum instead of `ADD VALUE`: a value added to an
        // existing enum cannot be used in the same transaction, and the
        // triggers below are inserted with it.
        await queryRunner.query(
            `ALTER TYPE "public"."action_trigger_type_enum" RENAME TO "action_trigger_type_enum_old"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."action_trigger_type_enum" AS ENUM(${asEnumLiteral([...TRIGGER_TYPES, NEW_TRIGGER_TYPE])})`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ALTER COLUMN "type" TYPE "public"."action_trigger_type_enum" USING "type"::"text"::"public"."action_trigger_type_enum"`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."action_trigger_type_enum_old"`,
        );

        // Not used in this transaction, so `ADD VALUE` is enough here.
        await queryRunner.query(
            `ALTER TYPE "public"."file_event_type_enum" ADD VALUE IF NOT EXISTS 'RECOVERY_TRIGGERED'`,
        );

        await queryRunner.query(
            `ALTER TABLE "action_trigger" ADD "projectUuid" uuid`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ALTER COLUMN "missionUuid" DROP NOT NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" DROP CONSTRAINT "FK_dbfcd510d391a89e096047f75ad"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ADD CONSTRAINT "FK_dbfcd510d391a89e096047f75ad" FOREIGN KEY ("missionUuid") REFERENCES "mission"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ADD CONSTRAINT "FK_d351ca951638b919694a25018bd" FOREIGN KEY ("projectUuid") REFERENCES "project"("uuid") ON DELETE CASCADE ON UPDATE NO ACTION`,
        );

        await queryRunner.query(`ALTER TABLE "action" ADD "fileUuid" uuid`);
        await queryRunner.query(
            `ALTER TABLE "action" ADD CONSTRAINT "FK_b32d5c5f495f0825273afa03e69" FOREIGN KEY ("fileUuid") REFERENCES "file_entity"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );

        await queryRunner.query(
            `ALTER TABLE "project" ADD "autoRecoverMcap" boolean NOT NULL DEFAULT true`,
        );

        // Always insert the platform's own row, never adopt a same-named
        // template made by hand: it takes the next free version instead, see
        // SeedScriptRunnerTemplate1790081400000.
        await queryRunner.query(
            `INSERT INTO "action_template" (
                 "uuid", "name", "description", "image_name",
                 "cpuCores", "cpuMemory", "gpuMemory", "maxRuntime",
                 "accessRights", "version", "isArchived", "isSystem",
                 "creatorUuid"
             )
             SELECT $1::uuid, $2::varchar, $3::varchar, $4::varchar,
                    1, 1, -1, 1,
                    '20'::action_template_accessrights_enum,
                    COALESCE((
                        SELECT MAX(t."version") FROM "action_template" t
                         WHERE t."name" = $2::varchar
                    ), 0) + 1,
                    false, true,
                    $5::uuid
             WHERE NOT EXISTS (
                 SELECT 1 FROM "action_template" t WHERE t."uuid" = $1::uuid
             )`,
            [
                AutoRecoverMcap1796300000000.TEMPLATE_UUID,
                AutoRecoverMcap1796300000000.TEMPLATE_NAME,
                'Recovers corrupted MCAP files with mcap doctor and mcap recover. Managed by Kleinkram.',
                AutoRecoverMcap1796300000000.IMAGE,
                AutoRecoverMcap1796300000000.SYSTEM_USER_UUID,
            ],
        );

        // The trigger acts for the project's creator: dispatching checks that
        // the trigger's creator may still write to the mission.
        await queryRunner.query(
            `INSERT INTO "action_trigger" (
                 "name", "description", "templateUuid", "projectUuid",
                 "type", "config", "creatorUuid"
             )
             SELECT $1::varchar,
                    'Recovers corrupted MCAP files uploaded to this project',
                    $2::uuid, p."uuid", 'CORRUPTED_FILE',
                    '{"patterns": ["*.mcap"]}', p."creatorUuid"
               FROM "project" p
              WHERE p."autoRecoverMcap"
                AND NOT EXISTS (
                    SELECT 1 FROM "action_trigger" t
                     WHERE t."projectUuid" = p."uuid"
                       AND t."type" = 'CORRUPTED_FILE'
                )`,
            [
                AutoRecoverMcap1796300000000.TRIGGER_NAME,
                AutoRecoverMcap1796300000000.TEMPLATE_UUID,
            ],
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `DELETE FROM "action_trigger" WHERE "type" = 'CORRUPTED_FILE'`,
        );
        // Keep the template when actions ran on it, they reference it.
        await queryRunner.query(
            `DELETE FROM "action_template"
              WHERE "uuid" = $1
                AND NOT EXISTS (
                    SELECT 1 FROM "action" a WHERE a."templateUuid" = $1
                )`,
            [AutoRecoverMcap1796300000000.TEMPLATE_UUID],
        );
        await queryRunner.query(
            `ALTER TABLE "project" DROP COLUMN "autoRecoverMcap"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action" DROP CONSTRAINT "FK_b32d5c5f495f0825273afa03e69"`,
        );
        await queryRunner.query(`ALTER TABLE "action" DROP COLUMN "fileUuid"`);
        await queryRunner.query(
            `ALTER TABLE "action_trigger" DROP CONSTRAINT "FK_d351ca951638b919694a25018bd"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" DROP CONSTRAINT "FK_dbfcd510d391a89e096047f75ad"`,
        );
        // Project triggers have no mission and cannot be kept.
        await queryRunner.query(
            `DELETE FROM "action_trigger" WHERE "missionUuid" IS NULL`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ADD CONSTRAINT "FK_dbfcd510d391a89e096047f75ad" FOREIGN KEY ("missionUuid") REFERENCES "mission"("uuid") ON DELETE NO ACTION ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" DROP COLUMN "projectUuid"`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ALTER COLUMN "missionUuid" SET NOT NULL`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."action_trigger_type_enum_old" AS ENUM(${asEnumLiteral(TRIGGER_TYPES)})`,
        );
        await queryRunner.query(
            `ALTER TABLE "action_trigger" ALTER COLUMN "type" TYPE "public"."action_trigger_type_enum_old" USING "type"::"text"::"public"."action_trigger_type_enum_old"`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."action_trigger_type_enum"`,
        );
        await queryRunner.query(
            `ALTER TYPE "public"."action_trigger_type_enum_old" RENAME TO "action_trigger_type_enum"`,
        );
        // RECOVERY_TRIGGERED stays in file_event_type_enum: Postgres cannot
        // drop an enum value, and the events that use it are kept.
    }
}
