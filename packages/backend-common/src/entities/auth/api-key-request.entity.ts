import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { Column, CreateDateColumn, Entity, Index, ManyToOne } from 'typeorm';

/**
 * A request made with a personal API key, shown in the key's activity.
 * Rows older than `API_KEY_REQUEST_RETENTION_DAYS` are deleted every night.
 */
@Entity({ name: 'apikey_request' })
@Index(['apiKey', 'createdAt'])
export class ApiKeyRequestEntity {
    @Column({ primary: true, generated: 'uuid' })
    uuid!: string;

    @CreateDateColumn({
        type: 'timestamptz',
        default: () => 'CURRENT_TIMESTAMP',
    })
    @Index()
    createdAt!: Date;

    @ManyToOne(() => ApiKeyEntity, { nullable: false, onDelete: 'CASCADE' })
    apiKey!: ApiKeyEntity;

    @Column({ type: 'varchar', length: 10 })
    method!: string;

    /** Path and query, with API keys in it masked. */
    @Column({ type: 'text' })
    url!: string;

    @Column({ type: 'smallint' })
    status!: number;

    @Column({ type: 'varchar', length: 64, nullable: true })
    ip!: string | null;
}
