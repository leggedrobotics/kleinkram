<template>
    <select-all-matching-banner
        noun="file"
        :all-on-page-selected="allOnPageSelected"
        :all-matching-selected="allMatchingSelected"
        :page-count="data.length"
        :total="total"
        :busy="isSelectingAllMatching"
        @select-all="selectAllMatching"
        @clear="clearSelection"
    />

    <div v-if="isPhone" class="row items-center justify-between q-mb-sm">
        <q-btn-dropdown
            flat
            dense
            no-caps
            class="text-grey-8"
            icon="sym_o_swap_vert"
            :label="`Sort: ${activeSortLabel}`"
            aria-label="Change sorting"
        >
            <q-list>
                <q-item
                    v-for="option in sortOptions"
                    :key="option.value"
                    v-close-popup
                    clickable
                    @click="() => toggleSort(option.value)"
                >
                    <q-item-section>{{ option.label }}</q-item-section>
                    <q-item-section side>
                        <q-icon
                            v-if="pagination.sortBy === option.value"
                            :name="
                                pagination.descending
                                    ? 'sym_o_arrow_downward'
                                    : 'sym_o_arrow_upward'
                            "
                            size="18px"
                        />
                    </q-item-section>
                </q-item>
            </q-list>
        </q-btn-dropdown>

        <q-btn
            flat
            dense
            no-caps
            class="text-grey-8"
            :icon="allOnPageSelected ? 'sym_o_deselect' : 'sym_o_select_all'"
            :label="allOnPageSelected ? 'Clear' : 'Select all'"
            :aria-label="
                allOnPageSelected
                    ? 'Clear selection'
                    : 'Select all files on this page'
            "
            @click="toggleSelectAll"
        />
    </div>

    <app-table
        ref="tableRef"
        v-model:pagination="pagination"
        v-model:selected="selected"
        table-id="files"
        flat
        bordered
        :rows="data"
        :columns="columnLayout.columns as any"
        row-key="uuid"
        :loading="isLoading"
        binary-state-sort
        wrap-cells
        :grid="isPhone"
        separator="none"
        selection="multiple"
        :class="{ 'files-table--grid': isPhone }"
        @row-click="onRowClick"
        @request="setPagination"
    >
        <template #body-selection="props">
            <q-checkbox
                v-model="props.selected"
                color="grey-8"
                class="checkbox-with-hitbox"
            />
        </template>
        <template #loading>
            <q-inner-loading showing color="primary" />
        </template>
        <template #header-cell="props">
            <table-header-cell :cell-props="props" :layout="columnLayout" />
        </template>
        <template #header-cell-fileaction="props">
            <q-th :props="props">
                <table-column-settings :layout="columnLayout" />
            </q-th>
        </template>
        <template #body-cell-state="props">
            <q-td :props="props">
                <q-icon
                    :name="getIcon(props.row.state)"
                    :color="getColorFileState(props.row.state)"
                    size="20px"
                >
                    <q-tooltip>{{
                        getTooltip(props.row.state, props.row.stateComment)
                    }}</q-tooltip>
                </q-icon>
            </q-td>
        </template>
        <template #body-cell-filename="props">
            <q-td :props="props">
                <router-link
                    :to="fileRoute(props.row)"
                    class="kk-row-link"
                    @click.stop
                >
                    {{ props.row.filename }}
                </router-link>
                <q-badge
                    v-if="props.row.uuid === readme?.uuid"
                    outline
                    color="grey-8"
                    label="README"
                    class="q-ml-sm"
                />
            </q-td>
        </template>
        <template #body-cell-recordingStartDate="props">
            <q-td :props="props">
                <app-timestamp
                    :value="props.row.recordingStartDate"
                    :unknown-reason="missingRecordingReason(props.row)"
                />
            </q-td>
        </template>
        <template #body-cell-uploadedAt="props">
            <q-td :props="props">
                <app-timestamp :value="props.row.uploadedAt" />
            </q-td>
        </template>
        <template #body-cell-cats="props">
            <q-td :props="props">
                <q-chip
                    v-for="cat in sortedCats(props.row)"
                    :key="cat.uuid"
                    :label="cat.name"
                    :style="categoryTagStyle(cat.uuid)"
                    dense
                    clickable
                    class="q-mr-sm"
                    @click.stop="() => chipClicked(cat)"
                >
                    <q-tooltip v-if="cat.description">
                        {{ cat.description }}
                    </q-tooltip>
                </q-chip>
            </q-td>
        </template>

        <template #no-data>
            <div class="full-width flex flex-center q-pa-xl text-grey">
                <div v-if="isMissionEmpty" class="column items-center">
                    <q-icon name="sym_o_folder_open" size="3rem" />
                    <span class="q-mt-sm text-subtitle1">
                        No files uploaded yet
                    </span>
                    <div class="q-mt-md">
                        <CreateFileDialogOpener
                            v-if="missionData !== undefined"
                            :mission="missionData"
                        >
                            <q-btn
                                flat
                                dense
                                padding="6px"
                                class="button-border text-black"
                                label="Upload file"
                                icon="sym_o_upload"
                                no-caps
                            />
                        </CreateFileDialogOpener>
                    </div>
                </div>

                <div v-else-if="hasActiveFilters" class="column items-center">
                    <q-icon name="sym_o_search_off" size="3rem" />
                    <span class="q-mt-sm text-subtitle1">
                        No files found matching your filters
                    </span>
                    <q-btn
                        flat
                        dense
                        no-caps
                        padding="6px"
                        label="Reset filters"
                        class="button-border text-black q-mt-md"
                        icon="sym_o_clear"
                        @click="resetFilters"
                    />
                </div>

                <div v-else class="column items-center">
                    <span class="text-subtitle1">No data available</span>
                </div>
            </div>
        </template>

        <template #body-cell-fileaction="props">
            <q-td :props="props">
                <q-btn
                    aria-label="File actions"
                    flat
                    round
                    dense
                    icon="sym_o_more_vert"
                    unelevated
                    color="primary"
                    class="cursor-pointer"
                    @click.stop
                >
                    <action-menu>
                        <menu-item
                            icon="sym_o_open_in_new"
                            label="Open"
                            @click="() => openFile(props.row)"
                        />
                        <copy-menu-items
                            :name="props.row.filename"
                            :uuid="props.row.uuid"
                        />
                        <edit-file-dialog-opener :file="props.row">
                            <menu-item icon="sym_o_edit" label="Edit" />
                        </edit-file-dialog-opener>
                        <readme-mark-menu-item
                            v-if="canEditReadme"
                            :file="props.row"
                            :readme-uuid="readme?.uuid"
                            :marked-uuid="missionData?.readmeFileUuid"
                        />
                        <menu-item
                            icon="sym_o_download"
                            label="Download"
                            @click="
                                () =>
                                    _downloadFile(
                                        props.row.uuid,
                                        props.row.filename,
                                    )
                            "
                        />
                        <MoveFileDialogOpener
                            :files="[props.row]"
                            :mission="props.row.mission"
                        >
                            <menu-item icon="sym_o_move_down" label="Move" />
                        </MoveFileDialogOpener>
                        <q-separator />
                        <CancelUploadDialogOpener :file="props.row">
                            <menu-item
                                icon="sym_o_cancel"
                                label="Cancel upload"
                            />
                        </CancelUploadDialogOpener>
                        <DeleteFileDialogOpener
                            v-if="props.row"
                            :file="props.row"
                        >
                            <menu-item
                                icon="sym_o_delete"
                                label="Delete"
                                negative
                            />
                        </DeleteFileDialogOpener>
                    </action-menu>
                </q-btn>
            </q-td>
        </template>

        <template #item="props">
            <div class="col-12 file-card-wrapper">
                <q-card
                    flat
                    bordered
                    class="file-card"
                    :class="{ 'file-card--selected': props.selected }"
                    @click="(event) => onRowClick(event, props.row)"
                >
                    <div class="q-pa-sm">
                        <div class="row items-center no-wrap">
                            <q-checkbox
                                v-model="props.selected"
                                dense
                                color="grey-8"
                                class="q-mr-sm"
                                :aria-label="`Select ${props.row.filename}`"
                                @click.stop
                            />
                            <q-icon
                                :name="getIcon(props.row.state)"
                                :color="getColorFileState(props.row.state)"
                                size="20px"
                                class="q-mr-sm"
                            >
                                <q-tooltip>
                                    {{ getTooltip(props.row.state) }}
                                </q-tooltip>
                            </q-icon>
                            <div class="col file-card__name">
                                {{ props.row.filename }}
                                <q-badge
                                    v-if="props.row.uuid === readme?.uuid"
                                    outline
                                    color="grey-8"
                                    label="README"
                                    class="q-ml-xs"
                                />
                            </div>
                            <q-btn
                                flat
                                round
                                dense
                                icon="sym_o_more_vert"
                                unelevated
                                color="primary"
                                class="cursor-pointer"
                                aria-label="File actions"
                                @click.stop
                            >
                                <action-menu>
                                    <menu-item
                                        icon="sym_o_open_in_new"
                                        label="Open"
                                        @click="() => openFile(props.row)"
                                    />
                                    <copy-menu-items
                                        :name="props.row.filename"
                                        :uuid="props.row.uuid"
                                    />
                                    <edit-file-dialog-opener :file="props.row">
                                        <menu-item
                                            icon="sym_o_edit"
                                            label="Edit"
                                        />
                                    </edit-file-dialog-opener>
                                    <readme-mark-menu-item
                                        v-if="canEditReadme"
                                        :file="props.row"
                                        :readme-uuid="readme?.uuid"
                                        :marked-uuid="
                                            missionData?.readmeFileUuid
                                        "
                                    />
                                    <menu-item
                                        icon="sym_o_download"
                                        label="Download"
                                        @click="
                                            () =>
                                                _downloadFile(
                                                    props.row.uuid,
                                                    props.row.filename,
                                                )
                                        "
                                    />
                                    <MoveFileDialogOpener
                                        :files="[props.row]"
                                        :mission="props.row.mission"
                                    >
                                        <menu-item
                                            icon="sym_o_move_down"
                                            label="Move"
                                        />
                                    </MoveFileDialogOpener>
                                    <q-separator />
                                    <CancelUploadDialogOpener :file="props.row">
                                        <menu-item
                                            icon="sym_o_cancel"
                                            label="Cancel upload"
                                        />
                                    </CancelUploadDialogOpener>
                                    <DeleteFileDialogOpener :file="props.row">
                                        <menu-item
                                            icon="sym_o_delete"
                                            label="Delete"
                                            negative
                                        />
                                    </DeleteFileDialogOpener>
                                </action-menu>
                            </q-btn>
                        </div>

                        <div
                            class="row items-center text-caption text-grey-7 file-card__meta"
                        >
                            <span>{{ formatSize(props.row.size) }}</span>
                            <span aria-hidden="true">&middot;</span>
                            <span v-if="props.row.recordingStartDate">
                                Recorded
                                <app-timestamp
                                    :value="props.row.recordingStartDate"
                                />
                            </span>
                            <span v-else>
                                Uploaded
                                <app-timestamp :value="props.row.uploadedAt" />
                            </span>
                        </div>

                        <div
                            v-if="sortedCats(props.row).length > 0"
                            class="q-mt-xs"
                        >
                            <q-chip
                                v-for="cat in sortedCats(props.row)"
                                :key="cat.uuid"
                                :label="cat.name"
                                :style="categoryTagStyle(cat.uuid)"
                                dense
                                clickable
                                class="q-mr-xs q-ml-none"
                                @click.stop="() => chipClicked(cat)"
                            >
                                <q-tooltip v-if="cat.description">
                                    {{ cat.description }}
                                </q-tooltip>
                            </q-chip>
                        </div>
                    </div>
                </q-card>
            </div>
        </template>
    </app-table>
</template>

<script setup lang="ts">
import type { CategoryDto } from '@kleinkram/api-dto/types/category.dto';
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import type { FilesDto } from '@kleinkram/api-dto/types/file/files.dto';
import { FileState, FileType } from '@kleinkram/shared';
import {
    keepPreviousData,
    useQuery,
    UseQueryReturnType,
} from '@tanstack/vue-query';
import CancelUploadDialogOpener from 'components/button-wrapper/cancel-upload-dialog-opener.vue';
import DeleteFileDialogOpener from 'components/button-wrapper/delete-file-dialog-opener.vue';
import CreateFileDialogOpener from 'components/button-wrapper/dialog-opener-create-file.vue';
import EditFileDialogOpener from 'components/button-wrapper/edit-file-dialog-opener.vue';
import MoveFileDialogOpener from 'components/button-wrapper/move-file-dialog-opener.vue';
import ActionMenu from 'components/common/action-menu.vue';
import AppTable from 'components/common/app-table.vue';
import AppTimestamp from 'components/common/app-timestamp.vue';
import CopyMenuItems from 'components/common/copy-menu-items.vue';
import MenuItem from 'components/common/menu-item.vue';
import SelectAllMatchingBanner from 'components/common/select-all-matching-banner.vue';
import TableColumnSettings from 'components/common/table-columns/table-column-settings.vue';
import TableHeaderCell from 'components/common/table-columns/table-header-cell.vue';
import { fileColumns } from 'components/explorer-page/explorer-page-table-columns';
import ReadmeMarkMenuItem from 'components/readme/readme-mark-menu-item.vue';
import { useQuasar } from 'quasar';
import {
    type MissionFileList,
    missionFilesQuery,
    rememberMissionFileList,
} from 'src/composables/use-file-neighbors';
import { useMissionReadme } from 'src/composables/use-mission-readme';
import { useRowActivation } from 'src/composables/use-row-activation';
import { useTableColumns } from 'src/composables/use-table-columns';
import {
    canModifyMission,
    useHandler,
    useMission,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';
import { useMissionUUID, useProjectUUID } from 'src/hooks/router-hooks';
import ROUTES from 'src/router/routes';
import { formatSize } from 'src/services/general-formatting';
import {
    _downloadFile,
    categoryTagStyle,
    getColorFileState,
    getIcon,
    getTooltip,
} from 'src/services/generic';
import { notify } from 'src/services/notify';
import { fetchFilteredFiles } from 'src/services/queries/file';
import { TableRequest } from 'src/services/query-handler';
import { missingRecordingReason } from 'src/services/recording-time';
import { computed, Ref, ref, watch } from 'vue';
import { RouteLocationRaw, useRoute, useRouter } from 'vue-router';

const selected = defineModel('selected', { required: true, type: Array });

const $emit = defineEmits(['update:selected', 'reset-filter']);
const $router = useRouter();
const $route = useRoute();
const $q = useQuasar();

/**
 * Phones render the files as tappable cards, tablets keep the table but drop
 * the secondary columns so that it fits without horizontal scrolling.
 */
const isPhone = computed(() => $q.screen.xs);

const columnLayout = useTableColumns('files', fileColumns, {
    compact: () => $q.screen.lt.md,
    compactColumns: [
        'state',
        'filename',
        'recordingStartDate',
        'size',
        'fileaction',
    ],
});

const sortOptions = [
    { label: 'File name', value: 'filename' },
    { label: 'Health', value: 'state' },
    { label: 'Recorded', value: 'recordingStartDate' },
    { label: 'Uploaded', value: 'uploadedAt' },
    { label: 'Size', value: 'size' },
];

const projectUuid = useProjectUUID();
const missionUuid = useMissionUUID();
const { data: missionData } = useMission(missionUuid);
const { readme } = useMissionReadme(missionUuid);
const { data: permissions } = usePermissionsQuery();
const canEditReadme = computed(() =>
    canModifyMission(
        missionUuid.value,
        missionData.value?.project.uuid,
        permissions.value,
    ),
);

const isMissionEmpty = computed(() => {
    return missionData.value?.filesCount === 0;
});

const hasActiveFilters = computed(() => {
    const h = queryHandler.value;

    const totalFileTypes = Object.values(FileType).filter(
        (t) => t !== FileType.ALL,
    ).length;

    const isTypeFilterActive =
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        h.fileTypes && h.fileTypes.length < totalFileTypes;

    return (
        ((h.searchParams.name && h.searchParams.name.length > 0) ??
            (h.searchParams.health && h.searchParams.health.length > 0) ??
            (h.searchParams.startDate && h.searchParams.startDate.length > 0) ??
            (h.searchParams.endDate && h.searchParams.endDate.length > 0) ??
            (h.searchParams.topics && h.searchParams.topics.length > 0) ??
            (h.searchParams.messageDatatypes &&
                h.searchParams.messageDatatypes.length > 0) ??
            isTypeFilterActive) ||
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        (h.categories && h.categories.length > 0)
    );
});

function resetFilters(): void {
    $emit('reset-filter');
}

const queryHandler = useHandler();

if (queryHandler.value.sortBy === 'name') {
    queryHandler.value.setSort('filename');
}

async function setPagination(update: TableRequest): Promise<void> {
    queryHandler.value.setPage(update.pagination.page);
    queryHandler.value.setTake(update.pagination.rowsPerPage);
    queryHandler.value.setSort(update.pagination.sortBy);
    queryHandler.value.setDescending(update.pagination.descending);
    await refetch();
}

const activeSortLabel = computed(
    () =>
        sortOptions.find((option) => option.value === queryHandler.value.sortBy)
            ?.label ?? 'File name',
);

const pagination = computed({
    get: () => ({
        page: queryHandler.value.page,
        rowsPerPage: queryHandler.value.take,
        rowsNumber: queryHandler.value.rowsNumber,
        sortBy: queryHandler.value.sortBy,
        descending: queryHandler.value.descending,
    }),
    set: (value) => ({
        page: value.page,
        rowsPerPage: value.rowsPerPage,
        sortBy: value.sortBy,
        descending: value.descending,
    }),
});

const queryKey = computed(() => [
    'files',
    missionUuid.value,
    queryHandler.value.queryKey,
]);
/**
 * One window onto the current result set. Extracted from the query so that
 * "select all matching" can re-run the exact same filters over the full set
 * instead of restating the twenty-odd arguments.
 */
function fetchFilesPage(take: number, skip: number): Promise<FilesDto> {
    return fetchFilteredFiles(
        missionFilesQuery(missionUuid.value ?? '', listState.value, take, skip),
    );
}

const listState = computed<MissionFileList>(() => ({
    sortBy: queryHandler.value.sortBy,
    descending: queryHandler.value.descending,
    searchParams: { ...queryHandler.value.searchParams },
    fileTypes: [...queryHandler.value.fileTypes],
    categories: [...queryHandler.value.categories],
}));

// lets the file page step through files in the order and with the filters
// shown here
watch(
    () => [missionUuid.value, JSON.stringify(listState.value)],
    () => {
        // the handler follows the URL, so while leaving for a file page it
        // briefly holds that page's query
        if ($route.name !== ROUTES.FILES.routeName) return;
        rememberMissionFileList(missionUuid.value, listState.value);
    },
    { immediate: true },
);

const {
    data: rawData,
    isLoading,
    refetch,
}: UseQueryReturnType<FilesDto | undefined, Error> = useQuery({
    queryKey: queryKey,
    queryFn: () =>
        fetchFilesPage(queryHandler.value.take, queryHandler.value.skip),
    placeholderData: keepPreviousData,
    // an upload or a copy finishes without any action on this page
    refetchInterval: (query) =>
        query.state.data?.data.some(
            (file) => file.state === FileState.UPLOADING,
        )
            ? 5000
            : false,
});
const data = computed(() => (rawData.value ? rawData.value.data : []));
const total = computed(() => (rawData.value ? rawData.value.count : 0));

/**
 * The card layout has no header row, so selecting every file of the current
 * page gets its own button.
 */
const allOnPageSelected = computed(() => {
    const selectedKeys = new Set(
        selected.value.map((row) => (row as FileWithTopicDto).uuid),
    );
    return (
        data.value.length > 0 &&
        data.value.every((row) => selectedKeys.has(row.uuid))
    );
});

function toggleSelectAll(): void {
    const pageKeys = new Set(data.value.map((row) => row.uuid));
    const otherPages = selected.value.filter(
        (row) => !pageKeys.has((row as FileWithTopicDto).uuid),
    );
    selected.value = allOnPageSelected.value
        ? otherPages
        : [...otherPages, ...data.value];
}

/**
 * The backend caps `take` at 10 000 rows (PaginatedQueryDto), so a result set
 * larger than that cannot be selected in one request.
 */
const MAX_SELECT_ALL_MATCHING = 10_000;

/**
 * Everything that decides which files match, with the pagination left out:
 * paging through an all-matching selection must not invalidate it, but
 * changing a filter must.
 */
const filterKey = computed(() =>
    JSON.stringify({
        mission: missionUuid.value,
        search: queryHandler.value.searchParams,
        fileTypes: queryHandler.value.fileTypes,
        categories: queryHandler.value.categories,
    }),
);

/** The filters that the last "select all matching" click ran against. */
const selectAllMatchingKey = ref<string>();
const isSelectingAllMatching = ref(false);

/**
 * A stale selection must not be allowed to claim the current result set: with
 * 247 files selected under one filter and 96 matching after it narrows, the
 * bare `selected.length >= total` comparison would read as "all 96 selected".
 * So the claim only holds while the filters have not moved since the click.
 */
const allMatchingSelected = computed(
    () =>
        selectAllMatchingKey.value === filterKey.value &&
        total.value > 0 &&
        selected.value.length >= total.value,
);

async function selectAllMatching(): Promise<void> {
    if (total.value > MAX_SELECT_ALL_MATCHING) return;

    const requestedFor = filterKey.value;
    isSelectingAllMatching.value = true;
    try {
        const allMatching = await fetchFilesPage(total.value, 0);

        // The filters may have moved while the request was in flight; dropping
        // the result is better than selecting rows nobody can see.
        if (filterKey.value !== requestedFor) return;

        selected.value = allMatching.data;
        selectAllMatchingKey.value = requestedFor;
    } catch (error_: unknown) {
        notify.error(
            `Could not select all matching files: ${
                error_ instanceof Error ? error_.message : 'unknown error'
            }`,
            { error: error_ },
        );
    } finally {
        isSelectingAllMatching.value = false;
    }
}

function clearSelection(): void {
    selected.value = [];
    selectAllMatchingKey.value = undefined;
}

watch(
    () => total.value,
    () => {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (data.value && !isLoading.value) {
            queryHandler.value.rowsNumber = total.value;
        }
    },
    { immediate: true },
);

/**
 * Route to a file, shared by the row click and the name link.
 */
function fileRoute(row: FileWithTopicDto): RouteLocationRaw {
    return {
        name: ROUTES.FILE.routeName,
        params: {
            projectUuid: projectUuid.value ?? '',
            missionUuid: missionUuid.value ?? '',
            // eslint-disable-next-line @typescript-eslint/naming-convention
            file_uuid: row.uuid,
        },
    };
}

const openFile = async (row: FileWithTopicDto): Promise<void> => {
    await $router.push(fileRoute(row));
};

/**
 * Navigates while nothing is selected, toggles the row once something is.
 * See use-row-activation for why that is safe here.
 */
const { onRowClick } = useRowActivation(
    selected as Ref<FileWithTopicDto[]>,
    openFile,
);

/**
 * Sorting control used by the card layout on phones, where the sortable
 * table header is not rendered.
 */
async function toggleSort(name: string): Promise<void> {
    const handler = queryHandler.value;
    handler.setDescending(
        handler.sortBy === name ? !handler.descending : false,
    );
    handler.setSort(name);
    handler.setPage(1);
    await refetch();
}

function chipClicked(cat: CategoryDto): void {
    queryHandler.value.addCategory(cat.uuid);
}

watch(
    () => selected.value,
    (newValue) => {
        $emit('update:selected', newValue);
    },
);

function sortedCats(file: FileWithTopicDto): CategoryDto[] {
    return file.categories.toSorted((a, b) => a.name.localeCompare(b.name));
}
</script>

<style scoped>
.file-card-wrapper {
    padding: 4px 0;
}

.file-card {
    border-radius: 4px;
}

.file-card--selected {
    background-color: #e7efff;
}

.file-card__name {
    min-width: 0;
    font-size: 14px;
    font-weight: 500;
    line-height: 20px;
    overflow: hidden;
    word-break: break-word;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
}

.file-card__meta {
    gap: 6px;
    margin-top: 2px;
}

/* The card list is a plain column; the cards carry their own borders, so the
   table container does not need one. */
.files-table--grid {
    border: 0;
    background: transparent;
}

.files-table--grid :deep(.q-table__grid-content) {
    margin: 0;
}

@media (max-width: 599px) {
    /* .q-table__bottom already wraps globally; keep it compact and give the
       pagination arrows a comfortable touch target. */
    :deep(.q-table__bottom) {
        font-size: 12px;
        column-gap: 8px;
    }

    :deep(.q-table__bottom .q-btn) {
        min-height: 36px;
        min-width: 36px;
    }
}
</style>
