import { DEFAULT_URL } from '../auth/utilities';

describe('Metrics Endpoint', () => {
    test('should serve Prometheus metrics without a client version header', async () => {
        const response = await fetch(`${DEFAULT_URL}/metrics`);

        expect(response.status).toBe(200);
        expect(await response.text()).toContain(
            'process_cpu_user_seconds_total',
        );
    });
});
