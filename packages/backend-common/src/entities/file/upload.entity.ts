import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@backend-common/entities/file/file-version.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

/**
 * One attempt to upload the content of a file.
 *
 * The uuid is the only storage key the uploader gets credentials for, and it
 * is not the key the file is served from: confirming the upload moves the
 * object there. Storage credentials cannot be revoked, so this is what keeps
 * them from changing the content later. A retry is a new attempt with a new
 * key, out of reach of the credentials of the one before.
 */
@Index(['file', 'createdAt'])
@Index(['version', 'createdAt'])
@Entity({ name: 'upload' })
export class UploadEntity extends BaseEntity {
    /** Null once the file row is gone; the object may still be there. */
    @ManyToOne(() => FileEntity, { nullable: true, onDelete: 'SET NULL' })
    file?: FileEntity | null;

    /** The version the attempt uploads the content of. */
    @ManyToOne(() => FileVersionEntity, {
        nullable: true,
        onDelete: 'SET NULL',
    })
    version?: FileVersionEntity | null;

    /**
     * When the object was found under the key of this attempt, just before it
     * was moved. Only with this set can an object that is already at the final
     * key be the one of this attempt.
     */
    @Column({ type: 'timestamp', nullable: true })
    sealStartedAt?: Date | null;

    /** When the object was moved to the key the file is served from. */
    @Column({ type: 'timestamp', nullable: true })
    sealedAt?: Date | null;
}
