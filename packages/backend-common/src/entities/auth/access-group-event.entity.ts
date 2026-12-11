import { AccessGroupEntity } from '@backend-common/entities/auth/access-group.entity';
import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AccessGroupEventType, AuditCredentialKind } from '@kleinkram/shared';
import { Column, CreateDateColumn, Entity, Index, ManyToOne } from 'typeorm';

@Entity({ name: 'access_group_event' })
export class AccessGroupEventEntity {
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
        enum: AccessGroupEventType,
    })
    type!: AccessGroupEventType;

    /**
     * JSON payload for specific details.
     * e.g. { projectUuid: "...", rights: 10 }
     * Only store UUIDs here, names are resolved when the log is read.
     */
    @Column({ type: 'jsonb', default: {} })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    details!: Record<string, any>;

    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    actor?: UserEntity;

    /**
     * Without a foreign key, so the log outlives the group. The relation
     * loads as `null` once the group is deleted.
     */
    @ManyToOne(() => AccessGroupEntity, {
        nullable: false,
        createForeignKeyConstraints: false,
    })
    @Index()
    accessGroup!: AccessGroupEntity;

    /**
     * The group's name when the event was written. Nullable so that a
     * backend without this column can still write events while the
     * migration that adds it runs ahead of the deploy.
     */
    @Column({ type: 'varchar', nullable: true })
    groupName!: string | null;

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
}
