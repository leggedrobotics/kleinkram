import { ActionTemplateEntity } from '@backend-common/entities/action/action-template.entity';
import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { AccountEntity } from '@backend-common/entities/auth/account.entity';
import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { GroupMembershipEntity } from '@backend-common/entities/auth/group-membership.entity';
import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { CategoryEntity } from '@backend-common/entities/category/category.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { IngestionJobEntity } from '@backend-common/entities/file/ingestion-job.entity';
import { MetadataEntity } from '@backend-common/entities/metadata/metadata.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { ProjectStarEntity } from '@backend-common/entities/project/project-star.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserRole } from '@kleinkram/shared';
import {
    Column,
    Entity,
    JoinColumn,
    ManyToOne,
    OneToMany,
    OneToOne,
} from 'typeorm';
import { ActionTriggerEntity } from '../action/action-trigger.entity';

@Entity({ name: 'user' })
export class UserEntity extends BaseEntity {
    /**
     * The name of the user. This is the name that will be displayed in the UI.
     * The name gets automatically extracted from the oauth provider.
     *
     * @example 'John Doe'
     */
    @Column()
    name!: string;

    /**
     * The email of the user. This is the email that will be displayed in the UI.
     * The email gets automatically extracted from the oauth provider.
     *
     * @example 'john.doe@example.com'
     *
     * The email is unique and cannot be changed.
     *
     */
    @Column({ unique: true, select: false, update: false })
    email?: string;

    /**
     * The role of the user. The role determines what the user can do in the application.
     *
     * @example 'USER'
     *
     * @see UserRole
     *
     */
    @Column({
        select: true,
        type: 'enum',
        enum: UserRole,
        default: UserRole.USER,
    })
    role?: UserRole;

    /**
     * A hidden user is not returned in any search queries.
     * Hidden users may still be accessed by their UUID (e.g., when
     * listing group memberships).
     *
     */
    @Column({
        select: false,
        default: false,
    })
    hidden?: boolean;

    /**
     * The avatar url of the user. This is the url of the avatar that will be displayed in the UI.
     * The avatar url gets automatically extracted from the oauth provider.
     *
     * @example 'https://example.com/avatar.jpg'
     */
    @Column({ nullable: true })
    avatarUrl?: string;

    /**
     * When an admin last signed the user out everywhere (or changed the
     * email). CLI logins approved at or before this time get no session.
     */
    @Column({ type: 'timestamptz', nullable: true, select: false })
    sessionsRevokedAt?: Date | null;

    /**
     * Set while an admin has disabled the user: no credential of the user
     * resolves, and nothing runs as them. Selected by default, so every
     * check that loads the user sees it.
     */
    @Column({ type: 'timestamptz', nullable: true })
    disabledAt?: Date | null;

    /** The admin who disabled the user. */
    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'disabledByUuid' })
    disabledBy?: UserEntity | null;

    @Column({ type: 'uuid', nullable: true, select: false })
    disabledByUuid?: string | null;

    /** Why the admin disabled the user, as they typed it. */
    @Column({ type: 'varchar', length: 500, nullable: true, select: false })
    disabledReason?: string | null;

    @OneToOne(() => AccountEntity, (account: AccountEntity) => account.user)
    @JoinColumn({ name: 'account_uuid' })
    account?: AccountEntity;

    @OneToMany(
        () => GroupMembershipEntity,
        (membership: GroupMembershipEntity) => membership.user,
        {
            cascade: ['insert'],
        },
    )
    memberships?: GroupMembershipEntity[];

    @OneToMany(() => ProjectEntity, (project: ProjectEntity) => project.creator)
    projects?: ProjectEntity[];

    @OneToMany(() => ProjectStarEntity, (star: ProjectStarEntity) => star.user)
    starredProjects?: ProjectStarEntity[];

    @OneToMany(() => MissionEntity, (mission: MissionEntity) => mission.creator)
    missions?: MissionEntity[];

    @OneToMany(() => FileEntity, (file: FileEntity) => file.creator)
    files?: FileEntity[];

    @OneToMany(
        () => IngestionJobEntity,
        (queue: IngestionJobEntity) => queue.creator,
    )
    queues?: IngestionJobEntity[];

    @OneToMany(() => ActionEntity, (action: ActionEntity) => action.mission)
    submittedActions?: ActionEntity[];

    @OneToMany(
        () => ActionTemplateEntity,
        (actionTemplate: ActionTemplateEntity) => actionTemplate.creator,
    )
    templates?: ActionTemplateEntity[];

    @OneToMany(
        () => MetadataEntity,
        (metadata: MetadataEntity) => metadata.creator,
    )
    metadata?: MetadataEntity[];

    @OneToMany(() => ApiKeyEntity, (apikey: ApiKeyEntity) => apikey.user)

    // eslint-disable-next-line @typescript-eslint/naming-convention
    api_keys?: ApiKeyEntity[];

    @OneToMany(
        () => CategoryEntity,
        (category: CategoryEntity) => category.creator,
    )
    categories?: CategoryEntity[];

    @OneToMany(
        () => ActionTriggerEntity,
        (actionTrigger: ActionTriggerEntity) => actionTrigger.creator,
    )
    triggers?: ActionTriggerEntity[];
}
