// The subpath keeps the decorators of the package root (and @nestjs/swagger)
// out of every module that only reads the environment.
import { normalizeDockerNamespace } from '@kleinkram/validation/docker-image.validation';

/**
 * Ensures extracted environment variable is a string
 *
 * @param key - environment variable name
 * @returns environment variable as string
 */
function asString(key: string): string {
    const value = process.env[key];
    if (value === undefined) {
        const message = `The environment variable "${key}" cannot be "undefined".`;
        throw new Error(message);
    }

    return value;
}

const PLACEHOLDER_SECRETS = new Set([
    'change-me',
    'changeme',
    'secret',
    'password',
]);

/** The `JWT_SECRET` of the `.env` in the repository. */
const DEV_ONLY_JWT_SECRET = 'dev-only-jwt-secret-do-not-use-in-deployments';

function assertNoPlaceholder(key: string, value: string): void {
    if (PLACEHOLDER_SECRETS.has(value.trim().toLowerCase())) {
        throw new Error(
            `The environment variable "${key}" holds the placeholder "${value}". Set it to a random value, e.g. the output of \`openssl rand -hex 32\`.`,
        );
    }
}

/**
 * Reads a secret and refuses known placeholders and, with `minLength`,
 * values too short to resist guessing.
 *
 * @param key - environment variable name
 * @param minLength - minimal number of characters; 0 checks only for placeholders
 * @returns environment variable as string
 */
export function asSecret(key: string, minLength = 32): string {
    const value = asString(key);
    assertNoPlaceholder(key, value);
    if (value.length < minLength) {
        throw new Error(
            `The environment variable "${key}" must hold at least ${String(minLength)} characters. Generate one with \`openssl rand -hex 32\`.`,
        );
    }
    return value;
}

/**
 * Reads a number. The whole value must be one, so that `1,000` or `5s` is
 * refused instead of read as 1 or 5.
 *
 * @param key - environment variable name
 * @returns environment variable as number
 */
function asNumber(key: string): number {
    const stringValue = asString(key);
    // Number() reads an empty or blank string as 0
    const numberValue = stringValue.trim() === '' ? NaN : Number(stringValue);

    if (!Number.isFinite(numberValue)) {
        const message = `The environment variable "${key}" has to hold a number - not "${stringValue}"`;
        throw new Error(message);
    }

    return numberValue;
}

/**
 * Ensures extracted environment variable is a boolean
 *
 * @param key - environment variable name
 * @returns environment variable as boolean
 */
function asBoolean(key: string): boolean {
    const stringVariable = asString(key);
    if (!(stringVariable === 'true' || stringVariable === 'false')) {
        const message = `The environment variable "${key}" has to hold a stringified boolean value - not ${stringVariable}`;
        throw new Error(message);
    }
    return stringVariable === 'true';
}

/**
 * Returns environment variable as string or undefined if not set
 *
 * @param key - environment variable name
 * @returns environment variable as string or undefined
 */
function asOptionalString(key: string): string | undefined {
    const value = process.env[key];
    if (value === undefined || value === '') {
        return undefined;
    }
    return value;
}

/**
 * The Express `trust proxy` setting for `TRUST_PROXY`: `false` when unset, the
 * number of proxies for a number, otherwise the addresses or subnets of the
 * proxies (e.g. `10.0.0.0/8, loopback`). `true` is refused: it would take the
 * client address from the first `X-Forwarded-For` entry, which any client
 * can write.
 *
 * @param value - the raw value of `TRUST_PROXY`
 * @returns the value for `app.set('trust proxy', …)`
 */
export function trustProxy(value: string | undefined): false | number | string {
    if (value === undefined || value.trim() === 'false') return false;
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    if (trimmed === 'true') {
        throw new Error(
            'TRUST_PROXY=true would let any client set its own address; give the number of proxies or their addresses instead',
        );
    }
    return trimmed;
}

export default {
    /**
     * @returns database name
     */
    get DB_DATABASE(): string {
        return asString('DB_DATABASE');
    },
    /**
     * @returns database admin user
     */
    get DB_USER(): string {
        return asString('DB_USER');
    },
    /**
     * @returns database admin password
     */
    get DB_PASSWORD(): string {
        return asSecret('DB_PASSWORD', 0);
    },
    /**
     * @returns database port
     */
    get DB_PORT(): number {
        return asNumber('DB_PORT');
    },
    /**
     * @returns database host name
     * @example database
     */
    get DB_HOST(): string {
        return asString('DB_HOST');
    },
    /**
     * @returns the maximum number of connections the process opens to the
     * database, or undefined to use the default of the API or the worker
     */
    get DB_POOL_SIZE(): number | undefined {
        if (asOptionalString('DB_POOL_SIZE') === undefined) return undefined;
        const size = asNumber('DB_POOL_SIZE');
        if (!Number.isInteger(size) || size < 1) {
            throw new Error(
                `The environment variable "DB_POOL_SIZE" has to be a positive integer - not ${String(size)}`,
            );
        }
        return size;
    },
    get SEED(): boolean {
        if (process.env.SEED === undefined) {
            return false;
        }
        return asBoolean('SEED');
    },
    /**
     * @returns whether application runs in development mode
     */
    get DEV(): boolean {
        return asBoolean('DEV');
    },

    /**
     * Whether the API compresses its responses (gzip or Brotli). Defaults to
     * `true`; set to `false` when a reverse proxy in front of the API already
     * compresses responses.
     *
     * @returns whether response compression is enabled
     */
    get TRUST_PROXY(): false | number | string {
        return trustProxy(asOptionalString('TRUST_PROXY'));
    },

    get API_COMPRESSION_ENABLED(): boolean {
        if (asOptionalString('API_COMPRESSION_ENABLED') === undefined) {
            return true;
        }
        return asBoolean('API_COMPRESSION_ENABLED');
    },

    /**
     * Whether the queue consumer runs the hourly backfill of per-topic
     * statistics (first and last seen, coverage, frequency) for files ingested
     * before they were stored. Off unless set to `true`, so it can be rolled
     * out one deployment at a time.
     *
     * @returns whether the topic stats backfill cron is enabled
     */
    get TOPIC_STATS_BACKFILL(): boolean {
        if (asOptionalString('TOPIC_STATS_BACKFILL') === undefined) {
            return false;
        }
        return asBoolean('TOPIC_STATS_BACKFILL');
    },

    /**
     * Whether the queue consumer runs the hourly backfill that indexes the
     * attachments of MCAP files ingested before attachments were indexed.
     * Off unless set to `true`, so it can be rolled out one deployment at a
     * time.
     *
     * @returns whether the attachment index backfill cron is enabled
     */
    get ATTACHMENT_INDEX_BACKFILL(): boolean {
        if (asOptionalString('ATTACHMENT_INDEX_BACKFILL') === undefined) {
            return false;
        }
        return asBoolean('ATTACHMENT_INDEX_BACKFILL');
    },

    /**
     * How long the queue consumer may take to read the summary section of an
     * MCAP, including the heads of its attachment records. The summary is a
     * small part of even the largest recording, so the limit does not grow
     * with the file.
     *
     * @returns the limit in milliseconds
     */
    get MCAP_SUMMARY_READ_TIMEOUT_MS(): number {
        if (
            asOptionalString('MCAP_SUMMARY_READ_TIMEOUT_SECONDS') === undefined
        ) {
            return 5 * 60 * 1000;
        }
        const seconds = asNumber('MCAP_SUMMARY_READ_TIMEOUT_SECONDS');
        // Node fires timers above 2^31 - 1 ms after 1 ms instead.
        const maxSeconds = Math.floor((2 ** 31 - 1) / 1000);
        if (!(seconds > 0 && seconds <= maxSeconds)) {
            throw new Error(
                `The environment variable "MCAP_SUMMARY_READ_TIMEOUT_SECONDS" has to be a number of seconds above 0 and at most ${String(maxSeconds)} - not ${String(seconds)}`,
            );
        }
        return seconds * 1000;
    },

    /**
     * @returns backend port for lambda functions
     */
    get SERVER_PORT(): number {
        return asNumber('SERVER_PORT');
    },

    get S3_ACCESS_KEY(): string {
        return asString('S3_ACCESS_KEY');
    },

    get S3_SECRET_KEY(): string {
        return asSecret('S3_SECRET_KEY', 0);
    },

    get S3_DATA_BUCKET_NAME(): string {
        return asString('S3_DATA_BUCKET_NAME');
    },
    get S3_ENDPOINT(): string {
        return asString('S3_ENDPOINT');
    },

    get S3_REGION(): string | undefined {
        return asOptionalString('S3_REGION');
    },

    get S3_ENDPOINT_INTERNAL(): string | undefined {
        return asOptionalString('S3_ENDPOINT_INTERNAL');
    },

    /**
     * SeaweedFS filer, used to move uploads to their final key without copying
     * them and, over gRPC, to read the storage capacity. Optional, see
     * `filerEndpoint` and `filerGrpcAddress`.
     */
    get S3_FILER_ENDPOINT(): string | undefined {
        return asOptionalString('S3_FILER_ENDPOINT');
    },

    get GOOGLE_CLIENT_ID(): string | undefined {
        return asOptionalString('GOOGLE_CLIENT_ID');
    },
    get GOOGLE_CLIENT_SECRET(): string | undefined {
        return asOptionalString('GOOGLE_CLIENT_SECRET');
    },

    get GITHUB_CLIENT_ID(): string | undefined {
        return asOptionalString('GITHUB_CLIENT_ID');
    },

    get GITHUB_CLIENT_SECRET(): string | undefined {
        return asOptionalString('GITHUB_CLIENT_SECRET');
    },

    /**
     * Issuer of the OpenID Connect provider, exactly as its discovery
     * document states it. OIDC login is on when this, `OIDC_CLIENT_ID` and
     * `OIDC_CLIENT_SECRET` are set.
     */
    get OIDC_ISSUER(): string | undefined {
        return asOptionalString('OIDC_ISSUER');
    },

    get OIDC_CLIENT_ID(): string | undefined {
        return asOptionalString('OIDC_CLIENT_ID');
    },

    get OIDC_CLIENT_SECRET(): string | undefined {
        return asOptionalString('OIDC_CLIENT_SECRET');
    },

    /**
     * How the API authenticates at the token endpoint of the OpenID Connect
     * provider: `client_secret_basic` (default) or `client_secret_post`.
     */
    get OIDC_TOKEN_ENDPOINT_AUTH_METHOD(): string | undefined {
        return asOptionalString('OIDC_TOKEN_ENDPOINT_AUTH_METHOD');
    },

    /** name of the provider on the login button */
    get OIDC_DISPLAY_NAME(): string {
        return asOptionalString('OIDC_DISPLAY_NAME') ?? 'SSO';
    },

    /**
     * Whether an email without the `email_verified` claim counts as
     * verified, for providers that only issue addresses they verified but
     * do not send the claim. An `email_verified` of `false` never counts.
     */
    get OIDC_ASSUME_EMAIL_VERIFIED(): boolean {
        return asOptionalString('OIDC_ASSUME_EMAIL_VERIFIED') === undefined
            ? false
            : asBoolean('OIDC_ASSUME_EMAIL_VERIFIED');
    },

    /**
     * Root secret from which the keys for access tokens, refresh tokens and
     * Foxglove links are derived. Changing it signs every user out.
     */
    get JWT_SECRET(): string {
        const secret = asSecret('JWT_SECRET');
        // the tracked .env is public, so its secret only serves local stacks
        if (
            secret.trim() === DEV_ONLY_JWT_SECRET &&
            process.env.DEV !== 'true'
        ) {
            throw new Error(
                'The environment variable "JWT_SECRET" holds the development secret of the repository, which only works with DEV=true. Set it to the output of `openssl rand -hex 32`.',
            );
        }
        return secret;
    },

    get FRONTEND_URL(): string {
        return asString('FRONTEND_URL');
    },

    get BACKEND_URL(): string {
        return asString('BACKEND_URL');
    },

    /**
     * Whether users can import files and folders from Google Drive. Off unless
     * set to `true`: the API then refuses `POST /files/import/drive` and the
     * web interface hides the option. Folders also need `GOOGLE_KEY_FILE`.
     *
     * @returns whether the Google Drive import is enabled
     */
    get GOOGLE_DRIVE_IMPORT_ENABLED(): boolean {
        if (asOptionalString('GOOGLE_DRIVE_IMPORT_ENABLED') === undefined) {
            return false;
        }
        return asBoolean('GOOGLE_DRIVE_IMPORT_ENABLED');
    },

    get GOOGLE_KEY_FILE(): string {
        return asString('GOOGLE_KEY_FILE');
    },

    get ARTIFACTS_UPLOADER_IMAGE(): string {
        return asString('ARTIFACTS_UPLOADER_IMAGE');
    },

    /**
     * Tag suffix of the images of system actions, which their templates store
     * as `-latest`. CI pushes `-latest` from `main` and `-dev` from `dev`.
     *
     * @returns the suffix, by default `dev` with `DEV` and `latest` otherwise
     * @example dev
     */
    get SYSTEM_ACTION_IMAGE_TAG(): string {
        return (
            asOptionalString('SYSTEM_ACTION_IMAGE_TAG') ??
            (asBoolean('DEV') ? 'dev' : 'latest')
        );
    },

    get S3_ARTIFACTS_BUCKET_NAME(): string {
        return asString('S3_ARTIFACTS_BUCKET_NAME');
    },

    /**
     * Bucket holding the single-file scripts submitted through
     * `klein action run-script`.
     *
     * Unlike the other three buckets this one falls back to a default instead
     * of throwing, so that an existing deployment keeps booting after an
     * upgrade without first adding the variable to its environment.
     */
    get S3_SCRIPTS_BUCKET_NAME(): string {
        return asOptionalString('S3_SCRIPTS_BUCKET_NAME') ?? 'action-scripts';
    },

    get DOCS_URL(): string {
        return asString('DOCS_URL');
    },

    /**
     * @returns base URL of the Loki instance storing action logs
     * @example http://loki:3100
     */
    get LOKI_URL(): string {
        return asOptionalString('LOKI_URL') ?? 'http://loki:3100';
    },

    get VITE_USE_FAKE_OAUTH_FOR_DEVELOPMENT(): boolean {
        return asBoolean('VITE_USE_FAKE_OAUTH_FOR_DEVELOPMENT');
    },

    get ACCESS_CONFIG_PATH(): string | undefined {
        return asOptionalString('ACCESS_CONFIG_PATH');
    },

    /**
     * The Docker Hub namespace action images must be in. Empty: no restriction.
     *
     * `VITE_DOCKER_HUB_NAMESPACE` is the old name. It also counts while the new
     * one is set but blank, so a deployment that only sets the old name keeps
     * its restriction.
     *
     * @returns Docker Hub namespace for image validation, normalized
     * @example rslethz
     */
    get DOCKER_HUB_NAMESPACE(): string {
        return (
            normalizeDockerNamespace(process.env.DOCKER_HUB_NAMESPACE) ||
            normalizeDockerNamespace(process.env.VITE_DOCKER_HUB_NAMESPACE)
        );
    },
};
