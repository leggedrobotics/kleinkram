import type { AuditCredentialDto } from '@kleinkram/api-dto/types/audit-credential.dto';
import { AuditCredentialKind } from '@kleinkram/shared';

const KIND_LABELS: Record<AuditCredentialKind, string> = {
    [AuditCredentialKind.WEB_SESSION]: 'via web app sign-in',
    [AuditCredentialKind.CLI_SESSION]: 'via CLI sign-in',
    [AuditCredentialKind.PERSONAL_API_KEY]: 'via personal API key',
    [AuditCredentialKind.ACTION_KEY]: 'via action key',
    [AuditCredentialKind.SYSTEM]: 'by Kleinkram',
};

/**
 * How an audit log event was made, e.g. `via personal API key “laptop”`;
 * empty for events that do not record it.
 */
export const credentialLabel = (
    credential: AuditCredentialDto | null | undefined,
): string => {
    if (!credential) return '';
    const label = KIND_LABELS[credential.kind];
    return credential.apiKey ? `${label} “${credential.apiKey.name}”` : label;
};
