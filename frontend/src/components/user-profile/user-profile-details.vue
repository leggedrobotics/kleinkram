<template>
    <div v-if="user" class="q-table-container profile-details bg-white">
        <table class="q-table__table">
            <tbody>
                <tr>
                    <td class="q-table__cell first-column">Name</td>
                    <td class="q-table__cell">{{ user.name }}</td>
                </tr>
                <tr>
                    <td class="q-table__cell first-column">Email</td>
                    <td class="q-table__cell">{{ user.email }}</td>
                </tr>
                <tr>
                    <td class="q-table__cell first-column">Role</td>
                    <td class="q-table__cell">{{ user.role }}</td>
                </tr>
                <tr>
                    <td class="q-table__cell first-column">UUID</td>
                    <td class="q-table__cell profile-details__uuid">
                        {{ user.uuid }}
                    </td>
                </tr>
                <tr>
                    <td class="q-table__cell first-column">
                        Affiliation group
                    </td>
                    <td class="q-table__cell">
                        <group-link :group="affiliationGroup" />
                    </td>
                </tr>
                <tr>
                    <td class="q-table__cell first-column">Primary group</td>
                    <td class="q-table__cell">
                        <group-link :group="primaryGroup" />
                    </td>
                </tr>
                <tr>
                    <td class="q-table__cell first-column">Custom groups</td>
                    <td class="q-table__cell profile-details__groups">
                        <group-link
                            v-for="customGroup in customGroups"
                            :key="customGroup.uuid"
                            :group="customGroup"
                        />
                        <group-link v-if="customGroups.length === 0" />
                    </td>
                </tr>
            </tbody>
        </table>
    </div>
    <div v-else>
        <div class="row flex-center">
            <q-spinner-gears size="100px" />
        </div>
    </div>
</template>
<script setup lang="ts">
import type { AccessGroupDto } from '@kleinkram/api-dto/types/access-control/access-group.dto';
import type { GroupMembershipDto } from '@kleinkram/api-dto/types/access-control/group-membership.dto';
import { AccessGroupType } from '@kleinkram/shared';
import { useUser } from 'src/hooks/query-hooks';
import { computed, defineComponent, h } from 'vue';
import { RouterLink } from 'vue-router';

const { data: user } = useUser();

const affiliationGroup = computed(
    () =>
        user.value?.memberships.find(
            (group: GroupMembershipDto) =>
                group.accessGroup?.type === AccessGroupType.AFFILIATION,
        )?.accessGroup,
);

const customGroups = computed(() =>
    (user.value?.memberships ?? [])
        .map((membership: GroupMembershipDto) => membership.accessGroup)
        .filter(
            (accessGroup): accessGroup is AccessGroupDto =>
                accessGroup?.type === AccessGroupType.CUSTOM,
        ),
);

/** A group as a link to its page, or a dash when there is none. */
const GroupLink = defineComponent({
    props: { group: { type: Object, default: undefined } },
    setup(properties) {
        return () =>
            properties.group
                ? h(
                      RouterLink,
                      {
                          to: `/access-group/${properties.group.uuid as string}`,
                          class: 'profile-details__group',
                      },
                      () => properties.group?.name as string,
                  )
                : h('span', { class: 'text-grey-7' }, '—');
    },
});

const primaryGroup = computed(
    () =>
        user.value?.memberships.find(
            (group: GroupMembershipDto) =>
                group.accessGroup?.type === AccessGroupType.PRIMARY,
        )?.accessGroup,
);
</script>

<style>
.q-table-container {
    max-width: 100%;
    border: 1px solid #e0e0e0;
    border-bottom: none;
}

.q-table__table {
    width: 100%;
    border-collapse: collapse;
}

.q-table__cell {
    padding: 8px;
    border-bottom: none; /* Remove border to match page background */
    outline: black;
    border-bottom: 1px solid #e0e0e0;
    border-right: 1px solid #e0e0e0;
}

.q-table__cell:last-child {
    border-right: none;
}

.first-column {
    width: 130px;
}
</style>

<style scoped>
.profile-details .q-table__cell {
    padding: 12px;
}

.profile-details .first-column {
    width: 160px;
    color: #525252;
}

.profile-details__uuid {
    font-family: monospace;
}

.profile-details__groups {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
}

.profile-details :deep(.profile-details__group) {
    color: #0f62fe;
    text-decoration: none;
}

/*
 * On phones the two-column key/value table does not fit: the labels and the
 * (potentially very long) values are stacked instead, and UUIDs wrap so
 * that they never push the page wider than the viewport.
 */
@media (max-width: 599px) {
    .profile-details tr {
        display: block;
        border-bottom: 1px solid #e0e0e0;
    }

    .profile-details .q-table__cell {
        display: block;
        width: auto;
        border-right: none;
        border-bottom: none;
        padding: 2px 8px;
    }

    .profile-details .first-column {
        padding-top: 8px;
        color: #58585c;
        font-size: 12px;
    }

    .profile-details tr td:last-child {
        padding-bottom: 8px;
    }

    /* names, emails and group names can be single long words */
    .profile-details .q-table__cell {
        white-space: normal;
        overflow-wrap: anywhere;
    }
}
</style>
