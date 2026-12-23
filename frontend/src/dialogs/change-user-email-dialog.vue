<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        :dirty="newEmail !== ''"
        :submit-disabled="!valid || unchanged"
        size="sm"
        @submit="confirm"
    >
        <template #title>Change email</template>
        <template #subtitle>{{ user.name }}</template>
        <template #content>
            <div class="change-email__label">Current email</div>
            <div>{{ user.email }}</div>

            <q-input
                v-model="newEmail"
                label="New email"
                type="email"
                outlined
                dense
                autofocus
                class="q-mt-md"
                :error="invalid"
                error-message="Enter an email address"
                hide-bottom-space
            />

            <div v-if="preview" class="change-email__preview">
                <div class="change-email__label">Affiliation groups</div>
                <div class="row items-center q-gutter-xs">
                    <q-chip
                        v-for="group in preview.leaves"
                        :key="group"
                        dense
                        square
                        color="red-1"
                        text-color="negative"
                        icon="sym_o_remove"
                        class="q-ml-none"
                    >
                        {{ group }}
                    </q-chip>
                    <q-chip
                        v-for="group in preview.joins"
                        :key="group"
                        dense
                        square
                        color="green-1"
                        text-color="positive"
                        icon="sym_o_add"
                        class="q-ml-none"
                    >
                        {{ group }}
                    </q-chip>
                    <q-chip
                        v-for="group in preview.stays"
                        :key="group"
                        dense
                        square
                        color="blue-1"
                        text-color="primary"
                        class="q-ml-none"
                    >
                        {{ group }}
                    </q-chip>
                    <span
                        v-if="preview.isEmpty"
                        class="text-grey-7 change-email__none"
                    >
                        None
                    </span>
                </div>
                <div
                    v-if="preview.dependsOnGoogle"
                    class="text-grey-7 change-email__none"
                >
                    Groups that require a Google Workspace account are not
                    shown.
                </div>
            </div>

            <p class="change-email__note">
                Signs {{ firstName }} out everywhere and revokes their personal
                API keys. The next sign-in needs an account at a login provider
                where the new address is verified.
            </p>
        </template>
        <template #actions>
            <dialog-action
                label="Change email"
                :loading="running"
                :disable="!valid || unchanged"
                @click="confirm"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type {
    AccessConfigDomainDto,
    AccessConfigDto,
} from '@kleinkram/api-dto/types/access-config.dto';
import DialogAction from 'components/common/dialog-action.vue';
import { useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import { computed, ref } from 'vue';

const { user, config, action } = defineProps<{
    user: { uuid: string; name: string; email: string };
    /** decides which affiliation groups the preview shows */
    config?: AccessConfigDto;
    /** the request to run on confirm; the dialog closes when it succeeds */
    action: (email: string) => Promise<unknown>;
}>();

const { dialogRef, onDialogOK } = useDialogPluginComponent();
const { running, errorMessage, run } = useDialogAction(onDialogOK);

const newEmail = ref('');
const trimmed = computed(() => newEmail.value.trim());
const valid = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed.value));
const invalid = computed(() => trimmed.value.includes('@') && !valid.value);
const unchanged = computed(
    () => trimmed.value.toLowerCase() === user.email.toLowerCase(),
);
const firstName = computed(() => user.name.split(' ')[0] ?? user.name);

const domainsOf = (email: string): AccessConfigDomainDto[] => {
    const lower = email.toLowerCase();
    return (config?.domains ?? []).filter((domain) =>
        lower.endsWith(`@${domain.domain.toLowerCase()}`),
    );
};

// entries with a Google hosted domain also depend on the user's Google
// account, which the dialog does not know
const groupsOf = (email: string): Set<string> => {
    const names = new Set<string>();
    if (!config) return names;
    for (const domain of domainsOf(email)) {
        if (domain.googleHostedDomain !== undefined) continue;
        for (const uuid of domain.groupUuids) {
            const group = config.groups.find((g) => g.uuid === uuid);
            if (group) names.add(group.name);
        }
    }
    return names;
};

const preview = computed(() => {
    if (!config) return;
    const before = groupsOf(user.email);
    const after = groupsOf(valid.value ? trimmed.value : user.email);
    const leaves = [...before.difference(after)];
    const joins = [...after.difference(before)];
    const stays = [...after.intersection(before)];
    const dependsOnGoogle = [
        ...domainsOf(user.email),
        ...domainsOf(trimmed.value),
    ].some((domain) => domain.googleHostedDomain !== undefined);
    return {
        leaves,
        joins,
        stays,
        dependsOnGoogle,
        isEmpty: leaves.length + joins.length + stays.length === 0,
    };
});

const confirm = (): Promise<void> => run(() => action(trimmed.value));
</script>

<style scoped>
.change-email__label {
    font-size: 0.75rem;
    color: #616161;
    margin-bottom: 2px;
}

.change-email__preview {
    margin-top: 16px;
}

.change-email__none {
    font-size: 0.875rem;
}

.change-email__note {
    margin: 16px 0 0;
    color: #616161;
}
</style>
