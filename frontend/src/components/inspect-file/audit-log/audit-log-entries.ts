import type { FileEventDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import { FileEventType, VERSION_RETENTION_DAYS } from '@kleinkram/shared';
import { credentialLabel } from 'src/services/audit-credential-labels';
import { formatDate } from 'src/services/date-formating';

export type AuditLogFilter = 'all' | 'changes' | 'downloads';

/** One row: the event itself and the ones it stands for, newest first. */
export interface AuditLogEntry {
    event: FileEventDto;
    events: FileEventDto[];
    /** The creation of a link whose uses are not among the events */
    linkUsesUnknown?: boolean;
}

export interface AuditLogDay {
    day: string;
    entries: AuditLogEntry[];
}

export interface AuditLogDescription {
    label: string;
    icon: string;
    color: string;
    /** Shown as `from → to` */
    change?: { from: string; to: string };
    notes: string[];
}

const DOWNLOADS = new Set<FileEventType>([
    FileEventType.DOWNLOADED,
    FileEventType.DOWNLOAD_LINK_CREATED,
    FileEventType.DOWNLOAD_LINK_USED,
    FileEventType.DOWNLOAD_LINK_REVOKED,
    FileEventType.FOXGLOVE_URL_GENERATED,
]);

/** Done by Kleinkram itself, whoever uploaded the file. */
const AUTOMATIC = new Set<FileEventType>([
    FileEventType.TOPICS_EXTRACTED,
    FileEventType.FILE_CONVERTED,
    FileEventType.FILE_CONVERTED_FROM,
]);

/** Repeated often and rarely of interest one by one. */
const REPEATABLE = new Set<FileEventType>([
    ...DOWNLOADS,
    FileEventType.TOPICS_EXTRACTED,
]);

interface Details {
    copiedFrom?: string;
    /** uses of a download link from one address that the event stands for */
    count?: number;
    error?: string;
    expiresAt?: string;
    expiresIn?: string;
    linkId?: string;
    fromMission?: string;
    generatedFilename?: string;
    lastUsedAt?: string;
    newFilename?: string;
    oldFilename?: string;
    reason?: string;
    restoredVersionNumber?: number;
    source?: string;
    sourceFilename?: string;
    topicCount?: number;
    toMission?: string;
    triggeredBy?: string;
    versionNumber?: number;
}

export const detailsOf = (event: FileEventDto): Details =>
    event.details as Details;

export const isUpload = (event: FileEventDto): boolean =>
    event.type === FileEventType.UPLOAD_COMPLETED ||
    event.type === FileEventType.VERSION_UPLOADED;

/** Downloaded by whoever had a download link, so by nobody Kleinkram knows. */
export const isLinkUse = (event: FileEventDto): boolean =>
    event.type === FileEventType.DOWNLOAD_LINK_USED;

/** How often the events used a download link; one event can stand for several uses. */
export const linkUsesOf = (events: FileEventDto[]): number =>
    events
        .filter((event) => isLinkUse(event))
        .reduce((sum, event) => sum + (detailsOf(event).count ?? 1), 0);

export const isAutomatic = (event: FileEventDto): boolean =>
    AUTOMATIC.has(event.type) ||
    (!event.actor && !event.action && !isLinkUse(event));

export const isDownload = (event: FileEventDto): boolean =>
    DOWNLOADS.has(event.type);

const dayOf = (event: FileEventDto): string =>
    formatDate(event.createdAt).split(' ')[0] ?? '';

/** IP address and user agent, where the reader may see them and they were recorded */
export const originOf = (
    event: FileEventDto,
): { label: string; value: string }[] => [
    ...(event.credential
        ? [{ label: 'Made', value: credentialLabel(event.credential) }]
        : []),
    ...(event.ipAddress
        ? [{ label: 'IP address', value: event.ipAddress }]
        : []),
    ...(event.userAgent
        ? [{ label: 'User agent', value: event.userAgent }]
        : []),
];

export const timeOf = (event: FileEventDto): string =>
    formatDate(event.createdAt).split(' ')[1] ?? '';

/** Who did what to which version of which file. */
const uploadKey = (event: FileEventDto): string =>
    [
        event.file?.uuid,
        event.actor?.uuid,
        // not the action: older events name it on the start of an upload only
        detailsOf(event).versionNumber ?? 1,
    ].join('|');

/**
 * A deleted action run has no uuid left that tells it apart from other
 * deleted runs, so each of its events stays a row of its own.
 */
const runKey = (event: FileEventDto): string | undefined => {
    if (!event.action) return undefined;
    return event.action.uuid ?? `deleted:${event.uuid}`;
};

const repeatKey = (event: FileEventDto): string =>
    [event.type, dayOf(event), runKey(event), uploadKey(event)].join('|');

/**
 * An upload is logged up to three times: when it starts, when it completes and
 * as a new version of the file. That is one row, and so are repeated downloads
 * in a row.
 *
 * @param events newest first
 */
const LINK_FOLLOW_UPS = new Set<FileEventType>([
    FileEventType.DOWNLOAD_LINK_USED,
    FileEventType.DOWNLOAD_LINK_REVOKED,
]);

/**
 * The uses and the revocation of each download link whose creation is among
 * the events.
 */
const linkEventsOf = (
    events: FileEventDto[],
): Map<string | undefined, FileEventDto[]> => {
    const created = new Set(
        events
            .filter(({ type }) => type === FileEventType.DOWNLOAD_LINK_CREATED)
            .map((event) => detailsOf(event).linkId),
    );
    const uses = new Map<string | undefined, FileEventDto[]>();
    for (const event of events) {
        const { linkId } = detailsOf(event);
        if (!LINK_FOLLOW_UPS.has(event.type) || !created.has(linkId)) continue;
        const ofLink = uses.get(linkId);
        if (ofLink) ofLink.push(event);
        else uses.set(linkId, [event]);
    }
    return uses;
};

/**
 * Groups the events into rows. `withLinkUses` says whether the events contain
 * the uses of the download links among them; those of an action do not, as a
 * use belongs to no action.
 */
export const toEntries = (
    events: FileEventDto[],
    withLinkUses = true,
): AuditLogEntry[] => {
    const entries: AuditLogEntry[] = [];
    const uploads = new Map<string, AuditLogEntry>();
    // a link is one row, with its uses and its revocation under it
    const linkEvents = linkEventsOf(events);

    for (const event of events) {
        const { linkId } = detailsOf(event);
        if (LINK_FOLLOW_UPS.has(event.type) && linkEvents.has(linkId)) continue;
        if (event.type === FileEventType.DOWNLOAD_LINK_CREATED) {
            entries.push({
                event,
                events: [...(linkEvents.get(linkId) ?? []), event],
                ...(withLinkUses ? {} : { linkUsesUnknown: true }),
            });
            continue;
        }

        const uploaded = isUpload(event);
        if (uploaded || event.type === FileEventType.UPLOAD_STARTED) {
            const upload = uploads.get(uploadKey(event));
            if (upload) {
                upload.events.push(event);
                if (uploaded) upload.event = event;
                // an earlier start is an attempt that was canceled
                else uploads.delete(uploadKey(event));
                continue;
            }
            const entry = { event, events: [event] };
            if (uploaded) uploads.set(uploadKey(event), entry);
            entries.push(entry);
            continue;
        }

        const last = entries.at(-1);
        if (
            last &&
            REPEATABLE.has(event.type) &&
            repeatKey(last.event) === repeatKey(event)
        ) {
            last.events.push(event);
        } else {
            entries.push({ event, events: [event] });
        }
    }
    return entries;
};

export const filterEvents = (
    events: FileEventDto[],
    filter: AuditLogFilter,
): FileEventDto[] =>
    filter === 'all'
        ? events
        : events.filter(
              (event) => isDownload(event) === (filter === 'downloads'),
          );

export const groupByDay = (entries: AuditLogEntry[]): AuditLogDay[] => {
    const days: AuditLogDay[] = [];
    for (const entry of entries) {
        const day = dayOf(entry.event);
        const last = days.at(-1);
        if (last?.day === day) last.entries.push(entry);
        else days.push({ day, entries: [entry] });
    }
    return days;
};

const missionName = (
    mission: FileEventDto['fromMission'],
    withProject: boolean,
): string => {
    if (!mission) return 'another mission';
    if (mission.missionName === null) return 'deleted mission';
    return withProject && mission.projectName !== null
        ? `${mission.projectName} / ${mission.missionName}`
        : mission.missionName;
};

const versionSuffix = (versionNumber: number | undefined): string =>
    versionNumber !== undefined && versionNumber > 1
        ? ` v${versionNumber.toString()}`
        : '';

const sourceNote = (source: string | undefined): string[] =>
    // the action itself is named next to the event
    source === undefined || source === 'Action' ? [] : [`via ${source}`];

const describeType = (
    event: FileEventDto,
    count: number,
): Omit<AuditLogDescription, 'notes'> & { notes?: string[] } => {
    const details = detailsOf(event);
    const times = count > 1 ? ` ${count.toString()} times` : '';
    const version = versionSuffix(details.versionNumber);

    switch (event.type) {
        case FileEventType.CREATED: {
            return details.copiedFrom === undefined
                ? { label: 'Created', icon: 'sym_o_add', color: 'positive' }
                : {
                      label: 'Copied',
                      icon: 'sym_o_content_copy',
                      color: 'positive',
                      notes: [`from ${missionName(event.fromMission, true)}`],
                  };
        }
        case FileEventType.DELETED: {
            return {
                label: 'Deleted',
                icon: 'sym_o_delete',
                color: 'negative',
            };
        }
        case FileEventType.UPLOAD_STARTED: {
            return {
                label: `Upload${version} started`,
                icon: 'sym_o_upload',
                color: 'grey-7',
                notes: sourceNote(details.source),
            };
        }
        case FileEventType.UPLOAD_COMPLETED:
        case FileEventType.VERSION_UPLOADED: {
            return {
                label: `Uploaded${version}`,
                icon: 'sym_o_upload',
                color: 'positive',
                notes: sourceNote(details.source),
            };
        }
        case FileEventType.VERSION_RESTORED: {
            return {
                label: `Restored v${String(details.restoredVersionNumber)} as v${String(details.versionNumber)}`,
                icon: 'sym_o_settings_backup_restore',
                color: 'primary',
            };
        }
        case FileEventType.VERSION_DELETED: {
            return {
                label: `Deleted v${String(details.versionNumber)}`,
                icon: 'sym_o_delete',
                color: 'negative',
                ...(details.reason === 'retention'
                    ? {
                          notes: [
                              `after ${String(VERSION_RETENTION_DAYS)} days`,
                          ],
                      }
                    : {}),
            };
        }
        case FileEventType.DOWNLOADED: {
            return {
                label: `Downloaded${version}${times}`,
                icon: 'sym_o_download',
                color: 'grey-7',
                notes:
                    details.expiresIn === undefined
                        ? []
                        : [`link valid ${details.expiresIn}`],
            };
        }
        case FileEventType.DOWNLOAD_LINK_CREATED: {
            return {
                label: 'Created download link',
                icon: 'sym_o_link',
                color: 'grey-7',
                notes: [
                    isExpired(event)
                        ? 'expired'
                        : `valid ${details.expiresIn ?? '7 days'}`,
                ],
            };
        }
        case FileEventType.DOWNLOAD_LINK_REVOKED: {
            return {
                label: 'Revoked download link',
                icon: 'sym_o_link_off',
                color: 'grey-7',
            };
        }
        case FileEventType.DOWNLOAD_LINK_USED: {
            return {
                label: `Downloaded with a link${times}`,
                icon: 'sym_o_download',
                color: 'grey-7',
            };
        }
        case FileEventType.FOXGLOVE_URL_GENERATED: {
            return {
                label: `Created Foxglove link${times}`,
                icon: 'sym_o_dataset_linked',
                color: 'grey-7',
            };
        }
        case FileEventType.RENAMED: {
            return {
                label: 'Renamed',
                icon: 'sym_o_edit',
                color: 'primary',
                ...(details.oldFilename !== undefined &&
                details.newFilename !== undefined
                    ? {
                          change: {
                              from: details.oldFilename,
                              to: details.newFilename,
                          },
                      }
                    : {}),
            };
        }
        case FileEventType.MOVED: {
            const acrossProjects =
                event.fromMission?.projectName !== event.toMission?.projectName;
            return {
                label: 'Moved',
                icon: 'sym_o_drive_file_move',
                color: 'primary',
                ...(details.fromMission !== undefined &&
                details.toMission !== undefined
                    ? {
                          change: {
                              from: missionName(
                                  event.fromMission,
                                  acrossProjects,
                              ),
                              to: missionName(event.toMission, acrossProjects),
                          },
                      }
                    : {}),
            };
        }
        case FileEventType.TOPICS_EXTRACTED: {
            return {
                label: `Extracted topics${times}`,
                icon: 'sym_o_topic',
                color: 'grey-7',
            };
        }
        case FileEventType.FILE_CONVERTED: {
            return {
                label: 'Converted',
                icon: 'sym_o_transform',
                color: 'grey-7',
                notes:
                    details.generatedFilename === undefined
                        ? []
                        : [`to ${details.generatedFilename}`],
            };
        }
        case FileEventType.FILE_CONVERTED_FROM: {
            return {
                label: 'Converted',
                icon: 'sym_o_transform',
                color: 'grey-7',
                notes:
                    details.sourceFilename === undefined
                        ? []
                        : [`from ${details.sourceFilename}`],
            };
        }
        case FileEventType.RECOVERY_TRIGGERED: {
            return {
                label: 'Recovery started',
                icon: 'sym_o_build',
                color: 'warning',
                notes:
                    details.triggeredBy === 'AUTOMATIC'
                        ? ['automatically, the file was corrupted']
                        : [],
            };
        }
        default: {
            return {
                label: event.type,
                icon: 'sym_o_history',
                color: 'grey-7',
            };
        }
    }
};

const isExpired = (created: FileEventDto): boolean => {
    const { expiresAt } = detailsOf(created);
    return (
        expiresAt !== undefined && new Date(expiresAt).getTime() <= Date.now()
    );
};

const isRevoked = (entry: AuditLogEntry): boolean =>
    entry.events.some(
        ({ type }) => type === FileEventType.DOWNLOAD_LINK_REVOKED,
    );

/** A download link that still works, if the entry is the row of one. */
export const isActiveLink = (entry: AuditLogEntry): boolean =>
    entry.event.type === FileEventType.DOWNLOAD_LINK_CREATED &&
    !isExpired(entry.event) &&
    !isRevoked(entry);

/** The description of a row, which may stand for several events. */
export const describeEntry = (entry: AuditLogEntry): AuditLogDescription => {
    if (isLinkUse(entry.event))
        return describe(entry.event, linkUsesOf(entry.events));
    if (entry.event.type !== FileEventType.DOWNLOAD_LINK_CREATED)
        return describe(entry.event, entry.events.length);

    const description = describe(entry.event);
    const uses = linkUsesOf(entry.events);
    const [validity = '', ...rest] = description.notes;
    return {
        ...description,
        notes: [
            isRevoked(entry) ? 'revoked' : validity,
            ...(entry.linkUsesUnknown
                ? []
                : [
                      uses === 0
                          ? 'not used'
                          : `used ${uses === 1 ? 'once' : `${uses.toString()} times`}`,
                  ]),
            ...rest,
        ],
    };
};

export const describe = (
    event: FileEventDto,
    count = 1,
): AuditLogDescription => {
    const description = describeType(event, count);
    const { error } = detailsOf(event);
    return {
        ...description,
        notes: [
            ...(description.notes ?? []),
            ...(error === undefined ? [] : [error]),
        ],
    };
};
