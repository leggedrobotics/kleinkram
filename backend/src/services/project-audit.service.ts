import { currentRequestOrigin } from '@kleinkram/backend-common/audit/request-origin-context';
import { currentKeyScope } from '@kleinkram/backend-common/auth/key-scope-context';
import { ProjectEventEntity } from '@kleinkram/backend-common/entities/project/project-event.entity';
import { ProjectEventType } from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import logger from '../logger';

export interface Named {
    uuid: string;
    name: string;
}

export interface ProjectEvent {
    type: ProjectEventType;
    project: Named;
    mission?: Named;
    /** For a moved mission, the project it was moved from */
    previousProject?: { uuid: string };
    details?: Record<string, unknown>;
    actor?: { uuid: string } | null;
}

export interface Change<T = unknown> {
    before: T;
    after: T;
}

/**
 * `{ field: { before, after } }` for the fields of `after` whose value
 * differs from `before`. Fields missing from `after` did not change.
 */
export const changedFields = <T extends object>(
    before: T,
    after: Partial<T>,
): Partial<Record<string, Change>> =>
    Object.fromEntries(
        Object.entries(after)
            .filter(
                ([field, value]) =>
                    value !== undefined &&
                    value !== (before as Record<string, unknown>)[field],
            )
            .map(([field, value]) => [
                field,
                {
                    before: (before as Record<string, unknown>)[field] ?? null,
                    after: value as unknown,
                },
            ]),
    );

export interface TextSummary {
    version: number;
    length: number;
    sha256: string;
}

/** Identifies a long text without storing it a second time. */
export const summarizeText = (text: string, version: number): TextSummary => ({
    version,
    length: text.length,
    sha256: createHash('sha256').update(text).digest('hex'),
});

const lines = (text: string): string[] => (text === '' ? [] : text.split('\n'));

/**
 * Lines of `after` that `before` lacks and the other way round, counted as
 * multisets: a moved line counts as neither.
 */
export const countChangedLines = (
    before: string,
    after: string,
): { added: number; removed: number } => {
    const counts = new Map<string, number>();
    for (const line of lines(before)) {
        counts.set(line, (counts.get(line) ?? 0) + 1);
    }
    let added = 0;
    for (const line of lines(after)) {
        const left = counts.get(line) ?? 0;
        if (left > 0) counts.set(line, left - 1);
        else added++;
    }
    let removed = 0;
    for (const left of counts.values()) removed += left;
    return { added, removed };
};

/**
 * Writes the history of projects and missions shown in the project audit
 * log and the system audit log.
 */
@Injectable()
export class ProjectAuditService {
    constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

    /**
     * Writes the events with `manager`, so they are saved or rolled back
     * together with the change they describe. Errors are passed on.
     */
    async record(
        manager: EntityManager,
        ...events: ProjectEvent[]
    ): Promise<void> {
        if (events.length === 0) return;
        const apiKeyUuid = currentKeyScope()?.apiKeyUuid;
        // a query builder insert, because `create` and `save` copy objects
        // key by key and skip a key named `__proto__`, which may be a
        // user-chosen field name
        const rows: QueryDeepPartialEntity<ProjectEventEntity>[] = events.map(
            (event) => ({
                // the time of the insert, after the change's locks: a
                // transaction's start time can be older than events that
                // the live log has already shown
                createdAt: () => 'clock_timestamp()',
                type: event.type,
                details: (event.details ?? {}) as ProjectEventEntity['details'],
                project: { uuid: event.project.uuid },
                projectName: event.project.name,
                mission: event.mission ? { uuid: event.mission.uuid } : null,
                missionName: event.mission?.name ?? null,
                previousProject: event.previousProject
                    ? { uuid: event.previousProject.uuid }
                    : null,
                actor: event.actor ? { uuid: event.actor.uuid } : null,
                apiKey: apiKeyUuid === undefined ? null : { uuid: apiKeyUuid },
                ...currentRequestOrigin(),
            }),
        );
        await manager
            .createQueryBuilder()
            .insert()
            .into(ProjectEventEntity)
            .values(rows)
            .execute();
    }

    /**
     * For changes that are saved in several transactions: writes the events
     * after the change is saved and logs a failure instead of failing the
     * request that made the change.
     */
    async log(...events: ProjectEvent[]): Promise<void> {
        try {
            await this.record(this.dataSource.manager, ...events);
        } catch (error) {
            logger.error(
                `Failed to save project audit events ${events
                    .map((event) => event.type)
                    .join(', ')}: ${String(error)}`,
            );
        }
    }
}
