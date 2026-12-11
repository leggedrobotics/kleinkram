import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AuditCredentialKind, SystemEventType } from '@kleinkram/shared';
import { Column, CreateDateColumn, Entity, Index, ManyToOne } from 'typeorm';

/** Instance-wide changes by admins: settings, maintenance jobs and user email changes. */
@Entity({ name: 'system_event' })
export class SystemEventEntity {
    @Column({ primary: true, generated: 'uuid' })
    uuid!: string;

    @CreateDateColumn({
        type: 'timestamptz',
        default: () => 'CURRENT_TIMESTAMP',
    })
    @Index()
    createdAt!: Date;

    @Column({ type: 'enum', enum: SystemEventType })
    type!: SystemEventType;

    /** e.g. `{ key: 'foxglovePreviewEnabled', from: true, to: false }`, `{ job: 'RECALCULATE_HASHES' }` or `{ userUuid, userName, from, to }` */
    @Column({ type: 'jsonb', default: {} })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    details!: Record<string, any>;

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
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
}
