import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes foreign-key columns that lists, trigger matching and deletes read
 * by: actions and metadata of a mission, executions of a template, grants of
 * a project, file events of an action, all versions of a file, triggers of a
 * mission or project, keys of a user and derived files of a file.
 *
 * The plain CREATE INDEX blocks writes to each table while it builds; on the
 * largest tables (`file_event`, `file_version_entity`, `file_entity`) that is
 * seconds per million rows. IF NOT EXISTS keeps the migration working where an
 * index was created by hand under the same name.
 */
const INDEXES: [name: string, table: string, column: string][] = [
    ['IDX_44d0bfccde4ea3a017dfde75aa', 'action', 'missionUuid'],
    ['IDX_d5a3c19901c8aefc82ddd4edae', 'action', 'templateUuid'],
    ['IDX_4e223378ab2519d68f8bbeb7b2', 'metadata', 'missionUuid'],
    ['IDX_910e204772fdc68732f3728f28', 'project_access', 'projectUuid'],
    ['IDX_2238e243c3519db9e8931704b2', 'file_event', 'actionUuid'],
    ['IDX_e99a5ae00a8d9b9d443e19881c', 'file_version_entity', 'fileUuid'],
    ['IDX_dbfcd510d391a89e096047f75a', 'action_trigger', 'missionUuid'],
    ['IDX_d351ca951638b919694a25018b', 'action_trigger', 'projectUuid'],
    ['IDX_f40e504202030871c12066e147', 'apikey', 'userUuid'],
    ['IDX_95ecf2a5d930a10916273fbd12', 'file_entity', 'parentUuid'],
];

export class ForeignKeyIndexes1799900000000 implements MigrationInterface {
    name = 'ForeignKeyIndexes1799900000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const [name, table, column] of INDEXES) {
            await queryRunner.query(
                `CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" ("${column}")`,
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const [name] of [...INDEXES].reverse()) {
            await queryRunner.query(`DROP INDEX IF EXISTS "public"."${name}"`);
        }
    }
}
