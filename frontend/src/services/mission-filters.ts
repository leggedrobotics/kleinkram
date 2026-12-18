import type { MetadataTypeDto } from '@kleinkram/api-dto/types/metadata/metadata.dto';
import type { MissionColumnFilter } from '@kleinkram/api-dto/types/mission/mission-query.dto';
import { DataType } from '@kleinkram/shared';

/** How the filter of a column is edited and sent. */
export type MissionFilterKind =
    | 'text'
    | 'number'
    | 'size'
    | 'instant'
    | 'recording'
    | 'calendarDate'
    | 'boolean'
    | 'completeness';

export interface FilterableColumn {
    /** The column name of the missions table. */
    key: string;
    label: string;
    kind: MissionFilterKind;
    /** Whether the column can be empty, i.e. can be filtered by that. */
    nullable: boolean;
}

/**
 * The filters of the missions table, keyed by column name. Metadata columns
 * are keyed by type name like the table's columns, so that a link keeps
 * working across projects; the API takes the type's uuid.
 */
export type MissionFilters = Record<string, MissionColumnFilter>;

export const METADATA_FILTER_PREFIX = 'metadata:';

export const MISSION_FILTER_COLUMNS: readonly FilterableColumn[] = [
    { key: 'name', label: 'Mission', kind: 'text', nullable: false },
    {
        key: 'recordingStartDate',
        label: 'Recorded',
        kind: 'recording',
        nullable: true,
    },
    { key: 'filesCount', label: '# Files', kind: 'number', nullable: false },
    { key: 'creator', label: 'Creator', kind: 'text', nullable: false },
    { key: 'createdAt', label: 'Created', kind: 'instant', nullable: false },
    {
        key: 'missingMetadata',
        label: 'Metadata verification',
        kind: 'completeness',
        nullable: false,
    },
    { key: 'size', label: 'Size', kind: 'size', nullable: false },
];

const METADATA_KIND: Partial<Record<DataType, MissionFilterKind>> = {
    [DataType.STRING]: 'text',
    [DataType.LINK]: 'text',
    [DataType.LOCATION]: 'text',
    [DataType.NUMBER]: 'number',
    [DataType.DATE]: 'calendarDate',
    [DataType.BOOLEAN]: 'boolean',
};

/** The filter of a metadata type's column, if its datatype can be filtered. */
export function metadataFilterColumn(
    metadataType: Pick<MetadataTypeDto, 'name' | 'datatype'>,
): FilterableColumn | undefined {
    const kind = METADATA_KIND[metadataType.datatype];
    if (kind === undefined) return undefined;
    return {
        key: `${METADATA_FILTER_PREFIX}${metadataType.name}`,
        label: metadataType.name,
        kind,
        nullable: true,
    };
}

const CONDITION_KEYS = [
    'contains',
    'min',
    'max',
    'from',
    'to',
    'equals',
    'isSet',
] as const;

/** The condition without its unset parts, or undefined if nothing is left. */
export function activeCondition(
    condition: MissionColumnFilter | undefined,
): MissionColumnFilter | undefined {
    if (condition === undefined) return undefined;
    const entries = CONDITION_KEYS.flatMap((key) => {
        // conditions read from a URL can hold anything JSON can
        const value: unknown = condition[key];
        return value === undefined || value === '' || value === null
            ? []
            : [[key, value]];
    });
    return entries.length > 0
        ? (Object.fromEntries(entries) as MissionColumnFilter)
        : undefined;
}

/** Drops the filters that no longer hold a condition. */
export function activeFilters(filters: MissionFilters): MissionFilters {
    return Object.fromEntries(
        Object.entries(filters).flatMap(([key, condition]) => {
            const active = activeCondition(condition);
            return active ? [[key, active]] : [];
        }),
    );
}

/** The year, month and day of `YYYY-MM-DD`, if that day exists. */
function calendarDay(day: string): [number, number, number] | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) return undefined;
    const [year, month, date] = match.slice(1).map(Number) as [
        number,
        number,
        number,
    ];
    // `Date` rolls an impossible day such as 2024-02-31 over into March
    const check = new Date(year, month - 1, date);
    return check.getFullYear() === year &&
        check.getMonth() === month - 1 &&
        check.getDate() === date
        ? [year, month, date]
        : undefined;
}

const isNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

const isDay = (value: unknown): value is string =>
    typeof value === 'string' && calendarDay(value) !== undefined;

const isBoolean = (value: unknown): value is boolean =>
    typeof value === 'boolean';

const isText = (value: unknown): value is string =>
    typeof value === 'string' && value !== '';

/** What each part of a condition must be; a link can hold anything. */
const CONDITION_VALUE_CHECKS: Record<
    (typeof CONDITION_KEYS)[number],
    (value: unknown) => boolean
> = {
    contains: isText,
    min: isNumber,
    max: isNumber,
    from: isDay,
    to: isDay,
    equals: isBoolean,
    isSet: isBoolean,
};

/** The well-typed parts of a condition read from a URL. */
function checkedCondition(condition: object): MissionColumnFilter {
    return Object.fromEntries(
        Object.entries(condition).filter(
            ([key, value]) =>
                Object.hasOwn(CONDITION_VALUE_CHECKS, key) &&
                CONDITION_VALUE_CHECKS[key as (typeof CONDITION_KEYS)[number]](
                    value,
                ),
        ),
    ) as MissionColumnFilter;
}

/** The filters of a URL parameter; anything malformed is no filter. */
export function parseMissionFilters(text: string | undefined): MissionFilters {
    if (!text) return {};
    try {
        const parsed: unknown = JSON.parse(text);
        if (
            parsed === null ||
            typeof parsed !== 'object' ||
            Array.isArray(parsed)
        ) {
            return {};
        }
        return activeFilters(
            Object.fromEntries(
                Object.entries(parsed).flatMap(
                    ([key, condition]: [string, unknown]) =>
                        condition !== null &&
                        typeof condition === 'object' &&
                        !Array.isArray(condition)
                            ? [[key, checkedCondition(condition)]]
                            : [],
                ),
            ) as MissionFilters,
        );
    } catch {
        return {};
    }
}

/** The URL parameter of the filters, empty without any. */
export function serializeMissionFilters(filters: MissionFilters): string {
    const active = activeFilters(filters);
    return Object.keys(active).length > 0 ? JSON.stringify(active) : '';
}

/** A local day `YYYY-MM-DD` as the instant it starts or, with `end`, ends. */
export function localDayBound(day: string, end: boolean): string | undefined {
    const parts = calendarDay(day);
    if (!parts) return undefined;
    const [year, month, date] = parts;
    const bound = end
        ? new Date(year, month - 1, date, 23, 59, 59, 999)
        : new Date(year, month - 1, date);
    return bound.toISOString();
}

/**
 * The filters as `GET /missions` takes them. Times are picked as whole local
 * days; a metadata name becomes the uuid of the project's type of that name,
 * and is left out where the project has none.
 */
export function toApiFilters(
    filters: MissionFilters,
    projectMetadataTypes: Pick<MetadataTypeDto, 'name' | 'uuid'>[],
): MissionFilters {
    const result: MissionFilters = {};
    for (const [key, condition] of Object.entries(activeFilters(filters))) {
        if (key.startsWith(METADATA_FILTER_PREFIX)) {
            const name = key.slice(METADATA_FILTER_PREFIX.length);
            const type = projectMetadataTypes.find(
                (candidate) => candidate.name === name,
            );
            if (type)
                result[`${METADATA_FILTER_PREFIX}${type.uuid}`] = condition;
            continue;
        }
        const column = MISSION_FILTER_COLUMNS.find(
            (candidate) => candidate.key === key,
        );
        if (!column) continue;
        if (column.kind === 'instant' || column.kind === 'recording') {
            const from =
                condition.from === undefined
                    ? undefined
                    : localDayBound(condition.from, false);
            const to =
                condition.to === undefined
                    ? undefined
                    : localDayBound(condition.to, true);
            const converted = activeCondition({ ...condition, from, to });
            if (converted) result[key] = converted;
            continue;
        }
        result[key] = condition;
    }
    return result;
}

const formatBytes = (bytes: number): string => {
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000;
        unit++;
    }
    return `${String(Number(value.toFixed(2)))} ${units[unit] ?? ''}`;
};

const formatDay = (day: string): string => {
    const [year, month, date] = day.split('-');
    return `${date ?? ''}.${month ?? ''}.${year ?? ''}`;
};

const describeRange = (
    from: string | undefined,
    to: string | undefined,
): string => {
    if (from !== undefined && to !== undefined) return `${from} – ${to}`;
    if (from !== undefined) return `≥ ${from}`;
    return `≤ ${to ?? ''}`;
};

/** A short text of a filter, e.g. for a chip: `# Files ≥ 1`. */
export function describeFilter(
    column: FilterableColumn,
    condition: MissionColumnFilter,
): string {
    const parts: string[] = [];
    if (condition.isSet === false) return `${column.label} is empty`;
    if (condition.isSet === true) parts.push('is set');
    if (condition.contains !== undefined) {
        parts.push(`contains “${condition.contains}”`);
    }
    if (condition.min !== undefined || condition.max !== undefined) {
        if (column.kind === 'completeness') {
            return condition.max === 0
                ? 'Metadata complete'
                : 'Metadata incomplete';
        }
        const format = column.kind === 'size' ? formatBytes : String;
        parts.push(
            describeRange(
                condition.min === undefined ? undefined : format(condition.min),
                condition.max === undefined ? undefined : format(condition.max),
            ),
        );
    }
    if (condition.from !== undefined || condition.to !== undefined) {
        parts.push(
            describeRange(
                condition.from === undefined
                    ? undefined
                    : formatDay(condition.from),
                condition.to === undefined
                    ? undefined
                    : formatDay(condition.to),
            ),
        );
    }
    if (condition.equals !== undefined) {
        parts.push(condition.equals ? 'is true' : 'is false');
    }
    return `${column.label} ${parts.join(', ')}`;
}
