import { ActionQuery } from '@kleinkram/api-dto';
import { ActionState } from '@kleinkram/shared';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

/** Runs the `ValidationPipe` configuration the application installs globally. */
describe('Action State Filter', () => {
    const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
    });

    const parse = (query: Record<string, unknown>): Promise<ActionQuery> =>
        pipe.transform(query, {
            type: 'query',
            metatype: ActionQuery,
        }) as Promise<ActionQuery>;

    test('should accept CANCELED', async () => {
        const query = await parse({ states: 'CANCELED' });
        expect(query.states).toEqual([ActionState.CANCELED]);
    });

    test('should read the old spelling CANCELLED as CANCELED', async () => {
        const query = await parse({ states: 'DONE,CANCELLED' });
        expect(query.states).toEqual([ActionState.DONE, ActionState.CANCELED]);
    });

    test('should read CANCELLED in a repeated parameter as CANCELED', async () => {
        const query = await parse({ states: ['CANCELLED', 'FAILED'] });
        expect(query.states).toEqual([
            ActionState.CANCELED,
            ActionState.FAILED,
        ]);
    });

    test('should reject an unknown state', async () => {
        await expect(parse({ states: 'CANCELD' })).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });
});
