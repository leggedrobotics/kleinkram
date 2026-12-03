<template>
    <div class="metadata-fields">
        <p class="metadata-fields__intro">
            Missions of this project describe themselves with these fields.
            Required fields must be filled in.
        </p>

        <div v-if="fields.length > 0" class="metadata-fields__table">
            <div class="metadata-fields__head">
                <span>Name</span>
                <span>Type</span>
                <span>Required</span>
                <span />
            </div>
            <div
                v-for="(field, index) in fields"
                :key="field.uuid ?? `new-${String(index)}`"
                class="metadata-fields__row"
            >
                <q-input
                    class="metadata-fields__name"
                    :model-value="field.name"
                    dense
                    outlined
                    no-error-icon
                    hide-bottom-space
                    color="button-primary"
                    placeholder="e.g. robot"
                    :aria-label="`Name of field ${String(index + 1)}`"
                    :error="!!nameError(index)"
                    :error-message="nameError(index)"
                    :autofocus="!field.uuid && index === fields.length - 1"
                    @update:model-value="
                        (value) => update(index, { name: String(value ?? '') })
                    "
                />
                <DataTypeDropdown
                    class="metadata-fields__type"
                    hide-bottom-space
                    :model-value="field.datatype"
                    :aria-label="`Type of ${field.name || 'field'}`"
                    @update:model-value="
                        (value: DataType) => update(index, { datatype: value })
                    "
                />
                <div class="metadata-fields__cell metadata-fields__required">
                    <q-toggle
                        :model-value="field.required"
                        color="button-primary"
                        label="Required"
                        :aria-label="`${field.name || 'Field'} is required`"
                        @update:model-value="
                            (value: boolean) =>
                                update(index, { required: value })
                        "
                    />
                </div>
                <div class="metadata-fields__cell metadata-fields__remove">
                    <q-btn
                        flat
                        round
                        dense
                        icon="sym_o_delete"
                        :aria-label="`Remove ${field.name || 'field'}`"
                        @click="() => remove(index)"
                    />
                </div>
            </div>
        </div>

        <div v-else class="metadata-fields__empty">
            <div class="text-weight-bold">No metadata fields</div>
            <div>Add fields, or copy them from another project.</div>
        </div>

        <p v-if="removedSaved > 0" class="metadata-fields__warning">
            Saving deletes the values missions have for the removed
            {{ removedSaved === 1 ? 'field' : 'fields' }}.
        </p>

        <div class="metadata-fields__actions">
            <q-btn
                flat
                no-caps
                dense
                icon="sym_o_add"
                label="Add field"
                class="text-link-primary"
                @click="add"
            />
            <q-btn
                flat
                no-caps
                dense
                icon="sym_o_content_copy"
                label="Copy from project"
                class="text-link-primary"
            >
                <q-menu v-model="copyMenuOpen" @hide="clearProjectSearch">
                    <div class="q-pa-sm">
                        <q-input
                            v-model="projectSearch"
                            dense
                            outlined
                            autofocus
                            debounce="300"
                            color="button-primary"
                            placeholder="Search projects"
                            aria-label="Search projects"
                        >
                            <template #prepend>
                                <q-icon name="sym_o_search" size="20px" />
                            </template>
                        </q-input>
                    </div>
                    <q-list class="metadata-fields__projects">
                        <q-item
                            v-for="project in copyableProjects"
                            :key="project.uuid"
                            clickable
                            @click="() => copyFrom(project.uuid)"
                        >
                            <q-item-section>{{ project.name }}</q-item-section>
                        </q-item>
                        <q-item v-if="copyableProjects.length === 0">
                            <q-item-section class="text-secondary">
                                No projects found
                            </q-item-section>
                        </q-item>
                    </q-list>
                </q-menu>
            </q-btn>
        </div>
    </div>
</template>

<script setup lang="ts">
import { DataType } from '@kleinkram/shared';
import DataTypeDropdown from 'components/metadata/data-type-dropdown.vue';
import { Notify } from 'quasar';
import { useFilteredProjects } from 'src/hooks/query-hooks';
import { draftOf, MetadataFieldDraft } from 'src/services/mutations/metadata';
import { getProjectMetadataTypes } from 'src/services/queries/metadata';
import { computed, ref } from 'vue';

const properties = defineProps<{
    fields: MetadataFieldDraft[];
    /** the project being edited, left out of "Copy from project" */
    projectUuid?: string;
    /** uuids of the fields the project has on the server */
    savedUuids?: string[];
}>();
const emit =
    defineEmits<
        (event: 'update:fields', value: MetadataFieldDraft[]) => void
    >();

const fields = computed(() => properties.fields);

const update = (index: number, change: Partial<MetadataFieldDraft>): void => {
    emit(
        'update:fields',
        fields.value.map((field, index_) =>
            index_ === index ? { ...field, ...change } : field,
        ),
    );
};

const remove = (index: number): void => {
    emit(
        'update:fields',
        fields.value.filter((_, index_) => index_ !== index),
    );
};

const add = (): void => {
    emit('update:fields', [
        ...fields.value,
        { name: '', datatype: DataType.STRING, required: false },
    ]);
};

/** saved fields the user removed; saving deletes their values */
const removedSaved = computed(
    () =>
        (properties.savedUuids ?? []).filter(
            (uuid) => !fields.value.some((field) => field.uuid === uuid),
        ).length,
);

/** names are unique per project, ignoring case */
const nameError = (index: number): string => {
    const name = fields.value[index]?.name.trim().toLowerCase() ?? '';
    if (name === '') return 'Name is required.';
    const first = fields.value.findIndex(
        (field) => field.name.trim().toLowerCase() === name,
    );
    return first === index ? '' : 'Another field has this name.';
};

// --- Copy from project ---
const copyMenuOpen = ref(false);
const projectSearch = ref<string | number | null>('');
const clearProjectSearch = (): void => {
    projectSearch.value = '';
};
const projectSearchParameters = computed<Record<string, string>>(() =>
    projectSearch.value ? { name: String(projectSearch.value) } : {},
);
const { data: projects } = useFilteredProjects(
    20,
    0,
    'name',
    false,
    projectSearchParameters,
);
const copyableProjects = computed(() =>
    (projects.value?.data ?? []).filter(
        (project) => project.uuid !== properties.projectUuid,
    ),
);

const copyFrom = async (sourceUuid: string): Promise<void> => {
    copyMenuOpen.value = false;
    const source = await getProjectMetadataTypes(sourceUuid);
    const taken = new Set(fields.value.map((f) => f.name.toLowerCase()));
    const copies = source
        .filter((type) => !taken.has(type.name.toLowerCase()))
        .map((type) => {
            const { uuid: _uuid, ...copy } = draftOf(type);
            return copy;
        });
    emit('update:fields', [...fields.value, ...copies]);
    const skipped = source.length - copies.length;
    Notify.create({
        message:
            `Copied ${String(copies.length)} ${copies.length === 1 ? 'field' : 'fields'}` +
            (skipped > 0
                ? `; ${String(skipped)} already ${skipped === 1 ? 'exists' : 'exist'}`
                : ''),
        color: 'positive',
        position: 'bottom',
        timeout: 3000,
    });
};
</script>

<style scoped>
/* $text-secondary */
.metadata-fields__intro {
    margin: 0 0 12px;
    color: #525252;
}

.metadata-fields__head,
.metadata-fields__row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 170px 72px 32px;
    gap: 12px;
}

/* $text-secondary column labels */
.metadata-fields__head {
    padding-bottom: 4px;
    border-bottom: 1px solid #e0e0e0;
    color: #525252;
    font-size: 12px;
}

/*
 * $border-subtle-00 separators. Cells align to the top, so a hint or error
 * under the name input grows the row downwards without moving the controls.
 */
.metadata-fields__row {
    align-items: start;
    padding: 8px 0;
    border-bottom: 1px solid #e0e0e0;
}

/*
 * The dialogs space stacked fields apart (and a q-field renders as a
 * <label>, which gets the label spacing); a row keeps them side by side.
 */
.metadata-fields .metadata-fields__row > .q-field {
    margin-top: 0;
    margin-bottom: 0;
}

/* as tall as a dense input, so the toggle and button center on it */
.metadata-fields__cell {
    display: flex;
    align-items: center;
    height: 40px;
}

/* the column header says "Required" on wide screens */
.metadata-fields__required :deep(.q-toggle__label) {
    display: none;
}

/* $icon-secondary */
.metadata-fields__remove {
    justify-content: center;
    color: #525252;
}

/* phones: the name on its own line, the other controls below it */
@media (max-width: 599px) {
    .metadata-fields__head {
        display: none;
    }

    .metadata-fields__row {
        grid-template-columns: minmax(0, 1fr) auto 32px;
        grid-template-areas:
            'name name name'
            'type required remove';
        row-gap: 8px;
    }

    .metadata-fields__name {
        grid-area: name;
    }

    .metadata-fields__type {
        grid-area: type;
    }

    .metadata-fields__required {
        grid-area: required;
    }

    .metadata-fields__remove {
        grid-area: remove;
    }

    .metadata-fields__required :deep(.q-toggle__label) {
        display: inline;
    }
}

/* dashed $button-disabled border */
.metadata-fields__empty {
    padding: 16px;
    border: 1px dashed #c6c6c6;
    border-radius: 4px;
    color: #161616;
}

/* $support-warning text */
.metadata-fields__warning {
    margin: 8px 0 0;
    color: #8e6a00;
}

.metadata-fields__actions {
    display: flex;
    gap: 16px;
    margin-top: 8px;
}

.metadata-fields__projects {
    max-height: 280px;
    min-width: 260px;
    overflow-y: auto;
}
</style>
