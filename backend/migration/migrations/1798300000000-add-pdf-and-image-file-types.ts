import { MigrationInterface, QueryRunner } from 'typeorm';

const NEW_TYPES = ['PDF', 'PNG', 'JPEG', 'WEBP', 'SVG'];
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
    'ALL',
];

/** Both the files and their versions store the type. */
const COLUMNS = [
    { table: 'file_entity', enum: 'file_entity_type_enum' },
    { table: 'file_version_entity', enum: 'file_version_entity_type_enum' },
];

/**
 * Adds PDF and image file types.
 *
 * Adding an enum value only touches the catalog: it takes no table lock and
 * runs instantly on any instance size. Rolling back rewrites both tables.
 */
export class AddPdfAndImageFileTypes1798300000000 implements MigrationInterface {
    name = 'AddPdfAndImageFileTypes1798300000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const column of COLUMNS)
            for (const type of NEW_TYPES)
                await queryRunner.query(
                    `ALTER TYPE "public"."${column.enum}" ADD VALUE IF NOT EXISTS '${type}' BEFORE 'ALL'`,
                );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const list = NEW_TYPES.map((type) => `'${type}'`).join(', ');
        for (const column of COLUMNS) {
            // Soft-deleted rows count too, they still hold the value.
            const [blocking]: { count: string }[] = await queryRunner.query(
                `SELECT COUNT(*)::text AS count FROM "${column.table}" WHERE "type" IN (${list})`,
            );
            const blockingCount = Number(blocking?.count ?? '0');
            if (blockingCount > 0)
                throw new Error(
                    `Cannot revert ${this.name}: ${String(blockingCount)} row(s) of ${column.table} ` +
                        `are PDFs or images, which the previous ${column.enum} cannot store. ` +
                        `Remove those files first, then retry the rollback.`,
                );
        }

        const previous = PREVIOUS_TYPES.map((type) => `'${type}'`).join(', ');
        for (const column of COLUMNS) {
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
        }
    }
}
