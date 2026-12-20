import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AuditCredentialKind, FileEventType } from '@kleinkram/shared';
import {
    BeforeInsert,
    Column,
    CreateDateColumn,
    Entity,
    Index,
    ManyToOne,
} from 'typeorm';

@Entity({ name: 'file_event' })
// the audit log of a file, newest first, and the repeated uses of a download
// link are both read by file and time
@Index(['file', 'createdAt'])
export class FileEventEntity {
    @Column({ primary: true, generated: 'uuid' })
    uuid!: string;

    @CreateDateColumn({
        type: 'timestamptz',
        default: () => 'CURRENT_TIMESTAMP',
    })
    @Index()
    createdAt!: Date;

    @Column({
        type: 'enum',
        enum: FileEventType,
    })
    type!: FileEventType;

    /**
     * JSON payload for specific details.
     * e.g. { oldName: "foo.bag", newName: "bar.bag" } or { error: "Corrupted header" }
     */
    @Column({ type: 'jsonb', default: {} })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    details!: Record<string, any>;

    /** The filename when the event was written. */
    @Column()
    filenameSnapshot!: string;

    /**
     * The name of the mission the file was in, so the event still names it
     * after the mission is deleted.
     */
    @Column({ type: 'varchar', nullable: true })
    missionName!: string | null;

    /**
     * The template name of the action run that caused the event, so the event
     * still names it after the run is deleted.
     */
    @Column({ type: 'varchar', nullable: true })
    actionName!: string | null;

    /*
     * Every reference is SET NULL: the audit log outlives the user, file,
     * mission and action run it names.
     */

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    actor?: UserEntity;

    @ManyToOne(() => FileEntity, { nullable: true, onDelete: 'SET NULL' })
    file?: FileEntity;

    /** The mission the event happened in; the file may have moved since. */
    @ManyToOne(() => MissionEntity, { nullable: true, onDelete: 'SET NULL' })
    @Index()
    mission?: MissionEntity;

    @Index()
    @ManyToOne(() => ActionEntity, { nullable: true, onDelete: 'SET NULL' })
    action?: ActionEntity;

    /** What the request that caused the event authenticated with. */
    @Column({
        type: 'enum',
        enum: AuditCredentialKind,
        enumName: 'audit_credential_kind',
        nullable: true,
    })
    credentialKind?: AuditCredentialKind | null;

    /** The personal API key the request authenticated with. */
    @ManyToOne(() => ApiKeyEntity, { nullable: true, onDelete: 'SET NULL' })
    @Index()
    apiKey?: ApiKeyEntity | null;

    @Column({ type: 'uuid', nullable: true })
    apiKeyUuid?: string | null;

    /** The name of {@link apiKey} when the event was written; kept when the key is deleted. */
    @Column({ type: 'varchar', length: 100, nullable: true })
    apiKeyName?: string | null;

    /**
     * The client address of the HTTP request that caused the event, as
     * reported by a trusted proxy. Null for events of the worker and of
     * background jobs.
     */
    @Column({ type: 'varchar', length: 64, nullable: true })
    ipAddress!: string | null;

    /** The `User-Agent` of that request, cut to 512 characters. */
    @Column({ type: 'varchar', length: 512, nullable: true })
    userAgent!: string | null;

    /**
     * Takes the names from the relations the writer loaded. An action run
     * passed without its template gets its name when the run is deleted.
     */
    @BeforeInsert()
    snapshotNames(): void {
        this.missionName ??= this.mission?.name ?? null;
        this.actionName ??= this.action?.template?.name ?? null;
    }
}
