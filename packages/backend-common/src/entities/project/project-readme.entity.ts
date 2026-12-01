import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

/**
 * One version of the README of a project, in Markdown. The README of a
 * project is its newest version; a project without one has no rows.
 *
 * Saving always adds a row. The unique index decides between two people who
 * edit at the same time: both try to add the same version and one fails.
 *
 * The text lives here rather than on the project so that listing projects
 * never loads it.
 */
@Index('unique_project_readme_version', ['project', 'version'], {
    unique: true,
})
@Entity({ name: 'project_readme' })
export class ProjectReadmeEntity extends BaseEntity {
    @ManyToOne(() => ProjectEntity, { nullable: false, onDelete: 'CASCADE' })
    project?: ProjectEntity;

    /**
     * Starts at 1 and goes up with every save, also after the README was
     * deleted: a number never stands for two different texts.
     */
    @Column()
    version!: number;

    @Column({ type: 'text' })
    content!: string;

    /** The user who saved this version. */
    @ManyToOne(() => UserEntity, { nullable: false })
    author?: UserEntity;
}
