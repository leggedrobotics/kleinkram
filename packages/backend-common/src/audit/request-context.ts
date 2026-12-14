import { AuditCredentialKind } from '@kleinkram/shared';
import { AsyncLocalStorage } from 'node:async_hooks';

/** What a request authenticated with, as the audit log records it. */
export interface AuditCredential {
    kind: AuditCredentialKind;
    /** The personal API key, for {@link AuditCredentialKind.PERSONAL_API_KEY}. */
    apiKey?: { uuid: string; name: string | null };
}

/**
 * What the audit log records about the request being served. One object per
 * request, filled in as the request is authenticated.
 */
export interface RequestContext {
    credential?: AuditCredential;
}

/**
 * The audit log reads the request from here instead of having every service
 * pass it along, so an event that is added later records it as well.
 */
const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `run`, the rest of a request, with an empty context of its own. */
export const runInRequestContext = <T>(run: () => T): T => storage.run({}, run);

/** The context of the request being served, if code runs for a request. */
export const currentRequestContext = (): RequestContext | undefined =>
    storage.getStore();

export const setRequestCredential = (credential: AuditCredential): void => {
    const context = storage.getStore();
    if (context) context.credential = credential;
};

/**
 * The credential to record on an event written now. Outside of a request,
 * Kleinkram writes the event itself; a request without a credential (e.g. a
 * sign-in) records none.
 */
export const currentAuditCredential = (): AuditCredential | undefined => {
    const context = storage.getStore();
    if (context === undefined) return { kind: AuditCredentialKind.SYSTEM };
    return context.credential;
};
