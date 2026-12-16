import { pageAfterExactMatch } from '@/services/known-users';
import type { SelectQueryBuilder } from 'typeorm';

describe('pageAfterExactMatch', () => {
    const exact = { uuid: 'exact' };

    const nameMatches = () =>
        ({
            skip: jest.fn().mockReturnThis(),
            take: jest.fn().mockReturnThis(),
            getManyAndCount: jest.fn().mockResolvedValue([[], 2]),
            getCount: jest.fn().mockResolvedValue(2),
        }) as unknown as SelectQueryBuilder<typeof exact>;

    it('should count an exact match without returning it for a zero-sized page', async () => {
        await expect(
            pageAfterExactMatch(nameMatches(), exact, 0, 0),
        ).resolves.toEqual([[], 3]);
    });

    it('should count only name matches for a zero-sized page without an exact match', async () => {
        await expect(
            pageAfterExactMatch(nameMatches(), null, 0, 0),
        ).resolves.toEqual([[], 2]);
    });

    it('should return the exact match first when one row is requested', async () => {
        await expect(
            pageAfterExactMatch(nameMatches(), exact, 0, 1),
        ).resolves.toEqual([[exact], 3]);
    });
});
