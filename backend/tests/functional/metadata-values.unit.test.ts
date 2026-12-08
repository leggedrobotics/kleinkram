/* eslint-disable @typescript-eslint/naming-convention -- the database column names */
import { parseMetadataValue } from '@/services/metadata-values';
import { DataType } from '@kleinkram/shared';

describe('Metadata Values', () => {
    test.each([
        [DataType.NUMBER, '1.5', { value_number: 1.5 }],
        [DataType.NUMBER, 42, { value_number: 42 }],
        [DataType.NUMBER, ' -3 ', { value_number: -3 }],
        [DataType.BOOLEAN, true, { value_boolean: true }],
        [DataType.BOOLEAN, 'False', { value_boolean: false }],
        [DataType.STRING, 'forest', { value_string: 'forest' }],
        [
            DataType.LINK,
            'https://example.com',
            { value_string: 'https://example.com' },
        ],
        [DataType.LOCATION, 'Zurich', { value_location: 'Zurich' }],
    ])('should accept %s value %j', (datatype, value, columns) => {
        expect(parseMetadataValue('m', datatype, value)).toEqual({
            ok: true,
            columns,
        });
    });

    test.each([
        ['2024-02-29', '2024-02-29'],
        ['2024-05-13T10:30', '2024-05-13'],
        ['2024-05-13T10:30:00.000Z', '2024-05-13'],
        ['2024-05-13T10:30:00.123456Z', '2024-05-13'],
        // what older CLI versions send for an unquoted YAML timestamp
        ['2024-05-13 10:30:00+00:00', '2024-05-13'],
        // the date as written, not the date of the instant in UTC
        ['2024-05-13T23:30:00-05:00', '2024-05-13'],
        ['2024-05-13T00:30:00+02:00', '2024-05-13'],
    ])(
        'should store the ISO date %s as the calendar date %s',
        (value, date) => {
            expect(parseMetadataValue('m', DataType.DATE, value)).toEqual({
                ok: true,
                columns: { value_date: date },
            });
        },
    );

    test.each([
        [DataType.NUMBER, 'abc', 'a number'],
        [DataType.NUMBER, '', 'a number'],
        [DataType.NUMBER, true, 'a number'],
        [DataType.BOOLEAN, 'maybe', 'true or false'],
        [DataType.BOOLEAN, 1, 'true or false'],
        [DataType.DATE, '13.05.2024', 'a date like 2024-05-13'],
        [DataType.DATE, '05/13/2024', 'a date like 2024-05-13'],
        [DataType.DATE, '2024-02-30', 'a date like 2024-05-13'],
        [DataType.DATE, '2023-02-29', 'a date like 2024-05-13'],
        [DataType.DATE, '2024-13-01', 'a date like 2024-05-13'],
        [DataType.DATE, '', 'a date like 2024-05-13'],
        [DataType.STRING, 5, 'text'],
        [
            DataType.LINK,
            'javascript:alert(1)',
            'an absolute http:// or https:// URL',
        ],
    ])('should reject %s value %j', (datatype, value, expectation) => {
        expect(parseMetadataValue('speed', datatype, value)).toEqual({
            ok: false,
            error: `Metadata "speed" must be ${expectation}`,
        });
    });

    test('should reject values of a type that cannot hold any', () => {
        expect(parseMetadataValue('m', DataType.ANY, 'x').ok).toBe(false);
    });
});
