import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

/**
 * A Lichtblick layout shared with a project. Lichtblick creates and changes
 * these through its remote layout API ("Share with team…", "Save changes");
 * every user who can read a mission of the project sees them.
 *
 * Deleted layouts are removed for good, so the uniqueness constraint below
 * only has to consider live rows.
 */
@Index('unique_lichtblick_layout_per_project', ['project', 'layoutId'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
@Entity({ name: 'lichtblick_layout' })
export class LichtblickLayoutEntity extends BaseEntity {
    /** The id Lichtblick gave the layout in the browser it was shared from. */
    @Column({ type: 'uuid' })
    layoutId!: string;

    @Column({ type: 'varchar', length: 255 })
    name!: string;

    /** Lichtblick's layout data, stored as Lichtblick sends it. */
    @Column({ type: 'jsonb' })
    data!: Record<string, unknown>;

    @ManyToOne(() => ProjectEntity, {
        nullable: false,
        onDelete: 'CASCADE',
    })
    project?: ProjectEntity;

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    creator?: UserEntity | null;
}
