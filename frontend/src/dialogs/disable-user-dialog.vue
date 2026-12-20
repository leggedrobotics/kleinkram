<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        size="lg"
        :submit-disabled="step !== 'confirm' || !confirmed || running"
        @submit="disable"
    >
        <template #title>Disable {{ user.name }}?</template>
        <template #subtitle>{{ user.email }}</template>
        <template #tabs>
            <ol class="disable-user__steps" aria-label="Steps">
                <template v-for="(entry, index) in steps" :key="entry.name">
                    <li
                        v-if="index > 0"
                        class="disable-user__line"
                        aria-hidden="true"
                    />
                    <li
                        class="disable-user__step"
                        :class="{
                            'disable-user__step--current': entry.name === step,
                            'disable-user__step--done': index < stepIndex,
                        }"
                        :aria-current="entry.name === step ? 'step' : undefined"
                    >
                        <span class="disable-user__number">
                            <q-icon
                                v-if="index < stepIndex"
                                name="sym_o_check"
                                size="14px"
                            />
                            <template v-else>{{ index + 1 }}</template>
                        </span>
                        {{ entry.label }}
                    </li>
                </template>
            </ol>
        </template>

        <template #content>
            <q-skeleton v-if="!preview" height="220px" />

            <template v-else-if="step === 'review'">
                <div class="disable-user__columns">
                    <section>
                        <h3 class="disable-user__heading">Ends immediately</h3>
                        <ul class="disable-user__list">
                            <li>
                                <q-icon name="sym_o_logout" size="18px" />
                                <span>
                                    Signed out of
                                    <b>{{
                                        countOf(preview.sessionCount, 'session')
                                    }}</b>
                                    (web and CLI)
                                </span>
                            </li>
                            <li>
                                <q-icon name="sym_o_key_off" size="18px" />
                                <span>
                                    <b>{{
                                        countOf(
                                            preview.apiKeyCount,
                                            'personal API key',
                                        )
                                    }}</b>
                                    revoked
                                </span>
                            </li>
                            <li>
                                <q-icon name="sym_o_link_off" size="18px" />
                                <span>
                                    <b>{{
                                        countOf(
                                            preview.downloadLinkCount,
                                            'download link',
                                        )
                                    }}</b>
                                    revoked
                                </span>
                            </li>
                            <li>
                                <q-icon name="sym_o_stop_circle" size="18px" />
                                <span>
                                    <b>{{
                                        countOf(
                                            preview.activeActionCount,
                                            'queued or running action',
                                        )
                                    }}</b>
                                    canceled
                                </span>
                            </li>
                            <li>
                                <q-icon name="sym_o_block" size="18px" />
                                <span>Cannot sign in again</span>
                            </li>
                        </ul>
                    </section>
                    <section>
                        <h3 class="disable-user__heading">Kept</h3>
                        <ul class="disable-user__list">
                            <li>
                                <q-icon name="sym_o_inventory_2" size="18px" />
                                <span>
                                    <b>{{
                                        countOf(preview.fileCount, 'file')
                                    }}</b>
                                    they uploaded, with {{ user.name }} as
                                    creator
                                </span>
                            </li>
                            <li>
                                <q-icon name="sym_o_group" size="18px" />
                                <span>
                                    Memberships in
                                    <b>{{
                                        countOf(
                                            preview.membershipCount,
                                            'group',
                                        )
                                    }}</b>, without effect while disabled
                                </span>
                            </li>
                            <li>
                                <q-icon name="sym_o_history" size="18px" />
                                <span
                                    >Audit log entries and action history</span
                                >
                            </li>
                            <li>
                                <q-icon name="sym_o_person_check" size="18px" />
                                <span>Can be enabled again at any time</span>
                            </li>
                        </ul>
                    </section>
                </div>
                <div class="disable-user__notice">
                    <q-icon name="sym_o_info" size="18px" />
                    <span>
                        Storage URLs handed out before now cannot be recalled:
                        download URLs stay valid until they expire (4 hours, or
                        7 days for long-lived ones), and uploads already started
                        can finish within 4 hours.
                    </span>
                </div>
            </template>

            <template v-else-if="step === 'transfer'">
                <p class="q-mt-none">
                    {{ user.name }} owns
                    {{ countOf(preview.items.length, 'item') }} that run as them
                    or that only they can manage. Choose who takes them over.
                </p>
                <q-select
                    :model-value="null"
                    use-input
                    dense
                    outlined
                    no-error-icon
                    input-debounce="200"
                    :options="foundUsers"
                    option-label="name"
                    label="Transfer all to"
                    class="disable-user__all"
                    @filter="searchRecipients"
                    @update:model-value="transferAllTo"
                >
                    <template #no-option>
                        <q-item>
                            <q-item-section class="text-grey-7">
                                Type a name or an email
                            </q-item-section>
                        </q-item>
                    </template>
                </q-select>
                <q-markup-table
                    flat
                    bordered
                    dense
                    wrap-cells
                    separator="horizontal"
                    class="disable-user__table"
                >
                    <thead>
                        <tr>
                            <th class="text-left">Item</th>
                            <th class="text-left">Type</th>
                            <th class="text-left">Where</th>
                            <th class="text-left">New owner</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="item in preview.items" :key="item.uuid">
                            <td>{{ item.name }}</td>
                            <td>
                                {{ KIND_LABELS[item.kind] }}
                                <div
                                    v-if="item.type"
                                    class="disable-user__muted"
                                >
                                    {{ item.type.toLowerCase() }}
                                </div>
                            </td>
                            <td>{{ item.detail }}</td>
                            <td class="disable-user__owner">
                                <q-select
                                    v-model="assignments[item.uuid]"
                                    dense
                                    borderless
                                    options-dense
                                    emit-value
                                    map-options
                                    :options="ownerOptions(item)"
                                    :aria-label="`New owner of ${item.name}`"
                                />
                            </td>
                        </tr>
                    </tbody>
                </q-markup-table>
                <p class="disable-user__muted q-mb-none q-mt-sm">
                    A transferred trigger keeps its webhook URL and runs with
                    the new owner's access. A group gets the new owner as an
                    editor, a project gets their personal group with Delete
                    access.
                </p>
            </template>

            <template v-else>
                <div class="disable-user__summary">
                    <q-icon name="sym_o_person_off" size="20px" />
                    <span>{{ confirmSummary }}</span>
                </div>
                <q-input
                    v-model="reason"
                    outlined
                    dense
                    no-error-icon
                    maxlength="500"
                    label="Reason (optional, shown in the audit log)"
                    class="q-mb-md"
                />
                <label :for="emailInputId" class="confirm-label">
                    Type <b>{{ user.email }}</b> to confirm.
                </label>
                <q-input
                    v-model="emailCheck"
                    :for="emailInputId"
                    outlined
                    dense
                    no-error-icon
                    autofocus
                    autocomplete="off"
                />
            </template>
        </template>

        <template #footer-start>
            <span class="disable-user__muted">
                Step {{ stepIndex + 1 }} of {{ steps.length }}
            </span>
        </template>

        <template #actions>
            <q-btn
                v-if="stepIndex > 0"
                flat
                no-caps
                label="Back"
                :disable="running"
                @click="back"
            />
            <dialog-action
                v-if="step !== 'confirm'"
                label="Next"
                :disable="!preview"
                @click="next"
            />
            <span v-else class="disabled-reason">
                <dialog-action
                    label="Disable user"
                    danger
                    :disable="!confirmed"
                    :loading="running"
                    @click="disable"
                />
                <q-tooltip v-if="!confirmed"
                    >Type the email to confirm</q-tooltip
                >
            </span>
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { OffboardingItemDto } from '@kleinkram/api-dto/types/user/user-offboarding.dto';
import { OwnershipTransferKind } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import {
    disableUser,
    getUserOffboarding,
    searchUsers,
} from 'src/services/queries/user';
import { computed, ref, useId, watch } from 'vue';

interface Person {
    uuid: string;
    name: string;
}

const { user, me } = defineProps<{
    user: { uuid: string; name: string; email: string };
    /** The admin disabling the user, who takes the items over by default */
    me: Person;
}>();

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const summary = ref('');
const { running, errorMessage, run } = useDialogAction(() => {
    onDialogOK(summary.value);
});

const KIND_LABELS: Record<OwnershipTransferKind, string> = {
    [OwnershipTransferKind.TRIGGER]: 'Trigger',
    [OwnershipTransferKind.TEMPLATE]: 'Action template',
    [OwnershipTransferKind.ACCESS_GROUP]: 'Access group',
    [OwnershipTransferKind.PROJECT]: 'Project',
};

const countOf = (count: number, noun: string): string =>
    `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;

const { data: preview } = useQuery({
    queryKey: ['userOffboarding', user.uuid],
    queryFn: () => getUserOffboarding(user.uuid),
    // the owner picks are made against this list; a refetch must not reset them
    refetchOnWindowFocus: false,
});

type Step = 'review' | 'transfer' | 'confirm';
const step = ref<Step>('review');
const steps = computed<{ name: Step; label: string }[]>(() => [
    { name: 'review', label: 'Review' },
    ...(preview.value && preview.value.items.length > 0
        ? [{ name: 'transfer' as const, label: 'Transfer ownership' }]
        : []),
    { name: 'confirm', label: 'Confirm' },
]);
const stepIndex = computed(() =>
    steps.value.findIndex((entry) => entry.name === step.value),
);
const next = (): void => {
    const following = steps.value[stepIndex.value + 1];
    if (following) step.value = following.name;
};
const back = (): void => {
    const previous = steps.value[stepIndex.value - 1];
    if (previous) step.value = previous.name;
};

/** Everyone picked as a new owner so far, the acting admin first. */
const recipients = ref<Person[]>([me]);
/** The new owner of each item by uuid; `null` keeps it with the user. */
const assignments = ref<Record<string, string | null>>({});
watch(
    preview,
    (loaded) => {
        if (!loaded) return;
        assignments.value = Object.fromEntries(
            loaded.items.map((item) => [
                item.uuid,
                item.uuid in assignments.value
                    ? (assignments.value[item.uuid] ?? null)
                    : me.uuid,
            ]),
        );
    },
    { immediate: true },
);

const nameOf = (person: Person): string =>
    person.uuid === me.uuid ? `${person.name} (you)` : person.name;

const ownerOptions = (
    item: OffboardingItemDto,
): { label: string; value: string | null }[] => [
    ...recipients.value.map((person) => ({
        label: nameOf(person),
        value: person.uuid,
    })),
    {
        label:
            item.kind === OwnershipTransferKind.TRIGGER
                ? 'Keep (stops running)'
                : 'Keep',
        value: null,
    },
];

const foundUsers = ref<Person[]>([]);
const searchRecipients = (
    value: string,
    update: (callback: () => void) => void,
): void => {
    if (value.trim().length < 3) {
        update(() => {
            foundUsers.value = [];
        });
        return;
    }
    void searchUsers(value.trim()).then((result) => {
        update(() => {
            foundUsers.value = result.users.filter(
                (candidate) => candidate.uuid !== user.uuid,
            );
        });
    });
};
const transferAllTo = (person: Person | null): void => {
    if (!person) return;
    if (!recipients.value.some((known) => known.uuid === person.uuid)) {
        recipients.value = [...recipients.value, person];
    }
    assignments.value = Object.fromEntries(
        Object.keys(assignments.value).map((uuid) => [uuid, person.uuid]),
    );
};

const transferredCount = computed(
    () =>
        Object.values(assignments.value).filter((owner) => owner !== null)
            .length,
);
const keptTriggerCount = computed(
    () =>
        preview.value?.items.filter(
            (item) =>
                item.kind === OwnershipTransferKind.TRIGGER &&
                assignments.value[item.uuid] === null,
        ).length ?? 0,
);
const confirmSummary = computed(() => {
    const loaded = preview.value;
    if (!loaded) return '';
    const parts = [
        `${countOf(loaded.sessionCount, 'session')}, ${countOf(loaded.apiKeyCount, 'API key')} and ${countOf(loaded.downloadLinkCount, 'download link')} end now.`,
    ];
    if (loaded.items.length > 0) {
        parts.push(
            `${countOf(transferredCount.value, 'item')} ${transferredCount.value === 1 ? 'goes' : 'go'} to new owners.`,
        );
    }
    if (keptTriggerCount.value > 0) {
        parts.push(
            `${countOf(keptTriggerCount.value, 'trigger')} ${keptTriggerCount.value === 1 ? 'stays' : 'stay'} with ${user.name} and ${keptTriggerCount.value === 1 ? 'stops' : 'stop'} running.`,
        );
    }
    return parts.join(' ');
});

const reason = ref('');
const emailCheck = ref('');
const emailInputId = useId();
const confirmed = computed(
    () => emailCheck.value.trim().toLowerCase() === user.email.toLowerCase(),
);

const disable = (): Promise<void> =>
    run(async () => {
        if (!confirmed.value || !preview.value) return;
        const result = await disableUser(user.uuid, {
            email: emailCheck.value.trim(),
            ...(reason.value.trim() ? { reason: reason.value.trim() } : {}),
            transfers: preview.value.items.map((item) => ({
                kind: item.kind,
                uuid: item.uuid,
                toUserUuid: assignments.value[item.uuid] ?? null,
            })),
        });
        summary.value = `${user.name} disabled: ended ${countOf(result.sessionCount, 'session')}, revoked ${countOf(result.apiKeyCount, 'API key')}`;
    });
</script>

<style scoped>
.disable-user__steps {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    padding: 0 0 12px;
    list-style: none;
    font-size: 13px;
    color: #6f6f6f;
    overflow-x: auto;
}

.disable-user__step {
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
}

.disable-user__step--current {
    color: #161616;
    font-weight: 600;
}

.disable-user__number {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 1px solid #8d8d8d;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
}

.disable-user__step--current .disable-user__number {
    background: #0f62fe;
    border-color: #0f62fe;
    color: #fff;
}

.disable-user__step--done .disable-user__number {
    background: #161616;
    border-color: #161616;
    color: #fff;
}

.disable-user__line {
    flex: 0 0 28px;
    height: 1px;
    background: #c6c6c6;
}

.disable-user__columns {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 24px;
}

.disable-user__heading {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.4;
    margin: 0 0 4px;
}

.disable-user__list {
    margin: 0;
    padding: 0;
    list-style: none;
}

.disable-user__list li {
    display: flex;
    gap: 10px;
    padding: 6px 0;
    align-items: flex-start;
}

.disable-user__list .q-icon {
    color: #525252;
    margin-top: 1px;
}

.disable-user__notice,
.disable-user__summary {
    display: flex;
    gap: 10px;
    margin-top: 16px;
    padding: 12px 14px;
    font-size: 13px;
    border-left: 3px solid #f1c21b;
    background: #fcf4d6;
}

.disable-user__summary {
    margin: 0 0 16px;
    border-color: #0f62fe;
    background: #edf5ff;
}

.disable-user__all {
    max-width: 360px;
    margin-bottom: 12px;
}

.disable-user__table td {
    vertical-align: middle;
}

.disable-user__owner {
    width: 260px;
}

.confirm-label {
    display: block;
    margin-bottom: 4px;
    overflow-wrap: anywhere;
}

.disable-user__muted {
    color: #6f6f6f;
    font-size: 12px;
}
</style>
