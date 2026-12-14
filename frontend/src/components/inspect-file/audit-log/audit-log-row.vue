<template>
    <div class="audit-row">
        <span class="audit-row__time">{{ timeOf(entry.event) }}</span>
        <q-icon
            :name="description.icon"
            :color="description.color"
            size="xs"
            class="audit-row__icon"
        />
        <div class="audit-row__event">
            <span>{{ description.label }}</span>
            <span v-if="description.change" class="audit-row__change">
                <span class="audit-row__chip">
                    {{ description.change.from }}
                </span>
                &rarr;
                <span class="audit-row__chip">{{ description.change.to }}</span>
            </span>
            <span v-if="description.notes.length > 0" class="audit-row__muted">
                {{ description.notes.join(' · ') }}
            </span>
            <span v-if="unreadable" class="text-negative">
                could not be read
            </span>
            <router-link
                v-if="entry.event.file"
                :to="{
                    name: 'FilePage',
                    params: {
                        projectUuid: entry.event.file.projectUuid,
                        missionUuid: entry.event.file.missionUuid,
                        file_uuid: entry.event.file.uuid,
                    },
                }"
                class="audit-row__link"
            >
                {{ entry.event.file.filename }}
            </router-link>
        </div>
        <div v-if="!hideAction" class="audit-row__by">
            <span v-if="isLinkUse(entry.event)" class="audit-row__muted">
                Anyone with the link
            </span>
            <span v-else-if="isAutomatic(entry.event)" class="audit-row__muted">
                System
            </span>
            <template v-else-if="action">
                <router-link
                    v-if="action.uuid"
                    :to="{
                        name: 'AnalysisDetailsPage',
                        params: { id: action.uuid },
                    }"
                    class="audit-row__link"
                >
                    {{ action.name ?? 'Action' }}
                </router-link>
                <span v-else>
                    {{ action.name ?? 'Action' }}
                    <q-tooltip>This action run was deleted</q-tooltip>
                </span>
                <span v-if="action.creator" class="audit-row__muted">
                    &middot; {{ action.creator.name }}
                </span>
            </template>
            <template v-else>
                <span>{{ entry.event.actor?.name }}</span>
                <span v-if="keyName" class="audit-row__muted">
                    &middot; key {{ keyName }}
                    <q-tooltip v-if="entry.event.apiKey">
                        {{ entry.event.apiKey.displayHint }}
                    </q-tooltip>
                </span>
            </template>
        </div>
        <q-btn
            v-if="expandable"
            flat
            dense
            round
            size="sm"
            :icon="expanded ? 'sym_o_expand_less' : 'sym_o_expand_more'"
            :aria-expanded="expanded"
            :aria-label="
                expanded
                    ? `Hide ${grouped ? 'events' : 'details'}`
                    : `Show ${grouped ? 'events' : 'details'}`
            "
            class="audit-row__toggle"
            @click="toggle"
        />
        <span v-else class="audit-row__toggle" />

        <ul v-if="expanded && grouped" class="audit-row__events">
            <li v-for="event in entry.events" :key="event.uuid">
                <span class="audit-row__events-time">
                    {{ formatDate(event.createdAt, true).slice(0, -4) }}
                </span>
                <span>
                    {{ rawLabel(event) }}
                    <span
                        v-if="originOf(event).length > 0"
                        class="audit-row__muted audit-row__origin-inline"
                    >
                        {{
                            originOf(event)
                                .map(({ value }) => value)
                                .join(' · ')
                        }}
                    </span>
                </span>
            </li>
        </ul>
        <dl
            v-else-if="expanded && originOf(entry.event).length > 0"
            class="audit-row__origin"
        >
            <template
                v-for="{ label, value } in originOf(entry.event)"
                :key="label"
            >
                <dt>{{ label }}</dt>
                <dd>{{ value }}</dd>
            </template>
        </dl>
        <div v-if="expanded && revocable" class="audit-row__actions">
            <q-btn
                flat
                dense
                no-caps
                color="negative"
                icon="sym_o_link_off"
                label="Revoke link"
                @click="openRevokeDialog"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import type { FileEventDto } from '@kleinkram/api-dto/types/file/file-event.dto';
import { FileEventType } from '@kleinkram/shared';
import { useQueryClient } from '@tanstack/vue-query';
import { useQuasar } from 'quasar';
import ConfirmDialog from 'src/dialogs/confirm-dialog.vue';
import { useUser } from 'src/hooks/query-hooks';
import { formatDate } from 'src/services/date-formating';
import { revokeDownloadLink } from 'src/services/mutations/file';
import { computed, ref } from 'vue';
import {
    AuditLogEntry,
    describe,
    describeEntry,
    detailsOf,
    isActiveLink,
    isAutomatic,
    isLinkUse,
    isUpload,
    originOf,
    timeOf,
} from './audit-log-entries';

const { entry, unreadableVersions, hideAction, fileUuid, canRevokeLinks } =
    defineProps<{
        entry: AuditLogEntry;
        /** Versions whose content could not be read */
        unreadableVersions: Set<number>;
        /** Every event is from the same action */
        hideAction: boolean;
        /** The file the events belong to, if they all belong to one */
        // eslint-disable-next-line vue/require-default-prop
        fileUuid?: string | undefined;
        /** The user may revoke the links of others, too */
        canRevokeLinks?: boolean;
    }>();

const description = computed(() => describeEntry(entry));

const { data: me } = useUser();
const revocable = computed(
    () =>
        fileUuid !== undefined &&
        isActiveLink(entry) &&
        (canRevokeLinks ||
            (entry.event.actor !== undefined &&
                entry.event.actor.uuid === me.value?.uuid)),
);

const $q = useQuasar();
const queryClient = useQueryClient();
const openRevokeDialog = (): void => {
    const linkId = detailsOf(entry.event).linkId;
    if (fileUuid === undefined || linkId === undefined) return;
    $q.dialog({
        component: ConfirmDialog,
        componentProps: {
            title: 'Revoke download link',
            message:
                'Anyone who opens the link from now on gets an error. Downloads that already started are not stopped.',
            okLabel: 'Revoke',
            danger: true,
            action: () => revokeDownloadLink(fileUuid, linkId),
        },
    }).onOk(
        () =>
            void queryClient.invalidateQueries({
                queryKey: ['file-events', fileUuid],
            }),
    );
};
const unreadable = computed(
    () =>
        isUpload(entry.event) &&
        unreadableVersions.has(detailsOf(entry.event).versionNumber ?? 1),
);
const action = computed(
    () => entry.events.find((event) => event.action)?.action,
);

const grouped = computed(() => entry.events.length > 1);
// The name saved with the event; events from before it was saved only have the key's current name.
const keyName = computed(
    () =>
        entry.event.credential?.apiKey?.name ?? entry.event.apiKey?.name ?? '',
);
const expandable = computed(
    () => grouped.value || originOf(entry.event).length > 0 || revocable.value,
);
const expanded = ref(false);
const toggle = (): void => {
    expanded.value = !expanded.value;
};

const rawLabel = (event: FileEventDto): string => {
    if (event.type === FileEventType.UPLOAD_COMPLETED)
        return 'Upload completed';
    if (event.type === FileEventType.VERSION_UPLOADED) return 'Version added';
    if (event.type === FileEventType.DOWNLOAD_LINK_CREATED)
        return `Created by ${event.actor?.name ?? 'a deleted user'}`;
    if (event.type === FileEventType.DOWNLOAD_LINK_USED) {
        const { count = 1, lastUsedAt } = detailsOf(event);
        if (count === 1 || lastUsedAt === undefined) return 'Downloaded';
        return `Downloaded ${count.toString()} times, last ${formatDate(new Date(lastUsedAt), true).slice(0, -4)}`;
    }
    if (event.type === FileEventType.DOWNLOAD_LINK_REVOKED)
        return `Revoked by ${event.actor?.name ?? 'a deleted user'}`;
    const { label, notes } = describe(event);
    return [label, ...notes].join(' · ');
};
</script>

<style scoped>
.audit-row {
    display: grid;
    /* a long name wraps instead of squeezing the event */
    grid-template-columns: 44px 24px minmax(8rem, 1fr) fit-content(16rem) 28px;
    align-items: center;
    column-gap: 8px;
    padding: 8px 12px;
}

.audit-row + .audit-row {
    border-top: 1px solid #eeeeee;
}

.audit-row__time,
.audit-row__muted,
.audit-row__events-time {
    color: #6f6f6f;
    font-size: 12px;
}

.audit-row__time,
.audit-row__events-time {
    font-variant-numeric: tabular-nums;
}

.audit-row__event {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    overflow-wrap: anywhere;
}

.audit-row__chip {
    padding: 1px 6px;
    border-radius: 4px;
    background: #f0f0f0;
    font-size: 12px;
}

.audit-row__link {
    color: #0f62fe;
    text-decoration: none;
}

.audit-row__link:hover {
    text-decoration: underline;
}

.audit-row__by {
    overflow-wrap: anywhere;
    text-align: right;
}

.audit-row__toggle {
    margin: -4px 0;
    width: 28px;
}

.audit-row__events {
    grid-column: 3 / -1;
    margin: 6px 0 0;
    padding: 0;
    list-style: none;
    font-size: 12px;
}

.audit-row__origin {
    grid-column: 3 / -1;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 2px 8px;
    margin: 6px 0 0;
    font-size: 12px;
}

.audit-row__origin dt {
    color: #6f6f6f;
}

.audit-row__origin dd {
    margin: 0;
    overflow-wrap: anywhere;
}

.audit-row__actions {
    grid-column: 3 / -1;
    margin: 6px 0 0 -8px;
}

.audit-row__origin-inline {
    display: block;
    overflow-wrap: anywhere;
}

.audit-row__events li {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    column-gap: 8px;
    padding: 2px 0;
}

@media (max-width: 767px) {
    .audit-row__by {
        grid-column: 3;
        grid-row: 2;
        text-align: left;
        font-size: 12px;
    }

    .audit-row__toggle {
        grid-column: 5;
        grid-row: 1;
    }

    /* the time above what happened, instead of squeezing both in a line */
    .audit-row__events li {
        grid-template-columns: minmax(0, 1fr);
        padding: 3px 0;
    }
}
</style>
