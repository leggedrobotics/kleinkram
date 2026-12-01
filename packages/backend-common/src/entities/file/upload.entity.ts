import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { Column, Entity, ManyToOne } from 'typeorm';

/**
 * One attempt to upload the content of a file.
 *
 * The uuid is the only storage key the uploader gets credentials for, and it
 * is not the key the file is served from: confirming the upload moves the
 * object there. Storage credentials cannot be revoked, so this is what keeps
 * them from changing the content later. A retry is a new attempt with a new
 * key, out of reach of the credentials of the one before.
 */
@Entity({ name: 'upload' })
export class UploadEntity extends BaseEntity {
    /** Null once the file row is gone; the object may still be there. */
    @ManyToOne(() => FileEntity, { nullable: true, onDelete: 'SET NULL' })
    file?: FileEntity | null;

    /** When the object was moved to the key the file is served from. */
    @Column({ type: 'timestamp', nullable: true })
    sealedAt?: Date | null;
}
