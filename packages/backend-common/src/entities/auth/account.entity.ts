import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Providers } from '@kleinkram/shared';
import { Column, Entity, OneToOne, Unique } from 'typeorm';

/**
 * Account entity class that represents the account of a user.
 * The account is used to authenticate the user.
 */
@Entity({ name: 'account' })
@Unique('provider_oauthID', ['provider', 'oauthID'])
export class AccountEntity extends BaseEntity {
    @Column({ type: 'enum', enum: Providers })
    provider!: Providers;

    @OneToOne(() => UserEntity, (user) => user.account, {
        onDelete: 'CASCADE',
    })
    user?: UserEntity;

    /**
     * The ID of the account at the provider. For `oidc` the JSON array of
     * issuer and `sub` claim, because `sub` is only unique at its issuer.
     */
    @Column()
    oauthID!: string;

    /**
     * The `hd` claim of the last Google login: the primary domain of the
     * Google Workspace organization that manages the account. `null` for
     * personal Google accounts and other providers. Stored so that the sync
     * of the affiliation groups applies the same rule as the login.
     */
    @Column({ type: 'varchar', nullable: true })
    hostedDomain?: string | null;
}
