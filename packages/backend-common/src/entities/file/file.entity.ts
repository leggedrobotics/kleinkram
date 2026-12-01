import { BaseEntity } from '@backend-common/entities/base-entity.entity';
import { CategoryEntity } from '@backend-common/entities/category/category.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { FileOrigin, FileState, FileType } from '@kleinkram/shared';
import * as crypto from 'node:crypto';
import {
    BeforeInsert,
    BeforeUpdate,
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

@Index('unique_file_name_per_mission', ['filename', 'mission'], {
    where: '"deletedAt" IS NULL',
    unique: true,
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
        onDelete: 'SET NULL',
        cascade: ['update'],
        eager: true,
        deferrable: 'INITIALLY DEFERRED',
    })
    @JoinColumn({ name: 'activeVersionUuid' })
    activeVersion?: FileVersionEntity | null | undefined;

    @Column({ type: 'uuid', nullable: true })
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

    /**
     * The name of the object in the storage: the uuid of the version it
     * belongs to. The first version of a file shares the uuid of the file, so
     * objects stored before versions existed keep their name.
     */
    get storageUuid(): string {
        return this.activeVersionUuid ?? this.uuid;
    }

    // Backwards-compatibility getters & setters proxied to activeVersion
    get size(): number | undefined {
        return this.activeVersion?.size;
    }

    set size(value: number | undefined) {
        if (value !== undefined) this.ensureActiveVersion().size = value;
    }

    get state(): FileState {
        return this.activeVersion?.state ?? FileState.OK;
    }

    set state(value: FileState) {
        this.ensureActiveVersion().state = value;
    }

    get stateComment(): string | null | undefined {
        return this.activeVersion?.stateComment;
    }

    set stateComment(value: string | null | undefined) {
        this.ensureActiveVersion().stateComment = value ?? null;
    }

    get type(): FileType {
        return this.activeVersion?.type ?? FileType.BAG;
    }

    set type(value: FileType) {
        this.ensureActiveVersion().type = value;
    }

    get hash(): string | undefined {
        return this.activeVersion?.hash;
    }

    set hash(value: string | undefined) {
        this.ensureActiveVersion().hash = value;
    }

    get date(): Date {
        return this.activeVersion?.date ?? this.createdAt;
    }

    set date(value: Date) {
        this.ensureActiveVersion().date = value;
    }

    get origin(): FileOrigin | undefined {
        return this.activeVersion?.origin ?? undefined;
    }

    set origin(value: FileOrigin | undefined) {
        this.ensureActiveVersion().origin = value;
    }

    get recordingStartDate(): Date | null | undefined {
        return this.activeVersion?.recordingStartDate;
    }

    set recordingStartDate(value: Date | null | undefined) {
        this.ensureActiveVersion().recordingStartDate = value;
    }

    get recordingEndDate(): Date | null | undefined {
        return this.activeVersion?.recordingEndDate;
    }

    set recordingEndDate(value: Date | null | undefined) {
        this.ensureActiveVersion().recordingEndDate = value;
    }

    get recordingTimesCheckedAt(): Date | null | undefined {
        return this.activeVersion?.recordingTimesCheckedAt;
    }

    set recordingTimesCheckedAt(value: Date | null | undefined) {
        this.ensureActiveVersion().recordingTimesCheckedAt = value;
    }

    get topicStatsVersion(): number {
        return this.activeVersion?.topicStatsVersion ?? 0;
    }

    set topicStatsVersion(value: number) {
        this.ensureActiveVersion().topicStatsVersion = value;
    }

    get topics() {
        return this.activeVersion?.topics;
    }

    set topics(value) {
        this.ensureActiveVersion().topics = value;
    }

    @BeforeInsert()
    @BeforeUpdate()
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
