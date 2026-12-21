import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { Column, Entity, Index, ManyToOne } from 'typeorm';
import { AccessGroupEntity } from './access-group.entity';

import { AccessGroupRights } from '@kleinkram/shared';

@Index('no_duplicated_access_groups_per_project', ['accessGroup', 'project'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
@Entity({ name: 'project_access' })
export class ProjectAccessEntity extends BaseEntity {
    @Column({ type: 'enum', enum: AccessGroupRights })
    rights!: AccessGroupRights;

    @ManyToOne(() => AccessGroupEntity, (group) => group.project_accesses, {
        nullable: false,
        // grants are removed only by `deleteAccessGroup`, which keeps a group
        // with delete rights on every project
        onDelete: 'RESTRICT',
    })
    accessGroup?: AccessGroupEntity;

    @Index()
    @ManyToOne(() => ProjectEntity, (project) => project.project_accesses, {
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
        nullable: false,
    })
    project?: ProjectEntity;

    /**
     * When the access group's access to this project ends. `null` keeps it
     * until it is removed.
     *
     * This is the end of the grant, separate from the end of a membership
     * (`GroupMembershipEntity.expirationDate`): a member loses access at the
     * earlier of the two. Expired grants stay in the table, the permission
     * view ignores them.
     */
    @Column({ type: 'timestamp', nullable: true, default: null })
    expirationDate?: Date | null;
}
