<template>
    <div v-if="selectedProjects.length > 0" class="row-grid">
        <div
            v-for="(project, index) in selectedProjects"
            :key="project.uuid"
            class="row-grid__row"
        >
            <div v-if="index > 0" class="row-grid__separator" />
            <div class="row-grid__name">
                <div class="row-grid__label">{{ project.name }}</div>
                <div class="row-grid__type">Project</div>
            </div>

            <div class="row-grid__setting">
                <q-select
                    no-error-icon
                    :model-value="project.rights"
                    :options="rightOptions"
                    :aria-label="`Rights on ${project.name}`"
                    emit-value
                    map-options
                    outlined
                    dense
                    color="button-primary"
                    hide-bottom-space
                    @update:model-value="
                        (right: AccessGroupRights) =>
                            onUpdateRights(project, right)
                    "
                >
                    <template #selected>
                        <span class="row-grid__selected">
                            {{ getAccessRightDescription(project.rights) }}
                            <span
                                v-if="project.expirationDate"
                                class="row-grid__until"
                            >
                                · until {{ formatDay(project.expirationDate) }}
                            </span>
                        </span>
                    </template>
                    <template #before-options>
                        <q-item-label header class="row-grid__menu-header">
                            Rights
                        </q-item-label>
                    </template>
                    <template #after-options>
                        <q-separator />
                        <q-item-label header class="row-grid__menu-header">
                            Access until
                        </q-item-label>
                        <q-item
                            v-close-popup
                            clickable
                            :active="!project.expirationDate"
                            active-class="row-grid__menu-active"
                            @click="() => (project.expirationDate = null)"
                        >
                            <q-item-section>Never</q-item-section>
                        </q-item>
                        <q-item
                            v-close-popup
                            clickable
                            :active="!!project.expirationDate"
                            active-class="row-grid__menu-active"
                            @click="() => pickEnd(project)"
                        >
                            <q-item-section>
                                {{
                                    project.expirationDate
                                        ? formatDay(project.expirationDate)
                                        : 'Pick a date'
                                }}
                            </q-item-section>
                            <q-item-section side>
                                <q-icon
                                    name="sym_o_edit_calendar"
                                    size="18px"
                                />
                            </q-item-section>
                        </q-item>
                    </template>
                </q-select>
            </div>

            <div class="row-grid__action">
                <q-btn
                    flat
                    round
                    dense
                    icon="sym_o_delete"
                    class="row-grid__remove"
                    :aria-label="`Remove ${project.name}`"
                    @click="() => onRemoveProject(project)"
                />
            </div>
        </div>
    </div>

    <q-btn
        flat
        no-caps
        dense
        icon="sym_o_add"
        label="Add project"
        class="text-link-primary"
        :class="{ 'add-button--below': selectedProjects.length > 0 }"
        :disable="atLimit"
    >
        <q-menu v-model="menuOpen" style="min-width: 320px" @hide="clearSearch">
            <div class="add-menu__search">
                <q-input
                    v-model="search"
                    no-error-icon
                    dense
                    outlined
                    autofocus
                    debounce="300"
                    color="button-primary"
                    aria-label="Search projects"
                    placeholder="Search projects"
                    autocomplete="off"
                    @keydown.enter.prevent="addFirstResult"
                >
                    <template #prepend>
                        <q-icon name="sym_o_search" />
                    </template>
                </q-input>
            </div>
            <q-list class="add-menu__list">
                <q-item v-if="_foundProjects.length === 0">
                    <q-item-section class="text-secondary">
                        No results
                    </q-item-section>
                </q-item>
                <q-item
                    v-for="opt in _foundProjects"
                    :key="opt.uuid"
                    clickable
                    :disable="getExistingRight(opt.uuid) !== undefined"
                    @click="() => handleAddProject(opt)"
                >
                    <q-item-section avatar>
                        <q-icon name="sym_o_box" class="text-secondary" />
                    </q-item-section>

                    <q-item-section>
                        <q-item-label>{{ opt.name }}</q-item-label>
                    </q-item-section>

                    <q-item-section
                        v-if="getExistingRight(opt.uuid) !== undefined"
                        side
                    >
                        <q-badge
                            color="grey-3"
                            text-color="grey-9"
                            :label="
                                getAccessRightDescription(
                                    getExistingRight(opt.uuid)!,
                                )
                            "
                        />
                    </q-item-section>
                </q-item>
            </q-list>
        </q-menu>
    </q-btn>
    <p v-if="atLimit" class="limit-hint" role="status">
        {{ MAX_ACCESS_GROUP_BATCH_SIZE }} selected, the most for one step. Add
        these, then add more.
    </p>
</template>

<script setup lang="ts">
import type { ProjectDto } from '@kleinkram/api-dto/types/project/base-project.dto';
import {
    AccessGroupRights,
    MAX_ACCESS_GROUP_BATCH_SIZE,
} from '@kleinkram/shared';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import { Notify, useQuasar } from 'quasar';
import ExpirationDateDialog from 'src/dialogs/modify-membership-expiration-date-dialog.vue';
import { accessGroupRightsList } from 'src/enums/access-group-rights-list';
import { useFilteredProjects } from 'src/hooks/query-hooks';
import { formatDate } from 'src/services/date-formating';
import { getAccessRightDescription } from 'src/services/generic';
import { addAccessGroupToProjects } from 'src/services/mutations/access';
import { computed, ref, Ref, watch } from 'vue';

const properties = defineProps<{
    accessGroupUuid: string;
}>();

const queryClient = useQueryClient();
const $q = useQuasar();

interface SelectedProject {
    uuid: string;
    name: string;
    rights: AccessGroupRights;
    /** End of the access; null: it does not end */
    expirationDate: Date | null;
}

const menuOpen = ref(false);
const search = ref('');
const selectedProjects: Ref<SelectedProject[]> = ref([]);

const searchFilter = computed(() => ({
    name: search.value,
}));

const { data: foundProjects } = useFilteredProjects(
    100,
    0,
    'name',
    true,
    searchFilter,
);

const _foundProjects = computed(() =>
    foundProjects.value ? foundProjects.value.data : [],
);

const rightOptions = accessGroupRightsList.map((option) => ({
    label: getAccessRightDescription(option),
    value: option,
}));

const clearSearch = (): void => {
    search.value = '';
};

const getExistingRight = (uuid: string): AccessGroupRights | undefined => {
    return selectedProjects.value.find((p) => p.uuid === uuid)?.rights;
};

// One request adds the group to at most this many projects: at the limit
// "Add project" is disabled and a line below says why.
const atLimit = computed(
    () => selectedProjects.value.length >= MAX_ACCESS_GROUP_BATCH_SIZE,
);

const handleAddProject = (project: ProjectDto): void => {
    if (atLimit.value || getExistingRight(project.uuid) !== undefined) return;

    menuOpen.value = false;

    selectedProjects.value.push({
        uuid: project.uuid,
        name: project.name,
        rights: AccessGroupRights.READ,
        expirationDate: null,
    });
};

/** "13.05.2027" */
const formatDay = (date: Date): string => formatDate(date).split(' ')[0] ?? '';

const pickEnd = (project: SelectedProject): void => {
    $q.dialog({
        component: ExpirationDateDialog,
        componentProps: {
            expirationDate: project.expirationDate,
            title: `Access until · ${project.name}`,
            neverText: 'Access does not end',
            untilText: 'Access until',
            okLabel: 'Done',
            action: (expirationDate: Date | null) => {
                project.expirationDate = expirationDate;
                return Promise.resolve();
            },
        },
    });
};

/** Enter in the search adds the first project that is not added yet */
const addFirstResult = (): void => {
    const first = _foundProjects.value.find(
        (project) => getExistingRight(project.uuid) === undefined,
    );
    if (first) handleAddProject(first);
};

const onUpdateRights = (
    project: SelectedProject,
    newRight: AccessGroupRights,
): void => {
    const p = selectedProjects.value.find((p) => p.uuid === project.uuid);
    if (p) {
        p.rights = newRight;
    }
};

const onRemoveProject = (project: SelectedProject): void => {
    selectedProjects.value = selectedProjects.value.filter(
        (p) => p.uuid !== project.uuid,
    );
};

const { mutateAsync } = useMutation({
    mutationFn: async () => {
        // one request: either the group is added to all projects or to
        // none, so a failure leaves the selection as it is
        await addAccessGroupToProjects(
            properties.accessGroupUuid,
            selectedProjects.value.map((project) => ({
                projectUuid: project.uuid,
                rights: project.rights,
                expirationDate: project.expirationDate,
            })),
        );
    },
    onSuccess: async () => {
        selectedProjects.value = [];
        Notify.create({
            message: 'Access group added to project(s)',
            color: 'positive',
            position: 'bottom',
        });
        await queryClient.invalidateQueries({
            queryKey: ['AccessGroup', properties.accessGroupUuid],
        });
    },
});

/** How many are selected, for the dialog's button */
const count = defineModel<number>('count', { default: 0 });
watch(
    () => selectedProjects.value.length,
    (length) => {
        count.value = length;
    },
    { immediate: true },
);

defineExpose({ mutateAsync });
</script>

<style scoped>
/* $text-secondary, as a field hint */
.limit-hint {
    margin: 4px 0 0;
    color: #525252;
    font-size: 12px;
}

/* rows share their columns: name | rights and end | remove */
.row-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(112px, auto) 32px;
    gap: 8px 16px;
    align-items: center;
}

.row-grid__row {
    display: contents;
}

/* $border-subtle-00 */
.row-grid__separator {
    grid-column: 1 / -1;
    height: 1px;
    background: #e0e0e0;
}

.row-grid__name {
    min-width: 0;
    overflow-wrap: anywhere;
}

/* $text-primary */
.row-grid__label {
    color: #161616;
    font-size: 14px;
    line-height: 18px;
}

/* $text-secondary */
.row-grid__type {
    color: #525252;
    font-family: monospace;
    font-size: 11px;
    line-height: 16px;
    text-transform: uppercase;
}

.row-grid__setting {
    min-width: 0;
}

.row-grid__action {
    display: flex;
    justify-content: center;
}

/* $icon-secondary */
.row-grid__remove {
    color: #525252;
}

/* the rights select also shows the end date: "Write · until 13.05.2027" */
.row-grid__selected {
    white-space: nowrap;
}

/* $text-secondary */
.row-grid__until {
    color: #525252;
}

/* $text-secondary */
.row-grid__menu-header {
    padding: 8px 16px 4px;
    color: #525252;
    font-size: 12px;
}

/* $layer-selected-01 */
.row-grid__menu-active {
    background: #e0e0e0;
    color: inherit;
}

.add-button--below {
    margin-top: 8px;
}

.add-menu__search {
    padding: 8px;
}

.add-menu__list {
    max-height: 320px;
    overflow-y: auto;
}

@media (max-width: 599px) {
    .row-grid {
        grid-template-columns: minmax(0, 1fr) 32px;
    }

    .row-grid__name {
        grid-column: 1 / -1;
        margin-top: 8px;
    }
}
</style>
