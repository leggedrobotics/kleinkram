import { redis } from '@kleinkram/backend-common/consts';
import { ACTION_CANCELLATION_CHANNEL } from '@kleinkram/backend-common/queues/contracts';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Dockerode from 'dockerode';
import { Redis } from 'ioredis';
import logger from '../../logger';

@Injectable()
export class ActionCancellationService
    implements OnModuleInit, OnModuleDestroy
{
    private redisSubscriber!: Redis;
    private activeContainers = new Map<string, Dockerode.Container>();
    private canceledActions = new Set<string>();
    private activeActions = new Set<string>();

    async onModuleInit(): Promise<void> {
        this.redisSubscriber = new Redis(redis);
        await this.redisSubscriber.subscribe(ACTION_CANCELLATION_CHANNEL);
        this.redisSubscriber.on('message', (channel, message) => {
            if (channel === ACTION_CANCELLATION_CHANNEL) {
                void this.handleActionCancellation(message);
            }
        });
    }

    async onModuleDestroy(): Promise<void> {
        await this.redisSubscriber.quit();
    }

    private async handleActionCancellation(actionUuid: string): Promise<void> {
        logger.info(`Received cancellation event for action ${actionUuid}`);
        if (!this.activeActions.has(actionUuid)) {
            logger.debug(
                `Action ${actionUuid} is not active on this worker, ignoring cancellation.`,
            );
            return;
        }

        const container = this.activeContainers.get(actionUuid);
        if (container) {
            logger.info(
                `Killing container ${container.id} for action ${actionUuid}`,
            );
            this.canceledActions.add(actionUuid);
            try {
                await container.kill();
            } catch (error) {
                logger.error(
                    `Failed to kill container ${container.id} for action ${actionUuid}: ${String(error)}`,
                );
            }
        } else {
            this.canceledActions.add(actionUuid);
        }
    }

    registerAction(actionUuid: string): void {
        this.activeActions.add(actionUuid);
    }

    registerContainer(
        actionUuid: string,
        container: Dockerode.Container,
    ): void {
        this.activeContainers.set(actionUuid, container);
    }

    unregisterContainer(actionUuid: string): void {
        this.activeContainers.delete(actionUuid);
    }

    isCanceled(actionUuid: string): boolean {
        return this.canceledActions.has(actionUuid);
    }

    cleanup(actionUuid: string): void {
        this.canceledActions.delete(actionUuid);
        this.activeContainers.delete(actionUuid);
        this.activeActions.delete(actionUuid);
    }
}
