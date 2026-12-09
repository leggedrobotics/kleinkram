import { UserEntity } from '@backend-common/entities/user/user.entity';
import { SystemEventType } from '@kleinkram/shared';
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
}
