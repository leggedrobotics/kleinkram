import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Column, Entity, Index, ManyToOne } from 'typeorm';
import { AccessGroupEntity } from './access-group.entity';

@Index('no_duplicated_user_in_access_group', ['accessGroup', 'user'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
// The unique index starts with the group, so it does not serve lookups of a
// user's memberships, which every permission check does.
@Index('IDX_group_membership_user', ['user'])
@Entity({ name: 'group_membership' })
export class GroupMembershipEntity extends BaseEntity {
    @ManyToOne(
        () => AccessGroupEntity,
        (group: AccessGroupEntity) => group.project_accesses,
        { onDelete: 'CASCADE' },
    )
    accessGroup?: AccessGroupEntity;

    @ManyToOne(() => UserEntity, (user) => user.memberships, {
        onDelete: 'CASCADE',
    })
    user?: UserEntity;

    /**
     * The expiration date of the group membership.
     *
     * If the expiration data is set, the user will be treated as if
     * they were not part of the group after the expiration date.
     *
     * If the expiration date is not set, the user will be treated as
     * part of the group indefinitely.
     *
     */
    @Column({ nullable: true, default: null })
    expirationDate?: Date;

    /**
     * If the user is a group admin, they can manage the group.
     * Group admins can add and remove users from the group.
     *
     */
    @Column({ default: false })
    canEditGroup!: boolean;
}
