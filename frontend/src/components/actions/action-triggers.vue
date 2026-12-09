<template>
    <div class="column q-gutter-y-md">
        <div
            :class="
                $q.screen.xs
                    ? 'column q-gutter-y-sm'
                    : 'flex justify-between items-center'
            "
        >
            <AppSearchBar
                v-model="searchTerm"
                placeholder="Search action triggers..."
                :style="$q.screen.xs ? undefined : 'min-width: 300px'"
            />
            <div
                class="row q-gutter-x-sm"
                :class="$q.screen.xs ? 'justify-end' : ''"
            >
                <AppRefreshButton @click="loadTriggers" />
                <AppCreateButton
                    v-if="canCreateTrigger"
                    label="New trigger"
                    @click="openCreateDrawer"
                />
            </div>
        </div>

        <div v-if="isLoading" class="flex flex-center q-pa-lg">
            <q-spinner color="primary" size="3em" />
        </div>

        <app-table
            v-else-if="filteredTriggers.length > 0"
            table-id="action-triggers"
            :rows="filteredTriggers"
            :columns="columns"
            :visible-columns="visibleColumns"
            :grid="$q.screen.xs"
            row-key="uuid"
            flat
            bordered
            separator="none"
            class="bg-white"
        >
            <!-- Phones get a tappable card per trigger instead of a table -->
            <template #item="itemProps">
                <div class="col-12 q-pa-xs">
                    <q-card flat bordered>
                        <q-card-section class="row items-start no-wrap q-pb-xs">
                            <q-icon
                                :name="getTypeIcon(itemProps.row.type)"
                                size="sm"
                                class="q-mr-md q-mt-xs text-grey-7"
                            />
                            <div class="col" style="min-width: 0">
                                <div class="text-weight-bold ellipsis">
                                    {{ itemProps.row.name }}
                                </div>
                                <div class="text-caption text-grey-7">
                                    {{ itemProps.row.description }}
                                </div>
                                <div
                                    class="row items-center q-gutter-x-sm q-mt-xs"
                                >
                                    <q-badge
                                        color="grey-3"
                                        text-color="grey-9"
                                        :label="itemProps.row.type"
                                    />
                                    <span
                                        class="text-caption text-grey-7 ellipsis"
                                    >
                                        {{
                                            itemProps.row.templateName ||
                                            itemProps.row.templateUuid
                                        }}
                                    </span>
                                </div>
                            </div>
                        </q-card-section>

                        <q-card-actions align="right">
                            <q-btn
                                v-if="canEditTrigger(itemProps.row)"
                                flat
                                round
                                icon="sym_o_edit"
                                color="grey-7"
                                aria-label="Edit trigger"
                                @click="() => void editTrigger(itemProps.row)"
                            >
                                <q-tooltip>Edit</q-tooltip>
                            </q-btn>
                            <q-btn
                                v-if="canDeleteTrigger(itemProps.row)"
                                flat
                                round
                                icon="sym_o_delete"
                                color="negative"
                                aria-label="Delete trigger"
                                @click="() => confirmDelete(itemProps.row)"
                            >
                                <q-tooltip>Delete</q-tooltip>
                            </q-btn>
                        </q-card-actions>
                    </q-card>
                </div>
            </template>
            <template #body="props">
                <q-tr :props="props">
                    <q-td key="name" :props="props">
                        <div class="row items-center">
                            <q-icon
                                :name="getTypeIcon(props.row.type)"
                                size="sm"
                                class="q-mr-md text-grey-7"
                            />
                            <div class="column">
                                <span class="text-weight-bold">{{
                                    props.row.name
                                }}</span>
                                <span class="text-caption text-grey-7">{{
                                    props.row.description
                                }}</span>
                            </div>
                        </div>
                    </q-td>
                    <q-td v-if="!$q.screen.lt.md" key="type" :props="props">
                        <q-badge
                            color="grey-3"
                            text-color="grey-9"
                            :label="props.row.type"
                        />
                    </q-td>
                    <q-td key="template" :props="props">
                        <span class="text-grey-8">{{
                            props.row.templateName || props.row.templateUuid
                        }}</span>
                    </q-td>
                    <q-td v-if="!$q.screen.lt.md" key="creator" :props="props">
                        <span class="text-grey-8">{{
                            props.row.creatorName || props.row.creatorUuid
                        }}</span>
                    </q-td>
                    <q-td key="actions" :props="props">
                        <div class="row justify-end q-gutter-x-sm">
                            <q-btn
                                v-if="canEditTrigger(props.row)"
                                flat
                                round
                                dense
                                icon="sym_o_edit"
                                color="grey-7"
                                @click="() => void editTrigger(props.row)"
                            >
                                <q-tooltip>Edit</q-tooltip>
                            </q-btn>
                            <q-btn
                                v-if="canDeleteTrigger(props.row)"
                                flat
                                round
                                dense
                                icon="sym_o_delete"
                                color="negative"
                                @click="() => confirmDelete(props.row)"
                            >
                                <q-tooltip>Delete</q-tooltip>
                            </q-btn>
                        </div>
                    </q-td>
                </q-tr>
            </template>
        </app-table>

        <div v-else class="flex flex-center q-pa-xl text-grey col-grow">
            <div class="column items-center text-center">
                <q-icon
                    name="sym_o_bolt"
                    size="4rem"
                    class="q-mb-md text-grey-4"
                />
                <span class="text-h6 text-grey-6">No triggers found</span>
                <q-btn
                    v-if="!searchTerm && canCreateTrigger"
                    unelevated
                    color="primary"
                    label="Create trigger"
                    class="q-mt-md"
                    @click="openCreateDrawer"
                />
            </div>
        </div>

        <TriggerDefinitionDrawer
            :open="isDrawerOpen"
            :trigger-to-edit="selectedTrigger"
            @close="closeDrawer"
            @saved="loadTriggers"
        />
    </div>
</template>

<script setup lang="ts">
import type { ActionTriggerDto } from '@kleinkram/api-dto/types/actions/action-trigger.dto';
import type { CurrentAPIUserDto } from '@kleinkram/api-dto/types/user/current-api-user.dto';
import { AccessGroupRights, TriggerType, UserRole } from '@kleinkram/shared';
import AppCreateButton from 'components/common/app-create-button.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import AppTable from 'components/common/app-table.vue';
import { QTableColumn, useQuasar } from 'quasar';
import { ActionService } from 'src/api/services/action.service';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import {
    getEffectiveMissionRights,
    hasRightsAnywhere,
    useHandler,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';
import { getUser } from 'src/services/auth';
import { notify } from 'src/services/notify';
import { computed, onMounted, ref } from 'vue';
import TriggerDefinitionDrawer from './trigger-definition-drawer.vue';

const $q = useQuasar();
const handler = useHandler();

// State
const triggers = ref<ActionTriggerDto[]>([]);
const isLoading = ref(false);
const searchTerm = ref('');
const isDrawerOpen = ref(false);
const selectedTrigger = ref<ActionTriggerDto | undefined>(undefined);
const currentUser = ref<CurrentAPIUserDto | null>(null);

// A trigger is created on a mission and needs Write there, as it launches
// actions (CanWriteMissionByBody in the backend).
const { data: permissions } = usePermissionsQuery();
const canCreateTrigger = computed(() =>
    hasRightsAnywhere(AccessGroupRights.WRITE, permissions.value),
);

const rightsOn = (trigger: ActionTriggerDto): AccessGroupRights =>
    getEffectiveMissionRights(
        trigger.missionUuid ?? undefined,
        trigger.projectUuid ?? undefined,
        permissions.value,
    );

// A trigger launches actions as its creator, so only they may change it, and
// only while they hold Write (CanModifyTriggerGuard in the backend).
const canEditTrigger = (trigger: ActionTriggerDto): boolean =>
    trigger.creatorUuid === currentUser.value?.uuid &&
    rightsOn(trigger) >= AccessGroupRights.WRITE;

// Delete on the mission removes anyone's trigger (CanDeleteTriggerGuard).
const canDeleteTrigger = (trigger: ActionTriggerDto): boolean =>
    canEditTrigger(trigger) ||
    permissions.value?.role === UserRole.ADMIN ||
    rightsOn(trigger) >= AccessGroupRights.DELETE;

// Columns
const columns: QTableColumn[] = [
    { name: 'name', label: 'Trigger name', field: 'name', align: 'left' },
    { name: 'type', label: 'Type', field: 'type', align: 'left' },
    {
        name: 'template',
        label: 'Target action template',
        field: (row: ActionTriggerDto) => row.templateName ?? row.templateUuid,
        align: 'left',
    },
    { name: 'creator', label: 'Creator', field: 'creatorName', align: 'left' },
    { name: 'actions', label: '', field: 'actions', align: 'right' },
];

/**
 * Type and creator are dropped below `md`; the type is shown as a badge in
 * the phone card layout instead.
 */
const visibleColumns = computed(() =>
    $q.screen.lt.md
        ? ['name', 'template', 'actions']
        : columns.map((column) => column.name),
);

// Computed
const filteredTriggers = computed(() => {
    if (!searchTerm.value) return triggers.value;
    const lower = searchTerm.value.toLowerCase();
    return triggers.value.filter((t) => t.name.toLowerCase().includes(lower));
});

// Methods
const loadTriggers = async () => {
    isLoading.value = true;
    try {
        triggers.value = await ActionService.getTriggers(
            handler.value.missionUuid,
        );
    } catch {
        notify.error('Failed to load triggers');
    } finally {
        isLoading.value = false;
    }
};

const getTypeIcon = (type: TriggerType) => {
    switch (type) {
        case TriggerType.WEBHOOK: {
            return 'sym_o_webhook';
        }
        case TriggerType.TIME: {
            return 'sym_o_schedule';
        }
        case TriggerType.FILE: {
            return 'sym_o_folder_open';
        }
        case TriggerType.ACTION_COMPLETED: {
            return 'sym_o_account_tree';
        }
        default: {
            return 'sym_o_bolt';
        }
    }
};

const openCreateDrawer = () => {
    selectedTrigger.value = undefined;
    isDrawerOpen.value = true;
};

const editTrigger = async (trigger: ActionTriggerDto) => {
    // The drawer snapshots `triggerToEdit` the moment it opens, so the fresh
    // copy has to be in place beforehand. The row we were handed comes from a
    // listing that may have gone stale since it loaded. If the refetch fails we
    // still open the drawer on the row rather than stranding the user.
    try {
        selectedTrigger.value = await ActionService.getTrigger(trigger.uuid);
    } catch {
        selectedTrigger.value = trigger;
    }
    isDrawerOpen.value = true;
};

const closeDrawer = () => {
    isDrawerOpen.value = false;
    selectedTrigger.value = undefined;
};

const confirmDelete = (trigger: ActionTriggerDto) => {
    $q.dialog({
        component: ConfirmDialog,
        componentProps: {
            title: 'Delete trigger',
            subtitle: trigger.name,
            message: "This can't be undone.",
            okLabel: 'Delete trigger',
            danger: true,
            // the dialog deletes it and shows a failure itself
            action: () => ActionService.deleteTrigger(trigger.uuid),
        },
    }).onOk(() => {
        notify.success('Trigger deleted successfully');
        void loadTriggers();
    });
};

// Lifecycle
onMounted(async () => {
    currentUser.value = await getUser();
    void loadTriggers();
});
</script>
