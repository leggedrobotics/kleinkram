<template>
    <div
        v-if="requiredMetadataTypes.length + optionalMetadataTypes.length > 0"
        class="metadata-grid"
    >
        <template
            v-for="(group, groupIndex) in [
                requiredMetadataTypes,
                optionalMetadataTypes,
            ]"
            :key="groupIndex"
        >
            <div
                v-if="
                    groupIndex === 1 &&
                    requiredMetadataTypes.length > 0 &&
                    optionalMetadataTypes.length > 0
                "
                class="metadata-grid__separator"
                role="separator"
            />
            <div
                v-for="metadataType in group"
                :key="metadataType.uuid"
                class="metadata-grid__row"
            >
                <div class="metadata-grid__name">
                    <div class="metadata-grid__label">
                        {{ metadataType.name
                        }}<span
                            v-if="isRequired(metadataType)"
                            class="text-error"
                            aria-hidden="true"
                            >*</span
                        ><span v-else class="metadata-grid__optional">
                            (optional)</span
                        >
                    </div>
                    <div class="metadata-grid__type">
                        {{ metadataType.datatype }}
                    </div>
                </div>

                <div class="metadata-grid__input">
                    <q-input
                        v-if="metadataType.datatype !== DataType.BOOLEAN"
                        v-model="localMetadataValues[metadataType.uuid]"
                        :aria-label="metadataType.name"
                        :aria-required="isRequired(metadataType)"
                        outlined
                        dense
                        color="button-primary"
                        hide-bottom-space
                        no-error-icon
                        lazy-rules
                        :placeholder="
                            METADATA_VALUE_EXAMPLES[metadataType.datatype]
                        "
                        :rules="rulesFor(metadataType)"
                        :error="
                            serverErrors[metadataType.uuid] ? true : undefined
                        "
                        :error-message="serverErrors[metadataType.uuid]"
                        :type="
                            // @ts-ignore
                            DataType_InputType[metadataType.datatype] ?? 'text'
                        "
                    />
                    <q-field
                        v-else
                        :model-value="localMetadataValues[metadataType.uuid]"
                        borderless
                        dense
                        hide-bottom-space
                        no-error-icon
                        lazy-rules
                        :rules="
                            isRequired(metadataType)
                                ? [isAnswered(metadataType.name)]
                                : []
                        "
                    >
                        <div
                            role="radiogroup"
                            :aria-label="metadataType.name"
                            class="boolean-choice"
                        >
                            <q-btn
                                v-for="choice in [true, false]"
                                :key="String(choice)"
                                flat
                                no-caps
                                dense
                                role="radio"
                                :aria-checked="
                                    localMetadataValues[metadataType.uuid] ===
                                    (choice as unknown as string)
                                "
                                :label="choice ? 'True' : 'False'"
                                class="boolean-choice__option"
                                :class="{
                                    'boolean-choice__option--selected':
                                        localMetadataValues[
                                            metadataType.uuid
                                        ] === (choice as unknown as string),
                                }"
                                @click="
                                    () => setBoolean(metadataType.uuid, choice)
                                "
                            />
                            <q-btn
                                v-if="
                                    !isRequired(metadataType) &&
                                    isBoolean(
                                        localMetadataValues[metadataType.uuid],
                                    )
                                "
                                flat
                                no-caps
                                dense
                                label="Clear"
                                class="text-link-primary"
                                :aria-label="`Clear ${metadataType.name}`"
                                @click="
                                    () =>
                                        (localMetadataValues[
                                            metadataType.uuid
                                        ] = '')
                                "
                            />
                        </div>
                    </q-field>
                </div>
            </div>
        </template>
    </div>

    <NoMetadataFields
        v-if="
            project &&
            requiredMetadataTypes.length + optionalMetadataTypes.length === 0
        "
        :project-uuid="projectUuid"
    />
</template>

<script setup lang="ts">
import type { MetadataTypeDto } from '@kleinkram/api-dto/types/metadata/metadata.dto';
import { DataType } from '@kleinkram/shared';
import {
    getMetadataValueError,
    METADATA_VALUE_EXAMPLES,
} from '@kleinkram/validation/frontend';
import NoMetadataFields from 'components/no-metadata-fields.vue';
import { useProjectQuery } from 'src/hooks/query-hooks';
import { required } from 'src/services/form-rules';
import { computed, ref, watch } from 'vue';

const properties = defineProps<{
    metadataValues: Record<string, string>;
    projectUuid: string;
}>();

const emit = defineEmits(['update:metadataValues']);

/**
 * Errors the server reported per metadata type uuid; an error is dropped
 * as soon as its value is edited
 */
const serverErrors = defineModel<Record<string, string>>('serverErrors', {
    default: () => ({}),
});

/** Required, then the format of the type; checked on blur and on submit */
const rulesFor = (
    metadataType: MetadataTypeDto,
): ((value: string) => true | string)[] => [
    ...(isRequired(metadataType) ? [required(metadataType.name)] : []),
    (value: string) =>
        getMetadataValueError(metadataType.datatype, value) ?? true,
];

const { data: project } = useProjectQuery(
    computed(() => properties.projectUuid),
);

/** uuids of the project's fields, undefined while the project loads */
const fieldUuids = computed<Set<string> | undefined>(() =>
    project.value?.uuid === properties.projectUuid
        ? new Set(project.value.metadataTypes.map((type) => type.uuid))
        : undefined,
);

// Create a shallow copy of metadataValues to make it editable locally
const localMetadataValues = ref({ ...properties.metadataValues });

/**
 * Only filled-in fields of the current project are sent: leaving one empty
 * clears it, and values typed for another project (before the project was
 * switched) are dropped, as the server would reject them.
 */
const filled = (values: Record<string, string>): Record<string, string> =>
    Object.fromEntries(
        Object.entries(values).filter(
            ([uuid, value]) =>
                (value as string | null | undefined) !== undefined &&
                (value as string | null | undefined) !== null &&
                value !== '' &&
                (fieldUuids.value === undefined || fieldUuids.value.has(uuid)),
        ),
    );

// Keep local copy in sync with prop changes from parent
watch(
    () => properties.metadataValues,
    (newValue) => {
        const isDifferent =
            JSON.stringify(newValue) !==
            JSON.stringify(filled(localMetadataValues.value));
        if (isDifferent) {
            localMetadataValues.value = { ...newValue };
        }
    },
    { deep: true, immediate: true },
);

// Watch for changes in localMetadataValues and emit them back to the parent
let lastValues = { ...localMetadataValues.value };
watch(
    localMetadataValues,
    (newValue) => {
        emit('update:metadataValues', filled(newValue));
        // an edited value is checked again, the server's error no longer applies
        const edited = Object.keys(serverErrors.value).filter(
            (uuid) => newValue[uuid] !== lastValues[uuid],
        );
        if (edited.length > 0) {
            serverErrors.value = Object.fromEntries(
                Object.entries(serverErrors.value).filter(
                    ([uuid]) => !edited.includes(uuid),
                ),
            );
        }
        lastValues = { ...newValue };
    },
    { deep: true },
);

// another project's fields: drop the values of the previous one. Immediate,
// as the form is mounted again for the new project, whose fields may
// already be cached, so they never change after mounting.
watch(
    fieldUuids,
    () => {
        emit('update:metadataValues', filled(localMetadataValues.value));
    },
    { immediate: true },
);

// eslint-disable-next-line @typescript-eslint/naming-convention
const DataType_InputType = {
    [DataType.STRING]: 'text',
    [DataType.NUMBER]: 'number',
    [DataType.BOOLEAN]: 'checkbox',
    [DataType.DATE]: 'date',
    [DataType.LOCATION]: 'text',
};

const isRequired = (metadataType: MetadataTypeDto): boolean =>
    metadataType.required;

/** All fields of the project: required ones first, then the optional ones */
const projectFields = computed<MetadataTypeDto[]>(() =>
    (project.value?.metadataTypes ?? []).toSorted((a, b) =>
        a.name.localeCompare(b.name),
    ),
);
const requiredMetadataTypes = computed<MetadataTypeDto[]>(() =>
    projectFields.value.filter((type) => type.required),
);
const optionalMetadataTypes = computed<MetadataTypeDto[]>(() =>
    projectFields.value.filter((type) => !type.required),
);

/** A BOOLEAN value is stored as true/false, like the toggle did before */
const setBoolean = (uuid: string, value: boolean): void => {
    localMetadataValues.value[uuid] = value as unknown as string;
};

const isBoolean = (value: unknown): boolean =>
    value === true || value === false;

/** Rule for a required BOOLEAN field: True or False must be chosen */
const isAnswered =
    (label: string) =>
    (value: unknown): true | string =>
        value === true || value === false || `${label} is required.`;
</script>
<style scoped>
.metadata-menu__list {
    max-height: 280px;
    overflow-y: auto;
}

/* the datatype, right-aligned: small monospace $text-secondary */
.metadata-menu__type {
    color: #525252;
    font-family: monospace;
    font-size: 11px;
    text-transform: uppercase;
}

/* an invalid value: a 2px $support-error border */
.metadata-grid__input :deep(.q-field--error .q-field__control:after) {
    border-width: 2px;
}

.metadata-type-label {
    display: flex;
    justify-content: space-between;
    align-items: center;
}

/* $text-secondary */
.metadata-grid__optional {
    color: #525252;
}

.metadata-grid {
    display: grid;
    grid-template-columns: minmax(120px, 200px) minmax(0, 1fr);
    gap: 8px 16px;
    align-items: center;
}

/* the cells of a row are items of the grid, so all rows share the columns */
.metadata-grid__row {
    display: contents;
}

.metadata-grid__separator {
    grid-column: 1 / -1;
    height: 1px;
    background: #e0e0e0; /* $border-subtle-00 */
}

.metadata-grid__name {
    min-width: 0;
    overflow-wrap: anywhere;
}

/* $text-primary */
.metadata-grid__label {
    color: #161616;
    font-size: 14px;
    line-height: 18px;
}

/* $text-secondary */
.metadata-grid__type {
    color: #525252;
    font-family: monospace;
    font-size: 11px;
    line-height: 16px;
    text-transform: uppercase;
}

.metadata-grid__input {
    min-width: 0;
}

.metadata-grid__action {
    display: flex;
    justify-content: center;
}

/* $icon-secondary */
.metadata-grid__remove {
    color: #525252;
}

/* an unset boolean is neutral gray ($icon-on-color-disabled), not red */
.metadata-grid__input :deep(.q-toggle__inner--indet) {
    color: #8d8d8d;
}

.metadata-add {
    display: inline-block;
}

.metadata-add--below {
    margin-top: 8px;
}

@media (max-width: 599px) {
    .metadata-grid {
        grid-template-columns: minmax(0, 1fr);
    }

    .metadata-grid__name {
        grid-column: 1 / -1;
        margin-top: 8px;
    }
}

/* True / False choice: like the expiration chips, selected is $button-secondary */
.boolean-choice {
    display: flex;
    gap: 8px;
}

.boolean-choice__option {
    min-width: 72px;
    height: 40px;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background: #eeeeee;
    color: #161616;
}

.boolean-choice__option--selected {
    border-color: #393939;
    background: #393939;
    color: #ffffff;
}
</style>
