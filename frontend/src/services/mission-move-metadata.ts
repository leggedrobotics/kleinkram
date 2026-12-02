import type {
    MetadataDto,
    MetadataTypeDto,
} from '@kleinkram/api-dto/types/metadata/metadata.dto';
import type { DataType } from '@kleinkram/shared';

/**
 * What happens to one of the mission's values when it moves to another
 * project. Mirrors `MetadataService.moveMissionToProject` on the server:
 * values move to the target field of the same name (ignoring case), a
 * missing field is created as optional, and another datatype blocks the
 * move.
 */
export type MoveMetadataRow =
    | { kind: 'match'; name: string; targetName: string }
    | { kind: 'create'; name: string; datatype: DataType }
    | {
          kind: 'clash';
          name: string;
          datatype: DataType;
          targetDatatype: DataType;
      };

export interface MoveMetadataPlan {
    rows: MoveMetadataRow[];
    /** required fields of the target the mission has no value for */
    missingRequired: string[];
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
    const rows = values
        .map((value): MoveMetadataRow => {
            const name = value.type.name;
            const target = byName.get(name.toLowerCase());
            if (!target) {
                return {
                    kind: 'create',
                    name,
                    datatype: value.type.datatype,
                };
            }
            if (target.datatype !== value.type.datatype) {
                return {
                    kind: 'clash',
                    name,
                    datatype: value.type.datatype,
                    targetDatatype: target.datatype,
                };
            }
            return { kind: 'match', name, targetName: target.name };
        })
        .toSorted((a, b) => a.name.localeCompare(b.name));

    const valueNames = new Set(
        values.map((value) => value.type.name.toLowerCase()),
    );
    const missingRequired = targetFields
        .filter(
            (field) =>
                field.required && !valueNames.has(field.name.toLowerCase()),
        )
        .map((field) => field.name)
        .toSorted((a, b) => a.localeCompare(b));

    return {
        rows,
        missingRequired,
        blocked: rows.some((row) => row.kind === 'clash'),
    };
};
