import type { DefaultOptions } from '@tanstack/vue-query';

import { queryRetryDelay } from 'src/services/backoff';
import { shouldRetryQuery } from 'src/services/error-handling';

export const queryClientDefaults: DefaultOptions = {
    queries: {
        refetchOnWindowFocus: true,
        staleTime: 1000 * 60,
        // 403 or 404 come back the same however often they are asked
        retry: shouldRetryQuery,
        retryDelay: queryRetryDelay,
    },
    mutations: {
        // What the user triggered fails at once and shows an error, rather
        // than waiting for the API without a word.
        networkMode: 'always',
    },
};
