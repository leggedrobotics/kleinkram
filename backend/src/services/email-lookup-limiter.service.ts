import { redis as redisConfig } from '@kleinkram/backend-common/consts';
import {
    HttpException,
    HttpStatus,
    Injectable,
    OnModuleDestroy,
} from '@nestjs/common';
import { Redis } from 'ioredis';

/** Exact email lookups one user may run per window */
export const EMAIL_LOOKUPS_PER_WINDOW = 60;
const WINDOW_SECONDS = 600;

/**
 * Limits how often a user may look up accounts by exact email address.
 *
 * A lookup tells whether an address has an account, so without a limit a
 * guest could test a list of addresses. Typing an address in a picker sends
 * a few lookups, which stays far below the limit.
 */
@Injectable()
export class EmailLookupLimiter implements OnModuleDestroy {
    private readonly redis = new Redis({
        ...redisConfig,
        lazyConnect: true,
        maxRetriesPerRequest: 3,
    });

    async onModuleDestroy(): Promise<void> {
        await this.redis.quit().catch(() => {
            // already disconnected
        });
    }

    async consume(userUuid: string): Promise<void> {
        // the window starts with the user's first lookup
        const key = `email-lookup:${userUuid}`;
        const [[, count]] = (await this.redis
            .multi()
            .incr(key)
            .expire(key, WINDOW_SECONDS, 'NX')
            .exec()) as [[Error | null, number], [Error | null, number]];
        if (count > EMAIL_LOOKUPS_PER_WINDOW) {
            throw new HttpException(
                'Too many email address lookups. Please try again in a few minutes.',
                HttpStatus.TOO_MANY_REQUESTS,
            );
        }
    }
}
