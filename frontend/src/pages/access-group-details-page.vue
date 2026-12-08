<template>
    <PageErrorState
        v-if="loadError"
        :error="loadError"
        resource="access group"
        access-hint="Ask a group owner or an admin to add you"
        :back-to="{ name: 'AccessGroupsPage' }"
        back-label="Access Control"
        :is-retrying="isRefetching"
        :retry="refetch"
    />
    <title-section v-else :title="accessGroup?.name">
        <template #title>
            <div class="row items-center no-wrap q-gutter-x-sm">
                <UserAvatar
                    v-if="personal"
                    :avatar-url="personalAvatarUrl"
                    :size="$q.screen.xs ? '36px' : '48px'"
                />
                <q-avatar
                    v-else
                    :size="$q.screen.xs ? '36px' : '48px'"
                    color="grey-2"
                    text-color="grey-8"
                >
                    <q-icon name="sym_o_group" />
                </q-avatar>
                <div
                    class="col column items-start q-ml-sm"
                    style="min-width: 0"
                >
                    <h1 class="page-title q-ma-none ellipsis">
                        {{ accessGroup?.name ?? 'Loading...' }}
                    </h1>
                    <q-chip
                        v-if="viewOnly"
                        dense
                        square
                        size="sm"
                        icon="sym_o_visibility"
                        color="grey-3"
                        text-color="grey-8"
                        class="q-ma-none q-mt-xs text-weight-medium"
                    >
                        View only
                        <q-tooltip class="bg-grey-9 text-body2">
                            You are not a member of this group
                        </q-tooltip>
                    </q-chip>
                    <q-chip
                        v-if="
                            accessGroup?.type === AccessGroupType.AFFILIATION &&
                            accessGroup?.emailPattern
                        "
                        color="blue-1"
                        text-color="primary"
                        size="sm"
                        class="q-ma-none q-mt-xs"
                        style="max-width: 100%"
                    >
                        <div class="row items-center no-wrap">
                            <q-icon
                                name="sym_o_info"
                                size="16px"
                                class="q-mr-sm"
                            />
                            <span
                                class="text-weight-regular ellipsis"
                                style="font-size: 13px; min-width: 0"
                            >
                                Email:
                                <span class="text-weight-bold"
                                    >*@{{ accessGroup.emailPattern }}</span
                                >
                            </span>
                        </div>
                        <q-tooltip
                            class="bg-grey-9 text-body2"
                            :offset="[0, 8]"
                        >
                            Any user logging in with an email ending in
                            <strong>@{{ accessGroup.emailPattern }}</strong> is
                            automatically added to this group.
                        </q-tooltip>
                    </q-chip>
                </div>
            </div>
        </template>
        <template #tabs>
            <q-tabs
                v-model="tab"
                align="left"
                active-color="primary"
                dense
                class="text-grey"
            >
                <q-tab
                    v-if="!personal"
                    name="members"
                    label="Members"
                    style="color: #222"
                />
                <q-tab name="projects" label="Projects" style="color: #222" />
                <q-tab
                    v-if="!personal && currentUserCanEdit"
                    name="auditLogs"
                    label="Audit Logs"
                    style="color: #222"
                />
            </q-tabs>
        </template>
    </title-section>

    <q-tab-panels
        v-if="!loadError"
        v-model="tab"
        class="q-mt-lg"
        style="background: transparent"
    >
        <q-tab-panel name="projects">
            <div class="flex justify-between items-center q-mb-lg ag-toolbar">
                <div />
                <button-group class="ag-toolbar__actions">
                    <app-search-bar
                        v-model="search"
                        placeholder="Search"
                        class="q-mr-sm ag-toolbar__search"
                    />
                    <app-refresh-button @click="refetchOnClick" />
                    <app-create-button
                        v-if="canAddProject"
                        label="Add Project"
                        @click="openAddProject"
                    />
                </button-group>
            </div>

            <!-- TODO: bulk actions go in the default slot as they arrive -->
            <table-selection-bar
                noun="project"
                :count="selectedProjects.length"
                @clear="deselectProjects"
            />

            <app-table
                ref="tableRef"
                v-model:pagination="pagination"
                v-model:selected="selectedProjects"
                table-id="access-group-projects"
                flat
                bordered
                separator="none"
                :rows="projectRows"
                :columns="projectCols as any"
                :grid="$q.screen.xs"
                selection="multiple"
                row-key="uuid"
                binary-state-sort
            >
                <!-- phones: one tappable card per project -->
                <template v-if="$q.screen.xs" #item="props">
                    <div class="col-12 q-pa-xs">
                        <q-card
                            flat
                            bordered
                            class="ag-card"
                            :class="{ 'ag-card--selected': props.selected }"
                            @click="() => openProject(props.row.uuid)"
                        >
                            <q-card-section class="q-px-md q-py-sm">
                                <div class="row items-center no-wrap">
                                    <q-checkbox
                                        v-model="props.selected"
                                        color="grey-8"
                                        dense
                                        class="q-mr-md"
                                        aria-label="Select project"
                                        @click.stop
                                    />
                                    <div
                                        class="col column"
                                        style="min-width: 0"
                                    >
                                        <div
                                            class="text-weight-medium ellipsis"
                                            :class="{
                                                'text-grey-6': !canOpenProject(
                                                    props.row.uuid,
                                                ),
                                            }"
                                        >
                                            {{ props.row.name }}
                                            <q-icon
                                                v-if="
                                                    !canOpenProject(
                                                        props.row.uuid,
                                                    )
                                                "
                                                name="sym_o_lock"
                                                size="16px"
                                                aria-label="No access to this project"
                                            />
                                        </div>
                                        <div
                                            class="text-caption text-grey-7 ellipsis"
                                        >
                                            {{ props.row.description }}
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
                                        aria-label="Project actions"
                                        @click.stop
                                    >
                                        <q-menu auto-close>
                                            <q-list>
                                                <q-item
                                                    v-ripple
                                                    style="width: 180px"
                                                    clickable
                                                    :disable="
                                                        !canOpenProject(
                                                            props.row.uuid,
                                                        )
                                                    "
                                                    @click="
                                                        () =>
                                                            openProject(
                                                                props.row.uuid,
                                                            )
                                                    "
                                                >
                                                    <q-item-section>
                                                        View Project Details
                                                    </q-item-section>
                                                </q-item>

                                                <change-project-rights-dialog-opener
                                                    :project-uuid="
                                                        props.row.uuid
                                                    "
                                                    :project-access-uuid="
                                                        props.row
                                                            .project_access_uuid
                                                    "
                                                >
                                                    <q-item v-ripple clickable>
                                                        <q-item-section>
                                                            Change rights
                                                        </q-item-section>
                                                    </q-item>
                                                </change-project-rights-dialog-opener>
                                                <RemoveProjectDialogOpener
                                                    v-if="accessGroup"
                                                    :access-group="accessGroup"
                                                    :project-u-u-i-d="
                                                        props.row.uuid
                                                    "
                                                >
                                                    <q-item v-ripple clickable>
                                                        <q-item-section>
                                                            Remove
                                                        </q-item-section>
                                                    </q-item>
                                                </RemoveProjectDialogOpener>
                                            </q-list>
                                        </q-menu>
                                    </q-btn>
                                </div>
                                <div class="q-mt-sm">
                                    <q-chip
                                        dense
                                        square
                                        size="sm"
                                        color="grey-2"
                                        text-color="grey-9"
                                        class="q-ma-none"
                                    >
                                        {{ projectRightsLabel(props.row) }}
                                    </q-chip>
                                </div>
                            </q-card-section>
                        </q-card>
                    </div>
                </template>

                <template #no-data>
                    <div class="full-width row flex-center q-pa-xl text-grey-8">
                        <div class="text-center">
                            <q-icon
                                name="sym_o_folder_open"
                                size="64px"
                                color="grey-4"
                            />
                            <div class="text-h6 q-mt-md">
                                This group doesn't have access to any projects
                                yet.
                            </div>
                            <app-create-button
                                v-if="canAddProject"
                                class="q-mt-md"
                                label="Assign Project"
                                @click="openAddProject"
                            />
                        </div>
                    </div>
                </template>
                <template #body-selection="props">
                    <q-checkbox
                        v-model="props.selected"
                        color="grey-8"
                        class="checkbox-with-hitbox"
                    />
                </template>
                <template #body-cell-name="props">
                    <q-td
                        :props="props"
                        :class="{
                            'text-grey-6': !canOpenProject(props.row.uuid),
                        }"
                    >
                        {{ props.value }}
                        <q-icon
                            v-if="!canOpenProject(props.row.uuid)"
                            name="sym_o_lock"
                            size="16px"
                            class="q-ml-xs"
                        >
                            <q-tooltip>No access to this project</q-tooltip>
                        </q-icon>
                    </q-td>
                </template>
                <template #body-cell-project-action="props">
                    <q-td :props="props">
                        <q-btn
                            aria-label="Member actions"
                            flat
                            round
                            dense
                            icon="sym_o_more_vert"
                            unelevated
                            color="primary"
                            class="cursor-pointer"
                            @click.stop
                        >
                            <q-menu auto-close>
                                <q-list>
                                    <q-item
                                        v-ripple
                                        style="width: 180px"
                                        clickable
                                        :disable="
                                            !canOpenProject(props.row.uuid)
                                        "
                                        @click="
                                            () => openProject(props.row.uuid)
                                        "
                                    >
                                        <q-item-section>
                                            View Project Details
                                        </q-item-section>
                                    </q-item>

                                    <change-project-rights-dialog-opener
                                        :project-uuid="props.row.uuid"
                                        :project-access-uuid="
                                            props.row.project_access_uuid
                                        "
                                    >
                                        <q-item v-ripple clickable>
                                            <q-item-section>
                                                Change rights
                                            </q-item-section>
                                        </q-item>
                                    </change-project-rights-dialog-opener>
                                    <RemoveProjectDialogOpener
                                        v-if="accessGroup"
                                        :access-group="accessGroup"
                                        :project-u-u-i-d="props.row.uuid"
                                    >
                                        <q-item v-ripple clickable>
                                            <q-item-section>
                                                Remove
                                            </q-item-section>
                                        </q-item>
                                    </RemoveProjectDialogOpener>
                                </q-list>
                            </q-menu>
                        </q-btn>
                    </q-td>
                </template>
            </app-table>
        </q-tab-panel>
        <q-tab-panel v-if="!personal" name="members">
            <div
                v-if="selectedUsers.length === 0"
                class="flex justify-between items-center q-mb-lg ag-toolbar"
            >
                <div />
                <button-group class="ag-toolbar__actions">
                    <app-search-bar
                        v-model="search"
                        placeholder="Search"
                        class="q-mr-sm ag-toolbar__search"
                    />
                    <app-refresh-button @click="refetchOnClick" />

                    <DialogOpenerAddUser
                        v-if="accessGroup"
                        :access-group="accessGroup"
                    >
                        <app-create-button label="Add User" />
                    </DialogOpenerAddUser>
                </button-group>
            </div>
            <table-selection-bar
                v-else
                noun="user"
                :count="selectedUsers.length"
                @clear="deselectUsers"
            >
                <q-btn
                    v-if="currentUserCanEdit"
                    flat
                    dense
                    padding="6px"
                    icon="sym_o_delete"
                    color="white"
                    @click="deleteSelectedUsers"
                >
                    Delete
                </q-btn>
            </table-selection-bar>
            <app-table
                v-model:pagination="pagination2"
                v-model:selected="selectedUsers"
                table-id="access-group-members"
                :rows="memberRows"
                :columns="activeUserCols as any"
                :grid="$q.screen.xs"
                selection="multiple"
                row-key="uuid"
                binary-state-sort
                flat
                bordered
            >
                <!-- phones: one card per member -->
                <template v-if="$q.screen.xs" #item="props">
                    <div class="col-12 q-pa-xs">
                        <q-card
                            flat
                            bordered
                            class="ag-card"
                            :class="{ 'ag-card--selected': props.selected }"
                        >
                            <q-card-section class="q-px-md q-py-sm">
                                <div class="row items-center no-wrap">
                                    <q-checkbox
                                        v-model="props.selected"
                                        color="grey-8"
                                        dense
                                        class="q-mr-md"
                                        aria-label="Select member"
                                    />
                                    <UserAvatar
                                        :avatar-url="props.row.user.avatarUrl"
                                        class="q-mr-sm"
                                    />
                                    <div
                                        class="col column"
                                        style="min-width: 0"
                                    >
                                        <div
                                            class="text-weight-medium ellipsis"
                                        >
                                            {{ props.row.user.name }}
                                        </div>
                                        <div
                                            class="text-caption text-grey-7 ellipsis"
                                        >
                                            {{
                                                props.row.user.email ??
                                                'Email hidden'
                                            }}
                                        </div>
                                    </div>
                                    <q-btn
                                        v-if="currentUserCanEdit"
                                        flat
                                        round
                                        dense
                                        icon="sym_o_more_vert"
                                        unelevated
                                        color="primary"
                                        class="cursor-pointer"
                                        aria-label="Member actions"
                                        @click.stop
                                    >
                                        <q-menu auto-close>
                                            <q-list>
                                                <q-item
                                                    v-ripple
                                                    clickable
                                                    @click="
                                                        () =>
                                                            toggleUserRole(
                                                                props.row,
                                                            )
                                                    "
                                                >
                                                    <q-item-section>
                                                        {{
                                                            props.row
                                                                .canEditGroup
                                                                ? 'Demote to Member'
                                                                : 'Promote to Owner'
                                                        }}
                                                    </q-item-section>
                                                </q-item>
                                                <q-item
                                                    v-ripple
                                                    clickable
                                                    @click="
                                                        () =>
                                                            removeSingleUser(
                                                                props.row.user
                                                                    .uuid,
                                                            )
                                                    "
                                                >
                                                    <q-item-section>
                                                        Remove
                                                    </q-item-section>
                                                </q-item>
                                            </q-list>
                                        </q-menu>
                                    </q-btn>
                                </div>
                                <div
                                    class="row items-center q-gutter-x-sm q-mt-sm"
                                >
                                    <app-status-chip
                                        :expiration-date="
                                            props.row.expirationDate
                                        "
                                    />
                                    <q-chip
                                        dense
                                        square
                                        size="sm"
                                        color="grey-2"
                                        text-color="grey-9"
                                        class="q-ma-none"
                                    >
                                        {{
                                            props.row.canEditGroup
                                                ? 'Owner'
                                                : 'Member'
                                        }}
                                    </q-chip>
                                </div>
                                <q-btn
                                    flat
                                    dense
                                    no-caps
                                    size="sm"
                                    class="button-border q-mt-sm full-width"
                                    :class="
                                        isExpired(props.row.expirationDate)
                                            ? 'text-negative'
                                            : 'text-grey-9'
                                    "
                                    :disable="!currentUserCanEdit"
                                    icon="sym_o_date_range"
                                    :label="
                                        props.row.expirationDate
                                            ? `Valid until ${new Date(
                                                  props.row.expirationDate,
                                              ).toDateString()}`
                                            : 'Valid forever'
                                    "
                                    @click="
                                        () => openSetExpirationDialog(props.row)
                                    "
                                />
                            </q-card-section>
                        </q-card>
                    </div>
                </template>

                <template #no-data>
                    <div class="full-width row flex-center q-pa-xl text-grey-8">
                        <div class="text-center">
                            <q-icon
                                name="sym_o_group"
                                size="64px"
                                color="grey-4"
                            />
                            <template
                                v-if="viewOnly && accessGroup?.memberCount"
                            >
                                <div class="text-h6 q-mt-md">
                                    {{ accessGroup.memberCount }}
                                    {{
                                        accessGroup.memberCount === 1
                                            ? 'member'
                                            : 'members'
                                    }}
                                </div>
                                <div>
                                    Only members see who is in this group.
                                </div>
                            </template>
                            <div v-else class="text-h6 q-mt-md">
                                There are no members in this group yet.
                            </div>
                            <DialogOpenerAddUser
                                v-if="accessGroup"
                                :access-group="accessGroup"
                            >
                                <app-create-button
                                    class="q-mt-md"
                                    label="Add User"
                                />
                            </DialogOpenerAddUser>
                        </div>
                    </div>
                </template>
                <template #body-selection="props">
                    <q-checkbox
                        v-model="props.selected"
                        color="grey-8"
                        class="checkbox-with-hitbox"
                    />
                </template>
                <template #body-cell-name="props">
                    <q-td :props="props">
                        <div class="row items-center no-wrap">
                            <UserAvatar
                                :avatar-url="props.row.user.avatarUrl"
                                class="q-mr-sm"
                            />
                            {{ props.row.user.name }}
                        </div>
                    </q-td>
                </template>
                <template #body-cell-email="props">
                    <q-td :props="props">
                        <span v-if="props.row.user.email">
                            {{ props.row.user.email }}
                        </span>
                        <span
                            v-else
                            class="row inline items-center no-wrap text-grey-7"
                        >
                            <q-icon
                                name="sym_o_visibility_off"
                                size="16px"
                                class="q-mr-xs"
                            />
                            Hidden
                            <q-tooltip>
                                Only group editors can see email addresses
                            </q-tooltip>
                        </span>
                    </q-td>
                </template>
                <template #body-cell-status="props">
                    <q-td :props="props">
                        <app-status-chip
                            :expiration-date="props.row.expirationDate"
                        />
                    </q-td>
                </template>
                <template #body-cell-accessValidUntil="props">
                    <q-td :props="props">
                        <q-btn
                            flat
                            dense
                            no-caps
                            class="button-border"
                            :class="
                                isExpired(props.row.expirationDate)
                                    ? 'text-negative'
                                    : 'text-grey-9'
                            "
                            :disable="!currentUserCanEdit"
                            @click="() => openSetExpirationDialog(props.row)"
                        >
                            <template #default>
                                <div class="row items-center q-px-sm">
                                    <q-icon
                                        size="xs"
                                        name="sym_o_date_range"
                                        class="q-mr-sm"
                                        :color="
                                            isExpired(props.row.expirationDate)
                                                ? 'negative'
                                                : ''
                                        "
                                    />
                                    <span
                                        :class="
                                            isExpired(props.row.expirationDate)
                                                ? 'text-negative text-bold'
                                                : ''
                                        "
                                    >
                                        {{
                                            props.row.expirationDate
                                                ? new Date(
                                                      props.row.expirationDate,
                                                  ).toDateString()
                                                : 'Never'
                                        }}
                                    </span>
                                </div>
                            </template>
                        </q-btn>
                    </q-td>
                </template>
                <template #body-cell-actions="props">
                    <q-td :props="props">
                        <q-btn
                            aria-label="Member actions"
                            flat
                            round
                            dense
                            icon="sym_o_more_vert"
                            unelevated
                            color="primary"
                            class="cursor-pointer"
                            @click.stop
                        >
                            <q-menu auto-close>
                                <q-list>
                                    <q-item
                                        v-ripple
                                        style="width: 180px"
                                        clickable
                                        disable
                                    >
                                        <q-item-section>
                                            View Details
                                        </q-item-section>
                                        <q-tooltip>
                                            You can't view details of a user!
                                        </q-tooltip>
                                    </q-item>

                                    <q-item v-ripple clickable disabled>
                                        <q-item-section>Edit</q-item-section>
                                        <q-tooltip>
                                            You can't edit a user!
                                        </q-tooltip>
                                    </q-item>
                                    <q-item
                                        v-if="currentUserCanEdit"
                                        v-ripple
                                        clickable
                                        @click="() => toggleUserRole(props.row)"
                                    >
                                        <q-item-section>
                                            {{
                                                props.row.canEditGroup
                                                    ? 'Demote to Member'
                                                    : 'Promote to Owner'
                                            }}
                                        </q-item-section>
                                    </q-item>
                                    <q-item
                                        v-if="currentUserCanEdit"
                                        v-ripple
                                        clickable
                                        @click="
                                            () =>
                                                removeSingleUser(
                                                    props.row.user.uuid,
                                                )
                                        "
                                    >
                                        <q-item-section>Remove</q-item-section>
                                    </q-item>
                                </q-list>
                            </q-menu>
                        </q-btn>
                    </q-td>
                </template>
            </app-table>
        </q-tab-panel>
        <q-tab-panel v-if="!personal && currentUserCanEdit" name="auditLogs">
            <app-table
                table-id="access-group-audit-log"
                flat
                bordered
                :wrap-cells="$q.screen.xs"
                :rows="auditLogs?.data || []"
                :columns="activeAuditLogCols as any"
                row-key="uuid"
                :pagination="{ sortBy: 'createdAt', descending: true }"
            >
                <template #no-data>
                    <div class="full-width row flex-center q-pa-xl text-grey-8">
                        <div class="text-center">
                            <q-icon
                                name="sym_o_history"
                                size="64px"
                                color="grey-4"
                            />
                            <div class="text-h6 q-mt-md">
                                No audit logs have been recorded for this group
                                yet.
                            </div>
                        </div>
                    </div>
                </template>
                <template #body-cell-createdAt="props">
                    <q-td :props="props">
                        {{ formatDate(new Date(props.row.createdAt), true) }}
                        <!-- phones: actor and type columns are folded in here -->
                        <div
                            v-if="$q.screen.xs"
                            class="text-caption text-grey-7"
                        >
                            {{ props.row.actor?.name ?? 'System' }} &middot;
                            {{ props.row.type }}
                        </div>
                    </q-td>
                </template>
                <template #body-cell-actor="props">
                    <q-td :props="props">
                        <div v-if="props.row.actor">
                            {{ props.row.actor.name }}
                        </div>
                        <div v-else class="text-grey-7 text-italic">System</div>
                    </q-td>
                </template>
                <template #body-cell-details="props">
                    <q-td :props="props">
                        <div
                            v-if="props.row.type === 'CREATE_GROUP'"
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7">Created group</span>
                            <span class="text-weight-bold">{{
                                props.row.details.name
                            }}</span>
                        </div>
                        <div
                            v-else-if="props.row.type === 'ADD_USER'"
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7">Added user</span>
                            <span class="text-weight-bold">{{
                                props.row.details.userName ||
                                props.row.details.userUuid
                            }}</span>
                            <template
                                v-if="
                                    props.row.details.expireDate &&
                                    props.row.details.expireDate !== 'never'
                                "
                            >
                                <span class="text-grey-7">until</span>
                                <span class="text-weight-bold">{{
                                    formatDate(
                                        new Date(props.row.details.expireDate),
                                        false,
                                    )
                                }}</span>
                            </template>
                            <q-chip
                                v-if="props.row.details.canEditGroup"
                                size="sm"
                                color="grey-3"
                                text-color="grey-9"
                                icon="sym_o_admin_panel_settings"
                                class="q-ma-none q-px-sm"
                                ><span class="q-ml-sm">Admin</span></q-chip
                            >
                        </div>
                        <div
                            v-else-if="props.row.type === 'REMOVE_USER'"
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7">Removed users:</span>
                            <template v-if="props.row.details.affectedUsers">
                                <span
                                    v-for="(affectedUser, index) in props.row
                                        .details.affectedUsers"
                                    :key="affectedUser.uuid"
                                    class="text-weight-bold"
                                >
                                    {{ affectedUser.name
                                    }}<template
                                        v-if="
                                            Number(index) <
                                            props.row.details.affectedUsers
                                                .length -
                                                1
                                        "
                                        >,
                                    </template>
                                </span>
                            </template>
                            <template v-else>
                                <span
                                    v-for="(affectedUuid, index) in props.row
                                        .details.userUuids"
                                    :key="affectedUuid"
                                    class="text-weight-bold"
                                >
                                    {{ affectedUuid
                                    }}<template
                                        v-if="
                                            Number(index) <
                                            props.row.details.userUuids.length -
                                                1
                                        "
                                        >,
                                    </template>
                                </span>
                            </template>
                        </div>
                        <div
                            v-else-if="props.row.type === 'UPDATE_EXPIRE_DATE'"
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7"
                                >Updated expiration for</span
                            >
                            <span class="text-weight-bold">{{
                                props.row.details.userName ||
                                props.row.details.userUuid
                            }}</span>
                            <span class="text-grey-7">to</span>
                            <span
                                v-if="props.row.details.expireDate === 'never'"
                                class="text-weight-bold"
                                >Never</span
                            >
                            <span v-else class="text-weight-bold">{{
                                formatDate(
                                    new Date(props.row.details.expireDate),
                                    false,
                                )
                            }}</span>
                        </div>
                        <div
                            v-else-if="props.row.type === 'ADD_PROJECT'"
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7">Added project</span>
                            <span class="text-weight-bold">{{
                                props.row.details.projectName ||
                                props.row.details.projectUuid
                            }}</span>
                            <span class="text-grey-7">with rights</span>
                            <span class="text-weight-bold">{{
                                AccessGroupRights[props.row.details.rights]
                            }}</span>
                        </div>
                        <div
                            v-else-if="props.row.type === 'REMOVE_PROJECT'"
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7">Removed project</span>
                            <span class="text-weight-bold">{{
                                props.row.details.projectName ||
                                props.row.details.projectUuid
                            }}</span>
                        </div>
                        <div
                            v-else-if="
                                props.row.type === 'UPDATE_PROJECT_ACCESS'
                            "
                            class="row items-center q-gutter-x-sm"
                        >
                            <span class="text-grey-7"
                                >Updated rights for project</span
                            >
                            <span class="text-weight-bold">{{
                                props.row.details.projectName ||
                                props.row.details.projectUuid
                            }}</span>
                            <span class="text-grey-7">to</span>
                            <span class="text-weight-bold">{{
                                AccessGroupRights[props.row.details.rights]
                            }}</span>
                        </div>
                        <div
                            v-else
                            style="
                                white-space: pre-wrap;
                                font-family: monospace;
                                font-size: 0.85em;
                                color: #555;
                            "
                        >
                            {{ JSON.stringify(props.row.details, null, 2) }}
                        </div>
                    </q-td>
                </template>
            </app-table>
        </q-tab-panel>
    </q-tab-panels>
</template>
<script setup lang="ts">
import type { GroupMembershipDto } from '@kleinkram/api-dto/types/access-control/group-membership.dto';
import type { ProjectWithAccessRightsDto } from '@kleinkram/api-dto/types/project/project-access.dto';
import {
    AccessGroupRights,
    AccessGroupType,
    UserRole,
} from '@kleinkram/shared';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import DialogOpenerAddUser from 'components/button-wrapper/dialog-opener-add-user.vue';
import ChangeProjectRightsDialogOpener from 'components/button-wrapper/dialog-opener-change-project-rights.vue';
import RemoveProjectDialogOpener from 'components/button-wrapper/remove-project-dialog-opener.vue';
import ButtonGroup from 'components/buttons/button-group.vue';
import AppCreateButton from 'components/common/app-create-button.vue';
import AppRefreshButton from 'components/common/app-refresh-button.vue';
import AppSearchBar from 'components/common/app-search-bar.vue';
import AppStatusChip from 'components/common/app-status-chip.vue';
import AppTable from 'components/common/app-table.vue';
import PageErrorState from 'components/common/page-error-state.vue';
import TableSelectionBar from 'components/common/table-selection-bar.vue';
import UserAvatar from 'components/common/user-avatar.vue';
import TitleSection from 'components/title-section.vue';
import { Notify, useQuasar } from 'quasar';
import { projectAccessColumns } from 'src/components/explorer-page/explorer-page-table-columns';
import { useUrlPagination } from 'src/composables/use-url-pagination';
import AddProjectToAccessGroupDialog from 'src/dialogs/add-project-access-group-dialog.vue';
import SetAccessGroupExpirationDialog from 'src/dialogs/modify-membership-expiration-date-dialog.vue';
import {
    hasProjectRightsAnywhere,
    useAccessGroup,
    useAccessGroupAuditLogs,
    usePermissionsQuery,
    useUser,
} from 'src/hooks/query-hooks';
import ROUTES from 'src/router/routes';
import { formatDate, isExpired } from 'src/services/date-formating';
import {
    removeUsersFromAccessGroup,
    setAccessGroupExpiry,
    setAccessGroupUserPermissions,
} from 'src/services/mutations/access';
import { searchRows } from 'src/services/table-search';
import { computed, ComputedRef, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const $q = useQuasar();
const router = useRouter();
const route = useRoute();
const TABS = ['members', 'projects', 'auditLogs'];
// The tab and search live in the URL, so Back restores the list the page
// number belongs to.
const tab = computed({
    get: () => TABS.find((name) => name === route.query.tab) ?? 'members',
    set: (name: string) => {
        void router.replace({ query: { ...route.query, tab: name } });
    },
});
const uuid: ComputedRef<string> = computed(
    () => router.currentRoute.value.params.uuid,
) as ComputedRef<string>;
const selectedProjects = ref([]);

function deselectProjects(): void {
    selectedProjects.value = [];
}
const selectedUsers = ref<GroupMembershipDto[]>([]);

const search = computed({
    get: () =>
        typeof route.query.search === 'string' ? route.query.search : '',
    set: (value: string | null | undefined) => {
        const query = Object.fromEntries(
            Object.entries(route.query).filter(
                ([key]) =>
                    !['search', 'projectsPage', 'membersPage'].includes(key),
            ),
        );
        void router.replace({
            query: value ? { ...query, search: value } : query,
        });
    },
});

const { pagination } = useUrlPagination({
    tableId: 'access-group-projects',
    sortBy: 'name',
    prefix: 'projects',
});

const { pagination: pagination2 } = useUrlPagination({
    tableId: 'access-group-members',
    sortBy: 'name',
    prefix: 'members',
});

const queryClient = useQueryClient();
const user = useUser();

// the permissions decide which projects can be opened, so a grant made in
// the meantime has to unlock them too
const refetchOnClick: (event_: Event) => void = () => {
    void refetch();
    void queryClient.invalidateQueries({ queryKey: ['permissions'] });
};

const {
    data: accessGroup,
    error: accessGroupError,
    isRefetching,
    refetch,
} = useAccessGroup(uuid.value);

/** A failed refresh keeps the group on screen, only a failed load does not. */
const loadError = computed(() =>
    accessGroup.value === undefined ? accessGroupError.value : null,
);

const { mutate: removeUsers } = useMutation({
    mutationFn: (userUuids: string[]) =>
        removeUsersFromAccessGroup(userUuids, uuid.value),
    onSuccess: async (_, userUuids) => {
        selectedUsers.value = [];
        const me = user.data.value;
        // a former member may no longer open the group
        if (me && me.role !== UserRole.ADMIN && userUuids.includes(me.uuid)) {
            queryClient.removeQueries({
                queryKey: ['AccessGroup', uuid.value],
            });
            await queryClient.invalidateQueries({ queryKey: ['accessGroups'] });
            await router.push({ name: 'AccessGroupsPage' });
            Notify.create({
                message: `You left ${accessGroup.value?.name ?? 'the group'}`,
                color: 'positive',
                position: 'bottom',
            });
            return;
        }
        await queryClient.invalidateQueries({
            queryKey: ['AccessGroup', uuid.value],
        });
        await queryClient.invalidateQueries({
            queryKey: ['AccessGroupAuditLogs', uuid.value],
        });
        Notify.create({
            message: 'User(s) removed successfully',
            color: 'positive',
            position: 'bottom',
        });
    },
    onError: () => {
        Notify.create({
            message: 'Error removing user(s) from access group',
            color: 'negative',
            position: 'bottom',
        });
    },
});

const removeSingleUser = (userUuid: string): void => {
    removeUsers([userUuid]);
};

const toggleUserRole = async (membership: GroupMembershipDto) => {
    try {
        await setAccessGroupUserPermissions(
            uuid.value,
            membership.user.uuid,
            !membership.canEditGroup,
        );
        await queryClient.invalidateQueries({
            predicate: (query) => {
                return (
                    (query.queryKey[0] === 'AccessGroup' &&
                        query.queryKey[1] === uuid.value) ||
                    (query.queryKey[0] === 'AccessGroupAuditLogs' &&
                        query.queryKey[1] === uuid.value)
                );
            },
        });
    } catch (error: unknown) {
        const message =
            (error as { response?: { data?: { message?: string } } }).response
                ?.data?.message ?? 'Failed to update user permissions';
        Notify.create({
            message,
            color: 'negative',
            position: 'bottom',
        });
    }
};

const deleteSelectedUsers = (): void => {
    if (selectedUsers.value.length > 0) {
        removeUsers(selectedUsers.value.map((m) => m.user.uuid));
    }
};

const deselectUsers = (): void => {
    selectedUsers.value = [];
};

const personal = computed(
    () => accessGroup.value?.type === AccessGroupType.PRIMARY,
);

/** A personal group has one member: the user whose picture it shows */
const personalAvatarUrl = computed(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    () => accessGroup.value?.memberships?.[0]?.user.avatarUrl ?? null,
);

watch(
    () => personal.value,
    (value) => {
        if (value) {
            tab.value = 'projects';
        }
    },
    { immediate: true },
);

const projectRows = computed(() =>
    searchRows(
        accessGroup.value?.projectAccesses ?? [],
        search.value,
        projectCols.value,
    ),
);

const memberRows = computed(() =>
    searchRows(
        accessGroup.value?.memberships ?? [],
        search.value,
        activeUserCols.value,
    ),
);

const openAddProject = (): void => {
    $q.dialog({
        component: AddProjectToAccessGroupDialog,
        componentProps: {
            accessGroupUuid: uuid.value,
        },
    });
};

const renameColumns = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    cols: any[],
    oldLabel: string,
    newLabel: string,
): void => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    for (const col of cols.filter((c) => c.label === oldLabel)) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        col.label = newLabel;
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dropColumns = (cols: any[], label: string) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    return cols.filter((col) => col.label !== label);
};

const { mutateAsync: setAccessGroup } = useMutation({
    mutationFn: (data: {
        uuid: string;
        userUuid: string;
        expirationDate: Date | null;
    }) => {
        return setAccessGroupExpiry(
            data.uuid,
            data.userUuid,
            data.expirationDate,
        );
    },
    onSuccess: async () => {
        await queryClient.invalidateQueries({
            predicate: (query) => {
                return (
                    (query.queryKey[0] === 'AccessGroup' &&
                        query.queryKey[1] === uuid.value) ||
                    (query.queryKey[0] === 'AccessGroupAuditLogs' &&
                        query.queryKey[1] === uuid.value)
                );
            },
        });
        Notify.create({
            message: 'Expiration date set',
            color: 'positive',
            position: 'bottom',
        });
    },
    // a failure is shown in the dialog, which stays open
});

const openSetExpirationDialog = (agu: GroupMembershipDto): void => {
    $q.dialog({
        component: SetAccessGroupExpirationDialog,
        componentProps: {
            expirationDate: agu.expirationDate,
            action: (expirationDate: Date | null) =>
                setAccessGroup({
                    uuid: accessGroup.value?.uuid ?? '',
                    userUuid: agu.user.uuid,
                    expirationDate,
                }),
        },
    });
};

/** "Write", "Write · until 13.05.2027" or "Write · ended" (see "Access until") */
const projectRightsLabel = (row: {
    rights: AccessGroupRights;
    expirationDate?: Date | string | null;
}): string => {
    const rights = AccessGroupRights[row.rights];
    if (!row.expirationDate) return rights;
    if (isExpired(row.expirationDate)) return `${rights} · ended`;
    const day = formatDate(new Date(row.expirationDate)).split(' ')[0] ?? '';
    return `${rights} · until ${day}`;
};

const projectCols = computed(() => {
    {
        let defaultCols = [...projectAccessColumns];
        renameColumns(defaultCols, 'Creator', 'Project Creator');
        renameColumns(defaultCols, 'Description', 'Project Description');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        defaultCols = dropColumns(defaultCols, 'Created');

        // add as the second to last column
        defaultCols.splice(-2, 1, {
            name: 'rights',
            required: true,
            label: 'Group Rights',
            style: 'max-width: 100px',
            align: 'left',
            field: (row: ProjectWithAccessRightsDto) => projectRightsLabel(row),
        });
        return defaultCols;
    }
});

// Admins may edit any group (canEditAccessGroupByGroupUuid in the backend).
const currentUserCanEdit = computed(() => {
    if (user.data.value?.role === UserRole.ADMIN) return true;
    return (
        accessGroup.value?.memberships.some(
            (m) => m.user.uuid === user.data.value?.uuid && m.canEditGroup,
        ) ?? false
    );
});

// The audit log tab is not shown to users who cannot edit the group.
watch(
    () => [accessGroup.value, currentUserCanEdit.value] as const,
    ([group, canEdit]) => {
        if (group !== undefined && !canEdit && tab.value === 'auditLogs') {
            tab.value = 'members';
        }
    },
    { immediate: true },
);

/**
 * Opened by someone who is neither a member nor allowed to edit it, e.g. from
 * the list of all groups. The page then only shows what the list shows.
 */
const viewOnly = computed(() => {
    if (accessGroup.value === undefined || currentUserCanEdit.value)
        return false;
    return !accessGroup.value.memberships.some(
        (m) =>
            m.user.uuid === user.data.value?.uuid &&
            !isExpired(m.expirationDate),
    );
});

// Adding a project to a group needs WRITE on that project
// (CanWriteProject in the backend).
const { data: permissions } = usePermissionsQuery();
const canAddProject = computed(() =>
    hasProjectRightsAnywhere(AccessGroupRights.WRITE, permissions.value),
);

const auditLogsQueryEnabled = computed(
    () => !personal.value && currentUserCanEdit.value,
);
const { data: auditLogs } = useAccessGroupAuditLogs(uuid, {
    enabled: auditLogsQueryEnabled,
});

const userCols = [
    {
        name: 'name',
        required: true,
        label: 'Name',
        align: 'left',
        field: (row: GroupMembershipDto): string => row.user.name,
        format: (value: string): string => value,
        style: 'width: 10%',
    },
    {
        name: 'email',
        required: false,
        label: 'Email',
        align: 'left',
        field: (row: GroupMembershipDto): string => row.user.email ?? 'N/A',
        format: (value: string): string => value,
        style: 'width: 20%; color: #666',
    },
    {
        name: 'status',
        required: true,
        label: 'Status',
        align: 'left',
    },
    {
        name: 'accessValidUntil',
        required: true,
        label: 'Access Valid Until',
        align: 'left',
    },
    {
        name: 'role',
        required: true,
        label: 'Role',
        align: 'left',
        field: (row: GroupMembershipDto): string =>
            row.canEditGroup ? 'Owner' : 'Member',
    },
    {
        name: 'actions',
        required: true,
        label: '',
        align: 'center',
        field: 'actions',
        style: 'width: 5%',
    },
];

// the email column is dropped on tablets, on phones the table is replaced by
// a card list that shows the email below the name
const activeUserCols = computed(() =>
    $q.screen.sm ? userCols.filter((col) => col.name !== 'email') : userCols,
);

/**
 * Whether the user can open the project. Seeing a group does not mean seeing
 * its projects: opening them would only end on the "No access" page.
 */
const canOpenProject = (projectUuid: string): boolean => {
    if (permissions.value === undefined) return true;
    if (permissions.value.role === UserRole.ADMIN) return true;
    // READ is 0, so the rights alone cannot tell "read" from "none"
    return permissions.value.projects.some(
        (project) => project.uuid === projectUuid,
    );
};

const openProject = async (projectUuid: string): Promise<void> => {
    if (!canOpenProject(projectUuid)) return;
    await router.push({
        name: ROUTES.MISSIONS.routeName,
        params: { projectUuid },
    });
};

const auditLogCols = [
    {
        name: 'createdAt',
        required: true,
        label: 'Timestamp',
        align: 'left',
        field: 'createdAt',
        sortable: true,
    },
    {
        name: 'actor',
        required: true,
        label: 'Actor',
        align: 'left',
        field: (row: { actor?: { name: string } }) =>
            row.actor?.name ?? 'System',
        sortable: true,
    },
    {
        name: 'type',
        required: true,
        label: 'Action Type',
        align: 'left',
        field: 'type',
        sortable: true,
    },
    {
        name: 'details',
        required: true,
        label: 'Details',
        align: 'left',
        field: 'details',
    },
];

// on phones only the timestamp and the details fit; the actor and the action
// type are rendered below the timestamp instead
const activeAuditLogCols = computed(() =>
    $q.screen.xs
        ? auditLogCols.filter(
              (col) => col.name === 'createdAt' || col.name === 'details',
          )
        : auditLogCols,
);
</script>
<style scoped>
.button-border {
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.ag-card--selected {
    background-color: #e7efff;
}

/* below 1024px the toolbars stack: search on its own row, buttons below */
@media (max-width: 1023px) {
    .ag-toolbar {
        flex-direction: column;
        align-items: stretch;
        gap: 12px;
    }

    .ag-toolbar__actions {
        flex-wrap: wrap;
    }

    .ag-toolbar__search {
        flex: 1 0 100%;
        margin-right: 0;
    }

    .ag-toolbar :deep(.q-btn) {
        min-height: 40px;
        min-width: 40px;
    }
}
</style>
