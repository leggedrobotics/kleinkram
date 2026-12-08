import { Notify, type QNotifyCreateOptions } from 'quasar';

/**
 * The toasts of the app. Every kind has its own icon and color and stays
 * long enough to read; errors stay until they are dismissed, because they
 * usually ask the reader to do something.
 */
type Options = Omit<QNotifyCreateOptions, 'message' | 'type' | 'color'>;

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
    error: (message: string, options?: Options): (() => void) =>
        show(
            { type: 'negative', timeout: 0, actions: [dismiss] },
            message,
            options,
        ),
};
