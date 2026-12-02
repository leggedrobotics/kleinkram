import type {
    MetadataDto,
    MetadataTypeDto,
} from '@kleinkram/api-dto/types/metadata/metadata.dto';
import type { DataType } from '@kleinkram/shared';

/**
 * What a move does to one field. Mirrors
 * `MetadataService.moveMissionToProject` on the server: values move to the
 * target field of the same name (ignoring case), a missing field is created
 * as optional, and another datatype blocks the move.
 *
 * - `exists`: the target has the field with the same datatype
 * - `added`: the target doesn't have it; it is added as optional
 * - `clash`: the target has it with another datatype (`targetDatatype`)
 * - `required`: a required field of the target the mission has no value for
 */
export interface MoveMetadataRow {
    name: string;
    /** the mission's value, undefined for `required` */
    value: MetadataDto['value'] | undefined;
    datatype: DataType;
    result: 'exists' | 'added' | 'clash' | 'required';
    targetDatatype?: DataType;
}

export interface MoveMetadataPlan {
    /** the mission's values by name, then the target's empty required fields */
    rows: MoveMetadataRow[];
    /** a type clash: the server would reject the move */
    blocked: boolean;
}

export const planMetadataMove = (
    values: MetadataDto[],
    targetFields: MetadataTypeDto[],
): MoveMetadataPlan => {
    const byName = new Map(
        targetFields.map((field) => [field.name.toLowerCase(), field]),
    );
    const moved = values
        .map((value): MoveMetadataRow => {
            const { name, datatype } = value.type;
            const target = byName.get(name.toLowerCase());
            if (!target) {
                return { name, value: value.value, datatype, result: 'added' };
            }
            if (target.datatype !== datatype) {
                return {
                    name,
                    value: value.value,
                    datatype,
                    result: 'clash',
                    targetDatatype: target.datatype,
                };
            }
            return { name, value: value.value, datatype, result: 'exists' };
        })
        .toSorted((a, b) => a.name.localeCompare(b.name));

    const valueNames = new Set(
        values.map((value) => value.type.name.toLowerCase()),
    );
    const requiredEmpty = targetFields
        .filter(
            (field) =>
                field.required && !valueNames.has(field.name.toLowerCase()),
        )
        .map((field): MoveMetadataRow => ({
            name: field.name,
            value: undefined,
            datatype: field.datatype,
            result: 'required',
        }))
        .toSorted((a, b) => a.name.localeCompare(b.name));

    return {
        rows: [...moved, ...requiredEmpty],
        blocked: moved.some((row) => row.result === 'clash'),
    };
};

/** A value as the table shows it: dates as YYYY-MM-DD, empty as a dash */
export const formatMoveValue = (value: MoveMetadataRow['value']): string => {
    if (value === undefined || value === '') return '–';
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value);
};
