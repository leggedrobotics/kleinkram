import { AccessGroupEntity } from '@backend-common/entities/auth/access-group.entity';
import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AccessGroupRights, TemplateVisibility } from '@kleinkram/shared';
import {
    Check,
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    OneToMany,
} from 'typeorm';
import { ActionEntity } from './action.entity';

@Index('unique_versioned_action_name', ['name', 'version'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
@Check(
    'CHK_action_template_single_owner',
    '"ownerGroupUuid" IS NULL OR "ownerProjectUuid" IS NULL',
)
@Entity({ name: 'action_template' })
export class ActionTemplateEntity extends BaseEntity {
    @Column()

    // eslint-disable-next-line @typescript-eslint/naming-convention
    image_name!: string;

    @Column()
    name!: string;

    @Column({ default: '' })
    description!: string;

    @ManyToOne(() => UserEntity, (user) => user.templates)
    creator!: UserEntity;

    /*
     * The owner decides who maintains the template (saves versions, changes
     * the owner or visibility, deletes it) and, with `visibility`, who sees
     * and runs it. It is either an access group or a project, never both. A
     * personal template is owned by its creator's primary group. Every
     * version of a template name carries the same owner and visibility.
     *
     * Without an owner (system templates, or after the owning group was
     * deleted) only admins maintain the template.
     */
    @ManyToOne(() => AccessGroupEntity, {
        nullable: true,
        onDelete: 'SET NULL',
    })
    @JoinColumn({ name: 'ownerGroupUuid' })
    ownerGroup?: AccessGroupEntity | null;

    @Index('IDX_action_template_owner_group')
    @Column({ type: 'uuid', nullable: true })
    ownerGroupUuid!: string | null;

    @ManyToOne(() => ProjectEntity, {
        nullable: true,
        onDelete: 'SET NULL',
    })
    @JoinColumn({ name: 'ownerProjectUuid' })
    ownerProject?: ProjectEntity | null;

    @Index('IDX_action_template_owner_project')
    @Column({ type: 'uuid', nullable: true })
    ownerProjectUuid!: string | null;

    /*
     * The column default keeps rows written without a visibility (seeds,
     * migrations) visible to everyone; templates created through the API
     * default to `OWNER`.
     */
    @Column({
        type: 'enum',
        enum: TemplateVisibility,
        default: TemplateVisibility.EVERYONE,
    })
    visibility!: TemplateVisibility;

    @Column({ nullable: true })
    command?: string;

    @OneToMany(() => ActionEntity, (action) => action.template)
    actions?: ActionEntity[];

    @Column({ default: 1 })
    version!: number;

    @Column({ default: false })
    isArchived!: boolean;

    /**
     * True for templates the platform owns rather than a user.
     *
     * The `script-runner` template is infrastructure: every `run-script`
     * execution points at it, so letting one person edit or delete it would
     * break the feature for the whole deployment. System templates are seeded
     * by migration and rejected by the update and delete paths.
     */
    @Column({ default: false })
    isSystem!: boolean;

    @Column({ type: 'float' })
    cpuCores!: number;

    @Column({ type: 'float' })
    cpuMemory!: number;

    @Column({ type: 'float' })
    gpuMemory!: number;

    @Column({ type: 'float' })
    maxRuntime!: number; // in hours

    @Column({ nullable: true })
    entrypoint?: string;

    @Column({ type: 'enum', enum: AccessGroupRights })
    accessRights!: AccessGroupRights;

    // Add this (not a column, just for runtime data)
    executionCount?: number;
}
