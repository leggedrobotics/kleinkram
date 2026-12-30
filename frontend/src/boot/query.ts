// src/boot/vue-query.js
import {
    onlineManager,
    QueryClient,
    VueQueryPlugin,
} from '@tanstack/vue-query';
import { apiReachable } from 'src/api/axios';
import { connectOnlineManager } from 'src/services/online-state';
import { queryClientDefaults } from 'src/services/query-client';

// Queries pause while the API is unreachable and resume once it answers:
// paused fetches continue, and queries without fresh data refetch
// (`refetchOnReconnect`).
connectOnlineManager(onlineManager, apiReachable, globalThis);

const queryClient = new QueryClient({ defaultOptions: queryClientDefaults });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const query = ({ app }: any): void => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
    app.use(VueQueryPlugin, { queryClient });
};
export default query;
