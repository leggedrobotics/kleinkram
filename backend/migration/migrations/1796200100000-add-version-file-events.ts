import { MigrationInterface, QueryRunner } from 'typeorm';

const EVENT_TYPES = [
    'CREATED',
    'DELETED',
    'UPLOAD_STARTED',
    'UPLOAD_COMPLETED',
    'TOPICS_EXTRACTED',
    'FILE_CONVERTED',
    'FILE_CONVERTED_FROM',
    'FOXGLOVE_URL_GENERATED',
    'DOWNLOADED',
    'RENAMED',
    'MOVED',
];

const NEW_EVENT_TYPES = [
    'VERSION_UPLOADED',
    'VERSION_RESTORED',
    'VERSION_DELETED',
];

const asEnumLiteral = (values: string[]): string =>
    values.map((value) => `'${value}'`).join(', ');

export class AddVersionFileEvents1796200100000 implements MigrationInterface {
    name = 'AddVersionFileEvents1796200100000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TYPE "public"."file_event_type_enum" RENAME TO "file_event_type_enum_old"`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."file_event_type_enum" AS ENUM(${asEnumLiteral([...EVENT_TYPES, ...NEW_EVENT_TYPES])})`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ALTER COLUMN "type" TYPE "public"."file_event_type_enum" USING "type"::"text"::"public"."file_event_type_enum"`,
        );
        await queryRunner.query(
            `DROP TYPE "public"."file_event_type_enum_old"`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Events of the dropped types have no equivalent in the old enum, so
        // they are removed rather than silently rewritten to another type.
        await queryRunner.query(
            `DELETE FROM "file_event" WHERE "type" IN (${asEnumLiteral(NEW_EVENT_TYPES)})`,
        );
        await queryRunner.query(
            `CREATE TYPE "public"."file_event_type_enum_old" AS ENUM(${asEnumLiteral(EVENT_TYPES)})`,
        );
        await queryRunner.query(
            `ALTER TABLE "file_event" ALTER COLUMN "type" TYPE "public"."file_event_type_enum_old" USING "type"::"text"::"public"."file_event_type_enum_old"`,
        );
        await queryRunner.query(`DROP TYPE "public"."file_event_type_enum"`);
        await queryRunner.query(
            `ALTER TYPE "public"."file_event_type_enum_old" RENAME TO "file_event_type_enum"`,
        );
    }
}
