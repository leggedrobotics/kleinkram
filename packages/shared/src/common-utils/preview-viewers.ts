/** The viewers the mission Preview tab offers. */
export enum PreviewViewers {
    FOXGLOVE = 'FOXGLOVE',
    LICHTBLICK = 'LICHTBLICK',
    BOTH = 'BOTH',
}

/**
 * The most files the Lichtblick preview opens at once. Lichtblick takes the
 * file links in its URL, and its web server refuses request lines longer than
 * 12 to 16 kB, so about 50 signed links fit; this leaves room for a proxy in
 * front with a lower limit.
 */
export const MAX_LICHTBLICK_PREVIEW_FILES = 25;

/** Lichtblick merges remote `.mcap` files only; it streams one `.bag` at a time. */
export const MAX_LICHTBLICK_PREVIEW_BAG_FILES = 1;

/**
 * Message types of the token handover between Kleinkram and the embedded
 * Lichtblick: Lichtblick posts the request, Kleinkram answers with the token.
 */
export const LICHTBLICK_AUTH_REQUEST_MESSAGE = 'auth-request';
export const LICHTBLICK_AUTH_TOKEN_MESSAGE = 'auth-token';
