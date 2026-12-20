import { maskDownloadToken } from '@kleinkram/backend-common/tracing/download-token';

const TOKEN = '6f1c0e8a-3a4b-4c1d-9e2f-0a1b2c3d4e5f.c2lnbmF0dXJl';

describe('Download token masking', () => {
    test('should mask the token in the path of a download link', () => {
        expect(maskDownloadToken(`/download/${TOKEN}/run%201.mcap`)).toBe(
            '/download/***/run%201.mcap',
        );
    });

    test('should mask the token in a full URL and keep the query', () => {
        expect(
            maskDownloadToken(
                `https://api.example.com/download/${TOKEN}/a.bag?x=1`,
            ),
        ).toBe('https://api.example.com/download/***/a.bag?x=1');
    });

    test('should mask a token without a file name', () => {
        expect(maskDownloadToken(`/download/${TOKEN}`)).toBe('/download/***');
    });

    test('should leave other routes unchanged', () => {
        for (const url of [
            '/files/6f1c0e8a-3a4b-4c1d-9e2f-0a1b2c3d4e5f/download',
            '/missions/abc/download?uuid=1',
            '/files?download/x',
        ]) {
            expect(maskDownloadToken(url)).toBe(url);
        }
    });
});
