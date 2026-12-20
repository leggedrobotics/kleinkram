import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AccessGroupRights, KeyTypes } from '@kleinkram/shared';
import {
    Column,
    Entity,
    Index,
    JoinTable,
    ManyToMany,
    ManyToOne,
    OneToOne,
} from 'typeorm';

/**
 * A key that authenticates requests on behalf of {@link user}. Only the
 * SHA-256 digest of the key is stored (see `api-key.helpers.ts`); the key
 * itself is handed out once when it is issued.
 *
 * An action key reaches the one {@link mission} of its action with
 * {@link rights}. A personal key reaches {@link allProjects}, or the
 * {@link projects} and {@link missions} it lists, and there never more than
 * {@link rights} nor more than its owner may do at the time of the request.
 * Revoking a key soft-deletes it.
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

    /** The mission of an action key; personal keys have none. */
    @ManyToOne(() => MissionEntity, (mission) => mission.api_keys, {
        onDelete: 'CASCADE',
        eager: true,
    })
    mission!: MissionEntity;

    /** The name the owner gave a personal key. */
    @Column({ type: 'varchar', length: 100, nullable: true })
    name?: string | null;

    /** When a personal key stops working; action keys end with their run. */
    @Column({ type: 'timestamptz', nullable: true })
    expiresAt?: Date | null;

    /** A personal key that reaches every project its owner can access. */
    @Column({ default: false })
    allProjects!: boolean;

    @ManyToMany(() => ProjectEntity)
    @JoinTable({ name: 'apikey_project' })
    projects?: ProjectEntity[];

    @ManyToMany(() => MissionEntity)
    @JoinTable({ name: 'apikey_mission' })
    missions?: MissionEntity[];

    /** Updated at most once a minute, see `API_KEY_LAST_USED_INTERVAL_MS`. */
    @Column({ type: 'timestamptz', nullable: true })
    lastUsedAt?: Date | null;

    @Column({ type: 'varchar', length: 64, nullable: true })
    lastUsedIp?: string | null;

    /** The `kleinkram-client-version` header of that request. */
    @Column({ type: 'varchar', length: 32, nullable: true })
    lastUsedClient?: string | null;

    @OneToOne(() => ActionEntity, (action) => action.key, {
        onDelete: 'CASCADE',
        nullable: true,
    })
    action?: ActionEntity;

    @Index()
    @ManyToOne(() => UserEntity, (user) => user.api_keys, {
        onDelete: 'CASCADE',
    })
    user?: UserEntity;

    @Column({ type: 'enum', enum: AccessGroupRights })
    rights!: AccessGroupRights;
}
