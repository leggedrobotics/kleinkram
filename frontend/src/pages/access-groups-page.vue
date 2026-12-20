<template>
    <title-section title="Access control">
        <template #tabs>
            <q-tabs
                v-model="tab"
                align="left"
                active-color="primary"
                dense
                class="text-grey"
            >
                <q-tab
                    v-if="canCreate"
                    name="users"
                    label="Users"
                    style="color: #222"
                />
                <q-tab
                    name="groups"
                    :label="canCreate ? 'Groups' : 'My groups'"
                    style="color: #222"
                />
            </q-tabs>
        </template>
    </title-section>

    <div class="q-my-lg">
        <search-panel v-if="selectedAccessGroups.length === 0">
            <template
                v-if="tab === 'groups' && prefilterOptions.length > 1"
                #start
            >
                <q-btn-toggle
                    v-model="prefilter"
                    :options="prefilterOptions"
                    unelevated
                    no-caps
                    toggle-color="grey-10"
                    toggle-text-color="white"
                    color="white"
                    text-color="grey-7"
                    class="scroll-x-nowrap"
                    style="border: 1px solid #e0e0e0; border-radius: 4px"
                />
            </template>
            <template v-else-if="tab === 'users' && isAdmin" #start>
                <q-btn-toggle
                    v-model="userStatus"
                    :options="USER_STATUS_OPTIONS"
                    unelevated
                    no-caps
                    toggle-color="grey-10"
                    toggle-text-color="white"
                    color="white"
                    text-color="grey-7"
                    class="scroll-x-nowrap"
                    style="border: 1px solid #e0e0e0; border-radius: 4px"
                />
            </template>

            <app-search-bar
                v-model="search"
                panel
                :placeholder="
                    tab === 'groups' ? 'Search groups' : 'Search users'
                "
            />

            <template #actions>
                <app-refresh-button @click="refetchAccessGroup" />

                <CreateAccessGroupDialogOpener
                    v-if="tab === 'groups' && canCreate"
                />
            </template>
        </search-panel>

        <!-- TODO: bulk actions go in the default slot as they arrive -->
        <table-selection-bar
            v-else
            replaces-search-panel
            :noun="tab === 'groups' ? 'group' : 'user'"
            :count="selectedAccessGroups.length"
            @clear="deselectAccessGroups"
        />

        <q-banner
            v-if="isMine && !canCreate"
            dense
            rounded
            class="q-mt-lg bg-amber-1 text-grey-9"
            style="border: 1px solid #ffe082"
        >
            <template #avatar>
                <q-icon name="sym_o_info" color="grey-8" />
            </template>
            You see the groups you are a member of. To join or leave a group,
            ask one of its <b>group editors</b>. Creating groups requires an
            affiliated account.
        </q-banner>

        <app-table
            v-model:pagination="pagination"
            v-model:selected="selectedAccessGroups"
            table-id="access-groups"
            flat
            bordered
            wrap-cells
            :grid="$q.screen.xs"
            separator="none"
            :rows="accessGroupsTable"
            :columns="activeColumns as any"
            style="margin-top: 24px"
            selection="multiple"
            row-key="uuid"
            @row-click="rowClick"
        >
            <!-- phones: the table header is replaced by an explicit sort menu -->
            <template v-if="$q.screen.xs" #top>
                <q-btn
                    flat
                    dense
                    no-caps
                    class="button-border q-px-sm"
                    icon="sym_o_swap_vert"
                    :label="sortLabel"
                    aria-label="Change sorting"
                >
                    <q-menu auto-close>
                        <q-list>
                            <q-item
                                v-for="column in sortableColumns"
                                :key="column.name"
                                v-ripple
                                clickable
                                @click="() => setSort(column.name)"
                            >
                                <q-item-section>
                                    {{ column.label }}
                                </q-item-section>
                                <q-item-section
                                    v-if="pagination.sortBy === column.name"
                                    side
                                >
                                    <q-icon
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
                    </q-menu>
                </q-btn>
            </template>

            <!-- phones: one tappable card per access group -->
            <template v-if="$q.screen.xs" #item="props">
                <div class="col-12 q-pa-xs">
                    <q-card
                        flat
                        bordered
                        class="ag-card"
                        :class="{ 'ag-card--selected': props.selected }"
                        @click="(event) => rowClick(event, props.row)"
                    >
                        <q-card-section class="q-px-md q-py-sm">
                            <div class="row items-center no-wrap">
                                <q-checkbox
                                    v-model="props.selected"
                                    color="grey-8"
                                    dense
                                    class="q-mr-md"
                                    aria-label="Select access group"
                                    @click.stop
                                />
                                <div class="col column" style="min-width: 0">
                                    <div class="text-weight-medium ellipsis">
                                        {{ props.row.name }}
                                    </div>
                                    <!-- The search endpoint does not expose user
                                         emails, so personal groups show no caption -->
                                    <div
                                        v-if="isMine"
                                        class="text-caption text-grey-7 row items-center no-wrap"
                                    >
                                        <span
                                            class="ag-dot"
                                            :class="{
                                                'ag-dot--expiring':
                                                    !!ownMembership(props.row)
                                                        ?.expirationDate,
                                            }"
                                        />
                                        {{ membershipLabel(props.row) }}
                                    </div>
                                    <div
                                        v-else-if="tab !== 'users'"
                                        class="text-caption text-grey-7 ellipsis"
                                    >
                                        {{ props.row.creator?.name ?? '-' }}
                                        &middot;
                                        {{
                                            formatDate(
                                                new Date(props.row.createdAt),
                                            )
                                        }}
                                    </div>
                                </div>
                                <q-btn
                                    flat
                                    round
                                    dense
                                    icon="sym_o_more_vert"
                                    unelevated
                                    color="primary"
                                    class="cursor-pointer"
                                    aria-label="Access group actions"
                                    @click.stop
                                >
                                    <action-menu>
                                        <menu-item
                                            icon="sym_o_open_in_new"
                                            label="Open"
                                            @click="
                                                () =>
                                                    rowClick(
                                                        undefined,
                                                        props.row,
                                                    )
                                            "
                                        />
                                        <menu-item
                                            v-if="
                                                tab === 'users' &&
                                                canManageUser(props.row)
                                            "
                                            icon="sym_o_alternate_email"
                                            label="Change email"
                                            @click="
                                                () => openChangeEmail(props.row)
                                            "
                                        />
                                        <menu-item
                                            v-if="
                                                tab === 'users' &&
                                                canManageUser(props.row) &&
                                                !isDisabled(props.row)
                                            "
                                            icon="sym_o_logout"
                                            label="Sign out all logins"
                                            @click="
                                                () => openSignOut(props.row)
                                            "
                                        />
                                        <menu-item
                                            v-if="
                                                tab === 'users' &&
                                                canManageUser(props.row) &&
                                                isDisabled(props.row)
                                            "
                                            icon="sym_o_person_check"
                                            label="Enable user"
                                            @click="() => openEnable(props.row)"
                                        />
                                        <menu-item
                                            v-if="
                                                tab === 'users' &&
                                                canManageUser(props.row) &&
                                                !isDisabled(props.row)
                                            "
                                            icon="sym_o_person_off"
                                            label="Disable user"
                                            negative
                                            @click="
                                                () => openDisable(props.row)
                                            "
                                        />
                                        <copy-menu-items
                                            :name="props.row.name"
                                            :uuid="props.row.uuid"
                                        />
                                        <DeleteAccessGroup
                                            :access-group="props.row"
                                        >
                                            <menu-item
                                                icon="sym_o_delete"
                                                label="Delete"
                                                negative
                                            />
                                        </DeleteAccessGroup>
                                    </action-menu>
                                </q-btn>
                            </div>
                            <div class="row items-center q-gutter-x-sm q-mt-sm">
                                <template v-if="isMine">
                                    <q-chip
                                        dense
                                        square
                                        size="sm"
                                        class="q-ma-none text-weight-medium"
                                        :class="typeChipClass(props.row.type)"
                                    >
                                        {{ typeLabel(props.row.type) }}
                                    </q-chip>
                                    <q-chip
                                        dense
                                        square
                                        size="sm"
                                        class="q-ma-none text-weight-medium"
                                        :color="
                                            ownMembership(props.row)
                                                ?.canEditGroup
                                                ? 'grey-10'
                                                : 'grey-3'
                                        "
                                        :text-color="
                                            ownMembership(props.row)
                                                ?.canEditGroup
                                                ? 'white'
                                                : 'grey-9'
                                        "
                                    >
                                        {{
                                            ownMembership(props.row)
                                                ?.canEditGroup
                                                ? 'Editor'
                                                : 'Member'
                                        }}
                                    </q-chip>
                                </template>
                                <q-chip
                                    v-if="
                                        tab === 'users' && isDisabled(props.row)
                                    "
                                    dense
                                    square
                                    size="sm"
                                    icon="sym_o_person_off"
                                    class="q-ma-none ag-disabled-chip"
                                >
                                    Disabled
                                </q-chip>
                                <app-status-chip
                                    v-else-if="tab === 'users'"
                                    :expiration-date="
                                        props.row.memberships[0]?.expirationDate
                                    "
                                />
                                <q-chip
                                    v-else
                                    dense
                                    square
                                    size="sm"
                                    color="grey-2"
                                    text-color="grey-9"
                                    class="q-ma-none"
                                >
                                    {{ props.row.memberCount }} members
                                </q-chip>
                                <q-chip
                                    dense
                                    square
                                    size="sm"
                                    color="grey-2"
                                    text-color="grey-9"
                                    class="q-ma-none"
                                >
                                    {{ props.row.projectAccesses.length }}
                                    projects
                                </q-chip>
                            </div>
                        </q-card-section>
                    </q-card>
                </div>
            </template>

            <template #body-selection="props">
                <q-checkbox
                    v-model="props.selected"
                    color="grey-8"
                    class="checkbox-with-hitbox"
                />
            </template>
            <template #body-cell-Status="props">
                <q-td :props="props">
                    <q-chip
                        v-if="isDisabled(props.row)"
                        dense
                        square
                        size="sm"
                        icon="sym_o_person_off"
                        class="q-ma-none ag-disabled-chip"
                    >
                        Disabled
                    </q-chip>
                    <app-status-chip
                        v-else
                        :expiration-date="
                            props.row.memberships[0]?.expirationDate
                        "
                    />
                </q-td>
            </template>
            <template #body-cell-Type="props">
                <q-td :props="props">
                    <q-chip
                        dense
                        square
                        size="sm"
                        class="q-ma-none text-weight-medium"
                        :class="typeChipClass(props.row.type)"
                    >
                        {{ typeLabel(props.row.type) }}
                    </q-chip>
                </q-td>
            </template>
            <template #body-cell-YourRole="props">
                <q-td :props="props">
                    <q-chip
                        dense
                        square
                        size="sm"
                        class="q-ma-none text-weight-medium"
                        :color="
                            ownMembership(props.row)?.canEditGroup
                                ? 'grey-10'
                                : 'grey-3'
                        "
                        :text-color="
                            ownMembership(props.row)?.canEditGroup
                                ? 'white'
                                : 'grey-9'
                        "
                    >
                        {{
                            ownMembership(props.row)?.canEditGroup
                                ? 'Editor'
                                : 'Member'
                        }}
                    </q-chip>
                </q-td>
            </template>
            <template #body-cell-Membership="props">
                <q-td :props="props">
                    <span class="row inline items-center no-wrap">
                        <span
                            class="ag-dot"
                            :class="{
                                'ag-dot--expiring': !!ownMembership(props.row)
                                    ?.expirationDate,
                            }"
                        />
                        {{ membershipLabel(props.row) }}
                    </span>
                </q-td>
            </template>
            <template #body-cell-accessgroupaction="props">
                <q-td :props="props">
                    <q-btn
                        aria-label="Access group actions"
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
                                @click="() => rowClick(undefined, props.row)"
                            />
                            <menu-item
                                v-if="
                                    tab === 'users' && canManageUser(props.row)
                                "
                                icon="sym_o_alternate_email"
                                label="Change email"
                                @click="() => openChangeEmail(props.row)"
                            />
                            <menu-item
                                v-if="
                                    tab === 'users' &&
                                    canManageUser(props.row) &&
                                    !isDisabled(props.row)
                                "
                                icon="sym_o_logout"
                                label="Sign out all logins"
                                @click="() => openSignOut(props.row)"
                            />
                            <menu-item
                                v-if="
                                    tab === 'users' &&
                                    canManageUser(props.row) &&
                                    isDisabled(props.row)
                                "
                                icon="sym_o_person_check"
                                label="Enable user"
                                @click="() => openEnable(props.row)"
                            />
                            <menu-item
                                v-if="
                                    tab === 'users' &&
                                    canManageUser(props.row) &&
                                    !isDisabled(props.row)
                                "
                                icon="sym_o_person_off"
                                label="Disable user"
                                negative
                                @click="() => openDisable(props.row)"
                            />
                            <copy-menu-items
                                :name="props.row.name"
                                :uuid="props.row.uuid"
                            />
                            <DeleteAccessGroup
                                v-if="!isMine"
                                :access-group="props.row"
                            >
                                <menu-item
                                    icon="sym_o_delete"
                                    label="Delete"
                                    negative
                                />
                            </DeleteAccessGroup>
                        </action-menu>
                    </q-btn>
                </q-td>
            </template>
        </app-table>
    </div>
</template>
<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query';
import ActionMenu from 'components/common/action-menu.vue';
import AppTable from 'components/common/app-table.vue';

import { formatDate, isExpired } from 'src/services/date-formating';
import { computed, Ref, ref, watch } from 'vue';

import type { AccessGroupDto } from '@kleinkram/api-dto/types/access-control/access-group.dto';
import type { AccessGroupsDto } from '@kleinkram/api-dto/types/access-control/access-groups.dto';
import type { ProjectWithMissionsDto } from '@kleinkram/api-dto/types/project/project-with-missions.dto';
import { AccessGroupType, UserRole } from '@kleinkram/shared';
import DeleteAccessGroup from 'components/button-wrapper/delete-access-group.vue';
import CreateAccessGroupDialogOpener from 'components/button-wrapper/dialog-opener-create-access-group.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import AppStatusChip from 'components/common/app-status-chip.vue';
import CopyMenuItems from 'components/common/copy-menu-items.vue';
import MenuItem from 'components/common/menu-item.vue';
import SearchPanel from 'components/common/search-panel.vue';
import TableSelectionBar from 'components/common/table-selection-bar.vue';
import TitleSection from 'components/title-section.vue';
import { useQuasar } from 'quasar';
import { useRouteTab } from 'src/composables/use-route-tab';
import { useRowActivation } from 'src/composables/use-row-activation';
import { useUrlPagination } from 'src/composables/use-url-pagination';
import ChangeUserEmailDialog from 'src/dialogs/change-user-email-dialog.vue';
import DisableUserDialog from 'src/dialogs/disable-user-dialog.vue';
import EnableUserDialog from 'src/dialogs/enable-user-dialog.vue';
import SignOutUserDialog from 'src/dialogs/sign-out-user-dialog.vue';
import {
    canCreateProject,
    usePermissionsQuery,
    useUser,
} from 'src/hooks/query-hooks';
import ROUTES from 'src/router/routes';
import { notify } from 'src/services/notify';
import {
    listMyAccessGroups,
    searchAccessGroups,
} from 'src/services/queries/access';
import { getAccessConfig } from 'src/services/queries/system';
import { changeUserEmail, signOutUser } from 'src/services/queries/user';
import { useRoute, useRouter } from 'vue-router';

interface AccessGroupColumn {
    name: string;
    required?: boolean;
    label: string;
    align: string;
    classes?: string;
    headerClasses?: string;
    field?: (row: AccessGroupDto) => string;
    format?: (value: string) => string;
    sortable?: boolean;
    style?: string;
}

const $q = useQuasar();
const $router = useRouter();
const route = useRoute();

const { pagination, resetPage } = useUrlPagination({
    tableId: 'access-groups',
    sortBy: 'name',
});

// Listing all groups needs create rights (CanCreate in the backend). Everyone
// else, e.g. external users, only gets the groups they are a member of.
const { data: permissions } = usePermissionsQuery();
const canCreate = computed(() => canCreateProject(permissions.value));

// The filter and search live in the URL too, so Back restores the list the
// page number belongs to. The page and sorting belong to one tab's list.
const { tab } = useRouteTab(['groups', 'users'], 'groups', {
    isAvailable: (name) => name === 'groups' || canCreate.value,
    dropOnSwitch: ['page', 'sortBy', 'descending'],
});
const isAdmin = computed(() => permissions.value?.role === UserRole.ADMIN);
const { data: me } = useUser();
/**
 * Admins change the email of other users and sign them out; their own email
 * needs another admin, and they sign themselves out on their profile.
 */
const canManageUser = (row: AccessGroupDto): boolean =>
    isAdmin.value && row.memberships[0]?.user.uuid !== me.value?.uuid;

const { data: accessConfig } = useQuery({
    queryKey: ['accessConfig'],
    queryFn: getAccessConfig,
    enabled: isAdmin,
    // the file only changes with a restart of the API
    staleTime: Infinity,
});

const openChangeEmail = (row: AccessGroupDto): void => {
    const user = row.memberships[0]?.user;
    if (!user) return;
    $q.dialog({
        component: ChangeUserEmailDialog,
        componentProps: {
            user: { uuid: user.uuid, name: user.name, email: user.email ?? '' },
            config: accessConfig.value,
            action: (email: string) => changeUserEmail(user.uuid, email),
        },
    }).onOk(() => {
        notify.success('Email changed');
        void refetch();
    });
};

const countOf = (count: number, noun: string): string =>
    `${String(count)} ${noun}${count === 1 ? '' : 's'}`;

const openSignOut = (row: AccessGroupDto): void => {
    const user = row.memberships[0]?.user;
    if (!user) return;
    let summary = '';
    $q.dialog({
        component: SignOutUserDialog,
        componentProps: {
            user: { uuid: user.uuid, name: user.name },
            action: async (revokeApiKeys: boolean) => {
                const result = await signOutUser(user.uuid, revokeApiKeys);
                summary = revokeApiKeys
                    ? `Ended ${countOf(result.sessionCount, 'session')} and revoked ${countOf(result.apiKeyCount, 'personal API key')}`
                    : `Ended ${countOf(result.sessionCount, 'session')}`;
            },
        },
    }).onOk(() => {
        notify.success(summary);
    });
};

const isDisabled = (row: AccessGroupDto): boolean =>
    !!row.memberships[0]?.user.disabledAt;

const openDisable = (row: AccessGroupDto): void => {
    const user = row.memberships[0]?.user;
    if (!user || !me.value) return;
    $q.dialog({
        component: DisableUserDialog,
        componentProps: {
            user: { uuid: user.uuid, name: user.name, email: user.email ?? '' },
            me: { uuid: me.value.uuid, name: me.value.name },
        },
    }).onOk((message: string) => {
        notify.success(message);
        void refetch();
    });
};

const openEnable = (row: AccessGroupDto): void => {
    const user = row.memberships[0]?.user;
    if (!user) return;
    $q.dialog({
        component: EnableUserDialog,
        componentProps: {
            user: { uuid: user.uuid, name: user.name, email: user.email ?? '' },
        },
    }).onOk(() => {
        notify.success(`${user.name} enabled`);
        void refetch();
    });
};

type UserStatus = 'active' | 'disabled' | 'all';
const USER_STATUS_OPTIONS: { label: string; value: UserStatus }[] = [
    { label: 'Active', value: 'active' },
    { label: 'Disabled', value: 'disabled' },
    { label: 'All', value: 'all' },
];
// only admins see disabled users; for everyone else the list stays active
const userStatus = computed<UserStatus>({
    get: () =>
        isAdmin.value
            ? (USER_STATUS_OPTIONS.find(
                  (option) => option.value === route.query.status,
              )?.value ?? 'active')
            : 'active',
    set: (value) => {
        resetPage({ status: value === 'active' ? undefined : value });
    },
});
const currentUser = useUser();

const MINE = 'mine';
type Prefilter = AccessGroupType | typeof MINE;

// the long labels do not fit next to each other on a phone
const prefilterOptions = computed(() => [
    { label: 'My groups', value: MINE },
    ...(canCreate.value
        ? [
              {
                  label: $q.screen.xs ? 'Custom' : 'Custom groups',
                  value: AccessGroupType.CUSTOM,
              },
              {
                  label: $q.screen.xs ? 'Affiliation' : 'Affiliation groups',
                  value: AccessGroupType.AFFILIATION,
              },
          ]
        : []),
]);
const PREFILTERS: Prefilter[] = [
    MINE,
    AccessGroupType.CUSTOM,
    AccessGroupType.AFFILIATION,
];
// Without create rights only "My groups" can be listed, whatever the URL says.
const prefilter = computed<Prefilter>({
    get: () =>
        permissions.value !== undefined && !canCreate.value
            ? MINE
            : (PREFILTERS.find((value) => value === route.query.filter) ??
              MINE),
    set: (value) => {
        resetPage({ filter: value === MINE ? undefined : value });
    },
});

const search = computed({
    get: () =>
        typeof route.query.search === 'string' ? route.query.search : '',
    set: (value: string | null | undefined) => {
        resetPage({ search: value === '' ? undefined : (value ?? undefined) });
    },
});

const selectedAccessGroups: Ref<ProjectWithMissionsDto[]> = ref([]);

function deselectAccessGroups() {
    selectedAccessGroups.value = [];
}

const filterOptions: Ref<{
    type: AccessGroupType | undefined;
    creator: boolean;
    member: boolean;
}> = ref({
    type: undefined,
    creator: false,
    member: true,
});

const isMine = computed(
    () => tab.value === 'groups' && filterOptions.value.member,
);

watch(
    () => tab.value,
    (newTab) => {
        selectedAccessGroups.value = [];
        if (newTab === 'users') {
            filterOptions.value.type = AccessGroupType.PRIMARY;
            filterOptions.value.creator = false;
            filterOptions.value.member = false;
        } else {
            applyPrefilter(prefilter.value);
        }
    },
    { immediate: true },
);

watch(
    () => prefilter.value,
    (newValue) => {
        if (tab.value === 'groups') {
            applyPrefilter(newValue);
        }
    },
);

function applyPrefilter(value: Prefilter | undefined) {
    if (!value) return;
    switch (value) {
        case MINE: {
            filterOptions.value.type = undefined;
            filterOptions.value.creator = false;
            filterOptions.value.member = true;

            break;
        }
        case AccessGroupType.CUSTOM: {
            filterOptions.value.type = AccessGroupType.CUSTOM;
            filterOptions.value.creator = false;
            filterOptions.value.member = false;

            break;
        }
        case AccessGroupType.AFFILIATION: {
            filterOptions.value.type = AccessGroupType.AFFILIATION;
            filterOptions.value.creator = true;
            filterOptions.value.member = false;

            break;
        }
        // No default
    }
}

const accessGroupKey = computed(() => [
    'accessGroups',
    { ...filterOptions.value, search: search.value },
]);

// The endpoints cannot sort, so the table sorts and pages on the client and
// needs every matching group, not just the rows of the current page.
const ALL_ACCESS_GROUPS = { skip: 0, take: 10_000 }; // the backend's MAX_TAKE

const { data: foundAccessGroups, refetch } = useQuery<AccessGroupsDto>({
    queryKey: accessGroupKey,
    queryFn: () => {
        const { skip, take } = ALL_ACCESS_GROUPS;
        return isMine.value
            ? listMyAccessGroups(search.value, skip, take)
            : searchAccessGroups(
                  search.value,
                  filterOptions.value.type,
                  skip,
                  take,
              );
    },
    // wait for the permissions so users without create rights never hit the
    // (forbidden) global search
    enabled: computed(() => isMine.value || canCreate.value),
});

function ownMembership(row: AccessGroupDto) {
    return row.memberships.find(
        (membership) => membership.user.uuid === currentUser.data.value?.uuid,
    );
}

function membershipLabel(row: AccessGroupDto): string {
    const expiration = ownMembership(row)?.expirationDate;
    return expiration
        ? `Expires ${formatDate(new Date(expiration))}`
        : 'Permanent';
}

const TYPE_LABELS: Partial<Record<AccessGroupType, string>> = {
    [AccessGroupType.PRIMARY]: 'Primary',
    [AccessGroupType.CUSTOM]: 'Custom',
    [AccessGroupType.AFFILIATION]: 'Affiliation',
};
const typeLabel = (type: AccessGroupType): string => TYPE_LABELS[type] ?? type;
const typeChipClass = (type: AccessGroupType): string =>
    `ag-type--${type.toLowerCase()}`;

const refetchAccessGroup: (event_: Event) => Promise<void> = async () => {
    await refetch();
};

const accessGroupsTable = computed(() => {
    const rows = foundAccessGroups.value ? foundAccessGroups.value.data : [];
    if (tab.value !== 'users' || userStatus.value === 'all') return rows;
    const wanted = userStatus.value === 'disabled';
    return rows.filter((row) => isDisabled(row) === wanted);
});

async function openAccessGroup(row: AccessGroupDto): Promise<void> {
    await $router.push({
        name: ROUTES.ACCESS_GROUP.routeName,
        params: { uuid: row.uuid },
    });
}

/**
 * Navigates while nothing is selected, toggles the row once something is.
 * See use-row-activation for why that is safe here.
 */
const { onRowClick: rowClick } = useRowActivation(
    selectedAccessGroups as unknown as Ref<AccessGroupDto[]>,
    openAccessGroup,
);

const usersColumns: AccessGroupColumn[] = [
    {
        name: 'Name',
        required: true,
        label: 'Name',
        align: 'left',
        field: (row: AccessGroupDto): string => row.name,
        format: (value: string): string => value,
        sortable: true,
        style: 'width:  20%; max-width: 60%; min-width: 10%;',
    },
    {
        name: 'Email',
        required: false,
        label: 'Email',
        align: 'left',
        field: (row: AccessGroupDto): string =>
            row.memberships[0]?.user.email ?? '-',
        format: (value: string): string => value,
        sortable: false,
    },
    {
        name: 'Status',
        required: true,
        label: 'Status',
        align: 'center',
        field: (row: AccessGroupDto): string => {
            if (isDisabled(row)) return 'Disabled';
            const exp = row.memberships[0]?.expirationDate;
            if (isExpired(exp)) {
                return 'Expired';
            }
            return 'Active';
        },
        format: (value: string): string => value,
        sortable: true,
        style: 'width:  10%; max-width: 10%; min-width: 10%;',
    },
    {
        name: 'Projects',
        required: true,
        label: '# Projects',
        align: 'right',
        classes: 'kk-num',
        headerClasses: 'kk-num',
        field: (row: AccessGroupDto): string =>
            row.projectAccesses.length.toString(),
        format: (value: string): string => value,
        sortable: true,
        style: 'width:  10%; max-width: 10%; min-width: 5%;',
    },
    {
        name: 'accessgroupaction',
        label: ' ',
        align: 'center',
        style: 'width:  2%; max-width: 10%; min-width: 2%;',
    },
];

const accessGroupsColumns: AccessGroupColumn[] = [
    {
        name: 'Access Group',
        required: true,
        label: 'Group name',
        align: 'left',
        field: (row: AccessGroupDto): string => row.name,
        format: (value: string): string => value,
        sortable: true,
        style: 'width:  20%; max-width: 60%; min-width: 10%;',
    },
    {
        name: 'Creator',
        required: false,
        label: 'Created by',
        align: 'center',
        field: (row: AccessGroupDto): string => row.creator?.name ?? '-',
        format: (value: string): string => value,
        sortable: false,
    },
    {
        name: 'createdAt',
        required: true,
        label: 'Creation date',
        align: 'center',
        field: (row: AccessGroupDto): string =>
            row.createdAt.toLocaleDateString(),
        format: (value: string): string => formatDate(new Date(value)),
        sortable: true,
        style: 'width:  10%; max-width: 10%; min-width: 10%;',
    },
    {
        name: 'NrOfUsers',
        required: true,
        label: '# Members',
        align: 'right',
        classes: 'kk-num',
        headerClasses: 'kk-num',
        field: (row: AccessGroupDto): string => row.memberCount.toString(),
        format: (value: string): string => value,
        sortable: true,
        style: 'width:  10%; max-width: 10%; min-width: 5%;',
    },
    {
        name: 'NrOfProjects',
        required: true,
        label: '# Projects',
        align: 'right',
        classes: 'kk-num',
        headerClasses: 'kk-num',
        field: (row: AccessGroupDto): string =>
            row.projectAccesses.length.toString(),
        format: (value: string): string => value,
        sortable: true,
        style: 'width:  10%; max-width: 10%; min-width: 5%;',
    },
    {
        name: 'accessgroupaction',
        label: ' ',
        align: 'center',
        style: 'width:  2%; max-width: 10%; min-width: 2%;',
    },
];

const myGroupsColumns: AccessGroupColumn[] = [
    ...accessGroupsColumns.slice(0, 1),
    {
        name: 'Type',
        label: 'Type',
        align: 'left',
        field: (row: AccessGroupDto): string => row.type,
        sortable: true,
    },
    { name: 'YourRole', label: 'Your role', align: 'left' },
    { name: 'Membership', label: 'Membership', align: 'left' },
    ...accessGroupsColumns.slice(3),
];

const allColumns = computed(() => {
    if (tab.value === 'users') return usersColumns;
    return isMine.value ? myGroupsColumns : accessGroupsColumns;
});

// secondary columns are dropped on tablet-sized screens, on phones the table
// is replaced by a card list and the columns are only used for sorting
const secondaryColumns = computed(() =>
    tab.value === 'users'
        ? new Set(['Projects'])
        : new Set(['Creator', 'createdAt']),
);

const activeColumns = computed(() =>
    $q.screen.sm
        ? allColumns.value.filter(
              (column) => !secondaryColumns.value.has(column.name),
          )
        : allColumns.value,
);

const sortableColumns = computed(() =>
    allColumns.value.filter((column) => column.sortable),
);

const sortLabel = computed(
    () =>
        sortableColumns.value.find(
            (column) => column.name === pagination.value.sortBy,
        )?.label ?? 'Sort',
);

const setSort = (columnName: string): void => {
    pagination.value = {
        ...pagination.value,
        sortBy: columnName,
        descending:
            pagination.value.sortBy === columnName &&
            !pagination.value.descending,
    };
};
</script>

<style scoped>
.ag-dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    margin-right: 6px;
    background: #2e7d32;
}

.ag-dot--expiring {
    background: #ef6c00;
}

.ag-type--primary {
    background: #ede7f6;
    color: #4527a0;
}

.ag-type--custom {
    background: #e3f2fd;
    color: #0d47a1;
}

.ag-type--affiliation {
    background: #e8f5e9;
    color: #1b5e20;
}

.button-border {
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.ag-disabled-chip {
    background: #f4f4f4;
    color: #525252;
    border: 1px solid #c6c6c6;
}

.ag-card--selected {
    background-color: #e7efff;
}
</style>
