import { ActionEntity } from '@backend-common/entities/action/action.entity';
import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { UserEntity } from '@backend-common/entities/user/user.entity';
import { FileEventType } from '@kleinkram/shared';
import { Column, CreateDateColumn, Entity, Index, ManyToOne } from 'typeorm';

@Entity({ name: 'file_event' })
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

    /**
     * Snapshot of the filename at the time of the event.
     * Useful if the FileEntity is deleted later.
     */
    @Column()
    filenameSnapshot!: string;

    @ManyToOne(() => UserEntity, { nullable: true })
    actor?: UserEntity;

    /**
     * Relation to the file.
     * CHANGED: onDelete set to CASCADE to delete this event if the file is deleted.
     */
    @ManyToOne(() => FileEntity, { nullable: true, onDelete: 'CASCADE' })
    file?: FileEntity;

    /**
     * Relation to Mission. Useful for filtering logs by mission
     * even if the file is gone.
     */
    @ManyToOne(() => MissionEntity, { nullable: true, onDelete: 'CASCADE' })
    @Index()
    mission?: MissionEntity;

    @ManyToOne(() => ActionEntity, { nullable: true, onDelete: 'CASCADE' })
    action?: ActionEntity;

    /** The personal API key the actor used. */
    @ManyToOne(() => ApiKeyEntity, { nullable: true, onDelete: 'SET NULL' })
    @Index()
    apiKey?: ApiKeyEntity | null;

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
