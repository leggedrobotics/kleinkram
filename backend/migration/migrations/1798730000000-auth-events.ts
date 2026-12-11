import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds `auth_event` for sign-ins, sign-outs and CLI device logins. A new,
 * empty table: no lock on existing tables and no backfill.
 */
export class AuthEvents1798730000000 implements MigrationInterface {
    name = 'AuthEvents1798730000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TYPE "public"."auth_event_type_enum" AS ENUM('SIGN_IN_SUCCEEDED', 'SIGN_IN_FAILED', 'SIGNED_OUT', 'SESSION_REVOKED', 'SESSIONS_REVOKED', 'DEVICE_AUTHORIZATION_APPROVED', 'DEVICE_AUTHORIZATION_DENIED')`,
        );
        await queryRunner.query(
            `CREATE TABLE "auth_event" ("uuid" uuid NOT NULL DEFAULT uuid_generate_v4(), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "type" "public"."auth_event_type_enum" NOT NULL, "actorUuid" uuid, "userUuid" uuid, "identity" character varying(320), "details" jsonb NOT NULL DEFAULT '{}', CONSTRAINT "PK_0c23ebcbb38a47cece146901696" PRIMARY KEY ("uuid"))`,
        );
        await queryRunner.query(
            `CREATE INDEX "IDX_503a3ab06b096e5210b9ee2b8a" ON "auth_event"  ("createdAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "idx_auth_event_user_created" ON "auth_event"  ("userUuid", "createdAt") `,
        );
        await queryRunner.query(
            `CREATE INDEX "idx_auth_event_actor_created" ON "auth_event"  ("actorUuid", "createdAt") `,
        );
        await queryRunner.query(
            `ALTER TABLE "auth_event" ADD CONSTRAINT "FK_40c5b3a7b1ee4d45e79fbdcd6e0" FOREIGN KEY ("actorUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "auth_event" ADD CONSTRAINT "FK_605174eac58471fa9779a06e1e7" FOREIGN KEY ("userUuid") REFERENCES "user"("uuid") ON DELETE SET NULL ON UPDATE NO ACTION`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "auth_event" DROP CONSTRAINT "FK_605174eac58471fa9779a06e1e7"`,
        );
        await queryRunner.query(
            `ALTER TABLE "auth_event" DROP CONSTRAINT "FK_40c5b3a7b1ee4d45e79fbdcd6e0"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."idx_auth_event_actor_created"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."idx_auth_event_user_created"`,
        );
        await queryRunner.query(
            `DROP INDEX "public"."IDX_503a3ab06b096e5210b9ee2b8a"`,
        );
        await queryRunner.query(`DROP TABLE "auth_event"`);
        await queryRunner.query(`DROP TYPE "public"."auth_event_type_enum"`);
    }
}
