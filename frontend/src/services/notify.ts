import { copyToClipboard, Notify, type QNotifyCreateOptions } from 'quasar';
import {
    getRequestId,
    isRequestId,
    REQUEST_ID_BUTTON_CLASS,
    withRequestIdCaption,
} from './request-id';

/**
 * The toasts of the app. Every kind has its own icon and color and stays
 * long enough to read; errors stay until they are dismissed, because they
 * usually ask the reader to do something.
 */
type Options = Omit<QNotifyCreateOptions, 'message' | 'type' | 'color'>;

type ErrorOptions = Options & {
    /**
     * The error of a failed API request: the toast shows its request ID,
     * which the user can copy and quote when reporting the problem.
     */
    error?: unknown;
};

const dismiss = {
    icon: 'sym_o_close',
    color: 'white',
    round: true,
    dense: true,
    attrs: { ['aria-label']: 'Dismiss' },
};

/** For a toast whose details the reader may need to act on, e.g. which files to retry */
export const untilDismissed: Options = { timeout: 0, actions: [dismiss] };

function show(
    defaults: QNotifyCreateOptions,
    message: string,
    options: Options = {},
): () => void {
    return Notify.create({ ...defaults, message, ...options });
}

/**
 * The copy button of a toast is HTML, not a component, so one listener on
 * the document handles the clicks on all of them.
 */
let listensForRequestIdCopies = false;

function listenForRequestIdCopies(): void {
    if (listensForRequestIdCopies) return;
    listensForRequestIdCopies = true;
    document.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const button = target.closest<HTMLElement>(
            `.${REQUEST_ID_BUTTON_CLASS}`,
        );
        const requestId = button?.dataset.requestId;
        if (!isRequestId(requestId)) return;
        copyRequestId(requestId);
    });
}

/** Copies the full request ID and confirms it */
export function copyRequestId(requestId: string): void {
    void copyToClipboard(requestId)
        .then(() => notify.info('Request ID copied'))
        .catch(() => notify.error('Copy failed'));
}

export const notify = {
    success: (message: string, options?: Options): (() => void) =>
        show({ type: 'positive', timeout: 3000 }, message, options),
    info: (message: string, options?: Options): (() => void) =>
        show(
            { color: 'grey-9', icon: 'sym_o_info', timeout: 4000 },
            message,
            options,
        ),
    warning: (message: string, options?: Options): (() => void) =>
        show({ type: 'warning', timeout: 6000 }, message, options),
    error: (message: string, options: ErrorOptions = {}): (() => void) => {
        const { error, ...rest } = options;
        const requestId = getRequestId(error);
        if (requestId !== undefined) listenForRequestIdCopies();
        return Notify.create({
            type: 'negative',
            timeout: 0,
            actions: [dismiss],
            ...withRequestIdCaption({ ...rest, message }, requestId),
        });
    },
};
