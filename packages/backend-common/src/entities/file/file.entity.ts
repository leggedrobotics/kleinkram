import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { CategoryEntity } from '@backend-common/entities/category/category.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { FileOrigin, FileState, FileType } from '@kleinkram/shared';
import * as crypto from 'node:crypto';
import {
    BeforeInsert,
    Column,
    Entity,
    Index,
    JoinColumn,
    JoinTable,
    ManyToMany,
    ManyToOne,
    OneToMany,
} from 'typeorm';
import { FileVersionEntity } from './file-version.entity';

// Lookup by mission (file list, file count and size in the mission list).
// Named like TypeORM's generated name, which the index had before migration
// 1767946605375 dropped it.
@Index('IDX_cff24fb6f37558b50778134d28', ['mission'])
@Index('unique_file_name_per_mission', ['filename', 'mission'], {
    where: '"deletedAt" IS NULL',
    unique: true,
})
// Latest file of a mission, for the recent projects
// (`backend/src/services/recent-projects.ts`).
@Index('IDX_file_entity_active_mission_updated', ['mission', 'updatedAt'], {
    where: '"deletedAt" IS NULL',
})
// Files newest first, for the same.
@Index('IDX_file_entity_active_updated', ['updatedAt', 'mission'], {
    where: '"deletedAt" IS NULL',
})
@Entity()
export class FileEntity extends BaseEntity {
    /**
     * The mission the file belongs to.
     */
    @ManyToOne(() => MissionEntity, (mission: MissionEntity) => mission.files, {
        nullable: false,
        onDelete: 'CASCADE',
    })
    mission?: MissionEntity;

    @Column()
    filename!: string;

    /**
     * The user who created the file entry.
     */
    @ManyToOne(() => UserEntity, (user: UserEntity) => user.files, {
        nullable: false,
    })
    creator?: UserEntity;

    /**
     * The version the file currently resolves to: what it is listed,
     * previewed and downloaded as. A version that is still being uploaded is
     * not active; it takes over once its upload is confirmed.
     *
     * The constraint is deferred because the two rows point at each other, see
     * `insertFile`.
     */
    @ManyToOne(() => FileVersionEntity, {
        nullable: true,
        // the current version of a file can never be removed from under it
        onDelete: 'NO ACTION',
        eager: true,
        deferrable: 'INITIALLY DEFERRED',
    })
    @JoinColumn({ name: 'activeVersionUuid' })
    activeVersion?: FileVersionEntity | null | undefined;

    /**
     * Only `file-version.transitions.ts` writes it: saving a file that was
     * loaded earlier must not undo a version that became current since.
     */
    @Column({ type: 'uuid', nullable: true, update: false })
    activeVersionUuid?: string | null;

    /**
     * All versions belonging to this file.
     */
    @OneToMany(
        () => FileVersionEntity,
        (fileVersion: FileVersionEntity) => fileVersion.file,
    )
    versions?: FileVersionEntity[];

    @ManyToMany(
        () => CategoryEntity,
        (category: CategoryEntity) => category.files,
    )
    @JoinTable()
    categories?: CategoryEntity[];

    /**
     * The parent file this file was derived from.
     * e.g., If this is a .mcap converted from a .bag, the .bag is the parent.
     */
    @Index()
    @ManyToOne(() => FileEntity, (file: FileEntity) => file.derivedFiles, {
        nullable: true,
        onDelete: 'SET NULL',
    })
    parent?: FileEntity;

    /**
     * Files derived from this file.
     */
    @OneToMany(() => FileEntity, (file: FileEntity) => file.parent)
    derivedFiles?: FileEntity[];

    // Columns from before versions existed. The previous release still reads
    // and writes them while a new one is rolled out, a database trigger copies
    // what it writes to the first version. Nothing else uses them; they are
    // dropped one release later.

    @Column({
        type: 'timestamp',
        nullable: true,
        name: 'date',
        select: false,
        update: false,
    })
    legacyDate?: Date | null;

    @Column({
        type: 'timestamp',
        nullable: true,
        name: 'recordingStartDate',
        select: false,
        update: false,
    })
    legacyRecordingStartDate?: Date | null;

    @Column({
        type: 'timestamp',
        nullable: true,
        name: 'recordingEndDate',
        select: false,
        update: false,
    })
    legacyRecordingEndDate?: Date | null;

    @Column({
        type: 'timestamp',
        nullable: true,
        name: 'recordingTimesCheckedAt',
        select: false,
        update: false,
    })
    legacyRecordingTimesCheckedAt?: Date | null;

    @Column({
        type: 'int',
        default: 0,
        name: 'topicStatsVersion',
        select: false,
        update: false,
    })
    legacyTopicStatsVersion?: number;

    @Column({
        type: 'bigint',
        nullable: true,
        name: 'size',
        select: false,
        update: false,
    })
    legacySize?: string | null;

    @Column({
        type: 'enum',
        enum: FileType,
        nullable: true,
        name: 'type',
        select: false,
        update: false,
    })
    legacyType?: FileType | null;

    @Column({
        type: 'enum',
        enum: FileState,
        default: FileState.OK,
        name: 'state',
        select: false,
        update: false,
    })
    legacyState?: FileState;

    @Column({
        type: 'text',
        nullable: true,
        name: 'stateComment',
        select: false,
        update: false,
    })
    legacyStateComment?: string | null;

    @Column({
        type: 'varchar',
        nullable: true,
        name: 'hash',
        select: false,
        update: false,
    })
    legacyHash?: string | null;

    @Column({
        type: 'enum',
        enum: FileOrigin,
        nullable: true,
        name: 'origin',
        select: false,
        update: false,
    })
    legacyOrigin?: FileOrigin | null;

    /**
     * The name of the object in the storage: the uuid of the version it
     * belongs to. The first version of a file shares the uuid of the file, so
     * objects stored before versions existed keep their name.
     */
    get storageUuid(): string {
        return this.activeVersionUuid ?? this.uuid;
    }

    // What the file is at the moment, read from (and, on a file that is being
    // built or processed, written to) its current version. Only
    // `file-version.helpers.ts` persists the version.

    get size(): number | undefined {
        return this.currentVersion.size;
    }

    set size(value: number | undefined) {
        if (value !== undefined) this.ensureActiveVersion().size = value;
    }

    get state(): FileState {
        return this.currentVersion.state;
    }

    set state(value: FileState) {
        this.ensureActiveVersion().state = value;
    }

    get stateComment(): string | null | undefined {
        return this.currentVersion.stateComment;
    }

    set stateComment(value: string | null | undefined) {
        this.ensureActiveVersion().stateComment = value ?? null;
    }

    get type(): FileType {
        return this.currentVersion.type;
    }

    set type(value: FileType) {
        this.ensureActiveVersion().type = value;
    }

    get hash(): string | undefined {
        return this.currentVersion.hash;
    }

    set hash(value: string | undefined) {
        this.ensureActiveVersion().hash = value;
    }

    get date(): Date {
        return this.currentVersion.date;
    }

    set date(value: Date) {
        this.ensureActiveVersion().date = value;
    }

    get origin(): FileOrigin | undefined {
        return this.currentVersion.origin ?? undefined;
    }

    set origin(value: FileOrigin | undefined) {
        this.ensureActiveVersion().origin = value;
    }

    get recordingStartDate(): Date | null | undefined {
        return this.currentVersion.recordingStartDate;
    }

    set recordingStartDate(value: Date | null | undefined) {
        this.ensureActiveVersion().recordingStartDate = value;
    }

    get recordingEndDate(): Date | null | undefined {
        return this.currentVersion.recordingEndDate;
    }

    set recordingEndDate(value: Date | null | undefined) {
        this.ensureActiveVersion().recordingEndDate = value;
    }

    get recordingDurationSeconds(): number | null | undefined {
        return this.currentVersion.recordingDurationSeconds;
    }

    set recordingDurationSeconds(value: number | null | undefined) {
        this.ensureActiveVersion().recordingDurationSeconds = value;
    }

    get recordingTimesCheckedAt(): Date | null | undefined {
        return this.currentVersion.recordingTimesCheckedAt;
    }

    set recordingTimesCheckedAt(value: Date | null | undefined) {
        this.ensureActiveVersion().recordingTimesCheckedAt = value;
    }

    get topicStatsVersion(): number {
        return this.currentVersion.topicStatsVersion;
    }

    set topicStatsVersion(value: number) {
        this.ensureActiveVersion().topicStatsVersion = value;
    }

    get attachmentIndexVersion(): number {
        return this.currentVersion.attachmentIndexVersion;
    }

    set attachmentIndexVersion(value: number) {
        this.ensureActiveVersion().attachmentIndexVersion = value;
    }

    get attachmentIndexFailures(): number {
        return this.currentVersion.attachmentIndexFailures;
    }

    set attachmentIndexFailures(value: number) {
        this.ensureActiveVersion().attachmentIndexFailures = value;
    }

    get unindexedAttachmentCount(): number | null | undefined {
        return this.currentVersion.unindexedAttachmentCount;
    }

    set unindexedAttachmentCount(value: number | null | undefined) {
        this.ensureActiveVersion().unindexedAttachmentCount = value;
    }

    get topics() {
        return this.currentVersion.topics;
    }

    set topics(value) {
        this.ensureActiveVersion().topics = value;
    }

    /**
     * Throws rather than making something up: a file whose version was not
     * loaded, or is gone, must never look like a healthy one.
     */
    private get currentVersion(): FileVersionEntity {
        if (!this.activeVersion) {
            throw new Error(
                `File ${this.uuid} was loaded without its current version`,
            );
        }
        return this.activeVersion;
    }

    @BeforeInsert()
    linkActiveVersion(): void {
        const version = this.activeVersion;
        if (!version) return;
        this.ensureUuid();
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- not set before the first insert
        version.uuid ??= this.uuid;
        version.fileUuid = this.uuid;
        this.activeVersionUuid = version.uuid;
    }

    private ensureUuid(): void {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- not set before the first insert
        this.uuid ??= crypto.randomUUID();
    }

    /** The active version, or a first version for a file that has none. */
    private ensureActiveVersion(): FileVersionEntity {
        if (this.activeVersion) return this.activeVersion;

        this.ensureUuid();
        const version = new FileVersionEntity();
        version.uuid = this.uuid;
        version.fileUuid = this.uuid;
        version.versionNumber = 1;
        version.date = new Date();
        version.size = 0;
        this.activeVersion = version;
        this.activeVersionUuid = version.uuid;
        return version;
    }
}
