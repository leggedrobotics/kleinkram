import { AccessGroupEntity } from '@backend-common/entities/auth/access-group.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AccessGroupEventType } from '@kleinkram/shared';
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
