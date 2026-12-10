/** The latest expiry date a personal API key may have, counted from its creation. */
export const API_KEY_MAX_LIFETIME_DAYS = 365;

/** How many projects and missions one personal API key may list. */
export const API_KEY_MAX_SCOPE_ENTRIES = 100;

/** How long the requests made with a personal API key are kept. */
export const API_KEY_REQUEST_RETENTION_DAYS = 90;

/** How long a revoked or expired personal API key stays in its owner's list. */
export const API_KEY_INACTIVE_LISTED_DAYS = 30;

/** Whether a personal API key still works. */
export enum PersonalApiKeyStatus {
    ACTIVE = 'active',
    EXPIRED = 'expired',
    REVOKED = 'revoked',
}
