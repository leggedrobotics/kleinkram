import { currentRequestOrigin } from '@backend-common/audit/request-origin-context';
import { currentKeyScope } from '@backend-common/auth/key-scope-context';
import { FileEventEntity } from '@backend-common/entities/file/file-event.entity';
import { FileEntity } from '@backend-common/entities/file/file.entity';
import { MissionEntity } from '@backend-common/entities/mission/mission.entity';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuditActionType, AuditContext } from './audit.types';

@Injectable()
export class FileAuditService {
    private readonly logger = new Logger(FileAuditService.name);

    constructor(
        @InjectRepository(FileEventEntity)
        private readonly eventRepo: Repository<FileEventEntity>,
    ) {}

    async log(
        action: AuditActionType,
        context: AuditContext,
        isSuccess: boolean,
        error?: string,
    ): Promise<void> {
        try {
            await this.write(
                this.eventRepo.manager,
                action,
                context,
                isSuccess,
                error,
            );
        } catch (databaseError) {
            // Fail-safe: Don't crash the main request if audit logging fails
            this.logger.error(
                // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                `Failed to save audit log for ${action}: ${databaseError}`,
            );
        }
    }

    /**
     * Like {@link log}, one event per file, for files the caller already
     * loaded with their mission: a single insert for all of them.
     */
    async logFiles(
        action: AuditActionType,
        files: FileEntity[],
        context: Pick<AuditContext, 'actor' | 'action' | 'details'>,
        isSuccess: boolean,
    ): Promise<void> {
        if (files.length === 0) return;
        const apiKeyUuid = currentKeyScope()?.apiKeyUuid;
        const origin = currentRequestOrigin();
        try {
            await this.eventRepo.save(
                files.map((file) =>
                    this.eventRepo.create({
                        type: action,
                        file,
                        filenameSnapshot: file.filename,
                        details: { ...context.details, success: isSuccess },
                        ...origin,
                        ...(file.mission ? { mission: file.mission } : {}),
                        ...(context.actor ? { actor: context.actor } : {}),
                        ...(context.action ? { action: context.action } : {}),
                        ...(apiKeyUuid === undefined
                            ? {}
                            : { apiKey: { uuid: apiKeyUuid } }),
                    }),
                ),
            );
        } catch (databaseError) {
            this.logger.error(
                // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                `Failed to save audit log for ${action}: ${databaseError}`,
            );
        }
    }

    /**
     * Like {@link log}, but as part of the caller's transaction: the event is
     * only stored if the transaction commits, and a failure is thrown so the
     * transaction rolls back.
     */
    async logInTransaction(
        manager: EntityManager,
        action: AuditActionType,
        context: AuditContext,
        isSuccess: boolean,
    ): Promise<void> {
        await this.write(manager, action, context, isSuccess);
    }

    private async write(
        manager: EntityManager,
        action: AuditActionType,
        context: AuditContext,
        isSuccess: boolean,
        error?: string,
    ): Promise<void> {
        // Resolve File and Mission Relations
        let file: FileEntity | undefined;
        let mission: MissionEntity | undefined;

        if (context.fileUuid) {
            file =
                (await manager.findOne(FileEntity, {
                    where: { uuid: context.fileUuid },
                    relations: {
                        mission: true,
                    },
                })) ?? undefined;
            mission = file?.mission ?? undefined;
        }

        // Fallback: Try to find mission if explicitly provided
        if (!mission && context.missionUuid) {
            mission =
                (await manager.findOne(MissionEntity, {
                    where: { uuid: context.missionUuid },
                })) ?? undefined;
        }

        if (file === undefined) {
            this.logger.warn(
                `Dropped audit event ${action}: file ${String(context.fileUuid)} not found`,
            );
            return;
        }

        const apiKeyUuid = currentKeyScope()?.apiKeyUuid;
        // Construct the Event
        const event = manager.create(FileEventEntity, {
            type: action, // Ensure this matches your FileEventType enum
            file: file,
            filenameSnapshot:
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                context.filename ?? file?.filename ?? 'UNKNOWN',
            details: {
                ...context.details,
                success: isSuccess,
                error,
            },
            ...currentRequestOrigin(),
            ...(mission ? { mission } : {}),
            ...(context.actor ? { actor: context.actor } : {}),
            ...(context.action ? { action: context.action } : {}),
            ...(apiKeyUuid === undefined
                ? {}
                : { apiKey: { uuid: apiKeyUuid } }),
        });

        await manager.save(FileEventEntity, event);
    }
}
