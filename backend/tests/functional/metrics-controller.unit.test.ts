import { MetricsController } from '@/endpoints/health/metrics.controller';
import { GlobalResponseValidationInterceptor } from '@/routing/interceptors/output-validation';
import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrometheusModule } from '@willsoto/nestjs-prometheus';
import request from 'supertest';

/**
 * Development and test stacks validate every response against its output
 * DTO. `/metrics` answers Prometheus text, so its controller has to opt out,
 * or the response validation turns every scrape into a 500.
 */
describe('Metrics Controller', () => {
    let app: INestApplication;

    beforeAll(async () => {
        const moduleReference = await Test.createTestingModule({
            imports: [
                PrometheusModule.register({ controller: MetricsController }),
            ],
        }).compile();
        app = moduleReference.createNestApplication();
        app.useGlobalInterceptors(
            new GlobalResponseValidationInterceptor(new Reflector()),
        );
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    test('should serve Prometheus text with the response validation enabled', async () => {
        const response = await request(
            app.getHttpServer() as Parameters<typeof request>[0],
        ).get('/metrics');

        expect(response.status).toBe(200);
        expect(response.text).toContain('process_cpu_user_seconds_total');
    });
});
