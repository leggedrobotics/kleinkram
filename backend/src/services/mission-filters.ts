import type { MissionColumnFilter } from '@kleinkram/api-dto';
import { DataType } from '@kleinkram/shared';
import { BadRequestException } from '@nestjs/common';
import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { toCalendarDate } from './metadata-values';
import { escapeLike } from './utilities';

/**
 * How a column of the mission list is compared, which decides the conditions
 * it takes.
 */
export enum MissionFilterKind {
    TEXT = 'text',
    NUMBER = 'number',
    INSTANT = 'instant',
    /** A recording, from a start to an optional end; filtered by overlap. */
    RECORDING = 'recording',
    CALENDAR_DATE = 'calendarDate',
    BOOLEAN = 'boolean',
}

export interface MissionFilterColumn {
    kind: MissionFilterKind;
    /** SQL of the value, the same one the column sorts by. */
    expression: string;
    /** For {@link MissionFilterKind.RECORDING}: SQL of the recording end. */
    endExpression?: string;
    /** Whether the column can be empty, i.e. takes `isSet`. */
    nullable: boolean;
}

type Condition = keyof MissionColumnFilter;

const CONDITIONS_OF_KIND: Record<MissionFilterKind, ReadonlySet<Condition>> = {
    [MissionFilterKind.TEXT]: new Set(['contains']),
    [MissionFilterKind.NUMBER]: new Set(['min', 'max']),
    [MissionFilterKind.INSTANT]: new Set(['from', 'to']),
    [MissionFilterKind.RECORDING]: new Set(['from', 'to']),
    [MissionFilterKind.CALENDAR_DATE]: new Set(['from', 'to']),
    [MissionFilterKind.BOOLEAN]: new Set(['equals']),
};

/** The filter kind of a metadata type's values. */
export const METADATA_FILTER_KIND: Partial<Record<DataType, MissionFilterKind>> = {
    [DataType.STRING]: MissionFilterKind.TEXT,
    [DataType.LINK]: MissionFilterKind.TEXT,
    [DataType.LOCATION]: MissionFilterKind.TEXT,
    [DataType.NUMBER]: MissionFilterKind.NUMBER,
    [DataType.DATE]: MissionFilterKind.CALENDAR_DATE,
    [DataType.BOOLEAN]: MissionFilterKind.BOOLEAN,
};

const toNumber = (key: string, value: unknown): number => {
    const number =
        typeof value === 'number' ||
        (typeof value === 'string' && value.trim() !== '')
            ? Number(value)
            : Number.NaN;
    if (!Number.isFinite(number)) {
        throw new BadRequestException(`Filter ${key}: expected a number`);
    }
    return number;
};

const toBooleanValue = (key: string, value: unknown): boolean => {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw new BadRequestException(`Filter ${key}: expected true or false`);
};

const toInstant = (key: string, value: unknown): Date => {
    const date =
        typeof value === 'string' && value.trim() !== ''
            ? new Date(value)
            : undefined;
    if (date === undefined || Number.isNaN(date.getTime())) {
        throw new BadRequestException(
            `Filter ${key}: expected an ISO 8601 time like 2024-05-13T00:00:00Z`,
        );
    }
    return date;
};

const toDay = (key: string, value: unknown): string => {
    const day = toCalendarDate(value);
    if (day === undefined) {
        throw new BadRequestException(
            `Filter ${key}: expected a date like 2024-05-13`,
        );
    }
    return day;
};

const isEmptySql = (column: MissionFilterColumn): string =>
    column.kind === MissionFilterKind.TEXT
        ? `NULLIF(${column.expression}, '') IS NULL`
        : `${column.expression} IS NULL`;

/**
 * Restricts the query to missions whose column meets the condition. `index`
 * keeps the parameters of several filters apart.
 */
export const addMissionColumnFilter = <T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    key: string,
    column: MissionFilterColumn,
    condition: unknown,
    index: number,
): SelectQueryBuilder<T> => {
    if (
        condition === null ||
        typeof condition !== 'object' ||
        Array.isArray(condition)
    ) {
        throw new BadRequestException(`Filter ${key}: expected an object`);
    }
    const allowed = CONDITIONS_OF_KIND[column.kind];
    for (const name of Object.keys(condition)) {
        const isAllowed =
            allowed.has(name as Condition) ||
            (name === 'isSet' && column.nullable);
        if (!isAllowed) {
            throw new BadRequestException(
                `Filter ${key}: unknown condition ${name}, expected one of ${[
                    ...allowed,
                    ...(column.nullable ? ['isSet'] : []),
                ].join(', ')}`,
            );
        }
    }

    const { expression } = column;
    const parameter = (name: string): string => `filter${String(index)}_${name}`;
    const {
        contains,
        min,
        max,
        from,
        to,
        equals,
        isSet,
    }: Record<Condition, unknown> = condition as Record<Condition, unknown>;

    if (isSet !== undefined) {
        const empty = isEmptySql(column);
        query.andWhere(
            toBooleanValue(key, isSet) ? `NOT (${empty})` : empty,
        );
    }
    if (contains !== undefined) {
        if (typeof contains !== 'string' || contains === '') {
            throw new BadRequestException(`Filter ${key}: expected a text`);
        }
        query.andWhere(`${expression} ILIKE :${parameter('contains')}`, {
            [parameter('contains')]: `%${escapeLike(contains)}%`,
        });
    }
    if (min !== undefined) {
        query.andWhere(`${expression} >= :${parameter('min')}`, {
            [parameter('min')]: toNumber(key, min),
        });
    }
    if (max !== undefined) {
        query.andWhere(`${expression} <= :${parameter('max')}`, {
            [parameter('max')]: toNumber(key, max),
        });
    }
    if (equals !== undefined) {
        query.andWhere(`${expression} = :${parameter('equals')}`, {
            [parameter('equals')]: toBooleanValue(key, equals),
        });
    }
    if (from !== undefined || to !== undefined) {
        const toValue =
            column.kind === MissionFilterKind.CALENDAR_DATE
                ? toDay
                : toInstant;
        // a recording overlaps the range if it starts before the range ends
        // and ends after it starts; one without an end is an instant
        const fromExpression =
            column.kind === MissionFilterKind.RECORDING
                ? `COALESCE(${column.endExpression ?? expression}, ${expression})`
                : expression;
        if (from !== undefined) {
            query.andWhere(`${fromExpression} >= :${parameter('from')}`, {
                [parameter('from')]: toValue(key, from),
            });
        }
        if (to !== undefined) {
            query.andWhere(`${expression} <= :${parameter('to')}`, {
                [parameter('to')]: toValue(key, to),
            });
        }
    }
    return query;
};
