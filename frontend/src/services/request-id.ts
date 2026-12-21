/**
 * The request ID the API returns with every response (`X-Request-Id`). Users
 * quote it when they report a problem; operators find the request in the logs
 * under it.
 *
 * Imports nothing, so the frontend tests can load it directly.
 */

const REQUEST_ID_PATTERN = /^[0-9a-f]{32}$/;

/** Whether `value` has the form of a request ID: 32 lowercase hex characters. */
export const isRequestId = (value: unknown): value is string =>
    typeof value === 'string' && REQUEST_ID_PATTERN.test(value);

/** The part of the request ID the UI shows; a copy takes the whole ID. */
export const shortRequestId = (requestId: string): string =>
    requestId.slice(0, 8);

/**
 * The request ID of a failed request: the `X-Request-Id` header, or the
 * `requestId` of the error body when a proxy does not pass the header on.
 * Undefined if the error has neither, e.g. a network error.
 */
export const getRequestId = (error: unknown): string | undefined => {
    // the check `isAxiosError` makes, without importing axios
    if (
        error === null ||
        typeof error !== 'object' ||
        (error as { isAxiosError?: unknown }).isAxiosError !== true
    )
        return undefined;
    const response = (
        error as { response?: { headers?: unknown; data?: unknown } }
    ).response;
    if (response === undefined) return undefined;
    const { headers, data } = response;
    const header: unknown =
        headers !== null && typeof headers === 'object'
            ? (headers as Record<string, unknown>)['x-request-id']
            : undefined;
    if (isRequestId(header)) return header;
    const fromBody: unknown =
        data !== null && typeof data === 'object'
            ? (data as { requestId?: unknown }).requestId
            : undefined;
    return isRequestId(fromBody) ? fromBody : undefined;
};

/** Marks the copy button in a toast, whose content is HTML. */
export const REQUEST_ID_BUTTON_CLASS = 'notify-request-id';

const escapeHtml = (text: string): string =>
    text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');

/** The fields of a toast that change when it shows a request ID. */
export interface ToastText {
    message: string;
    caption?: string;
    html?: boolean;
}

/**
 * Adds the request ID to a toast as a caption line with a copy button.
 * Quasar renders a caption as text unless the toast is HTML, so the toast
 * becomes HTML and its text is escaped; the ID itself is checked to be hex
 * before it goes into the markup. Without a valid ID the toast stays as it is.
 */
export const withRequestIdCaption = <T extends ToastText>(
    toast: T,
    requestId: string | undefined,
): T => {
    if (!isRequestId(requestId)) return toast;
    const toHtml = (text: string): string =>
        toast.html === true ? text : escapeHtml(text);
    const button =
        `<button type="button" class="${REQUEST_ID_BUTTON_CLASS}" ` +
        `data-request-id="${requestId}" aria-label="Copy request ID" ` +
        `title="Copy request ID">${shortRequestId(requestId)}` +
        '<span class="material-symbols-outlined" aria-hidden="true">content_copy</span>' +
        '</button>';
    const idLine = `ID ${button}`;
    return {
        ...toast,
        html: true,
        message: toHtml(toast.message),
        caption:
            toast.caption === undefined || toast.caption === ''
                ? idLine
                : `${toHtml(toast.caption)}<br>${idLine}`,
    };
};
