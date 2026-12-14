import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds `account."hostedDomain"`, the `hd` claim of the last Google login,
 * which the `google_hosted_domain` entries of the access config match.
 */
export class AccountHostedDomain1798000000000 implements MigrationInterface {
    name = 'AccountHostedDomain1798000000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "account" ADD COLUMN IF NOT EXISTS "hostedDomain" character varying`,
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "account" DROP COLUMN IF EXISTS "hostedDomain"`,
        );
    }
}
