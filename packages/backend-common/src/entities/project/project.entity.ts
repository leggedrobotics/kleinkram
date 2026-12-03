import { ActionTriggerEntity } from '@backend-common/entities/action/action-trigger.entity';
import { ProjectAccessEntity } from '@backend-common/entities/auth/project-access.entity';
import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { CategoryEntity } from '@backend-common/entities/category/category.entity';
import { MetadataTypeEntity } from '@backend-common/entities/metadata/metadata-type.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { ProjectStarEntity } from '@backend-common/entities/project/project-star.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

@Index('unique_project_name_active', ['name'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
@Entity({ name: 'project' })
export class ProjectEntity extends BaseEntity {
    /**
     * The name of the project. This is the name that will be displayed in the UI.
     * The name must be unique among active (non-deleted) projects.
     */
    @Column()
    name!: string;

    @OneToMany(() => MissionEntity, (mission: MissionEntity) => mission.project)
    missions?: MissionEntity[];
    readonly missionCount?: number;

    @OneToMany(
        () => ProjectAccessEntity,
        (projectAccess: ProjectAccessEntity) => projectAccess.project,
        {
            cascade: true,
        },
    )

    // eslint-disable-next-line @typescript-eslint/naming-convention
    project_accesses?: ProjectAccessEntity[];

    @Column()
    description!: string;

    @ManyToOne(() => UserEntity, (user: UserEntity) => user.projects, {
        nullable: false,
    })
    creator?: UserEntity;

    /**
     * The metadata fields of this project. Every field belongs to exactly one
     * project; `required` marks the ones every mission must set.
     */
    @OneToMany(
        () => MetadataTypeEntity,
        (metadataType: MetadataTypeEntity) => metadataType.project,
    )
    metadataTypes?: MetadataTypeEntity[];

    @OneToMany(
        () => CategoryEntity,
        (category: CategoryEntity) => category.project,
    )
    categories?: CategoryEntity[];

    @Column({ default: false })
    autoConvert?: boolean;

    /**
     * Whether the Preview tab of the project's missions shows its files in an
     * embedded Foxglove viewer. Signed Foxglove links are not affected.
     */
    @Column({ default: true })
    foxglovePreviewEnabled!: boolean;

    /**
     * Whether files that ingestion finds corrupted get the MCAP recovery
     * action. Kept in sync with the project's `CORRUPTED_FILE` trigger.
     */
    @Column({ default: true })
    autoRecoverMcap?: boolean;

    @OneToMany(
        () => ActionTriggerEntity,
        (trigger: ActionTriggerEntity) => trigger.project,
    )
    triggers?: ActionTriggerEntity[];

    @OneToMany(
        () => ProjectStarEntity,
        (star: ProjectStarEntity) => star.project,
    )
    stars?: ProjectStarEntity[];
}
