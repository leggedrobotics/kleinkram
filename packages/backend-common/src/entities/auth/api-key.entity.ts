import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AccessGroupRights, KeyTypes } from '@kleinkram/shared';
import { Column, Entity, Index, ManyToOne, OneToOne } from 'typeorm';

/**
 * A key that authenticates requests on behalf of {@link user}. Only the
 * SHA-256 digest of the key is stored (see `api-key.helpers.ts`); the key
 * itself is handed out once when it is issued.
 */
@Index('unique_apikey_digest_active', ['keyDigest'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
@Entity({ name: 'apikey' })
export class ApiKeyEntity extends BaseEntity {
    /** SHA-256 of the key; the lookup key for authentication. */
    @Column({ type: 'bytea', select: false })
    keyDigest!: Buffer;

    /** Prefix and last four characters of the key, e.g. `kka_…a1b2`. */
    @Column({ type: 'varchar', length: 16 })
    displayHint!: string;

    @Column({ type: 'enum', enum: KeyTypes })

    // eslint-disable-next-line @typescript-eslint/naming-convention
    key_type!: KeyTypes;

    @ManyToOne(() => MissionEntity, (mission) => mission.api_keys, {
        onDelete: 'CASCADE',
        eager: true,
    })
    mission!: MissionEntity;

    @OneToOne(() => ActionEntity, (action) => action.key, {
        onDelete: 'CASCADE',
        nullable: true,
    })
    action?: ActionEntity;

    @ManyToOne(() => UserEntity, (user) => user.api_keys, {
        onDelete: 'CASCADE',
    })
    user?: UserEntity;

    @Column({ type: 'enum', enum: AccessGroupRights })
    rights!: AccessGroupRights;
}
