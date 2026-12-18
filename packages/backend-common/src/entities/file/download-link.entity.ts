import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@backend-common/entities/file/file-version.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

/**
 * A link that anyone who has it can download one version of a file with, until
 * it expires. The link points at the API rather than at the storage, so every
 * use passes through Kleinkram and is written to the audit log of the file.
 */
@Entity({ name: 'download_link' })
@Index(['fileUuid', 'createdAt'])
export class DownloadLinkEntity extends BaseEntity {
    @ManyToOne(() => FileEntity, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'fileUuid' })
    file?: FileEntity;

    @Column({ type: 'uuid' })
    fileUuid!: string;

    /** The version the link serves, whichever version is active later. */
    @ManyToOne(() => FileVersionEntity, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'versionUuid' })
    version?: FileVersionEntity;

    @Column({ type: 'uuid' })
    versionUuid!: string;

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'createdByUuid' })
    createdBy?: UserEntity | null;

    @Column({ type: 'uuid', nullable: true })
    createdByUuid!: string | null;

    @Column({ type: 'timestamptz' })
    expiresAt!: Date;

    @Column({ type: 'timestamptz', nullable: true })
    revokedAt!: Date | null;

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'revokedByUuid' })
    revokedBy?: UserEntity | null;

    @Column({ type: 'uuid', nullable: true })
    revokedByUuid!: string | null;
}
