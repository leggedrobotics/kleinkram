import { MigrationInterface, QueryRunner } from 'typeorm';

const PREVIOUS_TYPES = [
    'BAG',
    'MCAP',
    'YAML',
    'SVO2',
    'TUM',
    'DB3',
    'MD',
    'CSV',
    'LOG',
    'PDF',
    'PNG',
    'JPEG',
    'WEBP',
    'SVG',
    'ALL',
];

/** Both the files and their versions store the type. */
const COLUMNS = [
    { table: 'file_entity', enum: 'file_entity_type_enum' },
    { table: 'file_version_entity', enum: 'file_version_entity_type_enum' },
];

/**
 * Adds the SBP file type (Swift Binary Protocol GNSS receiver logs).
 *
 * Adding an enum value only touches the catalog: it takes no table lock and
 * runs instantly on any instance size. Rolling back rewrites both tables and
 * needs no SBP file left, soft-deleted ones included.
 */
export class AddSbpFileType1799600000000 implements MigrationInterface {
    name = 'AddSbpFileType1799600000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const column of COLUMNS)
            await queryRunner.query(
                `ALTER TYPE "public"."${column.enum}" ADD VALUE IF NOT EXISTS 'SBP' BEFORE 'ALL'`,
            );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const column of COLUMNS) {
            // Soft-deleted rows count too, they still hold the value.
            const [blocking]: { count: string }[] = await queryRunner.query(
                `SELECT COUNT(*)::text AS count FROM "${column.table}" WHERE "type" = 'SBP'`,
            );
            const blockingCount = Number(blocking?.count ?? '0');
            if (blockingCount > 0)
                throw new Error(
                    `Cannot revert ${this.name}: ${String(blockingCount)} row(s) of ${column.table} ` +
                        `are SBP files, which the previous ${column.enum} cannot store. ` +
                        `Remove those files first, then retry the rollback.`,
                );
        }

        const previous = PREVIOUS_TYPES.map((type) => `'${type}'`).join(', ');
        for (const column of COLUMNS) {
            // The legacy sync triggers on file_entity name "type", which
            // blocks changing its type: they are dropped and created again.
            const triggers: { name: string; definition: string }[] =
                await queryRunner.query(
                    `SELECT tgname AS name, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = '"${column.table}"'::regclass AND NOT tgisinternal`,
                );
            for (const trigger of triggers)
                await queryRunner.query(
                    `DROP TRIGGER "${trigger.name}" ON "${column.table}"`,
                );
            await queryRunner.query(
                `CREATE TYPE "public"."${column.enum}_old" AS ENUM(${previous})`,
            );
            await queryRunner.query(
                `ALTER TABLE "${column.table}" ALTER COLUMN "type" TYPE "public"."${column.enum}_old" USING "type"::"text"::"public"."${column.enum}_old"`,
            );
            await queryRunner.query(`DROP TYPE "public"."${column.enum}"`);
            await queryRunner.query(
                `ALTER TYPE "public"."${column.enum}_old" RENAME TO "${column.enum}"`,
            );
            for (const trigger of triggers)
                await queryRunner.query(trigger.definition);
        }
    }
}
