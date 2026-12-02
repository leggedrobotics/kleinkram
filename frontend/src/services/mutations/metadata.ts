import type { MetadataTypeDto } from '@kleinkram/api-dto/types/metadata/metadata.dto';
import { DataType } from '@kleinkram/shared';
import axios from 'src/api/axios';

/** A metadata field of a project as edited in the UI, saved or not yet. */
export interface MetadataFieldDraft {
    /** set for fields that exist on the server */
    uuid?: string;
    name: string;
    datatype: DataType;
    required: boolean;
    description?: string;
}

export const draftOf = (type: MetadataTypeDto): MetadataFieldDraft => ({
    uuid: type.uuid,
    name: type.name,
    datatype: type.datatype,
    required: type.required,
    ...(type.description ? { description: type.description } : {}),
});

export const createProjectMetadataType = async (
    projectUUID: string,
    field: MetadataFieldDraft,
): Promise<MetadataTypeDto> => {
    const response = await axios.post<MetadataTypeDto>(
        `/projects/${projectUUID}/metadata-types`,
        {
            name: field.name,
            type: field.datatype,
            required: field.required,
            ...(field.description ? { description: field.description } : {}),
        },
    );
    return response.data;
};

export const updateProjectMetadataType = async (
    projectUUID: string,
    typeUUID: string,
    change: { name?: string; type?: DataType; required?: boolean },
): Promise<MetadataTypeDto> => {
    const response = await axios.patch<MetadataTypeDto>(
        `/projects/${projectUUID}/metadata-types/${typeUUID}`,
        change,
    );
    return response.data;
};

/** Deletes the field; `force` also deletes the values missions have for it. */
export const deleteProjectMetadataType = async (
    projectUUID: string,
    typeUUID: string,
    force = false,
): Promise<void> => {
    await axios.delete(`/projects/${projectUUID}/metadata-types/${typeUUID}`, {
        params: force ? { force: 'true' } : {},
    });
};

/**
 * Applies the edited field list of a project: creates, renames, retypes and
 * deletes fields. Deletes first so a removed name can be reused.
 */
export const saveProjectMetadataFields = async (
    projectUUID: string,
    saved: MetadataTypeDto[],
    fields: MetadataFieldDraft[],
): Promise<void> => {
    const kept = new Set(fields.map((f) => f.uuid).filter(Boolean));
    for (const type of saved) {
        if (!kept.has(type.uuid)) {
            await deleteProjectMetadataType(projectUUID, type.uuid, true);
        }
    }
    for (const field of fields) {
        const before = saved.find((t) => t.uuid === field.uuid);
        if (!field.uuid || !before) {
            await createProjectMetadataType(projectUUID, field);
            continue;
        }
        const change: { name?: string; type?: DataType; required?: boolean } =
            {};
        if (field.name !== before.name) change.name = field.name;
        if (field.datatype !== before.datatype) change.type = field.datatype;
        if (field.required !== before.required)
            change.required = field.required;
        if (Object.keys(change).length > 0) {
            await updateProjectMetadataType(projectUUID, field.uuid, change);
        }
    }
};
