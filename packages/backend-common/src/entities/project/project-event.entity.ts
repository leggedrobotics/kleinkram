import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { ProjectEntity } from '@backend-common/entities/project/project.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AuditCredentialKind, ProjectEventType } from '@kleinkram/shared';
import { Column, CreateDateColumn, Entity, Index, ManyToOne } from 'typeorm';

/**
 * A change to a project, one of its missions or their metadata. Every
 * reference is `SET NULL` and comes with a name snapshot, so the history
 * stays readable after the project or mission is gone.
 */
@Entity({ name: 'project_event' })
@Index(['project', 'createdAt'])
@Index(['mission', 'createdAt'])
export class ProjectEventEntity {
    @Column({ primary: true, generated: 'uuid' })
    uuid!: string;

    @CreateDateColumn({
        type: 'timestamptz',
        default: () => 'CURRENT_TIMESTAMP',
    })
    @Index()
    createdAt!: Date;

    @Column({ type: 'enum', enum: ProjectEventType })
    type!: ProjectEventType;

    /**
     * What changed, e.g. `{ name: { before: 'run 1', after: 'run 2' } }`;
     * only the fields that changed. Long text such as a README is recorded
     * by its length and hash, not as text.
     */
    @Column({ type: 'jsonb', default: {} })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    details!: Record<string, any>;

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

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    @Index()
    actor?: UserEntity | null;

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

    /** For a moved mission, the project it was moved to. */
    @ManyToOne(() => ProjectEntity, { nullable: true, onDelete: 'SET NULL' })
    project?: ProjectEntity | null;

    @Column()
    projectName!: string;

    /** Null for events about the project itself. */
    @ManyToOne(() => MissionEntity, { nullable: true, onDelete: 'SET NULL' })
    mission?: MissionEntity | null;

    @Column({ type: 'varchar', nullable: true })
    missionName!: string | null;

    /** For a moved mission, the project it was moved from. */
    @ManyToOne(() => ProjectEntity, { nullable: true, onDelete: 'SET NULL' })
    @Index()
    previousProject?: ProjectEntity | null;
}
