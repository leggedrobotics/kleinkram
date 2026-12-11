import { UserEntity } from '@backend-common/entities/user/user.entity';
import { AuthEventType } from '@kleinkram/shared';
import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
} from 'typeorm';

/**
 * Sign-ins, sign-outs and CLI device logins. A table of its own keeps these
 * frequent rows apart from the admin changes in `system_event`, so they can
 * be pruned on their own. The system audit log reads both.
 */
@Index('idx_auth_event_actor_created', ['actorUuid', 'createdAt'])
@Index('idx_auth_event_user_created', ['userUuid', 'createdAt'])
@Entity({ name: 'auth_event' })
export class AuthEventEntity {
    @Column({ primary: true, generated: 'uuid' })
    uuid!: string;

    @CreateDateColumn({
        type: 'timestamptz',
        default: () => 'CURRENT_TIMESTAMP',
    })
    @Index()
    createdAt!: Date;

    @Column({ type: 'enum', enum: AuthEventType })
    type!: AuthEventType;

    /**
     * Who acted: the user who signed in or out, or the admin who signed a
     * user out. Null for refused sign-ins and for Kleinkram itself.
     */
    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'actorUuid' })
    actor?: UserEntity | null;

    @Column({ type: 'uuid', nullable: true })
    actorUuid?: string | null;

    /** The account the event is about, if Kleinkram knows it. */
    @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'userUuid' })
    user?: UserEntity | null;

    @Column({ type: 'uuid', nullable: true })
    userUuid?: string | null;

    /**
     * The email (or `provider:subject` without one) the sign-in was for, as
     * it was then. Kept when the user is deleted, and the only trace of a
     * refused sign-in of someone without an account.
     */
    @Column({ type: 'varchar', length: 320, nullable: true })
    identity?: string | null;

    /**
     * e.g. `{ provider: 'google', client: 'web', newAccount: false }` or
     * `{ provider: 'github', reason: 'DOMAIN_NOT_ALLOWED' }`. Never tokens,
     * codes or secrets.
     */
    @Column({ type: 'jsonb', default: {} })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    details!: Record<string, any>;
}
