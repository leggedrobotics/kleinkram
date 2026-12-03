import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { MetadataEntity } from '@backend-common/entities/metadata/metadata.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { DataType } from '@kleinkram/shared';
import { Column, Entity, Index, ManyToOne, OneToMany } from 'typeorm';

/**
 * A metadata field of one project (#853). Names are unique per project,
 * ignoring case, so the same name can have another datatype in another
 * project (#1395).
 *
 * The unique index is on `lower(name)`, which TypeORM can't express; the
 * migration creates it and `synchronize: false` keeps TypeORM from dropping
 * it. Databases built by `synchronize` (DEV, tests) get it from
 * `MetadataService.onModuleInit`.
 */
@Index('IDX_metadata_type_project_lower_name', { synchronize: false })
@Entity({ name: 'metadata_type' })
export class MetadataTypeEntity extends BaseEntity {
    @Column()
    name!: string;

    @Column({ nullable: true })
    description?: string;

    @Column({ type: 'enum', enum: DataType })
    datatype!: DataType;

    /** Every mission of the project must set this field. */
    @Column({ default: false })
    required!: boolean;

    @ManyToOne(
        () => ProjectEntity,
        (project: ProjectEntity) => project.metadataTypes,
        { nullable: false, onDelete: 'CASCADE' },
    )
    project?: ProjectEntity;

    @OneToMany(
        () => MetadataEntity,
        (metadata: MetadataEntity) => metadata.metadataType,
    )
    metadata?: MetadataEntity[];
}
