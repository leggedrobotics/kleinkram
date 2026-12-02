/**
 * Maximum number of files a single `POST /files/temporaryAccess` request may
 * ask credentials for. Each file costs one STS call, so this caps the work one
 * request can trigger.
 */
export const MAX_FILES_PER_UPLOAD_REQUEST = 1000;

/**
 * Longest README that can be saved through the API, in characters. The README
 * of a mission can also be uploaded as a file, which has no such limit.
 */
export const README_MAX_LENGTH = 256 * 1024;
