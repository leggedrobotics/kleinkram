import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { LichtblickLayoutEntity } from '@backend-common/entities/lichtblick/lichtblick-layout.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Entity, Index, ManyToOne } from 'typeorm';

/**
 * A star a user put on a shared Lichtblick layout. Only that user sees it.
 * Removed for good when the user takes the star off.
 */
@Index('unique_lichtblick_layout_favorite_per_user', ['user', 'layout'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
@Entity({ name: 'lichtblick_layout_favorite' })
export class LichtblickLayoutFavoriteEntity extends BaseEntity {
    @ManyToOne(() => UserEntity, { nullable: false, onDelete: 'CASCADE' })
    user?: UserEntity;

    @ManyToOne(() => LichtblickLayoutEntity, {
        nullable: false,
        onDelete: 'CASCADE',
    })
    layout?: LichtblickLayoutEntity;
}
