import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    describeFilter,
    localDayBound,
    metadataFilterColumn,
    MISSION_FILTER_COLUMNS,
    parseMissionFilters,
    serializeMissionFilters,
    toApiFilters,
} from '../src/services/mission-filters.ts';

const column = (key) => MISSION_FILTER_COLUMNS.find((c) => c.key === key);

test('should keep only the set parts of filters in the URL', () => {
    assert.equal(
        serializeMissionFilters({
            name: { contains: 'alpha' },
            size: { min: undefined, max: undefined },
            creator: { contains: '' },
        }),
        '{"name":{"contains":"alpha"}}',
    );
    assert.equal(serializeMissionFilters({}), '');
});

test('if the URL holds malformed filters, should read them as none', () => {
    assert.deepEqual(parseMissionFilters('not json'), {});
    assert.deepEqual(parseMissionFilters('[1]'), {});
    assert.deepEqual(parseMissionFilters('{"name":"alpha"}'), {});
    assert.deepEqual(parseMissionFilters('{"name":{"contains":"a"}}'), {
        name: { contains: 'a' },
    });
});

test('if a link holds wrongly typed values, should drop them', () => {
    const filters = parseMissionFilters(
        JSON.stringify({
            createdAt: { from: 123, to: '2024-05-14' },
            size: { min: '5' },
            name: { contains: 7, isSet: 'yes' },
            'metadata:outdoor': { equals: 'true' },
            filesCount: { min: 1, unknown: 2 },
        }),
    );
    assert.deepEqual(filters, {
        createdAt: { to: '2024-05-14' },
        filesCount: { min: 1 },
    });
    for (const [key, condition] of Object.entries(filters)) {
        assert.equal(typeof describeFilter(column(key), condition), 'string');
    }
});

test('if a link holds a day that does not exist, should drop it', () => {
    assert.deepEqual(
        parseMissionFilters('{"createdAt":{"from":"2024-02-31"}}'),
        {},
    );
    assert.equal(localDayBound('2024-02-31', false), undefined);
    assert.equal(localDayBound('2024-02-29', false) !== undefined, true);
});

test('should send a metadata filter by the uuid of the project type of that name', () => {
    assert.deepEqual(
        toApiFilters(
            {
                'metadata:robot': { contains: 'any' },
                'metadata:missing': { isSet: true },
            },
            [{ name: 'robot', uuid: 'robot-uuid' }],
        ),
        { 'metadata:robot-uuid': { contains: 'any' } },
    );
});

test('should send the days of a time filter as the local start and end of day', () => {
    const api = toApiFilters(
        { createdAt: { from: '2024-05-13', to: '2024-05-14' } },
        [],
    );
    assert.equal(
        api.createdAt.from,
        new Date(2024, 4, 13, 0, 0, 0, 0).toISOString(),
    );
    assert.equal(
        api.createdAt.to,
        new Date(2024, 4, 14, 23, 59, 59, 999).toISOString(),
    );
});

test('should send the days of a date metadata filter as they are', () => {
    assert.deepEqual(
        toApiFilters({ 'metadata:day': { from: '2024-05-13' } }, [
            { name: 'day', uuid: 'day-uuid' },
        ]),
        { 'metadata:day-uuid': { from: '2024-05-13' } },
    );
});

test('if a day is malformed, should leave that bound out', () => {
    assert.equal(localDayBound('13.05.2024', false), undefined);
    assert.deepEqual(toApiFilters({ createdAt: { from: 'May' } }, []), {});
});

test('should describe filters in a short text', () => {
    assert.equal(
        describeFilter(column('filesCount'), { min: 1 }),
        '# Files ≥ 1',
    );
    assert.equal(
        describeFilter(column('size'), { min: 1_500_000, max: 2e9 }),
        'Size 1.5 MB – 2 GB',
    );
    assert.equal(
        describeFilter(column('missingMetadata'), { max: 0 }),
        'Metadata complete',
    );
    assert.equal(
        describeFilter(column('recordingStartDate'), { isSet: false }),
        'Recorded is empty',
    );
    assert.equal(
        describeFilter(column('createdAt'), { to: '2024-05-13' }),
        'Created ≤ 13.05.2024',
    );
});

test('should offer no filter for a metadata type of an unknown datatype', () => {
    assert.equal(
        metadataFilterColumn({ name: 'x', datatype: 'ANY' }),
        undefined,
    );
    assert.equal(
        metadataFilterColumn({ name: 'robot', datatype: 'STRING' }).key,
        'metadata:robot',
    );
});
