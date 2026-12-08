<template>
    <AccessRightsTable
        :access-rights="groupAccessRights"
        :allow-expiration="allowExpiration"
        :readonly="readonly"
        :own-group-uuids="ownGroupUuids"
        @update-rights="onUpdateRights"
        @update-expiration="onUpdateExpiration"
        @remove="onRemoveGroup"
    />

    <q-btn
        v-if="!readonly"
        flat
        no-caps
        dense
        icon="sym_o_add"
        label="Add user or group"
        class="text-link-primary add-button"
        :class="{ 'add-button--below': groupAccessRights.length > 0 }"
    >
        <q-menu v-model="menuOpen" style="min-width: 320px" @hide="clearSearch">
            <div class="add-menu__search">
                <q-input
                    v-model="searchQuery"
                    no-error-icon
                    dense
                    outlined
                    autofocus
                    debounce="300"
                    color="button-primary"
                    aria-label="Search users or groups"
                    placeholder="Search users or groups"
                    autocomplete="off"
                    @keydown.enter.prevent="addFirstResult"
                >
                    <template #prepend>
                        <q-icon name="sym_o_search" />
                    </template>
                </q-input>
            </div>
            <q-list class="add-menu__list">
                <q-item v-if="searchError">
                    <q-item-section class="text-negative">
                        {{ searchError }}
                    </q-item-section>
                </q-item>
                <q-item v-else-if="searchResults.length === 0">
                    <q-item-section class="text-secondary">
                        No results
                    </q-item-section>
                </q-item>
                <q-item
                    v-for="opt in searchResults"
                    :key="opt.uuid"
                    clickable
                    :disable="getExistingRight(opt.uuid) !== undefined"
                    @click="() => handleAddAccessGroup(opt)"
                >
                    <q-item-section avatar>
                        <AccessGroupAvatar
                            :type="opt.type"
                            :avatar-url="opt.avatarUrl"
                        />
                    </q-item-section>

                    <q-item-section>
                        <q-item-label>{{ opt.name }}</q-item-label>
                        <q-item-label caption>
                            {{ captionOf(opt) }}
                        </q-item-label>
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
            <div v-if="showEmailHint" class="add-menu__hint text-secondary">
                Not listed? Enter the full email address.
            </div>
        </q-menu>
    </q-btn>

    <GeneralAccessSelector
        v-model="isPublic"
        :disable="generalAccessDisabled"
        :readonly="readonly"
    />
</template>

<script setup lang="ts">
import type { AccessCandidateDto } from '@kleinkram/api-dto/types/access-control/access-candidate.dto';
import type { DefaultRightDto } from '@kleinkram/api-dto/types/access-control/default-right.dto';
import {
    AccessGroupRights,
    AccessGroupType,
    PUBLIC_ACCESS_GROUP,
    PUBLIC_ACCESS_RIGHTS,
} from '@kleinkram/shared';
import { isAxiosError } from 'axios';
import AccessGroupAvatar from 'components/configure-access-rights/access-group-avatar.vue';
import type { AccessRightRow } from 'components/configure-access-rights/access-right-row';
import AccessRightsTable from 'components/configure-access-rights/access-rights-table.vue';
import GeneralAccessSelector from 'components/configure-access-rights/general-access-selector.vue';
import { useAccessCandidates } from 'src/hooks/query-hooks';
import { getAccessRightDescription } from 'src/services/generic';
import { computed, ref } from 'vue';

const accessRights = defineModel<AccessRightRow[]>({ default: () => [] });

/**
 * Disables making the project public or restricted again, which needs delete
 * rights on the project.
 */
const {
    generalAccessDisabled,
    allowExpiration,
    readonly,
    ownGroupUuids = [],
} = defineProps<{
    generalAccessDisabled?: boolean;
    /** Lets entries have an end date ("Access until") */
    allowExpiration?: boolean;
    /** Lists the access rights without controls to change them */
    readonly?: boolean;
    /** The current user's own entry and groups, listed first and marked */
    ownGroupUuids?: string[];
}>();

/**
 * The public access group is part of the same list of access rights, but it
 * is shown as the "General access" setting instead of as a row of the table.
 */
const isPublicAccess = (access: DefaultRightDto): boolean =>
    access.type === AccessGroupType.PUBLIC ||
    access.uuid === PUBLIC_ACCESS_GROUP.uuid;

const groupAccessRights = computed(() =>
    accessRights.value.filter((access) => !isPublicAccess(access)),
);

const isPublic = computed({
    get: () => accessRights.value.some((access) => isPublicAccess(access)),
    set: (value: boolean) => {
        accessRights.value = value
            ? [
                  ...groupAccessRights.value,
                  {
                      uuid: PUBLIC_ACCESS_GROUP.uuid,
                      name: PUBLIC_ACCESS_GROUP.name,
                      type: AccessGroupType.PUBLIC,
                      rights: PUBLIC_ACCESS_RIGHTS,
                      memberCount: 0,
                  },
              ]
            : groupAccessRights.value;
    },
});

// State
const menuOpen = ref(false);
const searchQuery = ref('');

const { data: candidates, error: candidatesError } =
    useAccessCandidates(searchQuery);

/** The server's reason, e.g. the limit of email lookups, instead of "No results" */
const searchError = computed<string | null>(() => {
    const error = candidatesError.value;
    if (!error) return null;
    const message = isAxiosError<{ message?: unknown }>(error)
        ? error.response?.data.message
        : null;
    return typeof message === 'string' ? message : 'The search failed.';
});

const searchResults = computed<AccessCandidateDto[]>(
    () => candidates.value?.data ?? [],
);

/** People outside the user's groups and projects are found by email only */
const showEmailHint = computed(
    () => searchQuery.value.trim() !== '' && !searchQuery.value.includes('@'),
);

const captionOf = (candidate: AccessCandidateDto): string => {
    if (candidate.type === AccessGroupType.PRIMARY) {
        return candidate.emailHint ?? '';
    }
    return `${candidate.memberCount.toString()} ${
        candidate.memberCount === 1 ? 'member' : 'members'
    }`;
};

const getExistingRight = (uuid: string): AccessGroupRights | undefined => {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    return accessRights.value?.find((g) => g.uuid === uuid)?.rights;
};

const handleAddAccessGroup = (group: AccessCandidateDto): void => {
    if (getExistingRight(group.uuid) !== undefined) return;
    menuOpen.value = false;

    const newEntry: AccessRightRow = {
        avatarUrl: group.avatarUrl,
        email: group.emailHint,
        memberCount: group.memberCount,
        name: group.name,
        uuid: group.uuid,
        type: group.type,
        rights: AccessGroupRights.READ,
    };

    accessRights.value = [...accessRights.value, newEntry];
};

const clearSearch = (): void => {
    searchQuery.value = '';
};

/** Enter in the search adds the first result that is not added yet */
const addFirstResult = (): void => {
    const first = searchResults.value.find(
        (group) => getExistingRight(group.uuid) === undefined,
    );
    if (first) handleAddAccessGroup(first);
};

const onUpdateRights = (
    group: AccessRightRow,
    newRight: AccessGroupRights,
): void => {
    const index = accessRights.value.findIndex((g) => g.uuid === group.uuid);
    if (index === -1) return;

    const updatedList = [...accessRights.value];
    // eslint-disable-next-line @typescript-eslint/no-misused-spread
    updatedList[index] = { ...group, rights: newRight };

    accessRights.value = updatedList;
};

const onUpdateExpiration = (
    group: AccessRightRow,
    expirationDate: Date | null,
): void => {
    accessRights.value = accessRights.value.map((g) =>
        // eslint-disable-next-line @typescript-eslint/no-misused-spread
        g.uuid === group.uuid ? { ...g, expirationDate } : g,
    );
};

const onRemoveGroup = (group: AccessRightRow): void => {
    accessRights.value = accessRights.value.filter(
        (g) => g.uuid !== group.uuid,
    );
};
</script>

<style scoped>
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

.add-menu__hint {
    padding: 4px 16px 10px;
    font-size: 12px;
}
</style>
