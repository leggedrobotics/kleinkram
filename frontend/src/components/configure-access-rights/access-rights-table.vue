<template>
    <div
        v-if="accessRights.length > 0"
        class="row-grid"
        :class="{
            'row-grid--with-end': allowExpiration,
            'row-grid--readonly': readonly,
        }"
    >
        <div
            v-for="(group, index) in rows"
            :key="group.uuid"
            class="row-grid__row"
        >
            <div v-if="index > 0" class="row-grid__separator" />
            <div class="row-grid__who">
                <AccessGroupAvatar
                    :type="group.type"
                    :avatar-url="group.avatarUrl"
                />
                <div class="row-grid__name">
                    <div class="row-grid__label">
                        {{ group.name }}
                        <span
                            v-if="isOwn(group) && isUser(group)"
                            class="row-grid__you"
                        >
                            (you)
                        </span>
                    </div>
                    <div
                        class="row-grid__type"
                        :class="{ 'row-grid__type--email': !!group.email }"
                    >
                        {{ typeLine(group) }}
                    </div>
                </div>
            </div>

            <div v-if="readonly" class="row-grid__selected">
                {{ getAccessRightDescription(group.rights) }}
                <span
                    v-if="group.expirationDate"
                    class="row-grid__until"
                    :class="{ 'row-grid__until--ended': hasEnded(group) }"
                >
                    · {{ hasEnded(group) ? 'ended' : 'until' }}
                    {{ formatDay(group.expirationDate) }}
                </span>
            </div>
            <div
                v-else-if="isLocked(group)"
                class="row-grid__locked"
                tabindex="0"
                :aria-label="`${getAccessRightDescription(group.rights)}, locked: ${lastOwnerMessage}`"
            >
                <q-icon name="sym_o_lock" size="16px" />
                {{ getAccessRightDescription(group.rights) }}
                <q-tooltip>{{ lastOwnerMessage }}</q-tooltip>
            </div>
            <div v-else class="row-grid__setting">
                <q-select
                    no-error-icon
                    :model-value="group.rights"
                    :options="rightOptions"
                    :aria-label="`Rights of ${group.name}`"
                    emit-value
                    map-options
                    outlined
                    dense
                    color="button-primary"
                    hide-bottom-space
                    @update:model-value="
                        (right: AccessGroupRights) =>
                            emit('update-rights', group, right)
                    "
                >
                    <template #selected>
                        <span class="row-grid__selected">
                            {{ getAccessRightDescription(group.rights) }}
                            <span
                                v-if="group.expirationDate"
                                class="row-grid__until"
                                :class="{
                                    'row-grid__until--ended': hasEnded(group),
                                }"
                            >
                                · {{ hasEnded(group) ? 'ended' : 'until' }}
                                {{ formatDay(group.expirationDate) }}
                            </span>
                        </span>
                    </template>
                    <template v-if="allowExpiration" #before-options>
                        <q-item-label header class="row-grid__menu-header">
                            Rights
                        </q-item-label>
                    </template>
                    <template v-if="allowExpiration" #after-options>
                        <q-separator />
                        <q-item-label header class="row-grid__menu-header">
                            Access until
                        </q-item-label>
                        <q-item
                            v-close-popup
                            clickable
                            :active="!group.expirationDate"
                            active-class="row-grid__menu-active"
                            @click="
                                () => emit('update-expiration', group, null)
                            "
                        >
                            <q-item-section>Never</q-item-section>
                        </q-item>
                        <q-item
                            v-close-popup
                            clickable
                            :active="!!group.expirationDate"
                            active-class="row-grid__menu-active"
                            @click="() => pickEnd(group)"
                        >
                            <q-item-section>
                                {{
                                    group.expirationDate
                                        ? formatDay(group.expirationDate)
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

            <div v-if="!readonly" class="row-grid__action">
                <q-btn
                    v-if="!isLocked(group)"
                    flat
                    round
                    dense
                    icon="sym_o_delete"
                    class="row-grid__remove"
                    :aria-label="`Remove ${group.name}`"
                    @click="() => emit('remove', group)"
                >
                    <q-tooltip>Remove</q-tooltip>
                </q-btn>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import AccessGroupAvatar from 'components/configure-access-rights/access-group-avatar.vue';
import type { AccessRightRow } from 'components/configure-access-rights/access-right-row';
import { useQuasar } from 'quasar';
import ExpirationDateDialog from 'src/dialogs/modify-membership-expiration-date-dialog.vue';
import { accessGroupRightsList } from 'src/enums/access-group-rights-list';
import { formatDate, isExpired } from 'src/services/date-formating';
import { getAccessRightDescription } from 'src/services/generic';
import { computed } from 'vue';

const properties = defineProps<{
    accessRights: AccessRightRow[];
    /**
     * Lets each entry have an end date ("Access until"), set in the rights
     * menu. Off while creating a project.
     */
    allowExpiration?: boolean;
    /** Shows each entry's rights as text, without controls */
    readonly?: boolean;
    /**
     * The current user's own entry, marked "(you)", and the groups they belong
     * to, marked "including you"; both are listed first
     */
    ownGroupUuids?: string[];
}>();

const emit = defineEmits<{
    (
        event: 'update-rights',
        group: AccessRightRow,
        right: AccessGroupRights,
    ): void;
    (
        event: 'update-expiration',
        group: AccessRightRow,
        expirationDate: Date | null,
    ): void;
    (event: 'remove', group: AccessRightRow): void;
}>();

const $q = useQuasar();

const ownGroups = computed(() => new Set(properties.ownGroupUuids));

const isOwn = (group: AccessRightRow): boolean =>
    ownGroups.value.has(group.uuid);

const isUser = (group: AccessRightRow): boolean =>
    group.type === AccessGroupType.PRIMARY;

/** 0: your own entry, 1: your groups, 2: everyone else */
const ownRank = (group: AccessRightRow): number => {
    if (!isOwn(group)) return 2;
    return isUser(group) ? 0 : 1;
};

// sort is stable, so the server's name order holds within each rank
const rows = computed(() =>
    properties.accessRights.toSorted((a, b) => ownRank(a) - ownRank(b)),
);

const lastOwnerMessage =
    'Project must keep one group with Delete rights and no end date.';

/** "13.05.2027"; the end date of an access (a string when read from JSON) */
const formatDay = (date: Date | string): string =>
    formatDate(new Date(date)).split(' ')[0] ?? '';

const hasEnded = (group: AccessRightRow): boolean =>
    isExpired(group.expirationDate);

/** Asks for the end date; it is saved with the other changes */
const isSameMinute = (
    before: Date | null | undefined,
    after: Date | null,
): boolean => {
    if (!before || !after) return !before && !after;
    return formatDate(new Date(before)) === formatDate(after);
};

const pickEnd = (group: AccessRightRow): void => {
    $q.dialog({
        component: ExpirationDateDialog,
        componentProps: {
            expirationDate: group.expirationDate ?? null,
            title: `Access until · ${group.name}`,
            neverText: 'Access does not end',
            untilText: 'Access until',
            okLabel: 'Done',
            action: (expirationDate: Date | null) => {
                // the dialog works in minutes; keep the stored value if the
                // date wasn't changed, so an ended entry isn't sent as a change
                if (isSameMinute(group.expirationDate, expirationDate)) {
                    return Promise.resolve();
                }
                emit('update-expiration', group, expirationDate);
                return Promise.resolve();
            },
        },
    });
};

/** The email (or "User") for a user, "12 members, including you" for groups */
const memberLine = (group: AccessRightRow): string => {
    const count = group.memberCount;
    const members = `${String(count)} ${count === 1 ? 'member' : 'members'}`;
    return isOwn(group) ? `${members}, including you` : members;
};

const typeLine = (group: AccessRightRow): string => {
    if (isUser(group)) return group.email ?? 'User';
    return memberLine(group);
};

/**
 * There is only one global rule for the access rights of a project:
 * **There must always be at least one group with DELETE rights.**
 *
 * The same global rule is enforced in the backend (see access.service.ts). We implement it here as well to provide immediate feedback to the user and prevent unnecessary API calls that would be rejected by the backend.
 */

// Delete rights that do not end: the backend requires at least one
const isLastingOwner = (group: AccessRightRow): boolean =>
    group.rights === AccessGroupRights.DELETE && !group.expirationDate;

const deleteGroupCount = computed(
    () => properties.accessRights.filter((g) => isLastingOwner(g)).length,
);

const rightOptions = accessGroupRightsList.map((option) => ({
    label: getAccessRightDescription(option),
    value: option,
}));

// the only lasting owner: its rights show locked, without a remove button
const isLocked = (group: AccessRightRow): boolean =>
    isLastingOwner(group) && deleteGroupCount.value <= 1;
</script>

<style scoped>
/* rows share their columns: name | rights | remove */
.row-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 112px 32px;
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

/* picture or icon, then name and type */
.row-grid__who {
    display: flex;
    align-items: center;
    min-width: 0;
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
.row-grid__you {
    color: #525252;
}

/* $text-secondary */
.row-grid__type {
    color: #525252;
    font-size: 12px;
    line-height: 16px;
}

.row-grid__type--email {
    overflow: hidden;
    text-overflow: ellipsis;
}

.row-grid__setting {
    min-width: 0;
}

/* the select renders as a <label>, which picks up the dialog's label spacing;
   without it the row is as high as one with the locked rights */
.row-grid__setting .q-field {
    margin-bottom: 0;
}

.row-grid__action {
    display: flex;
    justify-content: center;
}

/* the rights as text, at the place of the select's text */
.row-grid__locked {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 12px;
    min-height: 40px;
    white-space: nowrap;
    color: #161616;
}

/* $icon-secondary */
.row-grid__locked .q-icon {
    color: #525252;
}

/* $icon-secondary */
.row-grid__remove {
    color: #525252;
}

/* the rights select also shows the end date: "Write · until 13.05.2027" */
.row-grid--with-end {
    grid-template-columns: minmax(0, 1fr) minmax(112px, auto) 32px;
}

.row-grid__selected {
    white-space: nowrap;
}

/* name | rights, without the remove column */
.row-grid--readonly,
.row-grid--readonly.row-grid--with-end {
    grid-template-columns: minmax(0, 1fr) auto;
}

/* $text-secondary */
.row-grid__until {
    color: #525252;
}

/* $text-error */
.row-grid__until--ended {
    color: #da1e28;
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

@media (max-width: 599px) {
    .row-grid {
        grid-template-columns: minmax(0, 1fr) 32px;
    }

    .row-grid__who {
        grid-column: 1 / -1;
        margin-top: 8px;
    }
}
</style>
