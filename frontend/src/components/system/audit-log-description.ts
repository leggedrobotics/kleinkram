import type { SystemAuditLogEntryDto } from '@kleinkram/api-dto/types/system-audit-log.dto';
import {
    AccessGroupEventType,
    AccessGroupRights,
    AuditArea,
    AuthEventType,
    FileEventType,
    MaintenanceJob,
    ProjectEventType,
    SystemEventType,
} from '@kleinkram/shared';
import { accessGroupRightsMap } from 'src/services/generic';
import {
    signInFailureLabel,
    signInMethodLabel,
} from 'src/services/sign-in-labels';

/** A sentence in parts, so names can be set in bold. */
export interface DescriptionPart {
    text: string;
    strong?: boolean;
}

export const MAINTENANCE_JOB_LABELS: Record<MaintenanceJob, string> = {
    [MaintenanceJob.BACKFILL_RECORDING_TIMES]: 'Backfill recording times',
    [MaintenanceJob.REEXTRACT_TOPICS]: 'Fix missing topics',
    [MaintenanceJob.RECOMPUTE_FILE_SIZES]: 'Recompute file sizes',
    [MaintenanceJob.RECALCULATE_HASHES]: 'Recalculate hashes',
    [MaintenanceJob.RESET_STORAGE_TAGS]: 'Reset storage tags',
};

const SETTING_LABELS: Record<string, string> = {
    foxglovePreviewEnabled: 'the Foxglove preview',
};

export const AREA_LABELS: Record<AuditArea, string> = {
    [AuditArea.FILE]: 'Files',
    [AuditArea.ACCESS]: 'Access',
    [AuditArea.SYSTEM]: 'System',
    [AuditArea.PROJECT]: 'Projects',
    [AuditArea.SIGN_IN]: 'Sign-ins',
};

const text = (value: string): DescriptionPart => ({ text: value });
const strong = (value: string): DescriptionPart => ({
    text: value,
    strong: true,
});

const rightsOf = (value: unknown): string =>
    typeof value === 'number' && value in accessGroupRightsMap
        ? accessGroupRightsMap[value as AccessGroupRights]
        : 'access';

const string = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/** The name of a user or project the details refer to by UUID. */
const nameOf = (entry: SystemAuditLogEntryDto, uuid: unknown): string =>
    entry.references.find((reference) => reference.uuid === uuid)?.name ??
    'a deleted item';

const describeFile = (entry: SystemAuditLogEntryDto): DescriptionPart[] => {
    const file = strong(entry.target.name);
    const { details } = entry;
    const version = string(details.versionNumber);
    switch (entry.type as FileEventType) {
        case FileEventType.CREATED: {
            return [text('Created '), file];
        }
        case FileEventType.DELETED: {
            return [text('Deleted '), file];
        }
        case FileEventType.UPLOAD_STARTED: {
            return [text('Started uploading '), file];
        }
        case FileEventType.UPLOAD_COMPLETED: {
            return [text('Uploaded '), file];
        }
        case FileEventType.TOPICS_EXTRACTED: {
            return [text('Read the topics of '), file];
        }
        case FileEventType.FILE_CONVERTED: {
            return [text('Converted '), file, text(' to MCAP')];
        }
        case FileEventType.FILE_CONVERTED_FROM: {
            return [text('Created '), file, text(' by conversion')];
        }
        case FileEventType.FOXGLOVE_URL_GENERATED: {
            return [text('Opened '), file, text(' in Foxglove')];
        }
        case FileEventType.DOWNLOADED: {
            return [text('Downloaded '), file];
        }
        case FileEventType.RENAMED: {
            return [
                text('Renamed '),
                strong(string(details.oldFilename) || entry.target.name),
                text(' to '),
                strong(string(details.newFilename) || entry.target.name),
            ];
        }
        case FileEventType.MOVED: {
            return [text('Moved '), file, text(' to another mission')];
        }
        case FileEventType.RECOVERY_TRIGGERED: {
            return [text('Started the recovery of '), file];
        }
        case FileEventType.VERSION_UPLOADED: {
            return [text(`Uploaded version ${version} of `), file];
        }
        case FileEventType.VERSION_RESTORED: {
            return [text('Restored an older version of '), file];
        }
        case FileEventType.VERSION_DELETED: {
            return [text(`Deleted version ${version} of `), file];
        }
        default: {
            return [text(`${entry.type} `), file];
        }
    }
};

const describeAccess = (entry: SystemAuditLogEntryDto): DescriptionPart[] => {
    const group = strong(entry.target.name);
    const { details } = entry;
    const user = strong(nameOf(entry, details.userUuid));
    const project = strong(nameOf(entry, details.projectUuid));
    switch (entry.type as AccessGroupEventType) {
        case AccessGroupEventType.CREATE_GROUP: {
            return [text('Created the group '), group];
        }
        case AccessGroupEventType.DELETE_GROUP: {
            return [text('Deleted the group '), group];
        }
        case AccessGroupEventType.ADD_USER: {
            return [text('Added '), user, text(' to '), group];
        }
        case AccessGroupEventType.REMOVE_USER: {
            const users = Array.isArray(details.userUuids)
                ? (details.userUuids as unknown[])
                : [];
            return [
                text('Removed '),
                strong(
                    users.length === 1
                        ? nameOf(entry, users[0])
                        : `${String(users.length)} users`,
                ),
                text(' from '),
                group,
            ];
        }
        case AccessGroupEventType.UPDATE_EXPIRE_DATE: {
            return [text('Changed when '), user, text(' leaves '), group];
        }
        case AccessGroupEventType.PROMOTE_USER: {
            return [text('Let '), user, text(' edit '), group];
        }
        case AccessGroupEventType.DEMOTE_USER: {
            return [text('Took editing '), group, text(' away from '), user];
        }
        case AccessGroupEventType.ADD_PROJECT: {
            return [
                text('Gave '),
                group,
                text(` ${rightsOf(details.rights)} on `),
                project,
            ];
        }
        case AccessGroupEventType.UPDATE_PROJECT_ACCESS: {
            return [
                text('Changed the rights of '),
                group,
                text(' on '),
                project,
                text(` to ${rightsOf(details.rights)}`),
            ];
        }
        case AccessGroupEventType.REMOVE_PROJECT: {
            return [text('Removed '), group, text(' from '), project];
        }
        default: {
            return [text(`${entry.type} `), group];
        }
    }
};

const API_KEY_VERBS: Partial<Record<SystemEventType, string>> = {
    [SystemEventType.API_KEY_CREATED]: 'Created',
    [SystemEventType.API_KEY_REGENERATED]: 'Regenerated',
    [SystemEventType.API_KEY_REVOKED]: 'Revoked',
};

interface Change {
    before: unknown;
    after: unknown;
}

const isChange = (value: unknown): value is Change =>
    typeof value === 'object' &&
    value !== null &&
    'before' in value &&
    'after' in value;

const MAX_VALUE_LENGTH = 60;

/** A recorded value as the log shows it, cut short if long. */
const valueText = (value: unknown): string => {
    if (value === null || value === undefined || value === '') return 'empty';
    if (typeof value === 'boolean') return value ? 'on' : 'off';
    const text =
        typeof value === 'string' || typeof value === 'number'
            ? String(value)
            : JSON.stringify(value);
    return text.length > MAX_VALUE_LENGTH
        ? `${text.slice(0, MAX_VALUE_LENGTH - 1)}…`
        : text;
};

const PROJECT_FIELD_LABELS: Record<string, string> = {
    description: 'description',
    autoConvert: 'convert to MCAP',
    foxglovePreviewEnabled: 'Foxglove preview',
    autoRecoverMcap: 'MCAP recovery',
};

/** `field old → new`, one part per changed field, separated by commas. */
const changeList = (
    changes: [string, Change][],
    label: (field: string) => string,
): DescriptionPart[] =>
    changes.flatMap(([field, { before, after }], index) => [
        ...(index > 0 ? [text(', ')] : []),
        text(`${label(field)} `),
        ...(before === null || before === undefined
            ? []
            : [text(`${valueText(before)} → `)]),
        strong(valueText(after)),
    ]);

const changesOf = (details: Record<string, unknown>): [string, Change][] =>
    Object.entries(details).filter((pair): pair is [string, Change] =>
        isChange(pair[1]),
    );

const describeMetadataValues = (
    mission: DescriptionPart,
    changes: [string, Change][],
): DescriptionPart[] => [
    text('Changed the metadata of '),
    mission,
    text(': '),
    ...changes.flatMap(([field, { before, after }], index) => [
        ...(index > 0 ? [text(', ')] : []),
        ...(after === null
            ? [text('removed '), strong(field)]
            : before === null
              ? [text(`${field} → `), strong(valueText(after))]
              : [
                    text(`${field} ${valueText(before)} → `),
                    strong(valueText(after)),
                ]),
    ]),
];

const FIELD_CHANGE_LABELS: Record<string, string> = {
    name: 'name',
    type: 'type',
    description: 'description',
    required: 'required',
};

const describeReadme = (
    project: DescriptionPart,
    details: Record<string, unknown>,
): DescriptionPart[] => {
    const readme = isChange(details.readme) ? details.readme : undefined;
    if (!readme?.before) return [text('Added a README to '), project];
    if (!readme.after) return [text('Deleted the README of '), project];
    const lines = details.lines as { added?: number; removed?: number };
    return [
        text('Edited the README of '),
        project,
        text(
            ` (+${String(lines.added ?? 0)} −${String(lines.removed ?? 0)} lines)`,
        ),
    ];
};

const describeProject = (entry: SystemAuditLogEntryDto): DescriptionPart[] => {
    const { details } = entry;
    const target = strong(entry.target.name);
    const rename = isChange(details.name) ? details.name : undefined;
    switch (entry.type as ProjectEventType) {
        case ProjectEventType.PROJECT_CREATED: {
            return [text('Created the project '), target];
        }
        case ProjectEventType.PROJECT_RENAMED:
        case ProjectEventType.MISSION_RENAMED: {
            const kind =
                (entry.type as ProjectEventType) ===
                ProjectEventType.PROJECT_RENAMED
                    ? 'project'
                    : 'mission';
            return [
                text(`Renamed the ${kind} `),
                strong(string(rename?.before)),
                text(' to '),
                strong(string(rename?.after)),
            ];
        }
        case ProjectEventType.PROJECT_UPDATED: {
            return [
                text('Changed '),
                target,
                text(': '),
                ...changeList(
                    changesOf(details),
                    (field) => PROJECT_FIELD_LABELS[field] ?? field,
                ),
            ];
        }
        case ProjectEventType.PROJECT_VISIBILITY_CHANGED: {
            const visibility = isChange(details.visibility)
                ? details.visibility.after
                : undefined;
            return visibility === 'public'
                ? [text('Made '), target, text(' public')]
                : [text('Removed public access from '), target];
        }
        case ProjectEventType.PROJECT_README_CHANGED: {
            return describeReadme(target, details);
        }
        case ProjectEventType.PROJECT_DELETED: {
            return [text('Deleted the project '), target];
        }
        case ProjectEventType.MISSION_CREATED: {
            return [text('Created the mission '), target];
        }
        case ProjectEventType.MISSION_MOVED: {
            const project = isChange(details.project)
                ? details.project
                : undefined;
            return [
                text('Moved '),
                target,
                text(' from '),
                strong(string(project?.before)),
                text(' to '),
                strong(string(project?.after)),
            ];
        }
        case ProjectEventType.MISSION_DELETED: {
            return [text('Deleted the mission '), target];
        }
        case ProjectEventType.MISSION_METADATA_CHANGED: {
            const metadata =
                typeof details.metadata === 'object' && details.metadata
                    ? (details.metadata as Record<string, unknown>)
                    : {};
            return describeMetadataValues(target, changesOf(metadata));
        }
        case ProjectEventType.METADATA_TYPE_CREATED: {
            return [
                text('Added the metadata field '),
                strong(string(details.name)),
                text(` (${string(details.type).toLowerCase()})`),
            ];
        }
        case ProjectEventType.METADATA_TYPE_UPDATED: {
            return [
                text('Changed the metadata field '),
                strong(string(details.field)),
                text(': '),
                ...changeList(
                    changesOf(details),
                    (field) => FIELD_CHANGE_LABELS[field] ?? field,
                ),
            ];
        }
        case ProjectEventType.METADATA_TYPE_DELETED: {
            const values = Number(details.values ?? 0);
            return [
                text('Deleted the metadata field '),
                strong(string(details.name)),
                ...(values > 0
                    ? [
                          text(
                              ` and its value on ${String(values)} ${values === 1 ? 'mission' : 'missions'}`,
                          ),
                      ]
                    : []),
            ];
        }
        case ProjectEventType.CATEGORY_CREATED: {
            return [
                text('Created the category '),
                strong(string(details.name)),
            ];
        }
        case ProjectEventType.CATEGORY_UPDATED: {
            return [
                text('Changed the description of the category '),
                strong(string(details.name)),
            ];
        }
        default: {
            return [text(`${entry.type} `), target];
        }
    }
};

const describeSystem = (entry: SystemAuditLogEntryDto): DescriptionPart[] => {
    const { details } = entry;
    if (
        (entry.type as SystemEventType) === SystemEventType.USER_EMAIL_CHANGED
    ) {
        const user = entry.references.some(
            (reference) => reference.uuid === details.userUuid,
        )
            ? nameOf(entry, details.userUuid)
            : string(details.userName);
        return [
            text('Changed the email of '),
            strong(user),
            text(' from '),
            strong(string(details.from)),
            text(' to '),
            strong(string(details.to)),
        ];
    }
    if (
        (entry.type as SystemEventType) === SystemEventType.USER_DISABLED ||
        (entry.type as SystemEventType) === SystemEventType.USER_ENABLED
    ) {
        const user = entry.references.some(
            (reference) => reference.uuid === details.userUuid,
        )
            ? nameOf(entry, details.userUuid)
            : string(details.userName);
        const disabled =
            (entry.type as SystemEventType) === SystemEventType.USER_DISABLED;
        const reason =
            disabled && typeof details.reason === 'string' && details.reason
                ? [text(`: ${details.reason}`)]
                : [];
        return [
            text(disabled ? 'Disabled ' : 'Enabled '),
            strong(user),
            ...reason,
        ];
    }
    if ((entry.type as SystemEventType) === SystemEventType.API_KEY_RENAMED) {
        return [
            text('Renamed the API key '),
            strong(string(details.previousName)),
            text(` (${string(details.displayHint)}) to `),
            strong(string(details.name)),
        ];
    }
    const apiKeyVerb = API_KEY_VERBS[entry.type as SystemEventType];
    if (apiKeyVerb !== undefined) {
        // `userUuid` names the owner when an admin revoked the key
        const owner =
            details.userUuid === undefined
                ? []
                : [
                      text(' of '),
                      strong(
                          entry.references.some(
                              (reference) =>
                                  reference.uuid === details.userUuid,
                          )
                              ? nameOf(entry, details.userUuid)
                              : string(details.userName),
                      ),
                  ];
        return [
            text(`${apiKeyVerb} the API key `),
            strong(string(details.name)),
            text(` (${string(details.displayHint)})`),
            ...owner,
        ];
    }
    if (
        (entry.type as SystemEventType) === SystemEventType.MAINTENANCE_STARTED
    ) {
        const job = string(details.job);
        const label =
            job in MAINTENANCE_JOB_LABELS
                ? MAINTENANCE_JOB_LABELS[job as MaintenanceJob]
                : job;
        return [text('Started the job '), strong(label)];
    }
    const key = string(details.key);
    const setting = SETTING_LABELS[key] ?? key;
    if (typeof details.to === 'boolean') {
        return [text(`Turned ${setting} ${details.to ? 'on' : 'off'}`)];
    }
    return [text(`Changed ${setting} to `), strong(JSON.stringify(details.to))];
};

const sessionCount = (count: unknown): string =>
    count === 1 ? '1 session' : `${string(count) || 'all'} sessions`;

/** `apiKeyCount` is recorded only when the personal API keys were revoked too. */
const revokedApiKeys = (count: unknown): DescriptionPart[] =>
    typeof count === 'number'
        ? [
              text(
                  ` and revoked ${count === 1 ? '1 personal API key' : `${String(count)} personal API keys`}`,
              ),
          ]
        : [];

const describeSignIn = (entry: SystemAuditLogEntryDto): DescriptionPart[] => {
    const { details } = entry;
    const account = strong(entry.target.name);
    switch (entry.type as AuthEventType) {
        case AuthEventType.SIGN_IN_SUCCEEDED: {
            return [
                text('Signed in with '),
                strong(signInMethodLabel(details.method)),
                text(' on '),
                strong(string(details.device)),
                ...(details.newAccount === true
                    ? [text(' for the first time')]
                    : []),
                ...(details.newDevice === true ? [text(', a new device')] : []),
            ];
        }
        case AuthEventType.SIGN_IN_FAILED: {
            return [
                text('Refused the sign-in of '),
                account,
                text(' with '),
                strong(signInMethodLabel(details.method)),
                text(': '),
                strong(signInFailureLabel(details.reason)),
            ];
        }
        case AuthEventType.SIGNED_OUT: {
            return [text('Signed out')];
        }
        case AuthEventType.SESSION_REVOKED: {
            return details.reason === 'reuse'
                ? [
                      text('Ended a session of '),
                      account,
                      text(': its refresh token was used twice'),
                  ]
                : [text('Signed out one of their other sessions')];
        }
        case AuthEventType.SESSIONS_REVOKED: {
            return details.reason === 'admin'
                ? [
                      text('Signed '),
                      account,
                      text(` out of ${sessionCount(details.count)}`),
                      ...revokedApiKeys(details.apiKeyCount),
                  ]
                : [
                      text(
                          `Signed out of ${sessionCount(details.count)} on other devices`,
                      ),
                      ...revokedApiKeys(details.apiKeyCount),
                  ];
        }
        case AuthEventType.DEVICE_AUTHORIZATION_APPROVED: {
            return [
                text('Approved the CLI login of '),
                strong(string(details.hostname) || 'a computer'),
            ];
        }
        case AuthEventType.DEVICE_AUTHORIZATION_DENIED: {
            return [
                text('Denied the CLI login of '),
                strong(string(details.hostname) || 'a computer'),
            ];
        }
        default: {
            return [text(`${entry.type} `), account];
        }
    }
};

export const describeEntry = (
    entry: SystemAuditLogEntryDto,
): DescriptionPart[] => {
    switch (entry.area) {
        case AuditArea.FILE: {
            return describeFile(entry);
        }
        case AuditArea.ACCESS: {
            return describeAccess(entry);
        }
        case AuditArea.SYSTEM: {
            return describeSystem(entry);
        }
        case AuditArea.PROJECT: {
            return describeProject(entry);
        }
        case AuditArea.SIGN_IN: {
            return describeSignIn(entry);
        }
    }
};

/** The event types an admin can filter by, per area */
export const EVENT_TYPES: Record<AuditArea, string[]> = {
    [AuditArea.FILE]: Object.values(FileEventType),
    [AuditArea.ACCESS]: Object.values(AccessGroupEventType),
    [AuditArea.SYSTEM]: Object.values(SystemEventType),
    [AuditArea.PROJECT]: Object.values(ProjectEventType),
    [AuditArea.SIGN_IN]: Object.values(AuthEventType),
};
