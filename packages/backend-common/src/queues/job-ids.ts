/**
 * Custom job ids of every queue. A job whose id is taken is not added again,
 * so each id says which jobs count as the same one.
 *
 * BullMQ rejects custom ids that contain `:` or are plain integers.
 */

/** One ingestion job per row of `ingestion_job`. */
export const ingestionJobId = (ingestionJobUuid: string): string =>
    `processS3File-${ingestionJobUuid}`;

/** One job per copy, so a copy is never queued twice. */
export const fileCopyJobId = (copyUuid: string): string =>
    `file-copy-${copyUuid}`;

/**
 * Job id of the upload trigger of a copy. The same id for every attempt, so
 * a copy whose worker died after it was finished still triggers only once.
 */
export const fileCopyTriggerJobId = (copyUuid: string): string =>
    `file-copy-trigger-${copyUuid}`;

/**
 * Job id of the upload trigger of an uploaded file. The same id for every
 * confirm of an upload, so one that is sent again triggers only once.
 */
export const fileUploadTriggerJobId = (uploadUuid: string): string =>
    `file-upload-trigger-${uploadUuid}`;

export const recordingTimesBackfillJobId = (fileUuid: string): string =>
    `recording-times-${fileUuid}`;

export const topicStatsBackfillJobId = (fileUuid: string): string =>
    `topic-stats-${fileUuid}`;

export const attachmentIndexBackfillJobId = (fileUuid: string): string =>
    `attachment-index-${fileUuid}`;

/** The action queue job of an action carries the action's uuid. */
export const actionJobId = (actionUuid: string): string => actionUuid;

export const actionCompletedJobId = (actionUuid: string): string =>
    `actionCompleted-${actionUuid}`;

/** One time-trigger check per minute, however many API replicas add it. */
export const cronCheckJobId = (at: Date): string =>
    `cronCheck-${Math.floor(at.getTime() / 60_000).toString()}`;
