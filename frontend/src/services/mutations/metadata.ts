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
 * Applies the edited field list of a project: deletes, renames, retypes and
 * creates fields, in an order that never needs a name twice:
 *
 * 1. deletes, so a removed name can be reused;
 * 2. renames whose new name is free; when only renames into each other's
 *    names are left (`a` → `b`, `b` → `a`), one of them moves to a
 *    temporary name first;
 * 3. the other changes, then the new fields.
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

    // the name each kept field has on the server right now
    const current = new Map(
        saved
            .filter((type) => kept.has(type.uuid))
            .map((type) => [type.uuid, type.name]),
    );
    const isTaken = (name: string, except: string): boolean =>
        [...current].some(
            ([uuid, held]) =>
                uuid !== except && held.toLowerCase() === name.toLowerCase(),
        );
    let pending = fields.filter(
        (field): field is MetadataFieldDraft & { uuid: string } =>
            field.uuid !== undefined &&
            current.has(field.uuid) &&
            current.get(field.uuid) !== field.name,
    );
    while (pending.length > 0) {
        const free = pending.find((field) => !isTaken(field.name, field.uuid));
        const field = free ?? pending[0];
        if (field === undefined) break;
        const name = free
            ? field.name
            : `${field.name} (renaming ${field.uuid.slice(0, 8)})`;
        await updateProjectMetadataType(projectUUID, field.uuid, { name });
        current.set(field.uuid, name);
        if (free) pending = pending.filter((other) => other !== field);
    }

    for (const field of fields) {
        const before = saved.find((t) => t.uuid === field.uuid);
        if (!field.uuid || !before) continue;
        const change: { type?: DataType; required?: boolean } = {};
        if (field.datatype !== before.datatype) change.type = field.datatype;
        if (field.required !== before.required)
            change.required = field.required;
        if (Object.keys(change).length > 0) {
            await updateProjectMetadataType(projectUUID, field.uuid, change);
        }
    }
    for (const field of fields) {
        if (!field.uuid || !saved.some((t) => t.uuid === field.uuid)) {
            await createProjectMetadataType(projectUUID, field);
        }
    }
};
