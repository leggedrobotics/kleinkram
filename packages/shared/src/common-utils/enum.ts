export enum QueueState {
    AWAITING_UPLOAD = 0,
    AWAITING_PROCESSING = 10,
    PROCESSING = 20,
    DOWNLOADING = 21,
    CONVERTING_AND_EXTRACTING_TOPICS = 22,
    UPLOADING = 23,
    COMPLETED = 30,
    ERROR = 40,
    CORRUPTED = 41,
    CANCELED = 42,
    UNSUPPORTED_FILE_TYPE = 43,
    FILE_ALREADY_EXISTS = 44,
}

export enum FileOrigin {
    GOOGLE_DRIVE = 'GOOGLE_DRIVE',
    UPLOAD = 'UPLOAD',
    CONVERTED = 'CONVERTED',
    UNKNOWN = 'UNKNOWN',
}

export enum FileLocation {
    DRIVE = 'DRIVE',
    S3 = 'S3',
}

export enum UserRole {
    /**
     * A user with full access to all resources.
     * This role is reserved for system administrators and
     * should not be assigned in regular use.
     *
     */
    ADMIN = 'ADMIN',

    /**
     * A regular user with no special permissions.
     * This is the default role for new users.
     *
     */
    USER = 'USER',
}

export enum AccessGroupType {
    /**
     * A group that is created by the system. Users are added
     * to this group automatically based on their email domain.
     *
     * Example: All users with an email ending in `@example.com`
     * are automatically added to the `AFFILIATION` group with
     * the name `example.com`.
     *
     * Affiliation groups are created by the system and cannot
     * be deleted or modified. They may be granted some global
     * permissions (e.g., project create permission).
     *
     */
    AFFILIATION = 'AFFILIATION',

    /**
     * A group that is created by the system. Every user has
     * their own primary group. Primary groups are created
     * by the system and cannot be deleted or modified.
     *
     * Primary groups are used to store permissions that are
     * specific to a single user.
     *
     */
    PRIMARY = 'PRIMARY',

    /**
     * A group created via API or the UI. These groups can be
     * deleted or modified by the user who created them.
     *
     */
    CUSTOM = 'CUSTOM',

    /**
     * The single system group that stands for every user. Granting it
     * access to a project makes the project public: every user who can
     * log in can read it, including users who sign up later.
     *
     * Membership is implicit, the group has no membership rows. It is
     * created by the system (see `PUBLIC_ACCESS_GROUP`), is hidden
     * from searches, and can only ever be granted READ rights.
     *
     */
    PUBLIC = 'PUBLIC',
}

/** Instance-wide changes made by an admin, recorded in the audit log. */
export enum SystemEventType {
    /** An instance-wide setting changed; details hold the key and both values. */
    SETTING_CHANGED = 'SETTING_CHANGED',
    /** An admin started a maintenance job; details hold the job. */
    MAINTENANCE_STARTED = 'MAINTENANCE_STARTED',
    /** An admin changed the email of a user; details hold the user and both addresses. */
    USER_EMAIL_CHANGED = 'USER_EMAIL_CHANGED',
    /** A user created a personal API key; details hold the key's name, hint, access and rights. */
    API_KEY_CREATED = 'API_KEY_CREATED',
    /** A user replaced the secret of a personal API key; details as for `API_KEY_CREATED`. */
    API_KEY_REGENERATED = 'API_KEY_REGENERATED',
    /** A user renamed a personal API key; details hold its hint and both names. */
    API_KEY_RENAMED = 'API_KEY_RENAMED',
    /** A user revoked a personal API key; details hold its name and hint. */
    API_KEY_REVOKED = 'API_KEY_REVOKED',
    /** An admin disabled a user; details hold the user, the reason, what ended and what was transferred. */
    USER_DISABLED = 'USER_DISABLED',
    /** An admin enabled a disabled user again; details hold the user. */
    USER_ENABLED = 'USER_ENABLED',
}

/**
 * The credential behind an audit log event: what the request that caused it
 * authenticated with, or Kleinkram itself.
 */
export enum AuditCredentialKind {
    /** A sign-in to the web app. */
    WEB_SESSION = 'WEB_SESSION',
    /** A sign-in of the CLI with `klein login`. */
    CLI_SESSION = 'CLI_SESSION',
    /** A personal API key; the event also names the key. */
    PERSONAL_API_KEY = 'PERSONAL_API_KEY',
    /** The key of an action run; the event also names the action. */
    ACTION_KEY = 'ACTION_KEY',
    /** Kleinkram itself: the worker, triggers and scheduled jobs. */
    SYSTEM = 'SYSTEM',
}

/** Sign-ins, sign-outs and CLI device logins, recorded in `auth_event`. */
export enum AuthEventType {
    /** A user signed in; details hold the provider or method, the client and whether the account or the device is new. */
    SIGN_IN_SUCCEEDED = 'SIGN_IN_SUCCEEDED',
    /** A sign-in was refused; details hold the reason, the event the attempted identity. */
    SIGN_IN_FAILED = 'SIGN_IN_FAILED',
    /** A user signed out of one session. */
    SIGNED_OUT = 'SIGNED_OUT',
    /** One session ended before its time: by its user, or by Kleinkram after a reused refresh token. */
    SESSION_REVOKED = 'SESSION_REVOKED',
    /** All sessions of a user ended at once: by the user (all others) or by an admin. */
    SESSIONS_REVOKED = 'SESSIONS_REVOKED',
    /** A user approved a CLI login on the activation page. */
    DEVICE_AUTHORIZATION_APPROVED = 'DEVICE_AUTHORIZATION_APPROVED',
    /** A user denied a CLI login on the activation page. */
    DEVICE_AUTHORIZATION_DENIED = 'DEVICE_AUTHORIZATION_DENIED',
}

/**
 * The `code` of a 401 whose credential belongs to a disabled user, so the web
 * app and the CLI can say why instead of asking to sign in again.
 */
export const USER_DISABLED_ERROR_CODE = 'user_disabled';

/** What an admin can hand to another user when disabling a user. */
export enum OwnershipTransferKind {
    /** A trigger, which runs as its creator. */
    TRIGGER = 'TRIGGER',
    /** An action template owned by the user's personal group, with all its versions. */
    TEMPLATE = 'TEMPLATE',
    /** An access group in which the user is the only active member who can edit it. */
    ACCESS_GROUP = 'ACCESS_GROUP',
    /** A project on which the user's personal group is the only group with Delete. */
    PROJECT = 'PROJECT',
}

/** Why a sign-in was refused, stored in the details of `SIGN_IN_FAILED`. */
export enum SignInFailureReason {
    /** The callback did not belong to a login this browser started, or it took too long. */
    LOGIN_NOT_STARTED = 'LOGIN_NOT_STARTED',
    /** The user canceled at the provider or the provider refused. */
    PROVIDER_DENIED = 'PROVIDER_DENIED',
    /** The provider could not be reached or rejected the authorization code. */
    PROVIDER_ERROR = 'PROVIDER_ERROR',
    /** The provider shared no email address. */
    NO_EMAIL = 'NO_EMAIL',
    /** The provider verified none of the account's email addresses. */
    EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED',
    /** The instance only admits internal users and the email is not on an allowed domain. */
    DOMAIN_NOT_ALLOWED = 'DOMAIN_NOT_ALLOWED',
    /** The provider no longer verifies the email stored for the existing user. */
    STORED_EMAIL_NOT_VERIFIED = 'STORED_EMAIL_NOT_VERIFIED',
    /** A user with this email signs in with another provider. */
    ACCOUNT_LINKED_ELSEWHERE = 'ACCOUNT_LINKED_ELSEWHERE',
    /** An admin changed the user's email while the sign-in ran. */
    EMAIL_CHANGED_DURING_SIGN_IN = 'EMAIL_CHANGED_DURING_SIGN_IN',
    /** An admin disabled the user. */
    USER_DISABLED = 'USER_DISABLED',
    /** Anything else. */
    OTHER = 'OTHER',
}

/** The part of Kleinkram an audit log entry belongs to. */
export enum AuditArea {
    FILE = 'file',
    ACCESS = 'access',
    SYSTEM = 'system',
    PROJECT = 'project',
    SIGN_IN = 'sign-in',
}

/**
 * Changes to a project, its missions and their metadata, recorded in the
 * audit log. Updates hold `{ <field>: { before, after } }` in their details,
 * one entry per field that changed.
 */
export enum ProjectEventType {
    PROJECT_CREATED = 'PROJECT_CREATED',
    /** details: `name` */
    PROJECT_RENAMED = 'PROJECT_RENAMED',
    /** details: `description`, `autoConvert`, `foxglovePreviewEnabled`, `autoRecoverMcap` */
    PROJECT_UPDATED = 'PROJECT_UPDATED',
    /** details: `visibility`, `'public'` or `'restricted'` */
    PROJECT_VISIBILITY_CHANGED = 'PROJECT_VISIBILITY_CHANGED',
    /** details: `readme`, with the version, length and SHA-256 of each side and the lines added and removed */
    PROJECT_README_CHANGED = 'PROJECT_README_CHANGED',
    PROJECT_DELETED = 'PROJECT_DELETED',

    /** details: `metadata`, the values the mission was created with by field name */
    MISSION_CREATED = 'MISSION_CREATED',
    /** details: `name` */
    MISSION_RENAMED = 'MISSION_RENAMED',
    /** details: `project`, the names of both projects; the event belongs to the target project */
    MISSION_MOVED = 'MISSION_MOVED',
    MISSION_DELETED = 'MISSION_DELETED',
    /** details: `metadata`, by field name; `before` is null for a value set, `after` for one removed */
    MISSION_METADATA_CHANGED = 'MISSION_METADATA_CHANGED',

    /** details: `name`, `type`, `required`, `description` of the field */
    METADATA_TYPE_CREATED = 'METADATA_TYPE_CREATED',
    /** details: the changed `name`, `type`, `description` and `required` */
    METADATA_TYPE_UPDATED = 'METADATA_TYPE_UPDATED',
    /** details: `name`, `type` and the number of `values` deleted with it */
    METADATA_TYPE_DELETED = 'METADATA_TYPE_DELETED',

    /** details: `name`, `description` */
    CATEGORY_CREATED = 'CATEGORY_CREATED',
    /** details: `name` and the changed `description` */
    CATEGORY_UPDATED = 'CATEGORY_UPDATED',
}

/** The maintenance jobs an admin can start from the System page. */
export enum MaintenanceJob {
    RESET_STORAGE_TAGS = 'RESET_STORAGE_TAGS',
    RECOMPUTE_FILE_SIZES = 'RECOMPUTE_FILE_SIZES',
    RECALCULATE_HASHES = 'RECALCULATE_HASHES',
    REEXTRACT_TOPICS = 'REEXTRACT_TOPICS',
    BACKFILL_RECORDING_TIMES = 'BACKFILL_RECORDING_TIMES',
}

export enum AccessGroupEventType {
    CREATE_GROUP = 'CREATE_GROUP',
    ADD_USER = 'ADD_USER',
    REMOVE_USER = 'REMOVE_USER',
    UPDATE_EXPIRE_DATE = 'UPDATE_EXPIRE_DATE',
    ADD_PROJECT = 'ADD_PROJECT',
    REMOVE_PROJECT = 'REMOVE_PROJECT',
    UPDATE_PROJECT_ACCESS = 'UPDATE_PROJECT_ACCESS',
    PROMOTE_USER = 'PROMOTE_USER',
    DEMOTE_USER = 'DEMOTE_USER',
    DELETE_GROUP = 'DELETE_GROUP',
}

export enum ActionState {
    PENDING = 'PENDING',
    STARTING = 'STARTING',
    PROCESSING = 'PROCESSING',
    STOPPING = 'STOPPING',
    DONE = 'DONE',
    FAILED = 'FAILED',
    UNPROCESSABLE = 'UNPROCESSABLE',
    CANCELED = 'CANCELED',
}

/**
 * The verdict an action reached, orthogonal to its lifecycle {@link ActionState}.
 *
 * `state` answers whether the run reached the end, `severity` answers what it
 * found on the way. A run that completes and reports warnings is `DONE` with
 * severity `WARNING`; it is not a failure and must not be rendered as one.
 */
export enum ActionSeverity {
    OK = 'OK',
    WARNING = 'WARNING',
    ERROR = 'ERROR',
}

/**
 * Who is responsible for a failed action.
 *
 * `USER` failures are fixable by whoever wrote the action or its template
 * (bad image, crashed script, exceeded the quota they configured). `SYSTEM`
 * failures are ours (runner restarts, image pulls, storage) and are the ones
 * that are safe to retry automatically.
 */
export enum ActionFailureOrigin {
    USER = 'USER',
    SYSTEM = 'SYSTEM',
}

/**
 * The severity of a single diagnostic reported by a running action container.
 *
 * Unlike {@link ActionSeverity} there is no `OK`: a diagnostic always says
 * something. `INFO` records a note without coloring the action's verdict.
 */
export enum DiagnosticSeverity {
    INFO = 'INFO',
    WARNING = 'WARNING',
    ERROR = 'ERROR',
}

export enum KeyTypes {
    /** Issued to an action run; valid only while the run lasts. */
    ACTION = 'ACTION',
    /** Created by a user for scripts and the CLI; see `ApiKeyEntity`. */
    PERSONAL = 'PERSONAL',
}

/** Where a login session was started: the web app or the CLI. */
export enum SessionKind {
    WEB = 'WEB',
    CLI = 'CLI',
}

export enum CookieNames {
    AUTH_TOKEN = 'authtoken',
    REFRESH_TOKEN = 'refreshtoken',
    CLI_KEY = 'clikey',
}

export enum FileType {
    BAG = 'BAG',
    MCAP = 'MCAP',
    YAML = 'YAML',
    SVO2 = 'SVO2',
    TUM = 'TUM',
    DB3 = 'DB3',
    MD = 'MD',
    CSV = 'CSV',
    LOG = 'LOG',
    PDF = 'PDF',
    PNG = 'PNG',
    JPEG = 'JPEG',
    WEBP = 'WEBP',
    SVG = 'SVG',
    SBP = 'SBP',
    ALL = 'ALL',
}

export enum Providers {
    GOOGLE = 'google',
    GITHUB = 'github',
    FakeOAuth = 'fake-oauth', // for local dev only
}

export enum DataType {
    STRING = 'STRING',
    NUMBER = 'NUMBER',
    BOOLEAN = 'BOOLEAN',
    DATE = 'DATE',
    LOCATION = 'LOCATION',
    LINK = 'LINK',
    ANY = 'ANY',
}

export enum ArtifactState {
    AWAITING_ACTION = 10,
    UPLOADING = 20,
    UPLOADED = 30,
    ERROR = 40,
    EXPIRED = 50,
}

export enum FileState {
    OK = 'OK',
    CORRUPTED = 'CORRUPTED',
    UPLOADING = 'UPLOADING',
    ERROR = 'ERROR',
    CONVERTING = 'CONVERTING',
    CONVERSION_ERROR = 'CONVERSION_ERROR',
    LOST = 'LOST',
    FOUND = 'FOUND',
    CANCELED = 'CANCELED',
}

/** Which time a date range filter or sort applies to. */
export enum DateField {
    /** Recording time, read from the message timestamps of the data. */
    RECORDED = 'recorded',
    /** When the current version of a file was uploaded. */
    UPLOADED = 'uploaded',
    /** When the entity was created in Kleinkram. */
    CREATED = 'created',
}

export enum HealthStatus {
    HEALTHY = 'Healthy',
    UNHEALTHY = 'Unhealthy',
    UPLOADING = 'Uploading',
}

export enum AccessGroupRights {
    READ = 0,
    CREATE = 10,
    WRITE = 20,
    DELETE = 30,

    _ADMIN = 100,
}

/**
 * The rights that can be granted on a project. `_ADMIN` is excluded: it only
 * stands for system admins in the frontend and must never be stored on a
 * project access entry, where it would rank above DELETE.
 */
export const GRANTABLE_ACCESS_GROUP_RIGHTS: readonly AccessGroupRights[] = [
    AccessGroupRights.READ,
    AccessGroupRights.CREATE,
    AccessGroupRights.WRITE,
    AccessGroupRights.DELETE,
];

export const isGrantableAccessGroupRight = (rights: unknown): boolean =>
    (GRANTABLE_ACCESS_GROUP_RIGHTS as readonly unknown[]).includes(rights);

export enum FileEventType {
    // Lifecycle
    CREATED = 'CREATED',
    DELETED = 'DELETED',

    // Ingestion
    UPLOAD_STARTED = 'UPLOAD_STARTED',
    UPLOAD_COMPLETED = 'UPLOAD_COMPLETED',
    TOPICS_EXTRACTED = 'TOPICS_EXTRACTED',
    FILE_CONVERTED = 'FILE_CONVERTED',
    FILE_CONVERTED_FROM = 'FILE_CONVERTED_FROM',
    FOXGLOVE_URL_GENERATED = 'FOXGLOVE_URL_GENERATED',

    // User Actions
    DOWNLOADED = 'DOWNLOADED',
    RENAMED = 'RENAMED',
    MOVED = 'MOVED',
    RECOVERY_TRIGGERED = 'RECOVERY_TRIGGERED',

    /**
     * A new version of the file finished uploading and became the version the
     * file resolves to. The previous versions stay downloadable.
     */
    VERSION_UPLOADED = 'VERSION_UPLOADED',

    /** An older version became the content of the file again. */
    VERSION_RESTORED = 'VERSION_RESTORED',

    /** A version was deleted, by a user or because its retention was over. */
    VERSION_DELETED = 'VERSION_DELETED',

    /**
     * A user created a download link. Details hold `linkId`, `versionNumber`,
     * `expiresIn` and `expiresAt`.
     */
    DOWNLOAD_LINK_CREATED = 'DOWNLOAD_LINK_CREATED',

    /**
     * Someone downloaded the file with a download link. The event has no
     * actor; details hold `linkId`, `versionNumber` and `linkCreatedBy`, the
     * uuid of the user who created the link.
     */
    DOWNLOAD_LINK_USED = 'DOWNLOAD_LINK_USED',
    /**
     * A download link was revoked before it expired. `details.linkId` names
     * the link.
     */
    DOWNLOAD_LINK_REVOKED = 'DOWNLOAD_LINK_REVOKED',
}

export enum FileSource {
    ACTION = 'Action',
    CLI = 'CLI',
    WEB_INTERFACE = 'Web Interface',
}

export enum ImageSource {
    PULLED = 'pulled',
    CACHED = 'cached',
    LOCALLY_BUILT = 'locally_built',
    LOCALLY_BUILT_LOCAL_ONLY = 'locally_built_local_only',
}

export enum LogType {
    STDOUT = 'stdout',
    STDERR = 'stderr',
}

/** Who can see and run an action template. */
export enum TemplateVisibility {
    /** Every signed-in user. */
    EVERYONE = 'EVERYONE',

    /**
     * Users with any access to the owning project, or the members of the
     * owning access group.
     */
    OWNER = 'OWNER',
}

/** What owns an action template. */
export enum TemplateOwnerKind {
    GROUP = 'GROUP',
    PROJECT = 'PROJECT',
}

export enum TriggerType {
    WEBHOOK = 'WEBHOOK',
    TIME = 'TIME',
    FILE = 'FILE',
    CORRUPTED_FILE = 'CORRUPTED_FILE',

    /** Another action in the trigger's mission finished. */
    ACTION_COMPLETED = 'ACTION_COMPLETED',
}

export enum TriggerEvent {
    UPLOAD = 'UPLOAD',
    RENAME = 'RENAME',
    MOVE = 'MOVE',
    DELETE = 'DELETE',

    /** A new version of the file became the current one. */
    NEW_VERSION = 'NEW_VERSION',

    /** Ingestion found the file's current version corrupted. */
    CORRUPTED = 'CORRUPTED',
}

export enum ActionTriggerSource {
    MANUAL = 'MANUAL',
    CRON = 'CRON',
    WEBHOOK = 'WEBHOOK',
    FILE_EVENT = 'FILE_EVENT',
    ACTION_COMPLETED = 'ACTION_COMPLETED',
}
