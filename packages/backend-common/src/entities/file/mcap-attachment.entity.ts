import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { FileVersionEntity } from '@backend-common/entities/file/file-version.entity';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

/** Reads Postgres `bigint` (returned as a string) back as a `bigint`. */
const BIGINT = {
    to: (value: bigint | null | undefined): string | null | undefined =>
        value === null || value === undefined ? value : value.toString(),
    from: (value: string | null): bigint | null =>
        value === null ? null : BigInt(value),
};

/**
 * A file embedded in an MCAP recording, as the summary section of the
 * recording indexes it.
 *
 * Offsets point into the bytes of one stored object, so attachments hang off
 * {@link FileVersionEntity} rather than off the logical file. Neither the name
 * nor the times identify an attachment: MCAP allows duplicates of both, so the
 * position in the file does.
 */
@Entity({ name: 'mcap_attachment' })
// one file's attachments in file order: the listing, and the cascade of a
// version delete
@Index(['fileVersionUuid', 'ordinal'], { unique: true })
export class McapAttachmentEntity extends BaseEntity {
    @ManyToOne(() => FileVersionEntity, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'fileVersionUuid' })
    fileVersion?: FileVersionEntity;

    @Column({ type: 'uuid' })
    fileVersionUuid!: string;

    /** Position among the version's attachments, in file order from 0. */
    @Column({ type: 'int' })
    ordinal!: number;

    /** As written, often a path such as `calibration/cam0.yaml`; may be empty. */
    @Column({ type: 'text' })
    name!: string;

    @Column({ type: 'text', default: '' })
    mediaType!: string;

    /** Where the attachment record starts: its opcode byte. */
    @Column({ type: 'bigint', transformer: BIGINT })
    recordOffset!: bigint;

    /** Length of the whole record, opcode to CRC. */
    @Column({ type: 'bigint', transformer: BIGINT })
    recordLength!: bigint;

    /** Where the attachment's own bytes start. */
    @Column({ type: 'bigint', transformer: BIGINT })
    dataOffset!: bigint;

    @Column({ type: 'bigint', transformer: BIGINT })
    dataSize!: bigint;

    /**
     * Nanoseconds since an epoch the recording chose, usually the Unix epoch.
     * Null when it does not fit a signed 64-bit integer.
     */
    @Column({ type: 'bigint', nullable: true, transformer: BIGINT })
    logTime!: bigint | null;

    /** Like {@link logTime}; null also when the writer did not know it (0). */
    @Column({ type: 'bigint', nullable: true, transformer: BIGINT })
    createTime!: bigint | null;
}
