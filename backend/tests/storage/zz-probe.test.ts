import { StorageMetricsService } from '@kleinkram/backend-common/modules/storage/storage-metrics.service';
it('probe', async () => {
    process.env.S3_FILER_ENDPOINT = '127.0.0.1:18888';
    let last: unknown;
    for (let i = 0; i < 30; i++) {
        try { console.log('RESULT', JSON.stringify(await new StorageMetricsService().getSystemMetrics())); return; }
        catch (e) { last = (e as Error).cause; await new Promise(r => setTimeout(r, 2000)); }
    }
    console.log('FAILED', String(last));
}, 90_000);
