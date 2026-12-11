import { AccessGroupEventEntity } from '@backend-common/entities/auth/access-group-event.entity';
import { ApiKeyEntity } from '@backend-common/entities/auth/api-key.entity';
import { FileEventEntity } from '@backend-common/entities/file/file-event.entity';
import { ProjectEventEntity } from '@backend-common/entities/project/project-event.entity';
import { SystemEventEntity } from '@backend-common/entities/system/system-event.entity';
import type { AuditCredentialDto } from '@kleinkram/api-dto';
import { AuditCredentialKind } from '@kleinkram/shared';
import {
    EntitySubscriberInterface,
    EventSubscriber,
    InsertEvent,
} from 'typeorm';
import { currentAuditCredential } from './request-context';

type AuditEvent =
    | FileEventEntity
    | AccessGroupEventEntity
    | SystemEventEntity
    | ProjectEventEntity;

const AUDIT_EVENTS = new Set<unknown>([
    FileEventEntity,
    AccessGroupEventEntity,
    SystemEventEntity,
    ProjectEventEntity,
]);

/**
 * Records the credential of the current request on every audit log event,
 * however it is inserted, so no writer has to pass it along. An event that
 * already names a credential keeps it.
 */
@EventSubscriber()
export class AuditCredentialSubscriber implements EntitySubscriberInterface {
    beforeInsert(event: InsertEvent<AuditEvent>): void {
        if (!AUDIT_EVENTS.has(event.metadata.target)) return;
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        const entity = event.entity as Partial<AuditEvent> | undefined;
        if (!entity || entity.credentialKind) return;

        const credential = currentAuditCredential();
        if (credential === undefined) return;
        entity.credentialKind = credential.kind;
        if (
            credential.kind === AuditCredentialKind.PERSONAL_API_KEY &&
            credential.apiKey
        ) {
            entity.apiKey = { uuid: credential.apiKey.uuid } as ApiKeyEntity;
            entity.apiKeyUuid = credential.apiKey.uuid;
            entity.apiKeyName = credential.apiKey.name;
        }
    }
}

/** The credential of an event as the audit log APIs return it. */
export const auditCredentialOf = (
    event: Pick<AuditEvent, 'credentialKind' | 'apiKeyUuid' | 'apiKeyName'>,
): AuditCredentialDto | null => {
    if (!event.credentialKind) return null;
    return {
        kind: event.credentialKind,
        apiKey:
            event.credentialKind === AuditCredentialKind.PERSONAL_API_KEY
                ? {
                      uuid: event.apiKeyUuid ?? null,
                      name: event.apiKeyName ?? '',
                  }
                : null,
    };
};
