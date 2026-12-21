import { USER_DISABLED_ERROR_CODE } from '@kleinkram/shared';
import axios, { AxiosRequestConfig, RawAxiosResponseHeaders } from 'axios';
import { parseISO } from 'date-fns';
import { recordServerDate } from 'src/services/clock-skew';
import { ref } from 'vue';

// eslint-disable-next-line @typescript-eslint/naming-convention
import BUILD_INFO from '../build';
import ENV from '../environment';

const isoDateRegex =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d*)?(?:[-+]\d{2}:?\d{2}|Z)?$/;

const isIsoDateString = (value: unknown): value is string => {
    return typeof value === 'string' && isoDateRegex.test(value);
};

/**
 * Whether an object is a metadata value (`MetadataDto`) whose type is not
 * DATE. Its `value` is text the user typed and stays a string, even when it
 * looks like an ISO date: `2024-05-13T10:30:00Z` must not come back as
 * `…:00.000Z`, and `2024-13-01T00:00:00Z` not as an invalid `Date`.
 */
const isTextMetadataValue = (data: object): boolean => {
    const type = (data as { type?: unknown }).type;
    if (type === null || typeof type !== 'object') return false;
    const datatype = (type as { datatype?: unknown }).datatype;
    return typeof datatype === 'string' && datatype !== 'DATE';
};

/**
 * Recursively parse ISO strings to Date objects
 * while ignoring all other JSON fields.
 *
 * @param data any JSON object
 *
 */

const handleDates = <T extends JSON | null | undefined>(data: T): T | Date => {
    if (isIsoDateString(data)) return parseISO(data);
    if (data === null || typeof data !== 'object') return data;

    const keepValue = isTextMetadataValue(data);
    for (const [key, value] of Object.entries(data)) {
        if (keepValue && key === 'value') continue;
        // @ts-expect-error this is a hack to make the type checker happy
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        if (isIsoDateString(value)) data[key] = parseISO(value);
        else if (typeof value === 'object') handleDates(value);
    }

    return data;
};

const axiosInstance = axios.create({
    baseURL: ENV.BACKEND_URL,
    withCredentials: true,
    timeout: 1000 * 60 * 30,
});

/**
 * The version the API reported in its last `kleinkram-version` header.
 * Undefined until such a response arrives, so the app never claims a
 * version the API did not send.
 */
export const kleinkramVersion = ref<string | undefined>();

/**
 * False while requests fail without any response (API down, restarting,
 * or blocked by CORS). Set back to true by the next response.
 */
export const apiReachable = ref(true);

/**
 * True once the server answered 426 Upgrade Required: it no longer accepts
 * this page's version, so only a reload helps.
 */
export const clientRejected = ref(false);

/**
 * True once the server answered 401 with `code: user_disabled`: an admin
 * disabled the account, so refreshing the session cannot help.
 */
export const accountDisabled = ref(false);

const validVersion = /^\d+\.\d+\.\d+$/;

const setVersion = (headers: RawAxiosResponseHeaders): void => {
    const version = headers['kleinkram-version'] as string | undefined;
    if (version !== undefined && validVersion.test(version)) {
        kleinkramVersion.value = version;
    }
};

const HEALTH_POLL_MS = 5000;
let healthPoll: ReturnType<typeof setInterval> | undefined;

const markReachable = (): void => {
    apiReachable.value = true;
    if (healthPoll !== undefined) {
        clearInterval(healthPoll);
        healthPoll = undefined;
    }
};

/** Poll the health endpoint until the API answers again. */
const markUnreachable = (): void => {
    apiReachable.value = false;
    healthPoll ??= setInterval(() => {
        axios
            .get(`${ENV.BACKEND_URL}/api/health`)
            .then((response) => {
                setVersion(response.headers);
                markReachable();
            })
            .catch(() => {
                // still down, keep polling
            });
    }, HEALTH_POLL_MS);
};

type OriginalRequest = AxiosRequestConfig & {
    isRetryWithRefreshedToken?: boolean;
};

type AxiosInterceptorParameters = Parameters<
    typeof axiosInstance.interceptors.response.use
>;

/**
 * The refresh in flight, shared by all requests that fail at the same time.
 * The server rotates the refresh token on each refresh, so one refresh for a
 * burst of 401s keeps the browser on a single token.
 */
let refreshInFlight: Promise<unknown> | undefined;

const refreshSession = async (): Promise<void> => {
    refreshInFlight ??= axios
        .post(
            `${ENV.BACKEND_URL}/auth/refresh-token`,
            {},
            { withCredentials: true },
        )
        .finally(() => {
            refreshInFlight = undefined;
        });
    await refreshInFlight;
};

const refreshAccessTokenAndRetry: AxiosInterceptorParameters[1] = async (
    error,
) => {
    if (!axios.isAxiosError(error)) throw error as Error;

    const originalRequest: OriginalRequest | undefined = error.config;
    if (originalRequest === undefined) throw error as Error;

    // we set the version if the error is a response error
    if (error.response) {
        const headers = error.response.headers;
        setVersion(headers);
        recordServerDate(headers);
        markReachable();
        if (error.response.status === 426) clientRejected.value = true;
    } else if (error.code === 'ERR_NETWORK') {
        markUnreachable();
    }

    // if the error is not a 401 error, we throw it
    // as refreshing the token is not necessary
    if (error.response?.status !== 401) throw error as Error;

    if (
        (error.response.data as { code?: string } | undefined)?.code ===
        USER_DISABLED_ERROR_CODE
    ) {
        accountDisabled.value = true;
        throw error as Error;
    }

    // Do not retry calls to the refresh-token endpoint itself
    if (originalRequest.url?.includes('auth/refresh-token'))
        throw error as Error;

    // throw if the original request has already been retried
    if (originalRequest.isRetryWithRefreshedToken) throw error as Error;

    // we set the _retry property to true to avoid an infinite loop,
    // and we refresh the access token
    originalRequest.isRetryWithRefreshedToken = true;

    try {
        await refreshSession();
    } catch (refreshError) {
        if (
            axios.isAxiosError(refreshError) &&
            (refreshError.response?.data as { code?: string } | undefined)
                ?.code === USER_DISABLED_ERROR_CODE
        ) {
            accountDisabled.value = true;
        }
        throw refreshError;
    }

    // retry through the instance, so the response gets the same handling
    // (dates parsed, version read) as any other; the flag above prevents a
    // second retry
    return axiosInstance(originalRequest);
};

const parseResponse: AxiosInterceptorParameters[0] = (response) => {
    const headers = response.headers;
    setVersion(headers);
    recordServerDate(headers);
    markReachable();
    handleDates(response.data);
    return response;
};

/*
 *
 * We augment the axios instance with an interceptor.
 * This interceptor will refresh the access token if it is expired.
 *
 * The interceptor will also parse the response and convert all ISO strings
 * to Date objects ensuring that the frontend always works with Date objects.
 *
 */
axiosInstance.interceptors.response.use(
    parseResponse,
    refreshAccessTokenAndRetry,
);

axiosInstance.interceptors.request.use((config) => {
    config.headers['Kleinkram-Client-Version'] = BUILD_INFO.version;
    return config;
});

export default axiosInstance;
