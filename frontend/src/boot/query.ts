// src/boot/vue-query.js
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { apiReachable } from 'src/api/axios';
import { shouldRetryQuery } from 'src/services/error-handling';
import { watch } from 'vue';

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            refetchOnWindowFocus: true,
            staleTime: 1000 * 60,
            // 403 or 404 come back the same however often they are asked
            retry: shouldRetryQuery,
        },
    },
});

// Queries that failed while the server was down (the user, the page's data)
// are loaded again as soon as it answers.
watch(apiReachable, (reachable, wasReachable) => {
    if (reachable && !wasReachable) void queryClient.invalidateQueries();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const query = ({ app }: any): void => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
    app.use(VueQueryPlugin, { queryClient });
};
export default query;
