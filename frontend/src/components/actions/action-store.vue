<template>
    <div class="h-full column">
        <div class="flex justify-between items-center q-mb-lg store-toolbar">
            <ButtonGroup>
                <q-toggle
                    v-model="showArchived"
                    label="Show archived"
                    color="grey-7"
                    left-label
                    dense
                    class="text-grey-7 q-px-sm"
                />
            </ButtonGroup>

            <ButtonGroup class="store-toolbar__actions">
                <app-search-bar
                    ref="searchInput"
                    v-model="searchTerm"
                    placeholder="Search action templates..."
                >
                    <template #append-start>
                        <div class="row items-center"></div>
                    </template>
                </app-search-bar>

                <app-create-button
                    v-if="canCreateTemplate"
                    label="New action"
                    @click="handleCreate"
                />
            </ButtonGroup>
        </div>

        <div v-if="isLoading" class="flex flex-center col-grow">
            <q-spinner color="primary" size="3em" />
        </div>

        <app-table
            v-else-if="filteredTemplates.length > 0"
            table-id="action-templates"
            :rows="filteredTemplates"
            :columns="columns"
            row-key="uuid"
            flat
            bordered
            separator="none"
            virtual-scroll
            class="bg-white"
        >
            <template #body="props">
                <q-tr
                    :props="props"
                    class="cursor-pointer"
                    @click="() => handleRowClick(props.row)"
                >
                    <q-td
                        key="template"
                        :props="props"
                        class="template-row__cell"
                    >
                        <div class="template-row__name text-weight-medium">
                            {{ props.row.name }}
                            <q-badge
                                v-if="props.row.archived"
                                color="grey"
                                label="Archived"
                                class="q-ml-sm"
                            />
                        </div>
                        <div
                            class="template-row__meta text-caption text-grey-8"
                        >
                            v{{ props.row.version }} ·
                            <q-icon
                                :name="templateOwnerIcon(props.row)"
                                size="14px"
                            />
                            {{ ownerLabel(props.row) }}
                            <q-icon
                                v-if="
                                    props.row.visibility ===
                                        TemplateVisibility.OWNER &&
                                    !props.row.isSystem
                                "
                                name="sym_o_lock"
                                size="14px"
                                :aria-label="
                                    visibilityLabel(
                                        props.row.visibility,
                                        props.row.owner,
                                    )
                                "
                            >
                                <q-tooltip>
                                    Visible to:
                                    {{
                                        visibilityLabel(
                                            props.row.visibility,
                                            props.row.owner,
                                        )
                                    }}
                                </q-tooltip>
                            </q-icon>
                        </div>
                    </q-td>
                    <q-td key="resources" :props="props">
                        {{ props.row.cpuCores }}
                        {{ props.row.cpuCores === 1 ? 'core' : 'cores' }}
                        <span v-if="props.row.gpuMemory > -1"> · GPU</span>
                    </q-td>
                    <q-td key="runs" :props="props">
                        {{ props.row.executionCount }}
                    </q-td>
                    <q-td key="timeout" :props="props">
                        {{ props.row.maxRuntime }} h
                    </q-td>
                    <q-td key="actions" :props="props">
                        <div class="row no-wrap justify-end items-center">
                            <q-btn
                                v-if="!props.row.archived"
                                flat
                                no-caps
                                class="button-border text-black"
                                icon="sym_o_play_arrow"
                                label="Run"
                                aria-label="Run action"
                                @click.stop="() => handleSelect(props.row)"
                            />
                            <q-btn
                                flat
                                round
                                dense
                                icon="sym_o_more_vert"
                                class="q-ml-sm"
                                aria-label="Action template actions"
                                @click.stop
                            >
                                <action-menu>
                                    <menu-item
                                        icon="sym_o_history"
                                        label="Version history"
                                        @click="
                                            () => handleRevisions(props.row)
                                        "
                                    />
                                    <template v-if="props.row.canEdit">
                                        <q-separator />
                                        <menu-item
                                            icon="sym_o_edit"
                                            label="Edit"
                                            @click="() => handleEdit(props.row)"
                                        />
                                        <menu-item
                                            icon="sym_o_swap_horiz"
                                            label="Change owner"
                                            @click="
                                                () => changeOwner(props.row)
                                            "
                                        />
                                        <menu-item
                                            icon="sym_o_visibility"
                                            label="Change visibility"
                                            @click="
                                                () =>
                                                    changeVisibility(props.row)
                                            "
                                        />
                                    </template>
                                    <template
                                        v-if="
                                            !props.row.archived &&
                                            props.row.canEdit
                                        "
                                    >
                                        <q-separator />
                                        <menu-item
                                            icon="sym_o_delete"
                                            label="Delete"
                                            negative
                                            @click="
                                                () => confirmDelete(props.row)
                                            "
                                        />
                                    </template>
                                </action-menu>
                            </q-btn>
                        </div>
                    </q-td>
                </q-tr>
            </template>
        </app-table>

        <div v-else class="flex flex-center q-pa-xl text-grey col-grow">
            <div class="column items-center text-center">
                <q-icon
                    :name="emptyState.icon"
                    size="4rem"
                    class="q-mb-md text-grey-4"
                />

                <span class="text-h6 text-grey-6">{{ emptyState.title }}</span>

                <span class="text-caption q-mb-md" style="max-width: 300px">
                    {{ emptyState.description }}
                </span>

                <q-btn
                    v-if="emptyState.actionLabel"
                    unelevated
                    color="primary"
                    :label="emptyState.actionLabel"
                    @click="emptyState.action"
                />
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import type { ActionTemplateDto } from '@kleinkram/api-dto/types/actions/action-template.dto';
import ButtonGroup from 'components/buttons/button-group.vue';
import ActionMenu from 'components/common/action-menu.vue';
import AppCreateButton from 'components/common/app-create-button.vue';
import MenuItem from 'components/common/menu-item.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import AppTable from 'components/common/app-table.vue';
import { Dialog } from 'quasar';
import { notify } from 'src/services/notify';
import { useDeleteTemplate } from 'src/composables/use-action-mutations';
import { useTemplateList } from 'src/composables/use-actions-queries';
import ChangeTemplateOwnerDialog from 'src/dialogs/change-template-owner-dialog.vue';
import ChangeTemplateVisibilityDialog from 'src/dialogs/change-template-visibility-dialog.vue';
import DeleteActionTemplateDialog from 'src/dialogs/delete-action-template-dialog.vue';
import {
    ownerLabel,
    templateOwnerIcon,
    visibilityLabel,
} from 'src/services/template-owner';
import { TemplateVisibility } from '@kleinkram/shared';
import {
    canCreateActionTemplate,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';
import { computed, onMounted, onUnmounted, ref } from 'vue';

import { useRoute, useRouter } from 'vue-router';

const emits = defineEmits<{
    (event: 'select' | 'edit' | 'revisions', template: ActionTemplateDto): void;
    (event: 'create'): void;
}>();

const router = useRouter();
const route = useRoute();

// --- State ---
const searchTerm = ref('');
const showArchived = ref(route.query.showArchived === 'true');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const searchInput = ref<any>(null);

import { QTableColumn } from 'quasar';

const columns: QTableColumn[] = [
    { name: 'template', label: 'Template', field: 'name', align: 'left' },
    {
        name: 'resources',
        label: 'Resources',
        field: 'cpuCores',
        align: 'left',
        classes: 'gt-xs',
        headerClasses: 'gt-xs',
    },
    {
        name: 'runs',
        label: 'Runs',
        field: 'executionCount',
        align: 'right',
        classes: 'gt-xs',
        headerClasses: 'gt-xs',
    },
    {
        name: 'timeout',
        label: 'Timeout',
        field: 'maxRuntime',
        align: 'right',
        classes: 'gt-xs',
        headerClasses: 'gt-xs',
    },
    { name: 'actions', label: '', field: 'uuid', align: 'right' },
];

// --- Keyboard Shortcuts ---
const handleKeydown = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
        event.preventDefault();
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        searchInput.value?.focus();
    }
};

onMounted(() => {
    globalThis.addEventListener('keydown', handleKeydown);
});
onUnmounted(() => {
    globalThis.removeEventListener('keydown', handleKeydown);
});

// --- URL Persistence ---
import { watch } from 'vue';
watch(showArchived, (value) => {
    const query = { ...route.query };
    if (value) {
        query.showArchived = 'true';
    } else {
        delete query.showArchived;
    }
    void router.replace({ query });
});

// --- Composable Hooks ---
const { data: templatesResult, isLoading } = useTemplateList(
    computed(() => ({
        search: '',
        includeArchived: showArchived.value,
    })),
);

// Delete mutation
const { mutateAsync: removeTemplate } = useDeleteTemplate();

// --- Client-Side Filtering & Grouping ---
const templates = computed(() => templatesResult.value?.data ?? []);

const latestTemplates = computed(() => {
    const groups: Record<string, ActionTemplateDto> = {};
    for (const t of templates.value) {
        const existing = groups[t.name];
        if (!existing || t.version > existing.version) {
            groups[t.name] = t;
        }
    }
    return Object.values(groups);
});

const filteredTemplates = computed(() => {
    if (!searchTerm.value) return latestTemplates.value;
    const lower = searchTerm.value.toLowerCase();
    return latestTemplates.value.filter((t) =>
        t.name.toLowerCase().includes(lower),
    );
});

// --- Event Handlers (Extracted to avoid inline handlers) ---
const clearSearch = (): void => {
    searchTerm.value = '';
};

const { data: permissions } = usePermissionsQuery();
const canCreateTemplate = computed(() =>
    canCreateActionTemplate(permissions.value),
);

const handleCreate = (): void => {
    emits('create');
};

const handleSelect = (template: ActionTemplateDto): void => {
    emits('select', template);
};

const handleRowClick = async (template: ActionTemplateDto): Promise<void> => {
    await router.push({
        path: '/actions/runs',
        query: {
            name: template.name,
            sortBy: 'createdAt',
            descending: 'true',
            projectUuid: '',
            missionUuid: '',
        },
    });
};

const handleEdit = (template: ActionTemplateDto): void => {
    emits('edit', template);
};

const handleRevisions = (template: ActionTemplateDto): void => {
    emits('revisions', template);
};

const changeOwner = (template: ActionTemplateDto): void => {
    Dialog.create({
        component: ChangeTemplateOwnerDialog,
        componentProps: { template },
    });
};

const changeVisibility = (template: ActionTemplateDto): void => {
    Dialog.create({
        component: ChangeTemplateVisibilityDialog,
        componentProps: { template },
    });
};

// --- Smart Empty State Logic ---
const emptyState = computed(() => {
    if (searchTerm.value) {
        return {
            icon: 'sym_o_search_off',
            title: 'No matches found',
            description: `We couldn't find any actions matching "${searchTerm.value}".`,
            actionLabel: 'Clear search',
            action: clearSearch,
        };
    }

    if (showArchived.value) {
        return {
            icon: 'sym_o_archive',
            title: 'No archived actions',
            description: 'You do not have any archived action templates.',
            actionLabel: 'View active actions',
            action: (): boolean => (showArchived.value = false),
        };
    }

    return {
        icon: 'sym_o_rocket_launch',
        title: 'No actions defined',
        description: canCreateTemplate.value
            ? 'Create your first action template to start automating your workflow.'
            : 'No action templates have been created yet.',
        actionLabel: canCreateTemplate.value ? 'Create new action' : undefined,
        action: handleCreate,
    };
});

// --- Delete Handler ---
const confirmDelete = (template: ActionTemplateDto): void => {
    Dialog.create({
        component: DeleteActionTemplateDialog,
        componentProps: {
            template: template,
            // the dialog deletes it once and shows a failure itself
            action: () => removeTemplate(template.uuid),
        },
    }).onOk(() => {
        notify.success('Action template deleted or archived successfully', {
            icon: 'sym_o_delete',
        });
    });
};
</script>

<style scoped>
/* On phones only the template and its row actions stay; the stats columns hide. */
@media (max-width: 599px) {
    /* takes the width left by the row actions, so long names end in an ellipsis */
    .template-row__cell {
        width: 100%;
        max-width: 0;
    }

    .template-row__name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .store-toolbar {
        flex-direction: column;
        align-items: stretch;
        gap: 12px;
    }

    .store-toolbar__actions .app-search-bar {
        flex: 1 1 auto;
        min-width: 0;
    }
}
</style>
