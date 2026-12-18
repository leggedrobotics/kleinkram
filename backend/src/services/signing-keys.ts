import env from '@kleinkram/backend-common/environment';
import { hkdfSync } from 'node:crypto';

export type SigningKeyPurpose =
    | 'access-token'
    | 'refresh-token'
    | 'foxglove-link'
    | 'download-link'
    | 'lichtblick-layouts';

/**
 * Key for one purpose, derived from `JWT_SECRET`, so a value signed for one
 * purpose (a Foxglove link) is never accepted for another (an access token).
 */
export const signingKey = (purpose: SigningKeyPurpose): Buffer =>
    Buffer.from(
        hkdfSync('sha256', env.JWT_SECRET, '', `kleinkram:${purpose}`, 32),
    );
