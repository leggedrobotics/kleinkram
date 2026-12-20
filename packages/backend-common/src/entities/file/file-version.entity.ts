import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { TopicEntity } from '@backend-common/entities/topic/topic.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import {
    FileOrigin,
    FileState,
    FileType,
    VERSION_RETENTION_DAYS,
} from '@kleinkram/shared';
import {
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    OneToMany,
} from 'typeorm';
import { FileEntity } from './file.entity';

@Index('unique_file_version_number', ['fileUuid', 'versionNumber'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
// The global file list is sorted by recording start.
@Index('IDX_file_version_recording_start', ['recordingStartDate'], {
    where: '"deletedAt" IS NULL',
})
@Index('file_version_copy_source', ['copySourceVersionUuid'], {
    where: '"copySourceVersionUuid" IS NOT NULL',
})
/**
 * The content of a file at one point in time: the stored object and what was
 * read from it. The uuid is the name of the object in the storage.
 *
 * The first version of a file has the uuid of the file itself, every later
 * one has its own.
 */
@Entity({ name: 'file_version_entity' })
export class FileVersionEntity extends BaseEntity {
    @ManyToOne(() => FileEntity, (file: FileEntity) => file.versions, {
        nullable: false,
        onDelete: 'CASCADE',
    })
    @JoinColumn({ name: 'fileUuid' })
    file!: FileEntity;

    @Index()
    @Column({ type: 'uuid' })
    fileUuid!: string;

    @Column({ default: 1 })
    versionNumber!: number;

    /**
     * Deprecated, kept for older clients: {@link recordingStartDate} where it
     * is known, the upload time otherwise. Sort and filter by
     * {@link recordingStartDate} / {@link recordingEndDate} or `createdAt`.
     */
    @Column({ type: 'timestamptz' })
    date!: Date;

    /**
     * Timestamp of the first message in the recording.
     * `null` while unknown (not yet extracted, or not a recording at all).
     */
    @Column({ type: 'timestamptz', nullable: true })
    recordingStartDate?: Date | null;

    /**
     * Timestamp of the last message in the recording. Together with
     * {@link recordingStartDate} this gives the wall-clock length of the
     * recording.
     */
    @Column({ type: 'timestamptz', nullable: true })
    recordingEndDate?: Date | null;

    /**
     * Length of the recording in seconds, from the raw message timestamps.
     * Also known for recordings in simulation time, whose timestamps are no
     * dates and leave {@link recordingStartDate} empty.
     */
    @Column({ type: 'double precision', nullable: true })
    recordingDurationSeconds?: number | null;

    /**
     * When the recording window of this file was last looked for, whether or
     * not one was found. It is what lets the backfill rotate through its
     * backlog instead of retrying the same unreadable files forever.
     */
    @Column({ type: 'timestamptz', nullable: true })
    recordingTimesCheckedAt?: Date | null;

    /**
     * Version of the per-topic statistics (first and last seen, chunk count,
     * coverage, frequency) the topics of this file version were computed
     * with. 0 means never. The topic stats backfill recomputes everything
     * below the current version, see `TOPIC_STATS_VERSION`. A file whose index
     * could not be read still gets the version, with the statistics left null.
     */
    @Column({ type: 'int', default: 0 })
    topicStatsVersion!: number;

    /**
     * Version of the MCAP attachment index stored for this file version, see
     * `ATTACHMENT_INDEX_VERSION`. 0 means not indexed yet; the backfill reads
     * every MCAP below the current version until its summary could be read.
     */
    @Column({ type: 'int', default: 0 })
    attachmentIndexVersion!: number;

    /**
     * Failed attempts of the attachment index backfill to read the summary of
     * this file version. The backfill gives up on a file after
     * `MAX_ATTACHMENT_INDEX_FAILURES`.
     */
    @Column({ type: 'smallint', default: 0 })
    attachmentIndexFailures!: number;

    /**
     * Attachments the file holds that are not listed: the statistics record
     * counts more than the attachment index has, or an index entry does not
     * lead to its record. Null when none are missing.
     */
    @Column({ type: 'int', nullable: true })
    unindexedAttachmentCount?: number | null;

    @Column({
        type: 'bigint',
        transformer: {
            to: (value: number) => value,
            from: (value: string) => Number.parseInt(value, 10),
        },
    })
    size!: number;

    @Column({ type: 'enum', enum: FileType })
    type!: FileType;

    @Column({ type: 'enum', enum: FileState, default: FileState.OK })
    state!: FileState;

    /** Diagnostic message when the state is not OK. */
    @Column({ type: 'text', nullable: true })
    stateComment?: string | null;

    @Column({ nullable: true })
    hash?: string;

    @Column({ type: 'enum', enum: FileOrigin, nullable: true })
    origin?: FileOrigin;

    /** The user who uploaded or restored this version. */
    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    author?: UserEntity | null;

    /** Uploaded by an action: such versions start no further actions. */
    @Column({ default: false })
    uploadedByAction!: boolean;

    /**
     * Since when the version is not the current one anymore, or since when a
     * version that never became current is known to be unusable. It is
     * deleted `VERSION_RETENTION_DAYS` later, unless it is kept forever.
     */
    @Column({ type: 'timestamptz', nullable: true })
    inactiveSince?: Date | null;

    /** Excluded from the automatic deletion of versions. */
    @Column({ default: false })
    keepForever!: boolean;

    /** When the stored object may be removed. Set by every deletion. */
    @Column({ type: 'timestamptz', nullable: true })
    purgeAfter?: Date | null;

    /** When the stored object was removed. */
    @Column({ type: 'timestamptz', nullable: true })
    purgedAt?: Date | null;

    /**
     * The version a pending copy gets its data from, `null` for everything
     * else. Set when the copy is accepted and cleared by the update that ends
     * it. The object of the source is not removed before that.
     */
    @Column({ type: 'uuid', nullable: true })
    copySourceVersionUuid?: string | null;

    /** How often the sweep queued this copy again because its job was lost. */
    @Column({ type: 'int', default: 0 })
    copyRequeues!: number;

    @OneToMany(() => TopicEntity, (topic: TopicEntity) => topic.fileVersion)
    topics?: TopicEntity[];

    /** When the version is deleted, null if that is not going to happen. */
    get expiresAt(): Date | null {
        if (this.keepForever || !this.inactiveSince) return null;
        const expiry = new Date(this.inactiveSince);
        expiry.setDate(expiry.getDate() + VERSION_RETENTION_DAYS);
        return expiry;
    }
}
